#!/usr/bin/env bash
# 신호 감시자 — 5분 cron(signals.py와 별개 프로세스). hermes CLI를 쓰지 않고 curl로만 동작한다.
# 장애 = (계산 구간에서 마지막 성공 회차 12분 초과) | (계산 구간에서 외국인 수급 값 20분 넘게 그대로)
#      | (health 2회 연속 무응답) | (미전송 10분 초과) | (모의서버 아님).
# 상태가 바뀔 때만 Bot API로 직접 알린다: "🚨 신호 감시 멈춤: <이유>" / "✅ 신호 감시 복구".
# 계산 구간 밖(장 전·마감 뒤·휴장)이나 꺼짐 모드에서는 health가 답해도 상태를 바꾸지 않는다(15:25 거짓 "복구" 방지).
# 상태 파일: 1줄 = ok | down:<이유>, 2줄 = health 연속 무응답 횟수.
# 환경값(없으면 ~/.hermes/.env): STOCK_BASE_URL, SIGNALS_TOKEN, TELEGRAM_BOT_TOKEN, SIGNALS_CHAT_ID
# 테스트용: SIGNALS_WATCHDOG_STATE(상태 파일 경로), SIGNALS_WATCHDOG_DRY=1(전송 대신 출력)
set -u

STATE="${SIGNALS_WATCHDOG_STATE:-$HOME/.signals-watchdog.state}"
ENVF="$HOME/.hermes/.env"

env_get() {
  local v="${!1:-}"
  if [ -z "$v" ] && [ -f "$ENVF" ]; then
    v=$(grep -E "^$1=" "$ENVF" | tail -1 | cut -d= -f2- | sed -e "s/^[\"']//" -e "s/[\"']\$//")
  fi
  printf '%s' "$v"
}

BASE=$(env_get STOCK_BASE_URL); BASE="${BASE%/}"
TOKEN=$(env_get SIGNALS_TOKEN)

prev="ok"; misses=0
if [ -f "$STATE" ]; then
  prev=$(sed -n 1p "$STATE"); [ -n "$prev" ] || prev="ok"
  misses=$(sed -n 2p "$STATE"); case "$misses" in ''|*[!0-9]*) misses=0 ;; esac
fi

reason=""
body=$(curl -s -m 10 -f -H "Authorization: Bearer $TOKEN" "$BASE/api/signals/health") || body=""
if [ -z "$body" ]; then
  # 배포 재시작·순간 끊김 한 번으로 울리지 않게 2회 연속(약 10분)일 때만 장애로 본다.
  misses=$((misses + 1))
  if [ "$misses" -ge 2 ]; then reason="health 응답 없음"; else reason="__HOLD__"; fi
else
  misses=0
  # 판정은 python으로(시간 계산). 출력: 비어 있으면 정상, 아니면 이유. 어떤 예외든 "이상"으로 취급한다(fail closed).
  reason=$(printf '%s' "$body" | python3 -c '
import json, sys
from datetime import datetime, timezone, timedelta
try:
    h = json.load(sys.stdin)
    if not isinstance(h, dict):
        raise ValueError("not a dict")
    now = datetime.now(timezone.utc)
    def ts(s): return datetime.fromisoformat(s.replace("Z", "+00:00"))
    if h.get("mode") == "off":
        print("__HOLD__")  # 꺼 둔 동안은 감시하지 않는다(상태도 그대로)
        sys.exit()
    out = []
    compute = h.get("phase") == "compute"
    if compute:
        # firstComputeSlot이 없으면 개장+5분=09:05 KST로 가정(개장이 늦은 날은 서버가 값을 준다).
        first = h.get("firstComputeSlot")
        if first:
            first = ts(first)
        else:
            kst = now + timedelta(hours=9)
            first = datetime(kst.year, kst.month, kst.day, 9, 5, tzinfo=timezone.utc) - timedelta(hours=9)

        def older(key, minutes):
            # 첫 회차 전에는 값이 null이다 — 첫 계산 슬롯에서 같은 시간이 지나서야 멈춤으로 본다.
            v = h.get(key)
            return now - (ts(v) if v else first) > timedelta(minutes=minutes)

        if older("lastOkSlot", 12):
            out.append("마지막 성공 회차 12분 초과")
        # 회차는 성공해도 KIS 값이 멈춰 있으면 판단 불가(알림 0통인데 조용해 보임) — 따로 알린다.
        if older("lastFreshSlot", 20):
            out.append("외국인 수급 데이터 멈춤")
    if h.get("mockOk") is False:
        out.append("모의서버 아님(mockOk=false)")
    p = h.get("oldestPendingAt")
    if p and now - ts(p) > timedelta(minutes=10):
        out.append("미전송 알림 10분 초과")
    # 계산 구간 밖에서 이상이 없으면 판단을 보류한다 — 장애 상태에서 장이 끝났다고 "복구"라 하지 않게.
    print(", ".join(out) if out or compute else "__HOLD__")
except SystemExit:
    raise
except Exception:
    print("health 응답 이상")
') || reason="health 판정 실패"
fi

save() { printf '%s\n%s\n' "$1" "$misses" > "$STATE"; }
if [ "$reason" = "__HOLD__" ]; then save "$prev"; exit 0; fi
if [ -n "$reason" ]; then now_state="down:$reason"; else now_state="ok"; fi

notify() {
  if [ "${SIGNALS_WATCHDOG_DRY:-}" = "1" ]; then echo "$1"; return 0; fi
  curl -s -f -m 10 -o /dev/null -X POST "https://api.telegram.org/bot$(env_get TELEGRAM_BOT_TOKEN)/sendMessage" \
    --data-urlencode "chat_id=$(env_get SIGNALS_CHAT_ID)" --data-urlencode "text=$1" && return 0
  # 4xx·5xx·무응답이면 보낸 것으로 치지 않는다(상태 파일이 안 바뀌어 다음 회차에 재시도). 토큰은 남기지 않는다.
  mkdir -p "$HOME/logs" && echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) watchdog 텔레그램 전송 실패" >> "$HOME/logs/signals.log"
  return 1
}

# 이유 문구가 조금 바뀌어도(예: 둘 다 → 하나) 계속 장애면 다시 울리지 않는다: 장애/정상 여부만 비교.
# 알림 전송이 실패하면 이전 상태를 남겨 다음 회차에 다시 시도한다(무응답 횟수는 항상 저장).
case "$prev:$now_state" in
  ok:down:*) if notify "🚨 신호 감시 멈춤: $reason"; then save "$now_state"; else save "$prev"; fi ;;
  down:*:ok) if notify "✅ 신호 감시 복구"; then save "$now_state"; else save "$prev"; fi ;;
  down:*:down:*) save "$now_state" ;;
  *) save "$now_state" ;;
esac
exit 0
