import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectRound } from "./collect";

const noSleep = async () => {};
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

/** 토큰·KIS·Yahoo를 URL로 갈라 응답하는 스텁. 실제 네트워크·실제 토큰 파일은 쓰지 않는다. */
function deps(handler: (url: string) => Promise<Response> | Response) {
  const calls: string[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("/oauth2/tokenP")) return json({ access_token: "tok", expires_in: 86_400 });
    return handler(url);
  }) as unknown as typeof fetch;
  return {
    calls,
    d: {
      fetchImpl,
      kis: { base: "https://mock.invalid", appKey: "k", appSecret: "s" },
      tokenFile: join(mkdtempSync(join(tmpdir(), "kis-")), "t.json"),
      sleep: noSleep,
    },
  };
}

const yahooBody = (price: number, prev: number, ts: number[]) =>
  json({ chart: { result: [{ meta: { regularMarketPrice: price, chartPreviousClose: prev }, timestamp: ts }] } });

afterEach(() => vi.useRealTimers());

describe("collectRound", () => {
  it("kis calls are spaced one second apart", async () => {
    // 모의서버 초당 호출 제한(토큰 포함) 여유를 두기 위해 1초 간격.
    const { d } = deps(() => json({ rt_cd: "0", output: [] }));
    const sleep = vi.fn(async () => {});
    await collectRound({ ...d, sleep });
    expect(sleep.mock.calls.length).toBeGreaterThan(0);
    for (const [ms] of sleep.mock.calls as unknown as [number][]) expect(ms).toBe(1_000);
  });

  it("kis rt_cd error becomes ok:false", async () => {
    const { d } = deps((url) => {
      if (url.includes("inquire-index-price")) return json({ rt_cd: "0", output: { bstp_nmix_prpr: "2650.5" } });
      // output이 멀쩡히 있어도 rt_cd가 "0"이 아니면 실패여야 한다(검사를 지우면 이 시험이 깨진다).
      if (url.includes("FID_INPUT_ISCD=KSP")) return json({ rt_cd: "1", msg1: "err", output: [{ frgn_ntby_tr_pbmn: "123" }] });
      if (url.includes("FID_INPUT_ISCD=K2I")) return json({ rt_cd: "0", output: [{ frgn_ntby_qty: "-1200" }] });
      return yahooBody(1, 1, [1]);
    });
    const data = await collectRound(d);
    expect(data.frgnSpot?.ok).toBe(false);
    expect(data.frgnFut).toEqual({ value: -1200, ok: true });
    expect(data.kospi).toEqual({ value: 2650.5, ok: true });
  });

  it("timeout becomes ok:false", async () => {
    vi.useFakeTimers();
    // 늦게 오는 본문도 값이 유효하다 — 시간 제한만이 이 실패를 만들 수 있다.
    const valid = { rt_cd: "0", output: [{ frgn_ntby_tr_pbmn: "5", frgn_ntby_qty: "5", bstp_nmix_prpr: "5" }] };
    const { d } = deps((url) =>
      url.includes("yahoo")
        ? yahooBody(1, 1, [1])
        : new Promise<Response>((r) => setTimeout(() => r(json(valid)), 6_000)),
    );
    const p = collectRound(d);
    await vi.advanceTimersByTimeAsync(60_000);
    const data = await p;
    expect(data.frgnSpot?.ok).toBe(false);
    expect(data.frgnFut?.ok).toBe(false);
    expect(data.kospi?.ok).toBe(false);
    expect(data.nq?.ok).toBe(true);
  });

  it("kis timeout is retried once and succeeds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const valid = { rt_cd: "0", output: [{ frgn_ntby_tr_pbmn: "5", frgn_ntby_qty: "5", bstp_nmix_prpr: "5" }] };
    let spotCalls = 0;
    const { d, calls } = deps((url) => {
      if (url.includes("yahoo")) return yahooBody(1, 1, [1]);
      if (url.includes("FID_INPUT_ISCD=KSP") && ++spotCalls === 1) return new Promise<Response>(() => {}); // 첫 시도는 응답 없음
      return json(valid);
    });
    const p = collectRound(d);
    // 토큰 파일 I/O가 진짜 비동기라 가짜 시계를 조금씩 넘기며 틱을 양보한다.
    let done = false;
    void p.finally(() => { done = true; });
    for (let i = 0; i < 2_000 && !done; i++) {
      await new Promise((r) => setImmediate(r));
      await vi.advanceTimersByTimeAsync(250);
    }
    const data = await p;
    expect(data.frgnSpot).toEqual({ value: 5, ok: true });
    expect(calls.filter((u) => u.includes("FID_INPUT_ISCD=KSP")).length).toBe(2);
    expect(calls.filter((u) => u.includes("FID_INPUT_ISCD=K2I")).length).toBe(1);
  });

  it("kis rt_cd error is not retried", async () => {
    const { d, calls } = deps((url) =>
      url.includes("yahoo") ? yahooBody(1, 1, [1]) : json({ rt_cd: "1", msg1: "err", output: [] }),
    );
    const data = await collectRound(d);
    expect(data.frgnSpot?.ok).toBe(false);
    expect(calls.filter((u) => u.includes("FID_INPUT_ISCD=KSP")).length).toBe(1);
    expect(calls.filter((u) => u.includes("inquire-index-price")).length).toBe(1);
  });

  it("yahoo timeout becomes ok:false", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { d } = deps((url) =>
      url.includes("yahoo")
        ? new Promise<Response>((r) => setTimeout(() => r(yahooBody(1, 1, [1])), 4_500))
        : json({ rt_cd: "0", output: [{ frgn_ntby_tr_pbmn: "5", frgn_ntby_qty: "5", bstp_nmix_prpr: "5" }] }),
    );
    const p = collectRound(d);
    // 토큰 캐시 파일 I/O는 진짜 비동기라, 가짜 시계를 조금씩 넘기며 실제 틱을 양보한다.
    // 부하가 큰 전체 실행에서도 안 흔들리게, 끝날 때까지(상한 두고) 반복한다.
    let done = false;
    void p.finally(() => { done = true; });
    for (let i = 0; i < 2_000 && !done; i++) {
      await new Promise((r) => setImmediate(r));
      await vi.advanceTimersByTimeAsync(250);
    }
    const data = await p;
    expect(data.nq?.ok).toBe(false);
    expect(data.vix?.ok).toBe(false);
    expect(data.krw?.ok).toBe(false);
    expect(data.frgnSpot?.ok).toBe(true);
  });

  it("yahoo is called with the short user-agent", async () => {
    // 2026-12-09 서버 실측: 긴 Chrome UA는 429(Too Many Requests), "Mozilla/5.0"은 200.
    const { d } = deps(() => yahooBody(1, 1, [1]));
    await collectRound(d);
    const fetchImpl = d.fetchImpl as unknown as ReturnType<typeof vi.fn>;
    const yahooCalls = fetchImpl.mock.calls.filter(([u]) => String(u).includes("finance.yahoo.com"));
    expect(yahooCalls.length).toBe(3);
    for (const [, init] of yahooCalls) {
      expect((init as RequestInit).headers).toEqual({ "user-agent": "Mozilla/5.0" });
    }
  });

  it("yahoo bar time and prevClose are captured", async () => {
    const { d, calls } = deps((url) => {
      if (url.includes("yahoo")) return yahooBody(21_000.5, 21_300, [1_765_000_000, 1_765_000_300]);
      return json({ rt_cd: "0", output: [{ frgn_ntby_tr_pbmn: "1", frgn_ntby_qty: "1" }] });
    });
    const data = await collectRound(d);
    expect(data.nq).toEqual({
      value: 21_000.5, prevClose: 21_300, ok: true, sourceAt: new Date(1_765_000_300 * 1000).toISOString(),
    });
    expect(calls.some((u) => u.includes("/chart/NQ%3DF?interval=5m&range=1d"))).toBe(true);
    expect(calls.some((u) => u.includes("%5EVIX"))).toBe(true);
    expect(calls.some((u) => u.includes("KRW%3DX"))).toBe(true);
  });
});
