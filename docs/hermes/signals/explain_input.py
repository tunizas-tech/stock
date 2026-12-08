#!/usr/bin/env python3
"""원인 설명 작업(Hermes cron --script)의 입력.

POST /api/signals/explain-claim(SIGNALS_EXPLAIN_TOKEN)으로 아직 설명 안 된 🟠·🔴 사건 1건을 가져간다.
- 사건 없음(204)이나 어떤 오류든 → 마지막 줄 {"wakeAgent": false} 만 출력: Hermes가 LLM을 깨우지 않고 아무것도 보내지 않는다.
- 사건 있음 → 사건 요약(시각 KST·등급·신호·모드)을 출력해 에이전트가 읽게 한다.
서버 배치: ~/.hermes/scripts/explain_input.py (Hermes --script는 이 폴더에서 찾는다. 설치 절차는 README.md)
"""
import json
import os
import sys
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

KST = timezone(timedelta(hours=9))
SKIP = '{"wakeAgent": false}'
GRADE = {"orange": "orange(주황)", "red": "red(빨강)"}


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


def render(inc):
    opened = datetime.fromisoformat(inc["openedAt"].replace("Z", "+00:00")).astimezone(KST)
    sigs = ", ".join(f'{m["signal"]}({m["group"]})' for m in inc.get("members", []))
    return "\n".join([
        f'사건 시각(KST): {opened:%H:%M}' + (f' (사건 #{inc["incidentNo"]})' if inc.get("incidentNo") else ""),
        f'등급: {GRADE.get(inc["grade"], inc["grade"])}',
        f"신호: {sigs}",
        f'모드: {inc.get("mode", "")}',
    ])


def claim():
    base, token = load_env("STOCK_BASE_URL").rstrip("/"), load_env("SIGNALS_EXPLAIN_TOKEN")
    req = urllib.request.Request(f"{base}/api/signals/explain-claim", data=b"", method="POST")
    req.add_header("Authorization", f"Bearer {token}")
    with urllib.request.urlopen(req, timeout=15) as r:
        if r.status != 200:
            return None
        return json.loads(r.read())


def main(claim_fn=None):
    # 렌더까지 try 안에 둔다 — 200이어도 본문이 이상하면 마지막 줄은 정확히 SKIP이어야 한다.
    try:
        inc = (claim_fn or claim)()
        out = render(inc) if inc else SKIP
    except Exception:  # noqa: BLE001  — 메시지를 안 낸다(토큰이 출력에 섞이지 않게)
        out = SKIP
    print(out)


if __name__ == "__main__":
    main()
