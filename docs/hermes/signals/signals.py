#!/usr/bin/env python3
"""장중 시장 신호 서버 스크립트 (OCI 호스트에서 cron이 부른다).

  signals.py check     # 5분마다: POST /check → 밀린 알림 텔레그램 전송 → 성공분 ack → 필요하면 원인 설명 작업 실행
  signals.py summary   # 마감 후 1회: GET /summary → 텔레그램 1통

성공하면 stdout은 비어 있다(cron 메일·로그가 쌓이지 않게). 실패는 ~/logs/signals.log 에 한 줄.
환경값(없으면 ~/.hermes/.env): STOCK_BASE_URL, SIGNALS_TOKEN, TELEGRAM_BOT_TOKEN,
  SIGNALS_CHAT_ID, SIGNALS_EXPLAIN_JOB_ID
서버 배치: ~/.hermes/signals/signals.py (표준 라이브러리만 쓴다. 설치 절차는 README.md)
"""
import json
import os
import subprocess
import sys
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

DELAY_AFTER = timedelta(minutes=30)  # 이보다 오래 밀린 알림은 "(지연)"을 앞에 붙인다
CHECK_TIMEOUT = 70  # 서버 check 전체 제한 60초 + 여유


def load_env(key):
    v = os.environ.get(key)
    if v:
        return v.strip()
    env = Path.home() / ".hermes" / ".env"
    if env.exists():
        for line in env.read_text(encoding="utf-8").splitlines():
            if line.startswith(f"{key}="):
                v = line.split("=", 1)[1].strip().strip('"').strip("'")
    return v or ""


def log_line(msg):
    # 토큰이 섞이지 않게 호출부에서 메시지를 만든다(예외 문자열에 URL이 들어가지 않도록 타입 이름만 남김).
    p = Path.home() / "logs"
    p.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    with open(p / "signals.log", "a", encoding="utf-8") as f:
        f.write(f"{stamp} {msg}\n")


def parse_iso(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def run_check(check, send, ack, trigger, log, now):
    """네트워크를 주입받는 본체. check()는 응답 JSON(200·409 모두), send(text)는 message_id를 돌려준다."""
    try:
        resp = check()
    except Exception as e:  # noqa: BLE001
        log(f"check 실패: {type(e).__name__}")
        return
    if not isinstance(resp, dict) or "pending" not in resp:
        log(f"check 응답 이상: {str(resp)[:80] if not isinstance(resp, dict) else resp.get('error', '?')}")
        return

    acks = []
    for item in resp.get("pending", []):
        # 항목 하나가 이상해도(필드 누락 등) 이미 보낸 것의 ack를 잃지 않게 본문 전체를 per-item try로 감싼다.
        try:
            text = item["text"]
            try:
                if now - parse_iso(item["createdAt"]) > DELAY_AFTER:
                    text = "(지연) " + text
            except (KeyError, ValueError):
                pass
            acks.append({"id": item["id"], "messageId": send(text)})
        except Exception as e:  # noqa: BLE001
            # 보내지 못한 것은 ack하지 않는다 — pending으로 남아 다음 회차에 다시 시도된다.
            log(f"전송 실패: {type(e).__name__}")
    if acks:
        try:
            ack(acks)
        except Exception as e:  # noqa: BLE001
            log(f"ack 실패: {type(e).__name__}")
    if resp.get("explainNeeded"):
        try:
            trigger()
        except Exception as e:  # noqa: BLE001
            log(f"원인 설명 실행 실패: {type(e).__name__}")


def run_summary(fetch, send, log):
    """fetch()는 (status, body). 204 = 휴장일이라 보낼 것 없음(정상 종료). 0=성공·없음, 1=실패."""
    try:
        status, body = fetch()
        if status == 204:
            return 0
        if status != 200 or not body or not body.get("text"):
            raise RuntimeError(f"summary http {status}")
        send(body["text"])
    except Exception as e:  # noqa: BLE001
        log(f"summary 실패: {type(e).__name__}")
        return 1
    return 0


def _http(method, url, token=None, body=None, timeout=15):
    """(status, parsed json|None). 409처럼 본문이 있는 오류 상태도 돌려준다."""
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    if body is not None:
        req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw) if raw else None
        except ValueError:
            return e.code, None


def _base():
    return load_env("STOCK_BASE_URL").rstrip("/")


def telegram_send(text):
    token, chat = load_env("TELEGRAM_BOT_TOKEN"), load_env("SIGNALS_CHAT_ID")
    if not token or not chat:
        raise RuntimeError("telegram env missing")
    status, body = _http("POST", f"https://api.telegram.org/bot{token}/sendMessage",
                         body={"chat_id": chat, "text": text, "disable_web_page_preview": True})
    if status != 200 or not body or not body.get("ok"):
        raise RuntimeError(f"telegram http {status}")
    return int(body["result"]["message_id"])


def trigger_explain():
    """원인 설명 작업을 떼어 내서 실행 — check가 LLM 호출을 기다리지 않게 한다."""
    job = load_env("SIGNALS_EXPLAIN_JOB_ID")
    if not job:
        raise RuntimeError("SIGNALS_EXPLAIN_JOB_ID missing")
    hermes = str(Path.home() / ".local" / "bin" / "hermes")
    subprocess.Popen([hermes, "cron", "run", job], stdin=subprocess.DEVNULL,
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)


def main(argv):
    cmd = argv[1] if len(argv) > 1 else ""
    token = load_env("SIGNALS_TOKEN")
    if cmd == "check":
        def check():
            return _http("POST", f"{_base()}/api/signals/check", token, timeout=CHECK_TIMEOUT)[1]

        def ack(acks):
            status, _ = _http("POST", f"{_base()}/api/signals/ack", token, {"acks": acks})
            if status != 200:
                raise RuntimeError(f"ack http {status}")

        run_check(check, telegram_send, ack, trigger_explain, log_line, datetime.now(timezone.utc))
        return 0
    if cmd == "summary":
        return run_summary(lambda: _http("GET", f"{_base()}/api/signals/summary", token),
                           telegram_send, log_line)
    print("usage: signals.py check|summary", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
