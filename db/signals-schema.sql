-- 장중 시장 신호 스키마. Coolify PostgreSQL에 1회 적용 — news-schema.sql과 같은 DB.
-- 적용 순서: news → journal → portfolio → signals, 반드시 앱 배포 전에(저장소가 첫 요청부터 이 표를 쓴다).
-- signal_states 표는 두지 않는다: 엔진이 그날 signal_rounds 전체로 상태·사건을 매번 다시 계산한다.
-- 시각은 전부 timestamptz(슬롯은 ISO UTC로 왕복), 거래일은 KST 기준 date.
-- 행 <-> 도메인 변환은 src/lib/server/signals-repo.ts 한 곳에서만 한다.
create table if not exists signal_rounds (
  slot_kst         timestamptz primary key,                    -- 회차 슬롯 시작; 기본키가 같은 회차 이중 실행을 막는다
  trading_date_kst date not null,
  kind             text not null check (kind in ('compute','close')),
  status           text not null check (status in ('running','ok','failed','unavailable')),
  started_at       timestamptz not null default now(),
  finished_at      timestamptz,
  data             jsonb not null default '{}'::jsonb
);
create index if not exists signal_rounds_date_idx on signal_rounds (trading_date_kst, slot_kst);

create table if not exists signal_incidents (
  key              text primary key,                           -- `${date}#${anchorSlot}`
  trading_date_kst date not null,
  opened_at        timestamptz not null,
  closes_at        timestamptz not null,
  grade            text check (grade in ('yellow','orange','red')),
  members          jsonb not null default '[]'::jsonb,
  explained_at     timestamptz                                 -- 원인 설명 작업을 이미 띄웠는지(한 번만)
);
create index if not exists signal_incidents_date_idx on signal_incidents (trading_date_kst, opened_at);

create table if not exists signal_alerts (
  id            text primary key,                              -- `${incident_key}:${grade}` (재시도해도 중복 불가)
  incident_key  text not null references signal_incidents (key),
  grade         text not null check (grade in ('yellow','orange','red')),
  slot_kst      timestamptz not null,                          -- 알림을 낸 회차(지연 측정 기준)
  text          text not null,
  status        text not null check (status in ('shadow','pending','sent','expired')),
  created_at    timestamptz not null default now(),
  sent_at       timestamptz,
  message_id    bigint,
  latency_ms    int,
  unique (incident_key, grade)
);
create index if not exists signal_alerts_pending_idx on signal_alerts (created_at) where status = 'pending';
