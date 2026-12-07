import { describe, expect, it } from "vitest";
import { evaluateDay } from "./engine";
import { DEFAULT_THRESHOLDS } from "./thresholds";
import type { Reading, RoundRecord, SourceKey } from "./types";
import { FIXTURE_DATE, ROUNDS_2026_12_04 } from "./fixtures/2026-12-04";

const DAY = "2026-12-07";
const MIN = 60_000;
const th = DEFAULT_THRESHOLDS;
const slotUtc = (hm: string) => new Date(`${DAY}T${hm}:00+09:00`).toISOString();
const rd = (value: number, extra: Partial<Reading> = {}): Reading => ({ value, ok: true, ...extra });
/** Yahoo 값: 봉 시각 = 회차 5분 전(신선). */
const yahoo = (hm: string, value: number, prevClose: number): Reading =>
  rd(value, { prevClose, sourceAt: new Date(Date.parse(slotUtc(hm)) - 5 * MIN).toISOString() });

/** from~to(포함) 5분 간격 "HH:MM" 목록 */
function hms(from: string, to: string): string[] {
  const out: string[] = [];
  const [fh, fm] = from.split(":").map(Number);
  const [th_, tm] = to.split(":").map(Number);
  for (let m = fh * 60 + fm; m <= th_ * 60 + tm; m += 5) {
    out.push(`${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
  }
  return out;
}
function day(
  from: string,
  to: string,
  data: (hm: string, i: number) => Partial<Record<SourceKey, Reading>>,
): RoundRecord[] {
  return hms(from, to).map((hm, i) => ({ slot: slotUtc(hm), kind: "compute", status: "ok", data: data(hm, i) }));
}
const at = (slots: { slot: string }[], hm: string) => slots.findIndex((s) => s.slot === slotUtc(hm));
// 외국인 현물이 판단 가능하도록(오래됨 방지) 회차마다 조금씩 바뀌는 조용한 값.
const quietSpot = (i: number) => rd(20_000 + i * 100);

describe("evaluateDay", () => {
  it("overnight gap is background only", () => {
    const rounds = day("09:05", "10:30", (hm, i) => ({
      frgnSpot: quietSpot(i),
      nq: yahoo(hm, 19_760, 20_000), // -1.2%
      krw: yahoo(hm, 1_477, 1_465), // +12원
      vix: yahoo(hm, 17.76, 16), // +11%
    }));
    const out = evaluateDay(DAY, rounds, { ...th, vixEnabled: true });
    expect(out.alerts).toEqual([]);
    expect(out.incidents).toEqual([]);
    expect(out.states[0].NQ_DROP).toBe("on_background");
    expect(out.states[0].KRW_JUMP).toBe("on_background");
    expect(out.states[0].VIX_JUMP).toBe("on_background");
    expect(out.states[out.states.length - 1].NQ_DROP).toBe("on_background");
  });

  it("intraday abroad transition joins incident", () => {
    // 외국인: 09:30에 +700,000까지 오른 뒤 조금씩 늘다가 10:55에 350,000(60분 -350,000)
    const spot = (hm: string, i: number) =>
      hm === "10:55" ? 350_000 : Math.min(700_000, i * 140_000) + i * 100;
    const rounds = day("09:05", "11:00", (hm, i) => ({
      frgnSpot: rd(hm === "11:00" ? 340_000 : spot(hm, i)),
      kospi: rd(hm >= "10:55" ? 5_500 - i : 5_650 + i),
      nq: yahoo(hm, hm >= "10:50" ? 19_760 : 19_900, 20_000),
    }));
    const out = evaluateDay(DAY, rounds, th);
    const i1050 = at(out.signals, "10:50");
    const i1055 = at(out.signals, "10:55");
    expect(out.states[i1050].NQ_DROP).toBe("on_transition");
    expect(out.states[i1055].FRGN_SPOT_SWING).toBe("on_transition");
    expect(out.states[i1055].KOSPI_REVERSAL).toBe("on_transition");
    expect(out.incidents).toHaveLength(1);
    expect(out.incidents[0].key).toBe(`${DAY}#${slotUtc("10:50")}`);
    expect(out.incidents[0].openedAt).toBe(slotUtc("10:50"));
    expect(out.incidents[0].closesAt).toBe(slotUtc("11:20"));
    expect(out.incidents[0].grade).toBe("red");
    expect(out.alerts).toEqual([
      { incidentKey: `${DAY}#${slotUtc("10:50")}`, grade: "red", slot: slotUtc("10:55"), background: [] },
    ]);
  });

  it("anchor window does not chain", () => {
    // 10:30 외국인 현물 전환(flow), 10:55 코스피 되밀림(price), 11:20 원/달러(fx)
    const rounds = day("09:05", "11:30", (hm, i) => ({
      frgnSpot: rd(hm < "09:30" ? 150_000 + i : hm < "10:30" ? 10_000 + i : -5_000 - i),
      kospi: rd(hm >= "10:55" ? 5_500 - i : 5_650 + i),
      krw: yahoo(hm, hm >= "11:20" ? 1_477 : 1_468, 1_465),
    }));
    const out = evaluateDay(DAY, rounds, th);
    expect(out.incidents).toHaveLength(2);
    const [a, b] = out.incidents;
    expect(a.openedAt).toBe(slotUtc("10:30"));
    expect(a.members.map((m) => m.group)).toEqual(["domestic_flow", "domestic_price"]);
    expect(a.grade).toBe("orange");
    expect(b.openedAt).toBe(slotUtc("11:20"));
    expect(b.members.map((m) => m.signal)).toEqual(["KRW_JUMP"]);
    expect(b.grade).toBeNull();
    expect(out.alerts.map((x) => [x.grade, x.slot])).toEqual([
      ["yellow", slotUtc("10:30")],
      ["orange", slotUtc("10:55")],
    ]);
  });

  it("anchor window is half-open at 30 minutes", () => {
    // 10:00 외국인 현물 전환(flow, 사건 열림), 10:25 코스피(price, 합류 → orange), 정확히 10:30 원/달러(fx, 합류 못 함)
    const rounds = day("09:05", "10:40", (hm, i) => ({
      frgnSpot: rd(hm < "09:30" ? 150_000 + i : hm < "10:00" ? 10_000 + i : -5_000 - i),
      kospi: rd(hm >= "10:25" ? 5_500 - i : 5_650 + i),
      krw: yahoo(hm, hm >= "10:30" ? 1_477 : 1_468, 1_465),
    }));
    const out = evaluateDay(DAY, rounds, th);
    expect(out.incidents).toHaveLength(2);
    const [a, b] = out.incidents;
    expect(a.closesAt).toBe(slotUtc("10:30"));
    expect(a.members.map((m) => m.group)).toEqual(["domestic_flow", "domestic_price"]);
    expect(a.grade).toBe("orange");
    expect(b.openedAt).toBe(slotUtc("10:30"));
    expect(b.members.map((m) => m.group)).toEqual(["fx"]);
    expect(b.grade).toBeNull();
    expect(out.alerts.map((x) => x.grade)).toEqual(["yellow", "orange"]);
  });

  it("rearm ends exactly at 60 minutes", () => {
    // 외국인 현물 전환 10:00(flow 합류) → 10:45·10:50 거짓 2번(꺼짐) → againAt에 다시 0 미만(전환)
    const flap = (againAt: string) =>
      day("09:05", "11:10", (hm, i) => {
        const neg = (hm >= "10:00" && hm < "10:45") || hm >= againAt;
        // 꺼진 뒤 10:45부터 새 고점(+200,000) → FLIP 재무장(같은 최댓값의 재전환은 세지 않으므로)
        const pos = hm >= "10:45" ? 200_000 + i : 10_000 + i;
        return { frgnSpot: rd(hm < "09:30" ? 150_000 + i : neg ? -5_000 - i : pos) };
      });
    // 55분 뒤(10:55) 전환은 무시
    const early = evaluateDay(DAY, flap("10:55"), th);
    expect(early.states[at(early.signals, "10:55")].FRGN_SPOT_FLIP).toBe("on_transition");
    expect(early.incidents).toHaveLength(1);
    expect(early.alerts).toHaveLength(1);
    // 정확히 60분 뒤(11:00) 전환은 새 사건을 연다
    const exact = evaluateDay(DAY, flap("11:00"), th);
    expect(exact.incidents.map((x) => x.openedAt)).toEqual([slotUtc("10:00"), slotUtc("11:00")]);
    expect(exact.alerts.map((x) => [x.grade, x.slot])).toEqual([
      ["yellow", slotUtc("10:00")],
      ["yellow", slotUtc("11:00")],
    ]);
  });

  it("same-group second signal joins its own open incident", () => {
    // 10:30 외국인 현물 전환(FLIP, flow 합류), 10:40 현물 60분 급변(SWING, 같은 그룹) → 같은 사건 멤버로 기록
    const rounds = day("09:05", "10:50", (hm, i) => ({
      frgnSpot: rd(
        hm < "09:40" ? 200_000 + i : hm < "10:00" ? 400_000 + i : hm < "10:30" ? 50_000 + i : -1_000 - i,
      ),
    }));
    const out = evaluateDay(DAY, rounds, th);
    expect(out.states[at(out.signals, "10:35")].FRGN_SPOT_SWING).toBe("off");
    expect(out.states[at(out.signals, "10:40")].FRGN_SPOT_SWING).toBe("on_transition");
    expect(out.incidents).toHaveLength(1);
    expect(out.incidents[0].members).toEqual([
      { signal: "FRGN_SPOT_FLIP", group: "domestic_flow", at: slotUtc("10:30") },
      { signal: "FRGN_SPOT_SWING", group: "domestic_flow", at: slotUtc("10:40") },
    ]);
    expect(out.incidents[0].grade).toBe("yellow");
    expect(out.alerts).toHaveLength(1);
  });

  it("group rearm suppresses flapping", () => {
    // 외국인 누적 +120,000 → −1,000 → +150,000(새 고점) → −2,000 (15분 간격, 회차마다 조금씩 변동)
    const level = (hm: string) =>
      hm < "09:20" ? 120_000 : hm < "09:35" ? -1_000 : hm < "09:50" ? 150_000 : -2_000;
    const rounds = day("09:05", "10:15", (hm, i) => ({ frgnSpot: rd(level(hm) + (level(hm) < 0 ? -i : i)) }));
    const out = evaluateDay(DAY, rounds, th);
    expect(out.states[at(out.signals, "09:20")].FRGN_SPOT_FLIP).toBe("on_transition");
    expect(out.states[at(out.signals, "09:40")].FRGN_SPOT_FLIP).toBe("off");
    expect(out.states[at(out.signals, "09:50")].FRGN_SPOT_FLIP).toBe("on_transition");
    expect(out.alerts).toHaveLength(1);
    expect(out.alerts[0]).toMatchObject({ grade: "yellow", slot: slotUtc("09:20") });
    expect(out.incidents).toHaveLength(1);
  });

  it("hysteresis keeps state on single false", () => {
    // 09:00 조용한 첫 회차(첫 값은 최댓값에 안 넣음). 09:30 새 고점 → 09:35 전환은 재무장된 새 전환.
    const vals: Record<string, number> = {
      "09:00": 1_000, "09:05": 120_000, "09:10": -1_000, "09:15": 500, "09:20": -1_100,
      "09:25": 600, "09:30": 130_000, "09:35": -1_200,
    };
    const rounds = day("09:00", "09:35", (hm) => ({ frgnSpot: rd(vals[hm]) }));
    const out = evaluateDay(DAY, rounds, th);
    const st = out.states.map((s) => s.FRGN_SPOT_FLIP);
    expect(st).toEqual([
      "off", "off", "on_transition", "on_transition", "on_transition", "on_transition", "off", "on_transition",
    ]);
    // 09:20 재참은 새 전환이 아니다 → 멤버에 09:20이 없다.
    // 09:35는 꺼진 뒤의 새 전환이고, 같은 그룹이 들어 있는 열린 사건(09:10~09:40)에 기록된다.
    expect(out.incidents).toHaveLength(1);
    expect(out.incidents[0].members.map((m) => m.at)).toEqual([slotUtc("09:10"), slotUtc("09:35")]);
    expect(out.alerts).toHaveLength(1);
  });

  it("hysteresis skips unknown rounds", () => {
    // 켜진 뒤 거짓 1번 → 판단 불가 1번 → 거짓 1번 = 연속 거짓 2번으로 꺼짐
    const rounds: RoundRecord[] = [
      ...day("09:00", "09:15", (hm) => ({
        frgnSpot: rd({ "09:00": 1_000, "09:05": 120_000, "09:10": -1_000, "09:15": 500 }[hm] as number),
      })),
      { slot: slotUtc("09:20"), kind: "compute", status: "failed", data: { frgnSpot: { value: 0, ok: false } } },
      ...day("09:25", "09:25", () => ({ frgnSpot: rd(600) })),
    ];
    const out = evaluateDay(DAY, rounds, th);
    expect(out.states.map((s) => s.FRGN_SPOT_FLIP)).toEqual([
      "off", "off", "on_transition", "on_transition", "on_transition", "off",
    ]);
    expect(out.unavailableSlots).toEqual([slotUtc("09:20")]);
  });

  it("stale then jump does not fabricate swing", () => {
    // 10:00~10:20 같은 값(10:20에 오래됨) 뒤 10:25 큰 변화
    const rounds = day("09:05", "10:30", (hm, i) => ({
      frgnSpot: rd(hm < "10:00" ? 400_000 + i * 1_000 : hm <= "10:20" ? 411_000 : 50_000 - i),
    }));
    const out = evaluateDay(DAY, rounds, th);
    const i1025 = at(out.signals, "10:25");
    expect(out.signals[i1025].cond.FRGN_SPOT_SWING).toBe(true);
    expect(out.states[i1025].FRGN_SPOT_SWING).toBe("on_background");
    expect(out.unavailableSlots).toContain(slotUtc("10:20"));
    expect(out.alerts).toEqual([]);
    expect(out.incidents).toEqual([]);
  });

  it("unavailable round nulls only flow signals", () => {
    // 외국인 현물이 오래된 회차(판단 불가)에도 나스닥은 자기 재료로 판단 → 그 회차에 전환
    const rounds = day("09:05", "09:45", (hm, i) => ({
      // 09:10~09:30 같은 값 → 09:30에 오래됨(판단 불가)
      frgnSpot: rd(hm >= "09:10" && hm <= "09:30" ? 29_000 : 30_000 + i),
      nq: yahoo(hm, hm >= "09:30" ? 19_760 : 19_900, 20_000),
    }));
    const out = evaluateDay(DAY, rounds, th);
    expect(out.unavailableSlots).toEqual([slotUtc("09:30")]);
    const i0930 = at(out.signals, "09:30");
    expect(out.states[i0930].FRGN_SPOT_FLIP).toBe("unknown");
    expect(out.states[i0930].FRGN_SPOT_SWING).toBe("unknown");
    expect(out.states[i0930].NQ_DROP).toBe("on_transition");
    expect(out.states[at(out.signals, "09:35")].NQ_DROP).toBe("on_transition");
    expect(out.incidents.map((x) => x.members.map((m) => m.signal))).toEqual([["NQ_DROP"]]);
    expect(out.alerts).toEqual([]);
  });

  it("abroad-only pair is not alerted without domestic group", () => {
    const rounds = day("09:05", "10:30", (hm, i) => ({
      frgnSpot: quietSpot(i),
      nq: yahoo(hm, hm >= "10:00" ? 19_760 : 19_900, 20_000),
      krw: yahoo(hm, hm >= "10:00" ? 1_477 : 1_470, 1_465),
    }));
    const out = evaluateDay(DAY, rounds, th);
    expect(out.incidents).toHaveLength(1);
    expect(out.incidents[0].members.map((m) => m.group).sort()).toEqual(["abroad", "fx"]);
    expect(out.incidents[0].grade).toBeNull();
    expect(out.alerts).toEqual([]);
  });

  it("2026-12-04 replay reaches red", () => {
    // 계산 확인용 재현이다 — 기준값 검증 아님(픽스처는 보도 숫자에 맞춘 근사값).
    const out = evaluateDay(FIXTURE_DATE, ROUNDS_2026_12_04, th);
    expect(out.alerts.some((a) => a.grade === "red")).toBe(true);
    expect(Date.parse(out.alerts[0].slot)).toBeLessThan(Date.parse(`${FIXTURE_DATE}T11:30:00+09:00`));
    expect(out.unavailableSlots).toEqual([]);
  });

  // 픽스처의 지정 회차(KST HH:MM)에서 한 재료만 수집 실패로 바꾼다.
  const failAt = (key: SourceKey, hms_: string[]): RoundRecord[] =>
    ROUNDS_2026_12_04.map((r) => {
      const hm = new Date(Date.parse(r.slot) + 9 * 60 * MIN).toISOString().slice(11, 16);
      return hms_.includes(hm) ? { ...r, data: { ...r.data, [key]: { value: 0, ok: false } } } : r;
    });
  const fx = (hm: string) => new Date(`${FIXTURE_DATE}T${hm}:00+09:00`).toISOString();

  it("single failed frgnSpot fetch keeps 12/4 red", () => {
    const out = evaluateDay(FIXTURE_DATE, failAt("frgnSpot", ["10:50"]), th);
    expect(out.unavailableSlots).toEqual([fx("10:50")]);
    const i1055 = out.signals.findIndex((s) => s.slot === fx("10:55"));
    expect(out.states[i1055].FRGN_SPOT_SWING).toBe("on_transition");
    const red = out.alerts.find((a) => a.grade === "red");
    expect(red).toBeDefined();
    expect(Date.parse(red!.slot)).toBeLessThanOrEqual(Date.parse(fx("11:00")));
  });

  it("single failed kospi fetch keeps transition", () => {
    const out = evaluateDay(FIXTURE_DATE, failAt("kospi", ["10:50"]), th);
    const i1055 = out.signals.findIndex((s) => s.slot === fx("10:55"));
    expect(out.states[i1055].KOSPI_REVERSAL).toBe("on_transition");
    expect(out.alerts.some((a) => a.grade === "red")).toBe(true);
  });

  it("long outage still makes next true background", () => {
    // 10:45·10:50 연속 실패 → 마지막으로 안 값(10:40)과 15분 차이 → 다음 참은 배경
    const out = evaluateDay(FIXTURE_DATE, failAt("frgnSpot", ["10:45", "10:50"]), th);
    const i1055 = out.signals.findIndex((s) => s.slot === fx("10:55"));
    expect(out.signals[i1055].cond.FRGN_SPOT_SWING).toBe(true);
    expect(out.states[i1055].FRGN_SPOT_SWING).toBe("on_background");
  });

  it("flip hovering near zero alerts once", () => {
    // 09:30까지 +150,000으로 오른 뒤 15분마다 0을 오르내린다(최댓값 갱신 없음).
    const rounds = day("09:05", "13:00", (hm, i) => {
      if (hm < "09:30") return { frgnSpot: rd(100_000 + i * 12_500) };
      const m = Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3));
      const neg = Math.floor((m - 570) / 15) % 2 === 0;
      return { frgnSpot: rd(neg ? -1_000 - i : 1_000 + i) };
    });
    const out = evaluateDay(DAY, rounds, th);
    const flipTransitions = out.states.filter((s, k) =>
      s.FRGN_SPOT_FLIP === "on_transition" && (k === 0 || out.states[k - 1].FRGN_SPOT_FLIP !== "on_transition"));
    expect(flipTransitions).toHaveLength(1);
    expect(out.alerts.filter((a) => a.grade === "yellow")).toHaveLength(1);
  });

  it("extremes track worst values", () => {
    const out = evaluateDay(FIXTURE_DATE, ROUNDS_2026_12_04, th);
    const swings = out.signals
      .map((s) => ({ v: s.metrics.FRGN_SPOT_SWING, slot: s.slot }))
      .filter((x): x is { v: number; slot: string } => x.v !== undefined);
    const worst = swings.reduce((a, b) => (b.v < a.v ? b : a));
    expect(out.extremes.FRGN_SPOT_SWING).toEqual({ value: worst.v, slot: worst.slot });
    expect(worst.v).toBeLessThan(-300_000);
    // 코스피 되밀림은 큰 쪽, 나스닥은 작은 쪽이 나쁜 값
    const kospiMax = Math.max(...out.signals.map((s) => s.metrics.KOSPI_REVERSAL ?? -Infinity));
    expect(out.extremes.KOSPI_REVERSAL?.value).toBe(kospiMax);
    const nqMin = Math.min(...out.signals.map((s) => s.metrics.NQ_DROP ?? Infinity));
    expect(out.extremes.NQ_DROP?.value).toBe(nqMin);
    // 전환 신호는 metric이 없으므로 극단값에 없다
    expect(out.extremes.FRGN_SPOT_FLIP).toBeUndefined();
  });
});
