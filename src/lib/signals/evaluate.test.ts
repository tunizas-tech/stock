import { describe, expect, it } from "vitest";
import { evaluateRounds } from "./evaluate";
import { DEFAULT_THRESHOLDS } from "./thresholds";
import type { Reading, RoundRecord, SourceKey } from "./types";

const DAY = "2026-12-07";
const slotUtc = (hm: string) => new Date(`${DAY}T${hm}:00+09:00`).toISOString();
const rd = (value: number, extra: Partial<Reading> = {}): Reading => ({ value, ok: true, ...extra });
function round(
  hm: string,
  data: Partial<Record<SourceKey, Reading>>,
  status: RoundRecord["status"] = "ok",
): RoundRecord {
  return { slot: slotUtc(hm), kind: "compute", status, data };
}
const last = <T,>(a: T[]) => a[a.length - 1];
const th = DEFAULT_THRESHOLDS;

describe("evaluateRounds", () => {
  it("spot swing uses 55-65 minute baseline", () => {
    const out = evaluateRounds(
      [round("09:05", { frgnSpot: rd(0) }), round("10:00", { frgnSpot: rd(500_000) }), round("11:00", { frgnSpot: rd(190_000) })],
      th,
    );
    expect(last(out).cond.FRGN_SPOT_SWING).toBe(true);
    expect(last(out).metrics.FRGN_SPOT_SWING).toBe(-310_000);
  });

  it("no baseline in window gives null not false", () => {
    // 10:00은 실패, 나머지 회차는 55~65분 창 밖(10:10=50분, 09:50=70분)
    const out = evaluateRounds(
      [
        round("09:05", { frgnSpot: rd(1) }),
        round("09:50", { frgnSpot: rd(500_000) }),
        round("10:00", { frgnSpot: { value: 0, ok: false } }, "failed"),
        round("10:10", { frgnSpot: rd(300_000) }),
        round("11:00", { frgnSpot: rd(100_000) }),
      ],
      th,
    );
    expect(last(out).cond.FRGN_SPOT_SWING).toBeNull();
    expect(last(out).warmingUp).toEqual([]);
  });

  it("warming up in first hour", () => {
    const out = evaluateRounds([round("09:05", { frgnSpot: rd(0) }), round("09:30", { frgnSpot: rd(10) })], th);
    expect(last(out).cond.FRGN_SPOT_SWING).toBeNull();
    expect(last(out).warmingUp).toContain("FRGN_SPOT_SWING");
  });

  it("flip needs intraday max over 100k", () => {
    // 첫 회차 값은 바뀌기 전까지 최댓값에 넣지 않으므로 조용한 첫 회차를 둔다.
    const open = round("09:00", { frgnSpot: rd(1_000) });
    const a = evaluateRounds([open, round("09:05", { frgnSpot: rd(120_000) }), round("09:10", { frgnSpot: rd(-5_000) })], th);
    expect(last(a).cond.FRGN_SPOT_FLIP).toBe(true);
    const b = evaluateRounds([open, round("09:05", { frgnSpot: rd(90_000) }), round("09:10", { frgnSpot: rd(-5_000) })], th);
    expect(last(b).cond.FRGN_SPOT_FLIP).toBe(false);
  });

  it("yesterday frozen value at first round does not cause morning flip", () => {
    // 09:05 첫 회차가 어제 마감 누적(+500,000)을 그대로 보여 준 뒤 오늘 값으로 바뀐다.
    const out = evaluateRounds(
      [
        round("09:05", { frgnSpot: rd(500_000) }),
        round("09:10", { frgnSpot: rd(-3_000) }),
        round("09:15", { frgnSpot: rd(-5_000) }),
      ],
      th,
    );
    expect(out.map((o) => o.cond.FRGN_SPOT_FLIP)).toEqual([false, false, false]);
  });

  it("stale kis value is null", () => {
    const out = evaluateRounds(
      ["10:00", "10:05", "10:10", "10:15", "10:20"].map((hm) => round(hm, { frgnSpot: rd(5_000) })),
      th,
    );
    expect(out[3].fresh.frgnSpot).toBe("ok");
    expect(last(out).fresh.frgnSpot).toBe("stale");
    expect(last(out).cond.FRGN_SPOT_FLIP).toBeNull();
    expect(last(out).cond.FRGN_SPOT_SWING).toBeNull();
  });

  it("yahoo stale by bar age", () => {
    const barAt = (min: number) => new Date(Date.parse(slotUtc("10:00")) - min * 60_000).toISOString();
    const stale = evaluateRounds([round("10:00", { nq: rd(98, { prevClose: 100, sourceAt: barAt(26) }) })], th);
    expect(stale[0].fresh.nq).toBe("stale");
    expect(stale[0].cond.NQ_DROP).toBeNull();
    const ok = evaluateRounds([round("10:00", { nq: rd(98, { prevClose: 100, sourceAt: barAt(24) }) })], th);
    expect(ok[0].cond.NQ_DROP).toBe(true);
  });

  it("kospi reversal from our recorded high", () => {
    const out = evaluateRounds([round("09:05", { kospi: rd(5682) }), round("09:10", { kospi: rd(5551) })], th);
    expect(last(out).metrics.KOSPI_REVERSAL).toBeCloseTo(2.31, 2);
    expect(last(out).cond.KOSPI_REVERSAL).toBe(true);
  });

  it("vix disabled is always null", () => {
    const r = round("10:00", { vix: rd(30, { prevClose: 20, sourceAt: slotUtc("10:00") }) });
    expect(evaluateRounds([r], th)[0].cond.VIX_JUMP).toBe(true);
    expect(evaluateRounds([r], { ...th, vixEnabled: false })[0].cond.VIX_JUMP).toBeNull();
  });

  it("skips close rounds and krw uses won", () => {
    const close: RoundRecord = { ...round("15:35", {}), kind: "close" };
    const out = evaluateRounds([round("10:00", { krw: rd(1_410, { prevClose: 1_400, sourceAt: slotUtc("10:00") }) }), close], th);
    expect(out).toHaveLength(1);
    expect(out[0].cond.KRW_JUMP).toBe(true);
    expect(out[0].metrics.KRW_JUMP).toBe(10);
  });

  it("yahoo reading without sourceAt is stale", () => {
    const out = evaluateRounds(
      [round("10:00", { nq: rd(98, { prevClose: 100 }), vix: rd(30, { prevClose: 20 }), krw: rd(1_420, { prevClose: 1_400 }) })],
      th,
    );
    for (const k of ["nq", "vix", "krw"] as const) expect(out[0].fresh[k]).toBe("stale");
    expect(out[0].cond.NQ_DROP).toBeNull();
    expect(out[0].cond.VIX_JUMP).toBeNull();
    expect(out[0].cond.KRW_JUMP).toBeNull();
  });

  it("stale round inside window is not used as baseline", () => {
    // 10:20 값은 10:00부터 그대로라 stale. 11:20 기준 55~65분 창에는 이 회차뿐.
    const out = evaluateRounds(
      [round("10:00", { frgnSpot: rd(100_000) }), round("10:20", { frgnSpot: rd(100_000) }), round("11:20", { frgnSpot: rd(-300_000) })],
      th,
    );
    expect(out[1].fresh.frgnSpot).toBe("stale");
    expect(out[2].cond.FRGN_SPOT_SWING).toBeNull();
  });

  it("fresh round in window wins over nearer stale one", () => {
    const out = evaluateRounds(
      [
        round("10:00", { frgnSpot: rd(100_000) }),
        round("10:20", { frgnSpot: rd(100_000) }), // -60분, stale
        round("10:23", { frgnSpot: rd(200_000) }), // -57분, fresh
        round("11:20", { frgnSpot: rd(50_000) }),
      ],
      th,
    );
    expect(out[1].fresh.frgnSpot).toBe("stale");
    expect(out[2].fresh.frgnSpot).toBe("ok");
    expect(out[3].metrics.FRGN_SPOT_SWING).toBe(-150_000);
  });
});
