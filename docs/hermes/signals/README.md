# 장중 시장 신호 알림 — 서버 설치·운영 절차

설계: `docs/superpowers/specs/2026-12-04-market-signal-alerts-design.md`.
5분마다 호스트 crontab이 `signals.py check`를 돌려 앱 `/api/signals/check`를 부르고, 새 알림을 텔레그램 전용 그룹으로 보낸다.
Hermes는 원인 설명(`signals-explain`) 한 가지만 맡는다. 값은 화면·파일·채팅에 남기지 않는다.

## 배포 순서 (한눈에)

스키마 → Coolify 환경변수 → push(자동배포) → 호스트 스크립트·`.env` → 원인 설명 작업 → crontab → 다음 거래일 확인 → 2주 그림자 → `signals:replay` → `SIGNALS_MODE=live`.

## 1. 스키마 (앱 배포 전)

순서는 news → journal → portfolio → signals. 앞의 셋은 이미 들어가 있으면 건너뛴다(전부 멱등).

```bash
psql "$DATABASE_URL" -f db/news-schema.sql
psql "$DATABASE_URL" -f db/journal-schema.sql
psql "$DATABASE_URL" -f db/portfolio-schema.sql
psql "$DATABASE_URL" -f db/signals-schema.sql
```

스키마 없이 새 이미지를 올리면 `/api/signals/*`가 500이다. 스키마가 항상 먼저.

## 2. Coolify 환경변수

| 변수 | 값 |
|---|---|
| `SIGNALS_TOKEN` | `openssl rand -hex 32` (check·ack·summary·health) |
| `SIGNALS_EXPLAIN_TOKEN` | `openssl rand -hex 32` (explain-claim 하나만). `AGENT_TOKEN`·`SIGNALS_TOKEN`과 다른 값 |
| `SIGNALS_MODE` | `shadow` (기본값. 알림을 만들되 보내지 않고 기록만) |

- 토큰은 화면에 찍지 않는다. 서버에서 `~/set-kis.sh`처럼 "값은 화면·파일에 안 남김" 방식(생성 후 변수로만 들고 있다가 Coolify API로 넣고 같은 값을 `~/.hermes/.env`에 쓴다)으로 처리한다. `echo`·`cat`으로 확인하지 말 것.
- 운영에서 `KIS_BASE_URL`에 `openapivts`가 없으면 `check`가 503으로 거부한다(주문 가능한 실전 서버에 붙는 사고 방지). 이미 모의투자 값이면 그대로 둔다.

## 3. 앱 배포

main 병합 후 `git push origin main` → 웹훅 자동 배포. (수동: `capi POST "/deploy?uuid=zwdzpbgnxgvhzijsvbi81tn9"`)
배포 후 아직 호스트 설정 전이므로 `SIGNALS_TOKEN`으로 `GET /api/signals/health`만 먼저 열어 본다(200이면 스키마·토큰 정상).

## 4. 서버 호스트 설치

```bash
mkdir -p ~/.hermes/signals ~/.hermes/scripts ~/logs
cp docs/hermes/signals/signals.py docs/hermes/signals/signals_watchdog.sh ~/.hermes/signals/
cp docs/hermes/signals/AGENTS.md ~/.hermes/signals/AGENTS.md
cp docs/hermes/signals/explain_input.py ~/.hermes/scripts/explain_input.py
```

`~/.hermes/.env`에 추가(없는 키만. 편집 전 `cp ~/.hermes/.env ~/.hermes/.env.bak-$(date +%Y%m%d)`):

| 키 | 설명 |
|---|---|
| `STOCK_BASE_URL` | 이미 있음(아침 후보 검토와 공용) |
| `SIGNALS_TOKEN` | 2절과 같은 값 |
| `SIGNALS_EXPLAIN_TOKEN` | 2절과 같은 값 |
| `TELEGRAM_BOT_TOKEN` | 이미 있음(기존 봇 재사용) |
| `SIGNALS_CHAT_ID` | 전용 그룹 chat id. 예: `-5471175529`. 그룹이 슈퍼그룹으로 바뀌면 새 `-100…` id가 되므로 알림이 멈추면 id를 다시 확인 |
| `SIGNALS_EXPLAIN_JOB_ID` | 5절에서 만든 작업 id |

