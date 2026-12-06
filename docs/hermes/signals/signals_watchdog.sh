#!/usr/bin/env bash
# 신호 감시자 — 5분 cron(signals.py와 별개 프로세스). hermes CLI를 쓰지 않고 curl로만 동작한다.
# 장애 = (계산 구간에서 마지막 성공 회차 12분 초과) | (health 무응답) | (미전송 10분 초과).
# 상태가 바뀔 때만 Bot API로 직접 알린다: "🚨 신호 감시 멈춤: <이유>" / "✅ 신호 감시 복구".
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

reason=""
body=$(curl -s -m 10 -f -H "Authorization: Bearer $TOKEN" "$BASE/api/signals/health") || body=""
if [ -z "$body" ]; then
  reason="health 응답 없음"
else
  # 판정은 python으로(시간 계산). 출력: 비어 있으면 정상, 아니면 이유.
  reason=$(printf '%s' "$body" | python3 -c '
import json, sys
from datetime import datetime, timezone, timedelta
try:
    h = json.load(sys.stdin)
except Exception:
    print("health 응답 이상"); sys.exit()
now = datetime.now(timezone.utc)
def ts(s): return datetime.fromisoformat(s.replace("Z", "+00:00"))
if h.get("mode") == "off":
    sys.exit()  # 꺼 둔 동안은 감시하지 않는다
out = []
if h.get("phase") == "compute":
    last = h.get("lastOkSlot")
    if not last or now - ts(last) > timedelta(minutes=12):
        out.append("마지막 성공 회차 12분 초과")
p = h.get("oldestPendingAt")
if p and now - ts(p) > timedelta(minutes=10):
    out.append("미전송 알림 10분 초과")
print(", ".join(out))
')
fi

prev="ok"; [ -f "$STATE" ] && prev=$(cat "$STATE")
if [ -n "$reason" ]; then now_state="down:$reason"; else now_state="ok"; fi

notify() {
  if [ "${SIGNALS_WATCHDOG_DRY:-}" = "1" ]; then echo "$1"; return 0; fi
  curl -s -m 10 -o /dev/null -X POST "https://api.telegram.org/bot$(env_get TELEGRAM_BOT_TOKEN)/sendMessage" \
    --data-urlencode "chat_id=$(env_get SIGNALS_CHAT_ID)" --data-urlencode "text=$1"
}

# 이유 문구가 조금 바뀌어도(예: 둘 다 → 하나) 계속 장애면 다시 울리지 않는다: 장애/정상 여부만 비교.
case "$prev:$now_state" in
  ok:down:*) notify "🚨 신호 감시 멈춤: $reason" && printf '%s' "$now_state" > "$STATE" ;;
  down:*:ok) notify "✅ 신호 감시 복구" && printf '%s' "$now_state" > "$STATE" ;;
  down:*:down:*) printf '%s' "$now_state" > "$STATE" ;;
  *) [ -f "$STATE" ] || printf '%s' "$now_state" > "$STATE" ;;
esac
exit 0
