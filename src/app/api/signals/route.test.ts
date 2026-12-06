// check 경로의 순서·안전장치 시험. repo·collect·db는 가짜로 바꿔 네트워크·DB에 닿지 않는다.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const repo = vi.hoisted(() => ({
  claimRound: vi.fn(), failStaleRunning: vi.fn(), finishRound: vi.fn(), listRounds: vi.fn(),
  upsertIncident: vi.fn(), insertAlert: vi.fn(), listPending: vi.fn(), expirePending: vi.fn(),
  expirePendingBefore: vi.fn(), hasExplainable: vi.fn(), lastRoundDate: vi.fn(), listAlertsForDate: vi.fn(),
  healthFacts: vi.fn(),
}));
const collect = vi.hoisted(() => ({ collectRound: vi.fn() }));
vi.mock("@/lib/server/signals-repo", () => repo);
vi.mock("@/lib/signals/collect", () => collect);
vi.mock("@/lib/server/db", () => ({ getPool: () => ({ query: vi.fn() }) }));

import { POST as check } from "./check/route";
import { GET as summary } from "./summary/route";
import { GET as health } from "./health/route";

const saved = { ...process.env };
const COMPUTE_NOW = new Date("2026-12-07T01:02:00.000Z"); // 월요일 10:02 KST — 계산 구간
const CLOSE_NOW = new Date("2026-12-07T06:36:00.000Z"); // 15:36 KST — 마감 기록 슬롯
const ok = { ok: true, value: 1 };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(COMPUTE_NOW);
  process.env.SIGNALS_TOKEN = "t";
  process.env.KIS_BASE_URL = "https://openapivts.example:29443";
  vi.clearAllMocks();
  repo.claimRound.mockResolvedValue(true);
  repo.listPending.mockResolvedValue([]);
  repo.listRounds.mockResolvedValue([]);
  repo.hasExplainable.mockResolvedValue(false);
  repo.listAlertsForDate.mockResolvedValue([]);
  collect.collectRound.mockResolvedValue({ frgnSpot: ok, frgnFut: ok, kospi: ok });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  process.env = { ...saved };
});

describe("POST /api/signals/check", () => {
  it("production without vts refuses before any fetch", async () => {
    vi.stubEnv("NODE_ENV", "production");
    delete process.env.KIS_BASE_URL;
    const res = await check();
    expect(res.status).toBe(503);
    expect(collect.collectRound).not.toHaveBeenCalled();
    expect(repo.claimRound).not.toHaveBeenCalled();
  });

  it("second check in slot is 409 with pending", async () => {
    repo.claimRound.mockResolvedValue(false);
    repo.listPending.mockResolvedValue([{ id: "a:orange", text: "t", createdAt: "x" }]);
    const res = await check();
    expect(res.status).toBe(409);
    expect((await res.json()).pending).toHaveLength(1);
    expect(collect.collectRound).not.toHaveBeenCalled();
  });

  it("off mode does nothing", async () => {
    process.env.SIGNALS_MODE = "off";
    const res = await check();
    expect(await res.json()).toEqual({ mode: "off", pending: [] });
    expect(repo.claimRound).not.toHaveBeenCalled();
    expect(collect.collectRound).not.toHaveBeenCalled();
  });

  it("shadow mode stores shadow alerts and returns no pending", async () => {
    delete process.env.SIGNALS_MODE; // 미설정 = shadow
    const mkRound = (min: number, spot: number) => ({
      slot: new Date(Date.parse("2026-12-07T00:05:00.000Z") + min * 60_000).toISOString(),
      kind: "compute" as const, status: "ok" as const,
      data: { frgnSpot: { ok: true, value: spot }, frgnFut: ok, kospi: ok },
    });
    // 현물이 +1,000억(100_000백만원) 넘게 올랐다가 음수로 — FRGN_SPOT_FLIP 전환 → 🟡
    repo.listRounds.mockResolvedValue([mkRound(0, 50_000), mkRound(5, 120_000), mkRound(10, 130_000), mkRound(15, 100_000), mkRound(20, -10_000), mkRound(25, -20_000), mkRound(30, -30_000), mkRound(35, -40_000)]);
    const res = await check();
    const body = await res.json();
    expect(body.mode).toBe("shadow");
    expect(body.pending).toEqual([]);
    expect(repo.insertAlert).toHaveBeenCalled(); // 알림이 실제로 만들어진 시나리오여야 시험이 의미 있다
    for (const c of repo.insertAlert.mock.calls) expect(c[1].status).toBe("shadow");
  });

  it("production refuses a real server URL that merely mentions openapivts", async () => {
    vi.stubEnv("NODE_ENV", "production");
    process.env.KIS_BASE_URL = "https://openapi.koreainvestment.com:9443/?openapivts";
    expect((await check()).status).toBe(503);
    expect(collect.collectRound).not.toHaveBeenCalled();
  });

  it("live mode stores pending alerts and returns them", async () => {
    process.env.SIGNALS_MODE = "live";
    const mkRound = (min: number, spot: number) => ({
      slot: new Date(Date.parse("2026-12-07T00:05:00.000Z") + min * 60_000).toISOString(),
      kind: "compute" as const, status: "ok" as const,
      data: { frgnSpot: { ok: true, value: spot }, frgnFut: ok, kospi: ok },
    });
    repo.listRounds.mockResolvedValue([mkRound(0, 50_000), mkRound(5, 120_000), mkRound(10, 130_000), mkRound(15, 100_000), mkRound(20, -10_000), mkRound(25, -20_000), mkRound(30, -30_000), mkRound(35, -40_000)]);
    repo.listPending.mockResolvedValue([{ id: "k:yellow", text: "t", createdAt: "x" }]);
    const body = await (await check()).json();
    expect(body.mode).toBe("live");
    expect(repo.insertAlert).toHaveBeenCalled();
    for (const c of repo.insertAlert.mock.calls) expect(c[1].status).toBe("pending");
    expect(body.pending).toEqual([{ id: "k:yellow", text: "t", createdAt: "x" }]);
  });

  it("close record expires pending", async () => {
    vi.setSystemTime(CLOSE_NOW);
    const res = await check();
    const body = await res.json();
    expect(body.phase).toBe("close_record");
    expect(repo.claimRound).toHaveBeenCalledWith(expect.anything(), "2026-12-07T06:35:00.000Z", "2026-12-07", "close");
    expect(repo.expirePending).toHaveBeenCalledWith(expect.anything(), "2026-12-07");
    expect(repo.insertAlert).not.toHaveBeenCalled();
  });

  it("foreign spot failure marks round unavailable", async () => {
    collect.collectRound.mockResolvedValue({ frgnSpot: { ok: false, value: 0 }, frgnFut: ok, kospi: ok });
    const res = await check();
    expect((await res.json()).round).toBe("unavailable");
    expect(repo.finishRound).toHaveBeenCalledWith(expect.anything(), "2026-12-07T01:00:00.000Z", "unavailable", expect.anything());
  });
});