값은 `read -rs` 로 받아 `>>` 로 붙이는 식으로 넣고 화면에 되비치지 않는다. gateway는 매 턴 `.env`를 다시 읽으므로 재시작은 필요 없다.

## 5. Hermes 원인 설명 작업

```bash
hermes cron create "0 3 1 1 *" "장중 신호 원인 추정을 작성하라" \
  --name signals-explain --script explain_input.py \
  --deliver telegram:<SIGNALS_CHAT_ID> --workdir /home/ubuntu/.hermes/signals
```

- `"0 3 1 1 *"`은 사실상 수동 실행용 자리표시다(2월 31일 같은 스케줄은 거부됨). 실제 실행은 `signals.py`가 새 🟠·🔴 사건에서 `hermes cron run <id>`로 깨운다.
- 도구 제한: `~/.hermes/cron/jobs.json`을 백업(`cp … jobs.json.bak-$(date +%Y%m%d)`)한 뒤 그 작업에 `"enabled_toolsets": ["search"]`를 넣는다(search = web_search만. cron은 cronjob·messaging·clarify를 항상 끈다). 확인: `hermes cron list`.
- 만들어진 작업 id를 `SIGNALS_EXPLAIN_JOB_ID`로 `.env`에 넣는다.
- `explain_input.py`가 `{"wakeAgent": false}`를 출력하면(설명할 사건 없음, 모드 off 포함) Hermes는 LLM을 부르지 않고 아무것도 보내지 않는다(2026-12-07 확인).

## 6. 호스트 crontab

서버 시간대는 KST. `check`는 `flock`으로 겹침을 막는다. 16시까지 포함한 것은 수능일처럼 마감이 늦는 날(16:30)을 위해서다.

```
*/5 9-16 * * 1-5  flock -n /tmp/signals-check.lock python3 ~/.hermes/signals/signals.py check
40 15 * * 1-5     python3 ~/.hermes/signals/signals.py summary
*/5 9-16 * * 1-5  bash ~/.hermes/signals/signals_watchdog.sh
```

로그: `~/logs/signals.log`(실패만 한 줄씩, 정상이면 비어 있음). 감시자 상태 파일: `~/.signals-watchdog.state`.

## 7. 첫 거래일 확인

- 15:40 요약이 전용 그룹에 도착.
- `GET /api/signals/health`(Bearer `SIGNALS_TOKEN`)의 `lastOkSlot`이 최근 회차를 가리킨다. `firstComputeSlot`은 그날 첫 계산 회차.
- 감시자 복구 알림 시험: 앱 health를 막지 말고 `~/.signals-watchdog.state`를 장애 상태로 바꿔 "✅ 신호 감시 복구" 1통이 오는지 본다.
- shadow 중에는 사건 알림이 가지 않는다(기록만). 요약에서 사건 수를 본다.

## 8. 2주 그림자 → 라이브

2주 뒤 `npm run signals:replay`로 기준값(상수 한 곳)을 조정한다. 문제 없으면 Coolify에서 `SIGNALS_MODE=live`로 바꾸고 재배포. 되돌릴 때는 `shadow`.

## 9. 끄기

Coolify에서 `SIGNALS_MODE=off` 후 재배포. check는 계산을 멈추고 원인 설명(explain-claim)도 204를 돌려 LLM 호출이 함께 멈춘다. crontab을 지울 필요 없음. 꺼짐은 요약에 "꺼짐 n일째"로 표시된다.

## 10. 매년 12월 — 달력 갱신

KIS 모의투자 서버는 휴장일 API(`chk-holiday`)가 없다("모의투자 TR 이 아닙니다"). 그래서 `src/lib/signals/krx-calendar.json`을 매년 12월에 다음 해 것으로 직접 늘린다. 연도가 비면 health·요약이 경고한다.

- 평일 휴장일은 실전 키의 휴장일 API로 교차 확인(2027년분은 2026-12-07 실전 키로 확인).
- 개장일 지연·수능일 같은 `open`/`close` 변경 시각은 그 API에 없으니 KRX 공지로 따로 확인해 넣는다.
- 갱신 후 `npx vitest run`(달력 테스트) → 커밋 → push.

## 원본 수정 시

`docs/hermes/signals/*`를 고치면 4·5절의 복사를 다시 해야 서버에 반영된다.
