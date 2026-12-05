import { describe, expect, it } from "vitest";
import { DEFAULT_THRESHOLDS } from "./thresholds";
import { FIXTURE_DATE, ROUNDS_2026_12_04 } from "./fixtures/2026-12-04";
import { replayDays } from "./replay";

describe("replay", () => {
  it("replay applies overridden thresholds", () => {
    const days = [{ date: FIXTURE_DATE, rounds: ROUNDS_2026_12_04 }];

    const base = replayDays(days, DEFAULT_THRESHOLDS);
    expect(base[0].alerts.some((a) => a.startsWith("🔴"))).toBe(true);

    const loose = replayDays(days, { ...DEFAULT_THRESHOLDS, spotSwing: -500_000 });
    expect(loose[0].alerts.some((a) => a.startsWith("🔴"))).toBe(false);
  });
});
