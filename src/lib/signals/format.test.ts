import { describe, expect, it } from "vitest";
import { formatAlert, formatSummary } from "./format";
import { DEFAULT_THRESHOLDS } from "./thresholds";
import type { AlertEvent, DayResult, Incident } from "./engine";
import type { Reading, RoundRecord, RoundSignals } from "./types";

const D = "2026-12-07";
const slot = (hm: string) => new Date(`${D}T${hm}:00+09:00`).toISOString();
const rd = (value: number, extra: Partial<Reading> = {}): Reading => ({ value, ok: true, ...extra });

function setup(freshNq: "ok" | "stale" = "ok") {
  const rounds: RoundRecord[] = [
    { slot: slot("09:55"), kind: "compute", status: "ok", data: { frgnSpot: rd(701_200), kospi: rd(5682) } },
    {
      slot: slot("10:55"), kind: "compute", status: "ok",
      data: {
        frgnSpot: rd(388_000), kospi: rd(5551),
        nq: rd(19_000 * 0.988, { prevClose: 19_000, sourceAt: slot("10:45") }),
        krw: rd(1_388, { prevClose: 1_380, sourceAt: slot("10:50") }),
      },
    },
  ];
  const rs: RoundSignals = {
    slot: slot("10:55"),
    fresh: { frgnSpot: "ok", frgnFut: "ok", kospi: "ok", nq: freshNq, vix: "ok", krw: "ok" },
    cond: {} as RoundSignals["cond"], warmingUp: [],
    metrics: { FRGN_SPOT_SWING: -313_200, KOSPI_REVERSAL: 2.3055, NQ_DROP: -1.2, KRW_JUMP: 8 }, flipMax: 701_200,
  };
  const inc: Incident = {
    key: `${D}#${slot("10:30")}`, openedAt: slot("10:30"), closesAt: slot("11:00"), grade: "red",
    members: [
      { signal: "FRGN_SPOT_SWING", group: "domestic_flow", at: slot("10:50") },
      { signal: "FRGN_SPOT_SWING", group: "domestic_flow", at: slot("10:55") },
      { signal: "KOSPI_REVERSAL", group: "domestic_price", at: slot("10:55") },
      { signal: "NQ_DROP", group: "abroad", at: slot("10:55") },
    ],
  };
  const ev: AlertEvent = { incidentKey: inc.key, grade: "red", slot: slot("10:55"), background: ["KRW_JUMP"] };
  const day = { signals: [rs], states: [], unavailableSlots: [], incidents: [inc], alerts: [ev], extremes: {} } as DayResult;
  return { rounds, inc, ev, day };
}

describe("formatAlert", () => {
  it("red alert matches spec example lines", () => {
    const { rounds, inc, ev, day } = setup();
    const lines = formatAlert(ev, inc, day, rounds, 3).split("\n");
    expect(lines).toEqual([
      "🔴 10:55 장중 변화 3종 (사건 #3)",
      "· 외국인 현물(잠정) +7,012억 → +3,880억, 60분 -3,132억",
      "· 코스피 09:05 이후 최고 5,682 → 5,551 (-2.3%)",
      "· 나스닥 선물 -1.2% (10:45 기준)",
      "배경: 원/달러 +8원",
      "화면을 확인해 보세요. 매매 판단 근거가 아닌 관측 알림입니다.",
    ]);
  });

  it("missing abroad data is stated", () => {
    const { rounds, inc, ev, day } = setup("stale");
    expect(formatAlert(ev, inc, day, rounds, 3)).toContain("해외 데이터 없음(나스닥)");
  });

  it("missing abroad data names each source", () => {
    const { rounds, inc, ev, day } = setup();
    day.signals[0].fresh = { ...day.signals[0].fresh, vix: "stale", krw: "failed" };
    const text = formatAlert(ev, inc, day, rounds, 3);
    expect(text).toContain("해외 데이터 없음(원/달러, VIX)");
    expect(formatAlert(ev, inc, day, rounds, 3, { ...DEFAULT_THRESHOLDS, vixEnabled: false })).toContain(
      "해외 데이터 없음(원/달러)",
    );
  });
});

describe("formatAlert robustness", () => {
  it("failed source at alert slot prints no fake number", () => {
    const { rounds, inc, ev, day } = setup();
    const cur = rounds[1].data;
    cur.frgnSpot = { value: 0, ok: false };
    cur.kospi = { value: Number.NaN, ok: true };
    cur.nq = { value: 0, ok: false, prevClose: 19_000 };
    day.signals[0].metrics = {};
    const out = formatAlert(ev, inc, day, rounds, 3);
    expect(out).not.toMatch(/NaN|Infinity|-100%|\+0억/);
    expect(out).toContain("나스닥 선물 ?");
  });

  it("no ok history prints no infinity", () => {
    const { rounds, inc, ev, day } = setup();
    for (const r of rounds) {
      r.data.frgnSpot = { value: 5, ok: false };
      r.data.kospi = { value: 5, ok: false };
    }
    inc.members.push({ signal: "FRGN_SPOT_FLIP", group: "domestic_flow", at: slot("10:55") });
    const out = formatAlert(ev, inc, day, rounds, 3);
    expect(out).not.toMatch(/Infinity|∞/);
    expect(out).toContain("외국인 현물(잠정) 최고 ? → ?");
  });
});

describe("formatSummary", () => {
  const base = () => {
    const { day } = setup();
    day.extremes = { FRGN_SPOT_SWING: { value: -184_000, slot: slot("13:20") } };
    return {
      date: D, mode: "shadow" as const, offDays: 0, day,
      alerts: [{ text: "🔴 10:55 장중 변화 3종 (사건 #3)\n…", status: "shadow", latencyMs: 4000 }],
      expectedSlots: 76, okSlots: 76, calendarYearMissing: false,
    };
  };

  it("summary in shadow lists would-have-sent and extremes", () => {
    const s = formatSummary(base());
    expect(s).toContain("보냈을 알림");
    expect(s).toContain("외국인 현물 60분 최대 감소 -1,840억 @13:20");
    expect(s).toContain("수집 76/76회");
  });

  it("live summary says 오늘 알림 not 보냈을 알림", () => {
    const s = formatSummary({ ...base(), mode: "live" });
    expect(s).toContain("오늘 알림 1건");
    expect(s).not.toContain("보냈을 알림");
  });

  it("summary warns off days and missing calendar year", () => {
    const s = formatSummary({ ...base(), mode: "off", offDays: 3, calendarYearMissing: true });
    expect(s).toContain("꺼짐 3일째");
    expect(s).toContain("휴장 달력에 올해가 없습니다");
  });
});
