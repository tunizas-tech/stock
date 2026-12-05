// 장중 시장 신호 한 회차(설계 §5). 5분마다 서버 cron이 부른다.
// 순서가 곧 안전장치다: 모드 → 모의서버 강제(수집 전에) → DB → 낡은 running 정리 → 슬롯 → 선점 → 수집 → 평가·저장.
// 미들웨어가 SIGNALS_TOKEN을 검사하지만 여기서도 토큰 유무를 다시 본다(매처가 바뀌어도 문은 닫혀 있게).
import { NextResponse } from "next/server";
import { getPool } from "@/lib/server/db";
import {
  claimRound, expirePending, expirePendingBefore, failStaleRunning, finishRound,
  hasExplainable, insertAlert, listPending, listRounds, upsertIncident,
} from "@/lib/server/signals-repo";
import { kisBase, kisIsMock, signalsMode } from "@/lib/server/signals-env";
import { collectRound } from "@/lib/signals/collect";
import { phaseOf, sessionFor, slotOf } from "@/lib/signals/session";
import { evaluateDay } from "@/lib/signals/engine";
import { DEFAULT_THRESHOLDS } from "@/lib/signals/thresholds";
import { formatAlert } from "@/lib/signals/format";
import { todayKst } from "@/lib/kst";
import type { RoundRecord } from "@/lib/signals/types";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CHECK_TIMEOUT_MS = 60_000;

export async function POST(): Promise<NextResponse> {
  if (!process.env.SIGNALS_TOKEN) return NextResponse.json({ error: "SIGNALS_TOKEN 미설정" }, { status: 503 });

  const mode = signalsMode();
  if (mode === "off") return NextResponse.json({ mode, pending: [] });

  // 운영에서 모의서버가 아니면 수집 코드에 닿기 전에 끊는다 — KIS_BASE_URL 누락이 실전 서버 호출이 되지 않게.
  if (process.env.NODE_ENV === "production" && !kisIsMock()) {
    return NextResponse.json({ error: "운영은 KIS 모의서버(openapivts)만 허용" }, { status: 503 });
  }
  const pool = getPool();
  if (!pool) return NextResponse.json({ error: "DATABASE_URL 미설정" }, { status: 503 });

  const now = new Date();
  await failStaleRunning(pool, now);

  const date = todayKst(now);
  const slot = slotOf(now);
  const phase = phaseOf(slot, sessionFor(date));
  // 이전 거래일의 미전송은 어떤 응답으로도 다음 날 아침에 나가지 않게 먼저 만료시킨다.
  await expirePendingBefore(pool, date);

  if (phase === "before" || phase === "after") {
    return NextResponse.json({ mode, phase, pending: await listPending(pool) });
  }

  const kind = phase === "close_record" ? "close" : "compute";
  if (!(await claimRound(pool, slot, date, kind))) {
    return NextResponse.json({ error: "이미 처리한 슬롯", mode, phase, pending: await listPending(pool) }, { status: 409 });
  }

  const appKey = process.env.KIS_APP_KEY ?? "";
  const appSecret = process.env.KIS_APP_SECRET ?? "";
  let data: RoundRecord["data"] = {};
  let status: "ok" | "failed" | "unavailable" = "failed";
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    data = await Promise.race([
      collectRound({ fetchImpl: fetch, kis: { base: kisBase(), appKey, appSecret } }),
      new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error("timeout")), CHECK_TIMEOUT_MS); }),
    ]);
    // 외국인 현물이 없으면 이 회차로는 수급 판단을 못 한다 — failed와 구분해 unavailable로 남긴다.
    status = data.frgnSpot?.ok ? "ok" : "unavailable";
  } catch {
    data = {};
    status = "failed";
  } finally {
    clearTimeout(timer);
  }
  await finishRound(pool, slot, status, data);

  if (phase === "close_record") {
    await expirePending(pool, date);
    return NextResponse.json({ mode, phase, round: status, pending: await listPending(pool), explainNeeded: false });
  }

  const rounds = await listRounds(pool, date);
  const day = evaluateDay(date, rounds, DEFAULT_THRESHOLDS);
  for (const inc of day.incidents) await upsertIncident(pool, inc, date);

  // 번호는 등급이 있는 사건만 시간순으로 센다(알림 문구의 "n번째 사건").
  const graded = day.incidents
    .filter((i) => i.grade !== null)
    .sort((a, b) => Date.parse(a.openedAt) - Date.parse(b.openedAt));
  for (const ev of day.alerts) {
    const idx = graded.findIndex((i) => i.key === ev.incidentKey);
    if (idx < 0) continue;
    const text = formatAlert(ev, graded[idx], day, rounds, idx + 1, DEFAULT_THRESHOLDS);
    // insertAlert가 (사건, 등급)으로 멱등이라 매 회차 전부 넣어도 새 것만 들어간다.
    await insertAlert(pool, {
      incidentKey: ev.incidentKey, grade: ev.grade, text, slot: ev.slot,
      status: mode === "live" ? "pending" : "shadow",
    });
  }

  return NextResponse.json({
    mode, phase, round: status,
    pending: await listPending(pool),
    explainNeeded: await hasExplainable(pool, now, date),
  });
}