describe("GET /api/signals/summary", () => {
  it("off mode counts open trading days since the last round", async () => {
    process.env.SIGNALS_MODE = "off";
    // 마지막 회차 12-02(수) → 12-03(목)·12-04(금)·12-07(월) = 개장일 3일(주말 제외)
    repo.lastRoundDate.mockResolvedValue("2026-12-02");
    const { text } = await (await summary()).json();
    expect(text).toContain("꺼짐 3일째");
  });

  it("off mode with no rounds at all counts today only", async () => {
    process.env.SIGNALS_MODE = "off";
    repo.lastRoundDate.mockResolvedValue(null);
    expect((await (await summary()).json()).text).toContain("꺼짐 1일째");
  });

  it("closed day returns 204 with nothing to send", async () => {
    vi.setSystemTime(new Date("2026-12-05T07:00:00.000Z")); // 토요일 16:00 KST
    const res = await summary();
    expect(res.status).toBe(204);
    expect(repo.listRounds).not.toHaveBeenCalled();
  });

  it("shadow mode shows no off warning", async () => {
    expect((await (await summary()).json()).text).not.toContain("꺼짐");
    expect(repo.lastRoundDate).not.toHaveBeenCalled();
  });
});

describe("GET /api/signals/health", () => {
  it("reports lastFreshSlot = latest round whose foreign spot value was fresh", async () => {
    repo.healthFacts.mockResolvedValue({ lastOkSlot: "2026-12-07T00:35:00.000Z", oldestPendingAt: null });
    // 09:05·09:10 값이 바뀐 뒤 09:35까지 그대로 → 09:25까지 신선(15분), 09:30부터 오래됨
    const vals = [1_000, 2_000, 2_000, 2_000, 2_000, 2_000, 2_000];
    repo.listRounds.mockResolvedValue(vals.map((v, i) => ({
      slot: new Date(Date.parse("2026-12-07T00:05:00.000Z") + i * 5 * 60_000).toISOString(),
      kind: "compute", status: "ok", data: { frgnSpot: { ok: true, value: v } },
    })));
    const body = await (await health()).json();
    expect(body.lastFreshSlot).toBe("2026-12-07T00:25:00.000Z");
    expect(body.lastOkSlot).toBe("2026-12-07T00:35:00.000Z");
  });

  it("lastFreshSlot is null before any round", async () => {
    repo.healthFacts.mockResolvedValue({ lastOkSlot: null, oldestPendingAt: null });
    expect((await (await health()).json()).lastFreshSlot).toBeNull();
  });
});
