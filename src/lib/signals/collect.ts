// 한 회차 재료 수집: KIS 3회(외국인 현물·선물, 코스피) + Yahoo 3회(나스닥 선물·VIX·원달러).
// 실패는 던지지 않고 { ok:false }로 돌려준다 — 엔진이 "모름"으로 다루고, 한 소스 실패가 회차 전체를 죽이지 않게.
// KIS는 조회 경로 둘과 토큰 발급뿐이다(주문 경로 호출 금지, 전역 제약).
import { getKisToken } from "../../../scripts/lib/kis-token.mjs";
import type { Reading, RoundRecord } from "./types";

const KIS_TIMEOUT_MS = 5_000;
const YAHOO_TIMEOUT_MS = 4_000;
/** 모의서버 호출 제한(초당 건수가 실전보다 훨씬 낮다)을 넘지 않게 KIS 호출 사이를 1초 띄운다. */
const KIS_GAP_MS = 1_000;
const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

export interface CollectDeps {
  fetchImpl: typeof fetch;
  kis: { base: string; appKey: string; appSecret: string };
  /** 테스트용: 토큰 캐시 파일(기본은 getKisToken 기본값) */
  tokenFile?: string;
  /** 테스트용: KIS 호출 간격 대기 */
  sleep?: (ms: number) => Promise<void>;
}

const FAILED: Reading = { value: 0, ok: false };
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** 스텁이 abort 신호를 무시해도 시간 제한이 지켜지도록 race로 끊는다. */
async function withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ctl.abort();
      reject(new Error("timeout"));
    }, ms);
  });
  try {
    return await Promise.race([run(ctl.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** 재시도 예산: 회차 시작 후 이 시간이 지났으면 더 재시도하지 않는다(60초 예산 보호). */
const KIS_RETRY_BUDGET_MS = 40_000;

type KisTry = { body: Record<string, unknown> | null; retry: boolean };

async function kisTry(
  deps: CollectDeps, token: string, path: string, trId: string, params: Record<string, string>,
): Promise<KisTry> {
  try {
    return await withTimeout(KIS_TIMEOUT_MS, async (signal): Promise<KisTry> => {
      const res = await deps.fetchImpl(`${deps.kis.base}${path}?${new URLSearchParams(params)}`, {
        headers: {
          authorization: `Bearer ${token}`,
          appkey: deps.kis.appKey,
          appsecret: deps.kis.appSecret,
          tr_id: trId,
          custtype: "P",
        },
        signal,
      });
      if (!res.ok) return { body: null, retry: res.status >= 500 };
      const j = (await res.json()) as Record<string, unknown>;
      // rt_cd≠"0"은 서버가 답을 준 것이라 재시도하지 않는다.
      return { body: j.rt_cd === "0" ? j : null, retry: false };
    });
  } catch {
    // 시간 초과·네트워크 오류: 프로브에서 현물 호출이 13번 중 2번 5초 초과였다 → 한 번 더 시도할 가치가 있다.
    return { body: null, retry: true };
  }
}

async function kisGet(
  deps: CollectDeps, token: string, path: string, trId: string, params: Record<string, string>,
  startedAt: number,
): Promise<Record<string, unknown> | null> {
  const first = await kisTry(deps, token, path, trId, params);
  if (first.body || !first.retry || Date.now() - startedAt >= KIS_RETRY_BUDGET_MS) return first.body;
  await (deps.sleep ?? defaultSleep)(KIS_GAP_MS);
  return (await kisTry(deps, token, path, trId, params)).body;
}

function num(v: unknown): Reading {
  const n = typeof v === "string" ? Number(v.replace(/,/g, "")) : Number(v);
  return v === undefined || v === null || v === "" || !Number.isFinite(n) ? FAILED : { value: n, ok: true };
}

const first = (o: unknown): Record<string, unknown> | undefined =>
  (Array.isArray(o) ? o[0] : o) as Record<string, unknown> | undefined;

async function collectKis(deps: CollectDeps, startedAt: number): Promise<Pick<RoundRecord["data"], "frgnSpot" | "frgnFut" | "kospi">> {
  const sleep = deps.sleep ?? defaultSleep;
  let token: string;
  try {
    token = await withTimeout(KIS_TIMEOUT_MS, () =>
      getKisToken({ ...deps.kis, fetchImpl: deps.fetchImpl, ...(deps.tokenFile ? { file: deps.tokenFile } : {}) }),
    );
  } catch {
    return { frgnSpot: FAILED, frgnFut: FAILED, kospi: FAILED };
  }
  const inv = "/uapi/domestic-stock/v1/quotations/inquire-investor-time-by-market";
  const spot = await kisGet(deps, token, inv, "FHPTJ04030000", { FID_INPUT_ISCD: "KSP", FID_INPUT_ISCD_2: "0001" }, startedAt);
  await sleep(KIS_GAP_MS);
  const fut = await kisGet(deps, token, inv, "FHPTJ04030000", { FID_INPUT_ISCD: "K2I", FID_INPUT_ISCD_2: "F001" }, startedAt);
  await sleep(KIS_GAP_MS);
  const idx = await kisGet(deps, token, "/uapi/domestic-stock/v1/quotations/inquire-index-price", "FHPUP02100000", {
    FID_COND_MRKT_DIV_CODE: "U",
    FID_INPUT_ISCD: "0001",
  }, startedAt);
  return {
    frgnSpot: spot ? num(first(spot.output)?.frgn_ntby_tr_pbmn) : FAILED,
    frgnFut: fut ? num(first(fut.output)?.frgn_ntby_qty) : FAILED,
    kospi: idx ? num(first(idx.output)?.bstp_nmix_prpr) : FAILED,
  };
}

async function yahoo(deps: CollectDeps, sym: string): Promise<Reading> {
  try {
    return await withTimeout(YAHOO_TIMEOUT_MS, async (signal) => {
      const res = await deps.fetchImpl(
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=5m&range=1d`,
        { headers: { "user-agent": BROWSER_UA }, signal },
      );
      if (!res.ok) return FAILED;
      const j = (await res.json()) as {
        chart?: { result?: { meta?: Record<string, unknown>; timestamp?: number[] }[] };
      };
      const r = j.chart?.result?.[0];
      const value = Number(r?.meta?.regularMarketPrice);
      const prev = Number(r?.meta?.chartPreviousClose);
      const ts = r?.timestamp?.[r.timestamp.length - 1];
      // sourceAt이 없으면 평가기가 오래된 값으로 보므로, 마지막 봉 시각이 없으면 실패로 둔다.
      if (!Number.isFinite(value) || typeof ts !== "number") return FAILED;
      const out: Reading = { value, ok: true, sourceAt: new Date(ts * 1000).toISOString() };
      if (Number.isFinite(prev)) out.prevClose = prev;
      return out;
    });
  } catch {
    return FAILED;
  }
}

export async function collectRound(deps: CollectDeps): Promise<RoundRecord["data"]> {
  const startedAt = Date.now();
  const [k, nq, vix, krw] = await Promise.all([
    collectKis(deps, startedAt), yahoo(deps, "NQ=F"), yahoo(deps, "^VIX"), yahoo(deps, "KRW=X"),
  ]);
  return { ...k, nq, vix, krw };
}
