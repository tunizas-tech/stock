// 지수 추세 현황판 — 계산은 src/lib/trend, 파일 읽기는 src/lib/server/trend-data. 이 파일은 응답만 만든다.
// 사람 문(Basic Auth)만 지난다 — 에이전트·신호 토큰 허용 목록에 넣지 않는다.
import { NextResponse } from "next/server";
import { todayKst } from "@/lib/kst";
import { loadTrendRows } from "@/lib/server/trend-data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  const asOf = todayKst();
  return NextResponse.json({ asOf, rows: loadTrendRows({ today: asOf }) });
}
