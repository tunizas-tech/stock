// 상태·사건·등급·극단값 엔진 — 순수 함수(스펙 §6.3~§6.5).
// 그날 회차 전체로 매번 처음부터 다시 계산한다(저장 상태 없음 → replay와 check가 같은 코드).
import { evaluateRounds } from "./evaluate";
import { SIGNAL_GROUP, type Thresholds } from "./thresholds";
import type { Cond, Group, RoundRecord, RoundSignals, SignalId } from "./types";

export type SignalState = "off" | "on_transition" | "on_background" | "unknown";
export type Grade = "yellow" | "orange" | "red";

export interface Incident {
  /** `${date}#${anchorSlot}` */
  key: string;
  openedAt: string;
  closesAt: string;
  members: { signal: SignalId; group: Group; at: string }[];
  grade: Grade | null;
}

export interface AlertEvent {
  incidentKey: string;
  grade: Grade;
  slot: string;
  background: SignalId[];
}

export interface DayResult {
  signals: RoundSignals[];
  states: Record<SignalId, SignalState>[];
  unavailableSlots: string[];
  incidents: Incident[];
  alerts: AlertEvent[];
  extremes: Partial<Record<SignalId, { value: number; slot: string }>>;
}

const MIN = 60_000;
const ANCHOR_MIN = 30;
const REARM_MIN = 60;
/** 꺼짐 = 정상 회차 연속 거짓 횟수(10분 히스테리시스) */
const OFF_AFTER_FALSES = 2;

const SIGNALS = Object.keys(SIGNAL_GROUP) as SignalId[];
const GRADE_RANK: Record<Grade, number> = { yellow: 1, orange: 2, red: 3 };
// 극단값 방향: 감소·하락 신호는 가장 작은 값, 되밀림·급등은 가장 큰 값이 "나쁜" 값.
const WORST_IS_MIN: Partial<Record<SignalId, boolean>> = {
  FRGN_SPOT_SWING: true,
  FRGN_FUT_SWING: true,
  NQ_DROP: true,
};

/** 사건 안 서로 다른 그룹으로 등급. 🟠 이상은 국내 그룹 필수, 🟡는 국내 수급 단독일 때만. */
export function gradeOf(groups: Set<Group>): Grade | null {
  const domestic = groups.has("domestic_flow") || groups.has("domestic_price");
  if (groups.size >= 3 && domestic) return "red";
  if (groups.size === 2 && domestic) return "orange";
  if (groups.size === 1 && groups.has("domestic_flow")) return "yellow";
  return null;
}

/** 번호 기준 사건 목록: 등급이 있는 사건만 시작 시각순. 알림 문구의 "n번째 사건"이 이 순서를 따른다. */
export function gradedIncidents(incidents: Incident[]): Incident[] {
  return incidents
    .filter((i) => i.grade !== null)
    .sort((a, b) => Date.parse(a.openedAt) - Date.parse(b.openedAt));
}

