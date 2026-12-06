// 알림·마감 요약 문구 — 순수 함수(스펙 §7.1~§7.2). check 라우트가 이 문자열을 저장하고 서버 스크립트가 그대로 보낸다.
import type { AlertEvent, DayResult, Grade, Incident } from "./engine";
import { DEFAULT_THRESHOLDS, type Thresholds } from "./thresholds";
import type { Reading, RoundRecord, SignalId, SourceKey } from "./types";

const MIN = 60_000;
const KST_OFFSET_MS = 9 * 60 * MIN;
const FOOTER = "화면을 확인해 보세요. 매매 판단 근거가 아닌 관측 알림입니다.";
const GRADE_ICON: Record<Grade, string> = { yellow: "🟡", orange: "🟠", red: "🔴" };

// 극단값 줄 라벨은 여기 한 곳에서만 정한다.
const EXTREME_LABEL: Record<SignalId, string> = {
  FRGN_SPOT_FLIP: "외국인 현물 전환",
  FRGN_SPOT_SWING: "외국인 현물 60분 최대 감소",
  FRGN_FUT_SWING: "외국인 선물 60분 최대 감소",
  KOSPI_REVERSAL: "코스피 고점 대비 최대 하락",
  NQ_DROP: "나스닥 선물 최대 하락",
  VIX_JUMP: "VIX 최대 상승",
  KRW_JUMP: "원/달러 최대 상승",
};
const EXTREME_ORDER: SignalId[] = [
  "FRGN_SPOT_SWING", "FRGN_FUT_SWING", "KOSPI_REVERSAL", "NQ_DROP", "VIX_JUMP", "KRW_JUMP",
];

const hm = (iso: string) => new Date(Date.parse(iso) + KST_OFFSET_MS).toISOString().slice(11, 16);
const num = (n: number) => Math.round(n).toLocaleString("en-US");
const signed = (n: number, text: string) => `${Math.round(n) < 0 ? "-" : "+"}${text}`;
/** 백만원 → 억(÷100), 부호·천 단위 쉼표. 701,200 → +7,012억 */
const eok = (mw: number) => signed(mw, `${num(Math.abs(mw) / 100)}억`);
const contracts = (n: number) => signed(n, `${num(Math.abs(n))}계약`);
const pct1 = (p: number) => `${p < 0 || Object.is(p, -0) ? "-" : "+"}${Math.abs(p).toFixed(1)}%`;
const won = (w: number) => signed(w, `${num(Math.abs(w))}원`);

function pctVsPrev(rd: Reading | undefined): number | undefined {
  return rd?.prevClose ? (rd.value / rd.prevClose - 1) * 100 : undefined;
}

export function formatAlert(
  ev: AlertEvent,
  inc: Incident,
  day: DayResult,
  rounds: RoundRecord[],
  incidentNo: number,
  th: Thresholds = DEFAULT_THRESHOLDS,
): string {
  const slotMs = Date.parse(ev.slot);
  const rs = day.signals.find((s) => s.slot === ev.slot);
  const cur = rounds.find((r) => r.slot === ev.slot);
  const upTo = rounds
    .filter((r) => r.kind === "compute" && Date.parse(r.slot) <= slotMs)
    .sort((a, b) => Date.parse(a.slot) - Date.parse(b.slot));

  // 같은 신호가 전환 로그에 여러 번 나올 수 있어 신호 기준으로 중복 제거(알림 슬롯까지만).
  const signals: SignalId[] = [];
  for (const m of inc.members) {
    if (Date.parse(m.at) <= slotMs && !signals.includes(m.signal)) signals.push(m.signal);
  }

  // 수집 실패·비정상 값은 숫자로 찍지 않는다(0, NaN이 가짜 수치로 나가는 것 방지).
  const reading = (k: SourceKey): Reading | undefined => {
    const r = cur?.data[k];
    return r && r.ok && Number.isFinite(r.value) ? r : undefined;
  };
  const maxOf = (k: "frgnSpot" | "kospi"): number | undefined => {
    const vals = upTo.flatMap((r) => {
      const x = r.data[k];
      return x && x.ok && Number.isFinite(x.value) ? [x.value] : [];
    });
    return vals.length ? Math.max(...vals) : undefined;
  };
  const metric = (id: SignalId) => rs?.metrics[id];
  const abroadTime = (rd: Reading | undefined) => (rd?.sourceAt ? ` (${hm(rd.sourceAt)} 기준)` : "");

  const detail = (id: SignalId): string => {
    switch (id) {
      case "FRGN_SPOT_FLIP": {
        const max = maxOf("frgnSpot");
        const now = reading("frgnSpot")?.value;
        return `외국인 현물(잠정) 최고 ${max === undefined ? "?" : eok(max)} → ${now === undefined ? "?" : eok(now)}`;
      }
      case "FRGN_SPOT_SWING":
      case "FRGN_FUT_SWING": {
        const spot = id === "FRGN_SPOT_SWING";
        const now = reading(spot ? "frgnSpot" : "frgnFut")?.value;
        const d = metric(id);
        const f = spot ? eok : contracts;
        const name = spot ? "외국인 현물(잠정)" : "외국인 선물";
        if (now === undefined || d === undefined) return name;
        // 60분 전 값 = 현재 − 60분 변화(evaluate가 정한 기준점과 같은 값).
        return `${name} ${f(now - d)} → ${f(now)}, 60분 ${f(d)}`;
      }
      case "KOSPI_REVERSAL": {
        const max = maxOf("kospi");
        const now = reading("kospi")?.value;
        const p = metric(id);
        return `코스피 09:05 이후 최고 ${max === undefined ? "?" : num(max)} → ${now === undefined ? "?" : num(now)}${p === undefined ? "" : ` (${pct1(-p)})`}`;
      }
      case "NQ_DROP": {
        const p = metric(id) ?? pctVsPrev(reading("nq"));
        return `나스닥 선물 ${p === undefined ? "?" : pct1(p)}${abroadTime(reading("nq"))}`;
      }
      case "VIX_JUMP": {
        const p = metric(id) ?? pctVsPrev(reading("vix"));
        return `VIX ${p === undefined ? "?" : pct1(p)}${abroadTime(reading("vix"))}`;
      }
      case "KRW_JUMP": {
        const k = reading("krw");
        const w = metric(id) ?? (k?.prevClose ? k.value - k.prevClose : undefined);
        return `원/달러 ${w === undefined ? "?" : won(w)}`;
      }
    }
  };
  // 배경 줄은 짧게(값만).
  const brief = (id: SignalId): string => {
    const m = metric(id);
    switch (id) {
      case "FRGN_SPOT_FLIP": return "외국인 현물 전환";
      case "FRGN_SPOT_SWING": return `외국인 현물 60분 ${m === undefined ? "급감" : eok(m)}`;
      case "FRGN_FUT_SWING": return `외국인 선물 60분 ${m === undefined ? "급감" : contracts(m)}`;
      case "KOSPI_REVERSAL": return `코스피 고점 대비 ${m === undefined ? "하락" : pct1(-m)}`;
      case "NQ_DROP": return `나스닥 선물 ${m === undefined ? "하락" : pct1(m)}`;
      case "VIX_JUMP": return `VIX ${m === undefined ? "급등" : pct1(m)}`;
      case "KRW_JUMP": return `원/달러 ${m === undefined ? "상승" : won(m)}`;
    }
  };

  const lines = [`${GRADE_ICON[ev.grade]} ${hm(ev.slot)} 장중 변화 ${signals.length}종 (사건 #${incidentNo})`];
  for (const id of signals) lines.push(`· ${detail(id)}`);
  if (ev.background.length) lines.push(`배경: ${ev.background.map(brief).join(", ")}`);

  const yahoo: SourceKey[] = th.vixEnabled === false ? ["nq", "krw"] : ["nq", "krw", "vix"];
  // 어느 재료가 빠졌는지 적는다 — 하나(예: VIX)만 멈춰도 모든 알림이 막연히 "없음"이라 하지 않게.
  const missing = rs ? yahoo.filter((k) => rs.fresh[k] !== "ok") : [];
  if (missing.length) lines.push(`해외 데이터 없음(${missing.map((k) => YAHOO_LABEL[k]).join(", ")})`);
  lines.push(FOOTER);
  return lines.join("\n");
}

