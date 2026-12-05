import { describe, expect, it } from "vitest";
import { calendarHasYear, expectedComputeSlots, phaseOf, sessionFor, slotOf } from "./session";

// KST 시각 → 슬롯 ISO(UTC). 테스트 가독성용.
const kst = (date: string, hm: string) => new Date(`${date}T${hm}:00+09:00`).toISOString();
const hmKst = (iso: string) => new Date(Date.parse(iso) + 9 * 3600_000).toISOString().slice(11, 16);

describe("session", () => {
  it("normal weekday window", () => {
    const day = sessionFor("2026-12-04");
    const slots = expectedComputeSlots(day);
    expect(day.open).toBe(true);
    expect(hmKst(slots[0])).toBe("09:05");
    expect(hmKst(slots[slots.length - 1])).toBe("15:20");
    expect(slots).toHaveLength(76);
  });

  it("close record phase", () => {
    const day = sessionFor("2026-12-04");
    expect(phaseOf(kst("2026-12-04", "15:35"), day)).toBe("close_record");
    expect(phaseOf(kst("2026-12-04", "15:25"), day)).toBe("after");
    expect(phaseOf(kst("2026-12-04", "15:20"), day)).toBe("compute");
    expect(phaseOf(kst("2026-12-04", "09:00"), day)).toBe("before");
    expect(phaseOf(kst("2026-12-04", "09:05"), day)).toBe("compute");
  });

  it("weekend and holiday are closed", () => {
    expect(sessionFor("2026-12-05").open).toBe(false);
    expect(sessionFor("2026-12-25").open).toBe(false);
    expect(phaseOf(kst("2026-12-25", "10:00"), sessionFor("2026-12-25"))).toBe("after");
    expect(expectedComputeSlots(sessionFor("2026-12-25"))).toEqual([]);
  });

  it("delayed open window", () => {
    const day = sessionFor("2026-11-19");
    const slots = expectedComputeSlots(day);
    expect(hmKst(slots[0])).toBe("10:05");
    expect(hmKst(slots[slots.length - 1])).toBe("16:20");
    expect(phaseOf(kst("2026-11-19", "09:30"), day)).toBe("before");
    expect(phaseOf(kst("2026-11-19", "16:35"), day)).toBe("close_record");
  });

  it("missing year warns", () => {
    expect(calendarHasYear(2099)).toBe(false);
    expect(calendarHasYear(2027)).toBe(true);
  });

  it("slotOf floors to 5 minutes in KST", () => {
    expect(slotOf(new Date("2026-12-04T01:57:30Z"))).toBe("2026-12-04T01:55:00.000Z");
  });
});
