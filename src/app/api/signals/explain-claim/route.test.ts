// explain-claim: 사건 번호(incidentNo)가 알림 문구의 "사건 #n"과 같은 규칙으로 붙는지.
import { beforeEach, describe, expect, it, vi } from "vitest";

const repo = vi.hoisted(() => ({ claimExplain: vi.fn(), listRounds: vi.fn() }));
const engine = vi.hoisted(() => ({ evaluateDay: vi.fn() }));
vi.mock("@/lib/server/signals-repo", () => repo);
vi.mock("@/lib/server/db", () => ({ getPool: () => ({ query: vi.fn() }) }));
vi.mock("@/lib/signals/engine", async (orig) => ({ ...(await orig<object>()), evaluateDay: engine.evaluateDay }));

import { POST } from "./route";

const inc = (key: string, openedAt: string, grade: string | null) => ({ key, openedAt, grade, members: [], closesAt: openedAt });

beforeEach(() => {
  vi.clearAllMocks();
  process.env.SIGNALS_EXPLAIN_TOKEN = "e";
  delete process.env.SIGNALS_MODE;
  repo.listRounds.mockResolvedValue([]);
});

describe("POST /api/signals/explain-claim", () => {
  it("adds incidentNo counted over graded incidents in time order", async () => {
    repo.claimExplain.mockResolvedValue({ incidentKey: "c", grade: "red", openedAt: "2026-12-07T02:00:00.000Z", members: [] });
    // 등급 없는 사건은 번호에서 빠지고, 시간순으로 센다 → c는 3번째
    engine.evaluateDay.mockReturnValue({ incidents: [
      inc("c", "2026-12-07T02:00:00.000Z", "red"), inc("x", "2026-12-07T00:30:00.000Z", null),
      inc("a", "2026-12-07T00:10:00.000Z", "orange"), inc("b", "2026-12-07T01:00:00.000Z", "orange"),
    ], alerts: [] });
    const res = await POST();
    expect(res.status).toBe(200);
    expect((await res.json()).incidentNo).toBe(3);
  });

  it("incidentNo lookup failure after claim still returns the claim", async () => {
    // 이미 explained_at이 찍힌 뒤라 500을 내면 설명이 영영 사라진다 → 번호만 비운다.
    repo.claimExplain.mockResolvedValue({ incidentKey: "c", grade: "red", openedAt: "2026-12-07T02:00:00.000Z", members: [] });
    repo.listRounds.mockRejectedValue(new Error("db down"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await POST();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.incidentKey).toBe("c");
    expect(body.incidentNo).toBeNull();
    err.mockRestore();
  });

  it("204 when nothing to claim", async () => {
    repo.claimExplain.mockResolvedValue(null);
    expect((await POST()).status).toBe(204);
  });
});