const YAHOO_LABEL: Partial<Record<SourceKey, string>> = { nq: "나스닥", krw: "원/달러", vix: "VIX" };

function extremeValue(id: SignalId, v: number): string {
  if (id === "FRGN_SPOT_SWING") return eok(v);
  if (id === "FRGN_FUT_SWING") return contracts(v);
  if (id === "KRW_JUMP") return won(v);
  if (id === "KOSPI_REVERSAL") return pct1(-v);
  return pct1(v);
}

export function formatSummary(input: {
  date: string;
  mode: "shadow" | "live" | "off";
  offDays: number;
  day: DayResult;
  alerts: { text: string; status: string; latencyMs?: number }[];
  expectedSlots: number;
  okSlots: number;
  closeRecord?: RoundRecord;
  calendarYearMissing: boolean;
}): string {
  const { day, alerts } = input;
  const lines = [`📋 장중 신호 마감 요약 ${input.date} (모드: ${input.mode})`];

  lines.push(input.mode === "shadow" ? `보냈을 알림 ${alerts.length}건` : `오늘 알림 ${alerts.length}건`);
  for (const a of alerts) lines.push(`· ${a.text.split("\n")[0]} [${a.status}]`);

  lines.push("신호별 오늘 극단값:");
  let any = false;
  for (const id of EXTREME_ORDER) {
    const e = day.extremes[id];
    if (!e) continue;
    any = true;
    lines.push(`· ${EXTREME_LABEL[id]} ${extremeValue(id, e.value)} @${hm(e.slot)}`);
  }
  if (!any) lines.push("· 계산된 값 없음");

  lines.push(`수집 ${input.okSlots}/${input.expectedSlots}회`);
  lines.push(
    day.unavailableSlots.length
      ? `판단 불가 시간대: ${day.unavailableSlots.map(hm).join(", ")}`
      : "판단 불가 시간대: 없음",
  );
  const lat = alerts.map((a) => a.latencyMs).filter((v): v is number => typeof v === "number");
  if (lat.length) {
    const avg = lat.reduce((s, v) => s + v, 0) / lat.length;
    lines.push(`회차→도착 지연: 평균 ${(avg / 1000).toFixed(0)}초, 최대 ${(Math.max(...lat) / 1000).toFixed(0)}초`);
  }
  const c = input.closeRecord?.data;
  if (c?.frgnSpot || c?.frgnFut) {
    const parts: string[] = [];
    if (c.frgnSpot) parts.push(`현물 ${eok(c.frgnSpot.value)}`);
    if (c.frgnFut) parts.push(`선물 ${contracts(c.frgnFut.value)}`);
    lines.push(`외국인 마감 순매수: ${parts.join(", ")}`);
  } else {
    lines.push("외국인 마감 순매수: 마감 기록 없음");
  }

  if (input.offDays > 0) lines.push(`⚠ 꺼짐 ${input.offDays}일째`);
  if (input.calendarYearMissing) lines.push("⚠ 휴장 달력에 올해가 없습니다");
  return lines.join("\n");
}
