// 쌓인 장중 신호 회차를 다른 기준값으로 다시 돌린다(2주 shadow 뒤 기준값 조정용). DB만 읽고 알림은 보내지 않는다.
//   npm run signals:replay -- --from 2026-12-01 --to 2026-12-07 [--thresholds data/thresholds.json]
// --thresholds 파일은 DEFAULT_THRESHOLDS를 덮는 부분 JSON이다(없는 키는 기본값).
import { readFileSync } from "node:fs";
import { getPool } from "../src/lib/server/db";
import { listRounds } from "../src/lib/server/signals-repo";
import { replayDays } from "../src/lib/signals/replay";
import type { RoundRecord } from "../src/lib/signals/types";
import { DEFAULT_THRESHOLDS, type Thresholds } from "../src/lib/signals/thresholds";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  if (i < 0) return undefined;
  const v = process.argv[i + 1];
  if (!v || v.startsWith("--")) fail(`${name} 값이 없습니다`);
  return v;
}

/** from..to 사이 날짜(YYYY-MM-DD, 양 끝 포함). 날짜 산술은 UTC로 해도 달력 날짜는 같다. */
function dateRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += DAY_MS) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

/** 파일 내용을 기본값 위에 얹는다. 모르는 키는 오타일 가능성이 커서 거부한다. */
function loadThresholds(file: string): Thresholds {
  const partial = JSON.parse(readFileSync(file, "utf8")) as Partial<Thresholds>;
  const unknown = Object.keys(partial).filter((k) => !(k in DEFAULT_THRESHOLDS));
  if (unknown.length) fail(`알 수 없는 기준값 키: ${unknown.join(", ")}`);
  return { ...DEFAULT_THRESHOLDS, ...partial };
}

async function main() {
  const from = argValue("--from");
  const to = argValue("--to");
  if (!from || !to || !DATE_RE.test(from) || !DATE_RE.test(to)) {
    fail("사용법: npm run signals:replay -- --from YYYY-MM-DD --to YYYY-MM-DD [--thresholds file.json]");
  }
  if (from > to) fail("--from이 --to보다 늦습니다");

  const thFile = argValue("--thresholds");
  const th = thFile ? loadThresholds(thFile) : DEFAULT_THRESHOLDS;

  const pool = getPool();
  if (!pool) fail("DATABASE_URL이 없습니다(.env.local 확인)");

  try {
    const days: { date: string; rounds: RoundRecord[] }[] = [];
    for (const date of dateRange(from, to)) {
      const rounds = await listRounds(pool, date);
      if (rounds.length) days.push({ date, rounds });
    }
    if (!days.length) {
      console.log(`${from}~${to} 구간에 저장된 회차가 없습니다.`);
      return;
    }

    for (const day of replayDays(days, th)) {
      console.log(`== ${day.date} ==`);
      if (!day.alerts.length) console.log("알림 없음");
      for (const text of day.alerts) console.log(`${text}\n`);
      console.log("극단값:");
      for (const [id, e] of Object.entries(day.extremes)) {
        const hm = new Date(e.slot).toLocaleTimeString("ko-KR", { timeZone: "Asia/Seoul", hour12: false, hour: "2-digit", minute: "2-digit" });
        console.log(`· ${id} ${Math.round(e.value)} @${hm}`);
      }
      console.log("");
    }
  } finally {
    await pool.end();
  }
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
