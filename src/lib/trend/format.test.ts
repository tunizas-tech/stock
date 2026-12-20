import { describe, expect, it } from "vitest";
import { cellLabel, cellTone } from "./format";

describe("trend format", () => {
  it("labels by direction with signed one-decimal pct", () => {
    expect(cellLabel({ dir: "up", pct: 3.2 })).toBe("↑ +3.2%");
    expect(cellLabel({ dir: "down", pct: -2.1 })).toBe("↓ -2.1%");
    expect(cellLabel({ dir: "transition", pct: 0 })).toBe("→ 0.0%");
    expect(cellLabel({ dir: "transition", pct: -0.4 })).toBe("→ -0.4%");
    expect(cellLabel(null)).toBe("—");
  });

  it("tone by direction", () => {
    expect(cellTone({ dir: "up", pct: 1 })).toBe("up");
    expect(cellTone({ dir: "down", pct: -1 })).toBe("down");
    expect(cellTone({ dir: "transition", pct: 0 })).toBe("flat");
    expect(cellTone(null)).toBe("none");
  });
});

describe("trend legend", () => {
  it("explains that pct is distance from the average and names the arrows", async () => {
    const { TREND_LEGEND } = await import("./format");
    expect(TREND_LEGEND).toContain("평균");
    expect(TREND_LEGEND).toContain("거리");
    for (const s of ["↑ 상승", "↓ 하락", "→ 전환 중"]) expect(TREND_LEGEND).toContain(s);
  });
});
