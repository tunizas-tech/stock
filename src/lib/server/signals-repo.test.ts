import { describe, expect, it, vi } from "vitest";
import type { Queryable } from "./db";
import {
  ackAlerts, claimExplain, claimRound, expirePending, expirePendingBefore, failStaleRunning, finishRound,
  hasExplainable, healthFacts, lastRoundDate, insertAlert, listAlertsForDate, listPending, listRounds, upsertIncident,
} from "./signals-repo";

/** 호출 순서대로 미리 준비한 결과를 돌려주는 가짜 Queryable(journal-repo.test와 같은 패턴). */
function fakeQ(results: { rows: Record<string, unknown>[]; rowCount: number | null }[]) {
  const calls: { text: string; params?: unknown[] }[] = [];
  let i = 0;
  const q: Queryable = {
    query: vi.fn(async (text: string, params?: unknown[]) => {
      calls.push({ text, params });
      return results[i++] ?? { rows: [], rowCount: 0 };
    }),
  };
  return { q, calls };
}

const SLOT = "2026-12-07T00:05:00.000Z";

describe("signals-repo", () => {
  it("claimRound second call returns false", async () => {
    const { q, calls } = fakeQ([{ rows: [], rowCount: 1 }, { rows: [], rowCount: 0 }]);
    expect(await claimRound(q, SLOT, "2026-12-07", "compute")).toBe(true);
    expect(await claimRound(q, SLOT, "2026-12-07", "compute")).toBe(false);
    expect(calls[0].text).toMatch(/on conflict \(slot_kst\) do nothing/i);
    expect(calls[0].params).toEqual([SLOT, "2026-12-07", "compute"]);
  });

  it("insertAlert is idempotent per incident and grade", async () => {
    const { q, calls } = fakeQ([{ rows: [], rowCount: 1 }, { rows: [], rowCount: 0 }]);
    const a = { incidentKey: "2026-12-07#x", grade: "orange" as const, text: "t", status: "pending" as const, slot: SLOT };
    expect(await insertAlert(q, a)).toBe(true);
    expect(await insertAlert(q, a)).toBe(false);
    expect(calls[0].text).toMatch(/on conflict \(incident_key, grade\) do nothing/i);
    expect(calls[0].params).toEqual(["2026-12-07#x:orange", "2026-12-07#x", "orange", SLOT, "t", "pending"]);
  });

  it("ackAlerts sets sent and latency", async () => {
    const { q, calls } = fakeQ([{ rows: [], rowCount: 1 }, { rows: [], rowCount: 0 }]);
    const now = new Date("2026-12-07T00:07:00.000Z");
    const n = await ackAlerts(q, [{ id: "a", messageId: 11 }, { id: "b", messageId: 12 }], now);
    expect(n).toBe(1);
    expect(calls).toHaveLength(2);
    expect(calls[0].text).toMatch(/status = 'sent'/);
    expect(calls[0].text).toMatch(/sent_at = \$3/);
    expect(calls[0].text).toMatch(/latency_ms/);
    expect(calls[0].text).toMatch(/slot_kst/);
    expect(calls[0].params).toEqual(["a", 11, now.toISOString()]);
  });

  it("claimExplain updates and returns one row atomically", async () => {
    const row = {
      key: "k", grade: "red", opened_at: new Date(SLOT),
      members: [{ signal: "NQ_DROP", group: "abroad", at: SLOT }],
    };
    const { q, calls } = fakeQ([{ rows: [row], rowCount: 1 }]);
    const r = await claimExplain(q, new Date("2026-12-07T00:10:00.000Z"));
    expect(calls).toHaveLength(1);
    expect(calls[0].text).toMatch(/^\s*update signal_incidents/i);
    expect(calls[0].text).toMatch(/for update skip locked/i);
    expect(calls[0].text).toMatch(/returning/i);
    expect(calls[0].text).toMatch(/explained_at is null/i);
    expect(r).toEqual({ incidentKey: "k", grade: "red", openedAt: SLOT, members: row.members });
    const none = await claimExplain(fakeQ([]).q, new Date());
    expect(none).toBeNull();
  });

  it("listRounds excludes running and maps jsonb", async () => {
    const { q, calls } = fakeQ([{
      rows: [{ slot_kst: new Date(SLOT), kind: "compute", status: "ok", data: { kospi: { value: 1, ok: true } } }],
      rowCount: 1,
    }]);
    const rs = await listRounds(q, "2026-12-07");
    expect(calls[0].text).toMatch(/status <> 'running'/);
    expect(calls[0].text).toMatch(/order by slot_kst asc/i);
    expect(rs).toEqual([{ slot: SLOT, kind: "compute", status: "ok", data: { kospi: { value: 1, ok: true } } }]);
  });

  it("failStaleRunning uses 90 seconds", async () => {
    const { q, calls } = fakeQ([{ rows: [], rowCount: 2 }]);
    const now = new Date("2026-12-07T00:10:00.000Z");
    expect(await failStaleRunning(q, now)).toBe(2);
    expect(calls[0].text).toMatch(/interval '90 seconds'/);
    expect(calls[0].text).toMatch(/status = 'running'/);
    expect(calls[0].params).toEqual([now.toISOString()]);
  });

  it("upsertIncident never clears explained_at", async () => {
    const { q, calls } = fakeQ([{ rows: [], rowCount: 1 }]);
    await upsertIncident(q, { key: "k", openedAt: SLOT, closesAt: SLOT, members: [], grade: null }, "2026-12-07");
    expect(calls[0].text).toMatch(/on conflict \(key\) do update/i);
    expect(calls[0].text).not.toMatch(/explained_at/);
  });

  it("finishRound, listPending, expirePending, healthFacts, listAlertsForDate map rows", async () => {
    const { q, calls } = fakeQ([
      { rows: [], rowCount: 1 },
      { rows: [{ id: "a", text: "t", created_at: new Date(SLOT) }], rowCount: 1 },
      { rows: [], rowCount: 3 },
      { rows: [{ last_ok: new Date(SLOT), oldest_pending: null }], rowCount: 1 },
      { rows: [{ text: "t", status: "sent", latency_ms: 4200 }, { text: "u", status: "shadow", latency_ms: null }], rowCount: 2 },
    ]);
    await finishRound(q, SLOT, "ok", {});
    expect(calls[0].text).toMatch(/status = \$2/);
    expect(await listPending(q)).toEqual([{ id: "a", text: "t", createdAt: SLOT }]);
    expect(await expirePending(q, "2026-12-07")).toBe(3);
    expect(await healthFacts(q, "2026-12-07")).toEqual({ lastOkSlot: SLOT, oldestPendingAt: null });
    expect(await listAlertsForDate(q, "2026-12-07")).toEqual([
      { text: "t", status: "sent", latencyMs: 4200 },
      { text: "u", status: "shadow", latencyMs: null },
    ]);
  });

  it("expirePendingBefore only touches earlier trading dates", async () => {
    const { q, calls } = fakeQ([{ rows: [], rowCount: 2 }]);
    expect(await expirePendingBefore(q, "2026-12-07")).toBe(2);
    expect(calls[0].text).toMatch(/trading_date_kst < \$1/);
    expect(calls[0].params).toEqual(["2026-12-07"]);
  });

  it("hasExplainable is a read-only check", async () => {
    const { q, calls } = fakeQ([{ rows: [{ "?column?": 1 }], rowCount: 1 }, { rows: [], rowCount: 0 }]);
    const now = new Date("2026-12-07T01:30:00.000Z");
    expect(await hasExplainable(q, now, "2026-12-07")).toBe(true);
    expect(await hasExplainable(q, now, "2026-12-07")).toBe(false);
    expect(calls[0].text).not.toMatch(/update/i);
    expect(calls[0].text).toMatch(/explained_at is null/);
  });

  it("lastRoundDate returns the newest round date or null", async () => {
    const { q, calls } = fakeQ([{ rows: [{ d: "2026-12-02" }], rowCount: 1 }, { rows: [{ d: null }], rowCount: 1 }]);
    expect(await lastRoundDate(q)).toBe("2026-12-02");
    expect(await lastRoundDate(q)).toBeNull();
    expect(calls[0].text).not.toMatch(/update|insert/i);
  });
});
