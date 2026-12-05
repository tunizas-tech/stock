// 발송 확인(설계 §5): 서버 스크립트가 텔레그램으로 보낸 뒤 (알림 id, 메시지 id)를 돌려준다.
import { NextResponse } from "next/server";
import { getPool } from "@/lib/server/db";
import { ackAlerts } from "@/lib/server/signals-repo";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<NextResponse> {
  if (!process.env.SIGNALS_TOKEN) return NextResponse.json({ error: "SIGNALS_TOKEN 미설정" }, { status: 503 });
  const pool = getPool();
  if (!pool) return NextResponse.json({ error: "DATABASE_URL 미설정" }, { status: 503 });

  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "잘못된 본문" }, { status: 400 }); }
  const raw = (body as { acks?: unknown } | null)?.acks;
  if (!Array.isArray(raw)) return NextResponse.json({ error: "acks 배열 필요" }, { status: 400 });
  const acks: { id: string; messageId: number }[] = [];
  for (const a of raw as { id?: unknown; messageId?: unknown }[]) {
    if (typeof a?.id !== "string" || !a.id || typeof a.messageId !== "number" || !Number.isInteger(a.messageId)) {
      return NextResponse.json({ error: "acks 항목은 {id, messageId(정수)}" }, { status: 400 });
    }
    acks.push({ id: a.id, messageId: a.messageId });
  }
  return NextResponse.json({ acked: await ackAlerts(pool, acks, new Date()) });
}