export function evaluateDay(date: string, rounds: RoundRecord[], th: Thresholds): DayResult {
  const signals = evaluateRounds(rounds, th);
  const states: Record<SignalId, SignalState>[] = [];
  const unavailableSlots: string[] = [];
  const incidents: Incident[] = [];
  const alerts: AlertEvent[] = [];
  const extremes: DayResult["extremes"] = {};

  // 신호별 진행 상태. prev = 직전 회차의 실효 조건(판단 불가 회차는 null). 첫 회차 앞은 모름.
  const on = {} as Record<SignalId, "transition" | "background" | null>;
  const prev = {} as Record<SignalId, Cond>;
  const falses = {} as Record<SignalId, number>;
  for (const id of SIGNALS) {
    on[id] = null;
    prev[id] = null;
    falses[id] = 0;
  }
  const rearmUntil: Partial<Record<Group, number>> = {};
  let open: Incident | null = null;

  for (const rs of signals) {
    const t = Date.parse(rs.slot);
    // 판단 불가 = 외국인 현물 원재료가 정상이 아님(§6.4). 이 회차는 모든 신호를 "모름"으로 다룬다:
    // 전환을 세지 않고, 꺼짐 계산에도 넣지 않으며, 다음 정상 회차의 참은 "모름 다음 참" = 배경이 된다.
    const unavailable = rs.fresh.frgnSpot !== "ok";
    if (unavailable) unavailableSlots.push(rs.slot);

    const transitions: SignalId[] = [];
    const st = {} as Record<SignalId, SignalState>;
    for (const id of SIGNALS) {
      const c: Cond = unavailable ? null : rs.cond[id];
      if (c === true) {
        // 켜진 상태에서 거짓 1번 뒤 참은 계속 켜짐(새 전환 아님).
        if (on[id] === null) {
          on[id] = prev[id] === false ? "transition" : "background";
          if (on[id] === "transition") transitions.push(id);
        }
        falses[id] = 0;
      } else if (c === false) {
        if (on[id] !== null && ++falses[id] >= OFF_AFTER_FALSES) on[id] = null;
        if (on[id] === null) falses[id] = 0;
      }
      // c === null: 꺼짐 횟수를 늘리지도 끊지도 않는다(오래된 데이터가 신호를 끄지 않게).
      st[id] = on[id] === "transition" ? "on_transition"
        : on[id] === "background" ? "on_background"
        : c === null ? "unknown" : "off";
      prev[id] = c;
    }
    states.push(st);

    // 사건: 30분 앵커(연쇄 없음) + 그룹 재무장 60분.
    if (open && t >= Date.parse(open.closesAt)) open = null;
    const joined = new Set<Group>();
    for (const id of transitions) {
      const g = SIGNAL_GROUP[id];
      if ((rearmUntil[g] ?? -Infinity) > t) {
        // 재무장 중인 그룹의 전환은 새 사건을 열지도, 다른 사건에 들어가지도 않는다(§6.4).
        // 다만 그 그룹이 이미 들어 있는 열린 사건에는 같은 그룹의 다른 신호로 기록만 남긴다
        // (등급·재무장 시각은 그대로 — 그룹 수가 늘지 않으므로 새 알림도 없다).
        if (open?.members.some((m) => m.group === g)) {
          open.members.push({ signal: id, group: g, at: rs.slot });
        }
        continue;
      }
      if (!open) {
        open = {
          key: `${date}#${rs.slot}`,
          openedAt: rs.slot,
          closesAt: new Date(t + ANCHOR_MIN * MIN).toISOString(),
          members: [],
          grade: null,
        };
        incidents.push(open);
      }
      open.members.push({ signal: id, group: g, at: rs.slot });
      joined.add(g);
    }
    // 같은 회차의 같은 그룹 전환은 함께 들어가도록 재무장은 회차 처리 뒤에 건다.
    for (const g of joined) rearmUntil[g] = t + REARM_MIN * MIN;

    if (open && joined.size > 0) {
      const grade = gradeOf(new Set(open.members.map((m) => m.group)));
      if (grade && (open.grade === null || GRADE_RANK[grade] > GRADE_RANK[open.grade])) {
        alerts.push({
          incidentKey: open.key,
          grade,
          slot: rs.slot,
          background: SIGNALS.filter((id) => st[id] === "on_background"),
        });
      }
      open.grade = grade;
    }

    for (const id of SIGNALS) {
      const v = rs.metrics[id];
      if (v === undefined || !Number.isFinite(v)) continue;
      const cur = extremes[id];
      const worse = WORST_IS_MIN[id] ? v < (cur?.value ?? Infinity) : v > (cur?.value ?? -Infinity);
      if (worse) extremes[id] = { value: v, slot: rs.slot };
    }
  }

  return { signals, states, unavailableSlots, incidents, alerts, extremes };
}
