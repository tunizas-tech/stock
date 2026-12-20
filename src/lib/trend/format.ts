// 추세 칸 표시 문구·색 — 화면(TrendTable)과 분리해 node 테스트로 고정한다.
import type { TrendCell } from "./trend";

const ARROW = { up: "↑", down: "↓", transition: "→" } as const;

/** "↑ +3.2%" / "↓ -2.1%" / "→ 0.0%" / 데이터 부족 "—". 0은 부호 없이. */
export function cellLabel(cell: TrendCell | null): string {
  if (!cell) return "—";
  const sign = cell.pct > 0 ? "+" : "";
  return `${ARROW[cell.dir]} ${sign}${cell.pct.toFixed(1)}%`;
}

export function cellTone(cell: TrendCell | null): "up" | "down" | "flat" | "none" {
  if (!cell) return "none";
  return cell.dir === "up" ? "up" : cell.dir === "down" ? "down" : "flat";
}

/** 표 아래 한 줄 — %를 "기간 수익률"로 오해하지 않게(리뷰 지적). */
export const TREND_LEGEND = "값 = 종가가 n일 평균에서 떨어진 거리 · ↑ 상승 ↓ 하락 → 전환 중 (평균선 위/아래 + 평균선이 5거래일 전보다 오르는지/내리는지)";
