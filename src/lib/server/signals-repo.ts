// 장중 시장 신호 Postgres 저장소(회차·사건·발송함). 서버 전용 — DATABASE_URL 풀만 받는다.
// 슬롯은 ISO UTC 문자열로 주고받는다: pg는 timestamptz를 Date로 주므로 여기서 한 번에 되돌린다.
import type { Queryable } from "./db";
import type { Grade, Incident } from "../signals/engine";
import type { RoundRecord } from "../signals/types";

const iso = (v: unknown): string => new Date(v as Date | string).toISOString();

/** 같은 슬롯을 먼저 잡은 쪽만 true — 기본키 충돌로 이중 실행(cron 재시도)을 막는다. */
export async function claimRound(
  q: Queryable, slot: string, date: string, kind: "compute" | "close"
): Promise<boolean> {
  const r = await q.query(
    `insert into signal_rounds (slot_kst, trading_date_kst, kind, status)
     values ($1, $2, $3, 'running') on conflict (slot_kst) do nothing`,
    [slot, date, kind]
  );
  return (r.rowCount ?? 0) > 0;
}

/** 죽은 실행이 running으로 남아 다음 회차를 막지 않게, 90초 넘은 running은 실패로 돌린다. */
export async function failStaleRunning(q: Queryable, now: Date): Promise<number> {
  const r = await q.query(
    `update signal_rounds set status = 'failed', finished_at = $1::timestamptz
     where status = 'running' and started_at < $1::timestamptz - interval '90 seconds'`,
    [now.toISOString()]
  );
  return r.rowCount ?? 0;
}

export async function finishRound(
  q: Queryable, slot: string, status: "ok" | "failed" | "unavailable", data: RoundRecord["data"]
): Promise<void> {
  await q.query(
    `update signal_rounds set status = $2, finished_at = now(), data = $3::jsonb where slot_kst = $1`,
    [slot, status, JSON.stringify(data)]
  );
}

/** running은 엔진 입력에서 뺀다(아직 값이 없는 회차). */
export async function listRounds(q: Queryable, date: string): Promise<RoundRecord[]> {
  const { rows } = await q.query(
    `select slot_kst, kind, status, data from signal_rounds
     where trading_date_kst = $1 and status <> 'running' order by slot_kst asc`,
    [date]
  );
  return rows.map((r) => ({
    slot: iso(r.slot_kst),
    kind: r.kind as RoundRecord["kind"],
    status: r.status as RoundRecord["status"],
    data: (r.data ?? {}) as RoundRecord["data"],
  }));
}

/** 등급·구성원·종료 시각은 갱신하되 explained_at은 건드리지 않는다(설명을 두 번 띄우지 않게). */
export async function upsertIncident(q: Queryable, inc: Incident, date: string): Promise<void> {
  await q.query(
    `insert into signal_incidents (key, trading_date_kst, opened_at, closes_at, grade, members)
     values ($1, $2, $3, $4, $5, $6::jsonb)
     on conflict (key) do update
       set grade = excluded.grade, members = excluded.members, closes_at = excluded.closes_at`,
    [inc.key, date, inc.openedAt, inc.closesAt, inc.grade, JSON.stringify(inc.members)]
  );
}

/** id는 (사건, 등급)에서 정해지므로 재시도해도 같은 id — 중복이면 false. */
export async function insertAlert(
  q: Queryable,
  a: { incidentKey: string; grade: Grade; text: string; status: "shadow" | "pending"; slot: string }
): Promise<boolean> {
  const r = await q.query(
    `insert into signal_alerts (id, incident_key, grade, slot_kst, text, status)
     values ($1, $2, $3, $4, $5, $6) on conflict (incident_key, grade) do nothing`,
    [`${a.incidentKey}:${a.grade}`, a.incidentKey, a.grade, a.slot, a.text, a.status]
  );
  return (r.rowCount ?? 0) > 0;
}

export async function listPending(q: Queryable): Promise<{ id: string; text: string; createdAt: string }[]> {
  const { rows } = await q.query(
    `select id, text, created_at from signal_alerts where status = 'pending' order by created_at asc`
  );
  return rows.map((r) => ({ id: String(r.id), text: String(r.text), createdAt: iso(r.created_at) }));
}

/** 지연 = 발송 시각 − 알림을 낸 회차. pending만 sent로 바꿔 재ack가 값을 덮지 않게 한다. */
export async function ackAlerts(
  q: Queryable, acks: { id: string; messageId: number }[], now: Date
): Promise<number> {
  let n = 0;
  for (const a of acks) {
    const r = await q.query(
      `update signal_alerts
       set status = 'sent', message_id = $2, sent_at = $3::timestamptz,
           latency_ms = round(extract(epoch from ($3::timestamptz - slot_kst)) * 1000)::int
       where id = $1 and status = 'pending'`,
      [a.id, a.messageId, now.toISOString()]
    );
    n += r.rowCount ?? 0;
  }
  return n;
}

