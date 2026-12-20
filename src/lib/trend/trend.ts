// 지수 추세 현황판 계산(설계 docs/superpowers/specs/2026-12-20-index-trend-design.md).
// 종가가 이동평균 위/아래인지와 이동평균이 5거래일 전보다 올랐는지/내렸는지로 판정한다.
// 매매 신호가 아니다 — 2026-09 백테스트에서 지표 타이밍 규칙은 매수후보유에 졌다.
import { sma } from "@/lib/backtest/indicators";

export type TrendDir = "up" | "down" | "transition";
export interface TrendCell {
  dir: TrendDir;
  /** (종가 − SMA) / SMA × 100, 소수 첫째 자리 */
  pct: number;
}
export const TREND_PERIODS = [20, 60, 200] as const;
export type TrendPeriod = (typeof TREND_PERIODS)[number];
export interface TrendRowCalc {
  lastDate: string | null;
  stale: boolean;
  cells: Record<TrendPeriod, TrendCell | null>;
}

/** 마지막 캔들이 이 달력일 수보다 오래되면 "데이터 오래됨" — 주말·휴장을 덮고 미국 지수의 하루 늦음은 정상으로 둔다. */
const STALE_DAYS = 5;
const DAY_MS = 86_400_000;

const round1 = (x: number) => {
  const r = Math.round(x * 10) / 10;
  return Object.is(r, -0) ? 0 : r;
};

/** closes는 날짜 오름차순. 기울기 비교에 lag거래일 전 SMA가 필요하므로 period + lag개 미만이면 null. */
export function trendCell(closes: number[], period: number, lag = 5): TrendCell | null {
  if (closes.length < period + lag) return null;
  const avg = sma(closes, period);
  const i = closes.length - 1;
  const now = avg[i];
  const before = avg[i - lag];
  if (now === undefined || before === undefined || now === 0) return null;
  const close = closes[i];
  const dir: TrendDir =
    close > now && now > before ? "up" : close < now && now < before ? "down" : "transition";
  return { dir, pct: round1(((close - now) / now) * 100) };
}

export function computeTrend(candles: { date: string; close: number }[], todayKst: string): TrendRowCalc {
  const sorted = [...candles].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const closes = sorted.map((c) => c.close);
  const lastDate = sorted.at(-1)?.date ?? null;
  const ageDays =
    lastDate === null ? Infinity : (Date.parse(`${todayKst}T00:00:00Z`) - Date.parse(`${lastDate}T00:00:00Z`)) / DAY_MS;
  return {
    lastDate,
    stale: !(ageDays <= STALE_DAYS),
    cells: { 20: trendCell(closes, 20), 60: trendCell(closes, 60), 200: trendCell(closes, 200) },
  };
}
