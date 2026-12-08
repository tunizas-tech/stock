import type { Group, SignalId } from "./types";

// 기준값은 여기 한 곳에서만 정한다(스펙 §6.2).
export interface Thresholds {
  /** 외국인 현물 전환: 그날 최댓값이 이 이상(백만원) */
  flipMax: number;
  /** 현물 60분 변화가 이 값 이하(백만원, 음수) */
  spotSwing: number;
  /** 선물 60분 변화가 이 값 이하(계약, 음수) */
  futSwing: number;
  /** 코스피 고점 대비 하락률이 이 값 이상(%) */
  kospiReversalPct: number;
  /** 나스닥 선물 전일 대비가 이 값 이하(%, 음수) */
  nqDropPct: number;
  /** VIX 전일 대비 상승률이 이 값 이상(%) */
  vixJumpPct: number;
  /** 원/달러 전일 대비 상승이 이 값 이상(원) */
  krwJumpWon: number;
  vixEnabled: boolean;
}

export const DEFAULT_THRESHOLDS: Thresholds = {
  flipMax: 100_000,
  spotSwing: -300_000,
  futSwing: -3_000,
  kospiReversalPct: 2.0,
  nqDropPct: -1.0,
  vixJumpPct: 10,
  krwJumpWon: 10,
  // 프로브(docs/superpowers/specs/2026-12-07-market-signals-probe.md): ^VIX 마지막 봉이 06:15 KST에서 한 시간 내내 멈춰 있어 기본 제외.
  vixEnabled: false,
};

export const SIGNAL_GROUP: Record<SignalId, Group> = {
  FRGN_SPOT_FLIP: "domestic_flow",
  FRGN_SPOT_SWING: "domestic_flow",
  FRGN_FUT_SWING: "domestic_flow",
  KOSPI_REVERSAL: "domestic_price",
  NQ_DROP: "abroad",
  VIX_JUMP: "abroad",
  KRW_JUMP: "fx",
};
