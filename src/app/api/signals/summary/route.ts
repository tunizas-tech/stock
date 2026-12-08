// 마감 요약 문구(설계 §5, §7.2). 읽기 전용 — 부작용 없음. 사람은 Basic Auth로도 연다.
import { NextResponse } from "next/server";
import { getPool } from "@/lib/server/db";
import { lastRoundDate, listAlertsForDate, listRounds } from "@/lib/server/signals-repo";
import { signalsMode } from "@/lib/server/signals-env";
import { calendarHasYear, expectedComputeSlots, sessionFor } from "@/lib/signals/session";
import { evaluateDay } from "@/lib/signals/engine";
import { DEFAULT_THRESHOLDS } from "@/lib/signals/thresholds";
import { formatSummary } from "@/lib/signals/format";
import { todayKst } from "@/lib/kst";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 마지막 회차 다음 날부터 오늘까지(포함) 개장일 수. 회차가 한 번도 없으면 오늘 하루(1). */
function offDaysSince(last: string | null, today: string): number {
  if (!last) return 1;
  let n = 0;
  const end = Date.parse(`${today}T00:00:00Z`);
  for (let t = Date.parse(`${last}T00:00:00Z`) + 86_400_000; t <= end; t += 86_400_000) {
    if (sessionFor(new Date(t).toISOString().slice(0, 10)).open) n++;
  }
  return n;
}

export async function GET(): Promise<NextResponse> {
  if (!process.env.SIGNALS_TOKEN) return NextResponse.json({ error: "SIGNALS_TOKEN 미설정" }, { status: 503 });
  const pool = getPool();
  if (!pool) return NextResponse.json({ error: "DATABASE_URL 미설정" }, { status: 503 });

  const date = todayKst(new Date());
  // 휴장일에는 보낼 요약이 없다 — 204면 signals.py summary가 아무것도 보내지 않는다.
  if (!sessionFor(date).open) return new NextResponse(null, { status: 204 });
  const mode = signalsMode();
  const [rounds, alerts] = await Promise.all([listRounds(pool, date), listAlertsForDate(pool, date)]);
  const day = evaluateDay(date, rounds, DEFAULT_THRESHOLDS);
  const text = formatSummary({
    date, mode,
    // 꺼짐 일수는 저장하지 않고 마지막 회차 날짜에서 센다(꺼져 있는 동안 회차가 안 쌓이므로).
    offDays: mode === "off" ? offDaysSince(await lastRoundDate(pool), date) : 0,
    day,
    alerts: alerts.map((a) => ({ text: a.text, status: a.status, ...(a.latencyMs !== null ? { latencyMs: a.latencyMs } : {}) })),
    expectedSlots: expectedComputeSlots(sessionFor(date)).length,
    okSlots: rounds.filter((r) => r.kind === "compute" && r.status === "ok").length,
    closeRecord: rounds.find((r) => r.kind === "close"),
    calendarYearMissing: !calendarHasYear(Number(date.slice(0, 4))),
  });
  return NextResponse.json({ text });
}
