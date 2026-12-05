// 원인 설명 작업의 입력(설계 §5): 아직 설명 안 된 가장 최근 🟠·🔴 사건 1건을 가져가며 explained_at을 기록한다.
// 별도 토큰(SIGNALS_EXPLAIN_TOKEN)이 이 경로 하나만 연다.
import { NextResponse } from "next/server";
import { getPool } from "@/lib/server/db";
import { claimExplain } from "@/lib/server/signals-repo";
import { signalsMode } from "@/lib/server/signals-env";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(): Promise<NextResponse> {
  if (!process.env.SIGNALS_EXPLAIN_TOKEN) return NextResponse.json({ error: "SIGNALS_EXPLAIN_TOKEN 미설정" }, { status: 503 });
  const mode = signalsMode();
  // 꺼짐이면 사건을 잡지 않는다 — 비상 스위치가 설명 작업까지 멈춘다.
  if (mode === "off") return new NextResponse(null, { status: 204 });
  const pool = getPool();
  if (!pool) return NextResponse.json({ error: "DATABASE_URL 미설정" }, { status: 503 });

  const claimed = await claimExplain(pool, new Date());
  if (!claimed) return new NextResponse(null, { status: 204 });
  return NextResponse.json({ ...claimed, mode });
}