/** 장이 끝난 날의 미전송은 더 보내지 않는다(다음 날 아침에 낡은 알림이 가면 오해). */
export async function expirePending(q: Queryable, date: string): Promise<number> {
  const r = await q.query(
    `update signal_alerts set status = 'expired'
     where status = 'pending'
       and incident_key in (select key from signal_incidents where trading_date_kst = $1)`,
    [date]
  );
  return r.rowCount ?? 0;
}

/** 오늘 개장일(KST) 문자열 — claimExplain이 "오늘"을 DB 시간대에 맡기지 않게. */
function kstDate(d: Date): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" }).format(d);
}

/** 한 문장 UPDATE … skip locked: 동시에 두 번 불려도 같은 사건을 둘이 잡지 못한다. */
export async function claimExplain(
  q: Queryable, now: Date
): Promise<{ incidentKey: string; grade: Grade; openedAt: string; members: Incident["members"] } | null> {
  const { rows } = await q.query(
    `update signal_incidents set explained_at = $1::timestamptz
     where key = (
       select key from signal_incidents
       where trading_date_kst = $2 and grade in ('orange','red') and explained_at is null
         and opened_at >= $1::timestamptz - interval '30 minutes'
       order by opened_at desc limit 1
       for update skip locked)
     returning key, grade, opened_at, members`,
    [now.toISOString(), kstDate(now)]
  );
  const r = rows[0];
  if (!r) return null;
  return {
    incidentKey: String(r.key),
    grade: r.grade as Grade,
    openedAt: iso(r.opened_at),
    members: (r.members ?? []) as Incident["members"],
  };
}

export async function healthFacts(
  q: Queryable, date: string
): Promise<{ lastOkSlot: string | null; oldestPendingAt: string | null }> {
  const { rows } = await q.query(
    `select
       (select max(slot_kst) from signal_rounds where trading_date_kst = $1 and status = 'ok') as last_ok,
       (select min(created_at) from signal_alerts where status = 'pending') as oldest_pending`,
    [date]
  );
  const r = rows[0] ?? {};
  return {
    lastOkSlot: r.last_ok ? iso(r.last_ok) : null,
    oldestPendingAt: r.oldest_pending ? iso(r.oldest_pending) : null,
  };
}

export async function listAlertsForDate(
  q: Queryable, date: string
): Promise<{ text: string; status: string; latencyMs: number | null }[]> {
  const { rows } = await q.query(
    `select a.text, a.status, a.latency_ms from signal_alerts a
     join signal_incidents i on i.key = a.incident_key
     where i.trading_date_kst = $1 order by a.slot_kst asc, a.created_at asc`,
    [date]
  );
  return rows.map((r) => ({
    text: String(r.text),
    status: String(r.status),
    latencyMs: r.latency_ms === null || r.latency_ms === undefined ? null : Number(r.latency_ms),
  }));
}

/** 이전 거래일의 미전송은 다음 날 아침에 나가면 안 된다 — check가 pending을 돌려주기 전에 먼저 만료시킨다. */
export async function expirePendingBefore(q: Queryable, date: string): Promise<number> {
  const r = await q.query(
    `update signal_alerts set status = 'expired'
     where status = 'pending'
       and incident_key in (select key from signal_incidents where trading_date_kst < $1)`,
    [date]
  );
  return r.rowCount ?? 0;
}

/** 읽기 전용: claimExplain이 잡을 수 있는 사건이 있는가(같은 조건, explained_at을 쓰지 않는다). */
export async function hasExplainable(q: Queryable, now: Date, date: string): Promise<boolean> {
  const { rows } = await q.query(
    `select 1 from signal_incidents
     where trading_date_kst = $2 and grade in ('orange','red') and explained_at is null
       and opened_at >= $1::timestamptz - interval '30 minutes'
     limit 1`,
    [now.toISOString(), date]
  );
  return rows.length > 0;
}

/** 읽기 전용: 회차가 하나라도 기록된 가장 최근 거래일(YYYY-MM-DD). 꺼짐 n일째 계산의 기준점. */
export async function lastRoundDate(q: Queryable): Promise<string | null> {
  const { rows } = await q.query(
    `select to_char(max(trading_date_kst), 'YYYY-MM-DD') as d from signal_rounds`
  );
  const d = rows[0]?.d;
  return d ? String(d) : null;
}
