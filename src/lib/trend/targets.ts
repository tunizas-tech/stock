// 지수 추세 현황판 대상 — data/candles/<key>-D.json이 매일 07:00(backtest:fetch)에 쌓이는 것들.
// indexCode는 홈 지수 차트(src/lib/indices.ts INDICES)의 code와 같을 때만 둔다: 그 행을 누르면 차트가 바뀐다.
export interface TrendTarget {
  key: string;
  label: string;
  market: "KR" | "US";
  indexCode?: string;
}

export const TREND_TARGETS: TrendTarget[] = [
  { key: "KR-0001", label: "코스피", market: "KR", indexCode: "0001" },
  { key: "KR-1001", label: "코스닥", market: "KR", indexCode: "1001" },
  { key: "US-COMP", label: "나스닥", market: "US", indexCode: "COMP" },
  { key: "US-SPX", label: "S&P 500", market: "US", indexCode: "SPX" },
  { key: "US-.DJI", label: "다우", market: "US", indexCode: ".DJI" },
  { key: "US-SOXX", label: "반도체", market: "US" },
  { key: "US-XLK", label: "기술", market: "US" },
  { key: "US-XLV", label: "헬스케어", market: "US" },
];
