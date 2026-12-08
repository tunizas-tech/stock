// 원인 설명 작업의 입력(설계 §5): 아직 설명 안 된 가장 최근 🟠·🔴 사건 1건을 가져가며 explained_at을 기록한다.
// 별도 토큰(SIGNALS_EXPLAIN_TOKEN)이 이 경로 하나만 연다.
import { NextResponse } from "next/server";
import { getPool } from "@/lib/server/db";
import { claimExplain, listRounds } from "@/lib/server/signals-repo";
import { evaluateDay, gradedIncidents } from "@/lib/signals/engine";
import { DEFAULT_THRESHOLDS } from "@/lib/signals/thresholds";
import { todayKst } from "@/lib/kst";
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
  // 알림 문구의 "(사건 #n)"과 같은 번호 — check와 같은 gradedIncidents 규칙으로 그날 회차에서 다시 센다.
  // 이미 explained_at을 찍었으므로 번호 조회가 실패해도 500을 내지 않는다(내면 이 사건 설명이 영영 빠진다) → 번호만 null.
  let incidentNo: number | null = null;
  try {
    const date = todayKst(new Date());
    const day = evaluateDay(date, await listRounds(pool, date), DEFAULT_THRESHOLDS);
    const idx = gradedIncidents(day.incidents).findIndex((i) => i.key === claimed.incidentKey);
    if (idx >= 0) incidentNo = idx + 1;
  } catch (e) {
    console.error("explain-claim 사건 번호 조회 실패:", e instanceof Error ? e.message : e);
  }
  return NextResponse.json({ ...claimed, incidentNo, mode });
}
