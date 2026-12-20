import { describe, expect, it } from "vitest";
import { computeTrend, trendCell } from "./trend";

/** 2025-01-01부터 하루씩 날짜를 붙인 캔들(주말 무시 — 계산은 날짜 간격과 무관하다). */
function candles(closes: number[]): { date: string; close: number }[] {
  const start = Date.parse("2025-01-01T00:00:00Z");
  return closes.map((close, i) => ({ date: new Date(start + i * 86_400_000).toISOString().slice(0, 10), close }));
}
const range = (from: number, to: number) => {
  const out: number[] = [];
  const step = from <= to ? 1 : -1;
  for (let v = from; step > 0 ? v <= to : v >= to; v += step) out.push(v);
  return out;
};

describe("trendCell", () => {
  it("rising series is up in all periods", () => {
    const c = range(1, 300);
    for (const n of [20, 60, 200]) {
      const cell = trendCell(c, n);
      expect(cell?.dir).toBe("up");
      expect(cell!.pct).toBeGreaterThan(0);
    }
  });

  it("falling series is down", () => {
    const c = range(300, 1);
    for (const n of [20, 60, 200]) expect(trendCell(c, n)?.dir).toBe("down");
  });

  it("price below rising average is transition", () => {
    // 오래 오르다 마지막 날만 밀림: 20일선(240.7)은 5일 전(236.5)보다 아직 높은데 종가 235는 선 아래
    const c = [...range(1, 250), 235];
    expect(trendCell(c, 20)?.dir).toBe("transition");
  });

  it("ties are transition", () => {
    const c = new Array(230).fill(100);
    for (const n of [20, 60, 200]) expect(trendCell(c, n)).toEqual({ dir: "transition", pct: 0 });
  });

  it("pct is rounded to one decimal", () => {
    // 19개 100 + 마지막 103.3: SMA = 100.165, (103.3-100.165)/100.165 = 3.1298…% → 3.1
    const c = [...new Array(24).fill(100), 103.3];
    expect(trendCell(c, 20)?.pct).toBe(3.1);
  });

  it("short history gives null cell", () => {
    const c = range(1, 100);
    expect(trendCell(c, 20)).not.toBeNull();
    expect(trendCell(c, 60)).not.toBeNull();
    expect(trendCell(c, 200)).toBeNull();
    expect(trendCell(range(1, 24), 20)).toBeNull(); // 20 + 5 미만
    expect(trendCell(range(1, 25), 20)).not.toBeNull();
  });
});

describe("computeTrend", () => {
  it("staleness uses 5 calendar days", () => {
    const c = [...candles(range(1, 30)).slice(0, -1), { date: "2026-12-18", close: 31 }];
    expect(computeTrend(c, "2026-12-21").stale).toBe(false); // 3일
    expect(computeTrend(c, "2026-12-23").stale).toBe(false); // 5일
    expect(computeTrend(c, "2026-12-24").stale).toBe(true); // 6일
    expect(computeTrend(c, "2026-12-24").lastDate).toBe("2026-12-18");
  });

  it("unsorted candles are sorted by date", () => {
    const sorted = candles(range(1, 260));
    const shuffled = [...sorted].reverse();
    expect(computeTrend(shuffled, "2025-09-20")).toEqual(computeTrend(sorted, "2025-09-20"));
  });

  it("empty candles", () => {
    expect(computeTrend([], "2026-12-20")).toEqual({
      lastDate: null,
      stale: true,
      cells: { 20: null, 60: null, 200: null },
    });
  });

  it("cells cover the three periods", () => {
    const r = computeTrend(candles(range(1, 300)), "2025-10-28");
    expect(Object.keys(r.cells).sort()).toEqual(["20", "200", "60"]);
    expect(r.cells[200]?.dir).toBe("up");
  });
});
