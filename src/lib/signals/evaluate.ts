// 회차별 신호 조건 평가 — 순수 함수. 달력·DB를 모른다(회차 배열만 본다).
import type { Cond, RoundRecord, RoundSignals, SignalId, SourceKey } from "./types";
import type { Thresholds } from "./thresholds";

const MIN = 60_000;
const KIS_STALE_MIN = 15;
const YAHOO_STALE_MIN: Partial<Record<SourceKey, number>> = { nq: 25, vix: 30, krw: 15 };
const KIS_KEYS: SourceKey[] = ["frgnSpot", "frgnFut", "kospi"];
const ALL_KEYS: SourceKey[] = ["frgnSpot", "frgnFut", "kospi", "nq", "vix", "krw"];
// 장 시작 70분 = 첫 계산 회차(개장+5분) 기준 65분.
const WARMUP_FROM_FIRST_MIN = 65;
const BASE_MIN = 55;
const BASE_MAX = 65;

type Fresh = RoundSignals["fresh"];

export function evaluateRounds(rounds: RoundRecord[], th: Thresholds): RoundSignals[] {
  const compute = rounds
    .filter((r) => r.kind === "compute")
    .sort((a, b) => Date.parse(a.slot) - Date.parse(b.slot));
  if (compute.length === 0) return [];
  const firstMs = Date.parse(compute[0].slot);

  // 1차: 신선도. KIS는 "값이 마지막으로 바뀐 회차"를 추적한다.
  const lastVal: Partial<Record<SourceKey, number>> = {};
  const changedAt: Partial<Record<SourceKey, number>> = {};
  const freshByRound: Fresh[] = compute.map((r) => {
    const t = Date.parse(r.slot);
    const f = {} as Fresh;
    for (const k of ALL_KEYS) {
      const rd = r.data[k];
      if (!rd) f[k] = "missing";
      else if (!rd.ok) f[k] = "failed";
      else if (KIS_KEYS.includes(k)) {
        if (lastVal[k] === undefined || lastVal[k] !== rd.value) changedAt[k] = t;
        lastVal[k] = rd.value;
        f[k] = t - (changedAt[k] as number) > KIS_STALE_MIN * MIN ? "stale" : "ok";
      } else {
        // 봉 시각을 모르면 나이를 알 수 없다 → 신선하다고 볼 수 없어 stale(§6.1).
        const age = rd.sourceAt ? t - Date.parse(rd.sourceAt) : Infinity;
        f[k] = !(age <= (YAHOO_STALE_MIN[k] as number) * MIN) ? "stale" : "ok";
      }
    }
    return f;
  });

  // 55~65분 전 회차 중 그 재료가 신선·정상인 것 가운데 60분에 가장 가까운 값.
  const baseline = (i: number, k: SourceKey): number | undefined => {
    const t = Date.parse(compute[i].slot);
    let best: { d: number; v: number } | undefined;
    for (let j = 0; j < i; j++) {
      const ago = (t - Date.parse(compute[j].slot)) / MIN;
      const rd = compute[j].data[k];
      if (ago < BASE_MIN || ago > BASE_MAX || !rd || freshByRound[j][k] !== "ok") continue;
      const d = Math.abs(ago - 60);
      if (!best || d < best.d) best = { d, v: rd.value };
    }
    return best?.v;
  };

  let ms = -Infinity;
  let mk = -Infinity;
  // 첫 관측값은 어제 마감 누적이 그대로 남은 값일 수 있다(09:05 KIS 미갱신) → 값이 한 번 바뀌기 전까지는
  // 전환 최댓값에 넣지 않는다. 대가: 그날 고점이 정말 첫 회차였던 전환은 놓친다.
  let seed: number | undefined;
  let seedChanged = false;

  return compute.map((r, i) => {
    const t = Date.parse(r.slot);
    const fresh = freshByRound[i];
    const cond = {} as Record<SignalId, Cond>;
    const metrics: RoundSignals["metrics"] = {};
    const warmingUp: SignalId[] = [];
    for (const id of [
      "FRGN_SPOT_FLIP", "FRGN_SPOT_SWING", "FRGN_FUT_SWING", "KOSPI_REVERSAL",
      "NQ_DROP", "VIX_JUMP", "KRW_JUMP",
    ] as SignalId[]) cond[id] = null;

    // 최댓값은 수집이 성공한 관측 전부(오래됨 표시와 무관하게 실제로 본 값)에서 구한다.
    const spot = r.data.frgnSpot;
    if (spot?.ok) {
      if (seed === undefined) seed = spot.value;
      else if (spot.value !== seed) seedChanged = true;
      if (seedChanged) ms = Math.max(ms, spot.value);
    }
    const kospi = r.data.kospi;
    if (kospi?.ok) mk = Math.max(mk, kospi.value);

    if (spot && fresh.frgnSpot === "ok") {
      cond.FRGN_SPOT_FLIP = ms >= th.flipMax && spot.value < 0;
    }
    if (kospi && fresh.kospi === "ok" && mk > 0) {
      const drop = ((mk - kospi.value) / mk) * 100;
      metrics.KOSPI_REVERSAL = drop;
      cond.KOSPI_REVERSAL = drop >= th.kospiReversalPct;
    }

    const swing = (id: SignalId, k: SourceKey, limit: number) => {
      const cur = r.data[k];
      if (!cur || fresh[k] !== "ok") return;
      const base = baseline(i, k);
      if (base === undefined) {
        if ((t - firstMs) / MIN <= WARMUP_FROM_FIRST_MIN) warmingUp.push(id);
        return;
      }
      const delta = cur.value - base;
      metrics[id] = delta;
      cond[id] = delta <= limit;
    };
    swing("FRGN_SPOT_SWING", "frgnSpot", th.spotSwing);
    swing("FRGN_FUT_SWING", "frgnFut", th.futSwing);

    const nq = r.data.nq;
    if (nq && fresh.nq === "ok" && nq.prevClose) {
      const pct = (nq.value / nq.prevClose - 1) * 100;
      metrics.NQ_DROP = pct;
      cond.NQ_DROP = pct <= th.nqDropPct;
    }
    const vix = r.data.vix;
    if (th.vixEnabled !== false && vix && fresh.vix === "ok" && vix.prevClose) {
      const pct = (vix.value / vix.prevClose - 1) * 100;
      metrics.VIX_JUMP = pct;
      cond.VIX_JUMP = pct >= th.vixJumpPct;
    }
    const krw = r.data.krw;
    if (krw && fresh.krw === "ok" && krw.prevClose) {
      const won = krw.value - krw.prevClose;
      metrics.KRW_JUMP = won;
      cond.KRW_JUMP = won >= th.krwJumpWon;
    }
    return { slot: r.slot, fresh, cond, warmingUp, metrics, flipMax: ms };
  });
}
