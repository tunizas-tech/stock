import { describe, expect, it } from "vitest";
import { DEFAULT_THRESHOLDS } from "./thresholds";
import { FIXTURE_DATE, ROUNDS_2026_12_04 } from "./fixtures/2026-12-04";
import { parseThresholds, replayDays } from "./replay";

describe("replay", () => {
  it("replay applies overridden thresholds", () => {
    const days = [{ date: FIXTURE_DATE, rounds: ROUNDS_2026_12_04 }];

    const base = replayDays(days, DEFAULT_THRESHOLDS);
    expect(base[0].alerts.some((a) => a.startsWith("🔴"))).toBe(true);

    const loose = replayDays(days, { ...DEFAULT_THRESHOLDS, spotSwing: -500_000 });
    // 🔴이 사라졌는지만 보면 알림이 아예 없어도 통과하므로, 🟠은 남고 알림 수는 줄지 않았는지도 본다.
    expect(loose[0].alerts.some((a) => a.startsWith("🔴"))).toBe(false);
    expect(loose[0].alerts.some((a) => a.startsWith("🟠"))).toBe(true);
    expect(base[0].alerts.length).toBeGreaterThanOrEqual(loose[0].alerts.length);
  });

  it("returns one entry per day in order", () => {
    const days = [
      { date: "2026-12-03", rounds: [] },
      { date: FIXTURE_DATE, rounds: ROUNDS_2026_12_04 },
    ];
    const out = replayDays(days, DEFAULT_THRESHOLDS);
    expect(out.map((d) => d.date)).toEqual(["2026-12-03", FIXTURE_DATE]);
    expect(out[0].alerts).toEqual([]);
    expect(out[1].alerts.length).toBeGreaterThan(0);
    expect(out[1].extremes.FRGN_SPOT_SWING).toBeDefined();
  });

  it("rejects wrong value types and unknown keys", () => {
    expect(parseThresholds({ spotSwing: -500_000 })).toEqual({ ...DEFAULT_THRESHOLDS, spotSwing: -500_000 });
    expect(parseThresholds({})).toEqual(DEFAULT_THRESHOLDS);

    expect(() => parseThresholds(null)).toThrow("JSON 객체");
    expect(() => parseThresholds([1])).toThrow("JSON 객체");
    expect(() => parseThresholds("x")).toThrow("JSON 객체");
    expect(() => parseThresholds({ spotSwing: null })).toThrow('"spotSwing"');
    expect(() => parseThresholds({ spotSwing: "-500000" })).toThrow('"spotSwing"');
    expect(() => parseThresholds({ vixEnabled: "false" })).toThrow('"vixEnabled"');
    expect(() => parseThresholds({ vixEnabled: 0 })).toThrow('"vixEnabled"');
    expect(() => parseThresholds({ flipMax: 1e999 })).toThrow('"flipMax"');
    expect(() => parseThresholds({ spotSwing: NaN })).toThrow('"spotSwing"');
    expect(() => parseThresholds({ spotSwingg: -1 })).toThrow("spotSwingg");
    expect(() => parseThresholds({ toString: 1 })).toThrow("toString");
    expect(() => parseThresholds({ constructor: 1 })).toThrow("constructor");
  });
});
