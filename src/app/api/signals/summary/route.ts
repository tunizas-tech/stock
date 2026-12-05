// 마감 요약 문구(설계 §5, §7.2). 읽기 전용 — 부작용 없음. 사람은 Basic Auth로도 연다.
import { NextResponse } from "next/server";
import { getPool } from "@/lib/server/db";
import { listAlertsForDate, listRounds } from "@/lib/server/signals-repo";
import { signalsMode } from "@/lib/server/signals-env";
import { calendarHasYear, expectedComputeSlots, sessionFor } from "@/lib/signals/session";
import { evaluateDay } from "@/lib/signals/engine";
import { DEFAULT_THRESHOLDS } from "@/lib/signals/thresholds";
import { formatSummary } from "@/lib/signals/format";
import { todayKst } from "@/lib/kst";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  if (!process.env.SIGNALS_TOKEN) return NextResponse.json({ error: "SIGNALS_TOKEN 미설정" }, { status: 503 });
  const pool = getPool();
  if (!pool) return NextResponse.json({ error: "DATABASE_URL 미설정" }, { status: 503 });

  const date = todayKst(new Date());
  const mode = signalsMode();
  const [rounds, alerts] = await Promise.all([listRounds(pool, date), listAlertsForDate(pool, date)]);
  const day = evaluateDay(date, rounds, DEFAULT_THRESHOLDS);
  const text = formatSummary({
    date, mode,
    // 꺼짐 일수는 저장하지 않는다 — 꺼져 있는 동안은 최소 "꺼짐 1일째"로 경고만 띄운다.
    offDays: mode === "off" ? 1 : 0,
    day,
    alerts: alerts.map((a) => ({ text: a.text, status: a.status, ...(a.latencyMs !== null ? { latencyMs: a.latencyMs } : {}) })),
    expectedSlots: expectedComputeSlots(sessionFor(date)).length,
    okSlots: rounds.filter((r) => r.kind === "compute" && r.status === "ok").length,
    closeRecord: rounds.find((r) => r.kind === "close"),
    calendarYearMissing: !calendarHasYear(Number(date.slice(0, 4))),
  });
  return NextResponse.json({ text });
}
