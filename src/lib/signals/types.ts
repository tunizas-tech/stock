// 장중 시장 신호 공용 타입. Task 4~8이 이 이름을 그대로 쓴다.
export type SignalId =
  | "FRGN_SPOT_FLIP"
  | "FRGN_SPOT_SWING"
  | "FRGN_FUT_SWING"
  | "KOSPI_REVERSAL"
  | "NQ_DROP"
  | "VIX_JUMP"
  | "KRW_JUMP";
export type Group = "domestic_flow" | "domestic_price" | "abroad" | "fx";
export type SourceKey = "frgnSpot" | "frgnFut" | "kospi" | "nq" | "vix" | "krw";

export interface Reading {
  value: number;
  prevClose?: number;
  /** Yahoo 마지막 봉 시각(ISO) */
  sourceAt?: string;
  /** 수집 성공 여부 */
  ok: boolean;
}

export interface RoundRecord {
  /** 슬롯 시작(ISO UTC, session.slotOf 형식) */
  slot: string;
  kind: "compute" | "close";
  status: "ok" | "failed" | "unavailable";
  data: Partial<Record<SourceKey, Reading>>;
}

/** null = 모름(실패·오래됨·준비 중) */
export type Cond = true | false | null;

export interface RoundSignals {
  slot: string;
  fresh: Record<SourceKey, "ok" | "stale" | "failed" | "missing">;
  cond: Record<SignalId, Cond>;
  warmingUp: SignalId[];
  metrics: Partial<Record<SignalId, number>>;
  /** 외국인 현물 전환(FLIP)이 쓰는 그날 최댓값(아직 없으면 -Infinity). 엔진의 재무장 판단용. */
  flipMax: number;
}
