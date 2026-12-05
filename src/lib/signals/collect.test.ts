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
  it("kis rt_cd error becomes ok:false", async () => {
    const { d } = deps((url) => {
      if (url.includes("inquire-index-price")) return json({ rt_cd: "0", output: { bstp_nmix_prpr: "2650.5" } });
      if (url.includes("FID_INPUT_ISCD=KSP")) return json({ rt_cd: "1", msg1: "err" });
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
    const { d } = deps((url) =>
      url.includes("yahoo")
        ? yahooBody(1, 1, [1])
        : new Promise<Response>((r) => setTimeout(() => r(json({ rt_cd: "0", output: [{}] })), 6_000)),
    );
    const p = collectRound(d);
    await vi.advanceTimersByTimeAsync(20_000);
    const data = await p;
    expect(data.frgnSpot?.ok).toBe(false);
    expect(data.frgnFut?.ok).toBe(false);
    expect(data.kospi?.ok).toBe(false);
    expect(data.nq?.ok).toBe(true);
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
