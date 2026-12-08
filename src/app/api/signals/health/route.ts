// 감시자용 상태(설계 §5, §9): 마지막 성공 회차·마지막 신선 회차·가장 오래된 미전송·모의서버 강제 여부·달력 연도.
import { NextResponse } from "next/server";
import { getPool } from "@/lib/server/db";
import { healthFacts, listRounds } from "@/lib/server/signals-repo";
import { kisIsMock, signalsMode } from "@/lib/server/signals-env";
import { calendarHasYear, expectedComputeSlots, phaseOf, sessionFor, slotOf } from "@/lib/signals/session";
import { evaluateRounds } from "@/lib/signals/evaluate";
import { DEFAULT_THRESHOLDS } from "@/lib/signals/thresholds";
import { todayKst } from "@/lib/kst";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  if (!process.env.SIGNALS_TOKEN) return NextResponse.json({ error: "SIGNALS_TOKEN 미설정" }, { status: 503 });
  const pool = getPool();
  if (!pool) return NextResponse.json({ error: "DATABASE_URL 미설정" }, { status: 503 });

  const now = new Date();
  const date = todayKst(now);
  const [facts, rounds] = await Promise.all([healthFacts(pool, date), listRounds(pool, date)]);
  // 회차가 "성공"해도 KIS 값이 멈춰 있으면 판단 불가다 — 외국인 현물 값이 15분 안에 바뀐 마지막 회차를 따로 알린다.
  // 하루 최대 약 77회차라 매번 다시 계산해도 싸다.
  const fresh = evaluateRounds(rounds, DEFAULT_THRESHOLDS).filter((r) => r.fresh.frgnSpot === "ok");
  return NextResponse.json({
    mode: signalsMode(),
    phase: phaseOf(slotOf(now), sessionFor(date)),
    // 감시자가 "첫 회차 전"과 "멈춤"을 가르는 기준 — 개장이 늦은 날은 10:05부터다. 휴장이면 null.
    firstComputeSlot: expectedComputeSlots(sessionFor(date))[0] ?? null,
    lastOkSlot: facts.lastOkSlot,
    lastFreshSlot: fresh.length ? fresh[fresh.length - 1].slot : null,
    oldestPendingAt: facts.oldestPendingAt,
    mockOk: kisIsMock(),
    calendarYearPresent: calendarHasYear(Number(date.slice(0, 4))),
  });
}
