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
