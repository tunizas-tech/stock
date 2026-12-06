import io
import os
import sys
import unittest
from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import signals  # noqa: E402

NOW = datetime(2027, 3, 2, 1, 0, tzinfo=timezone.utc)


def iso(minutes_ago):
    return (NOW - timedelta(minutes=minutes_ago)).isoformat().replace("+00:00", "Z")


class Fake:
    """네트워크 대신 주입하는 가짜. 호출 기록만 남긴다."""

    def __init__(self, check, fail_ids=()):
        self.check_resp = check
        self.fail_ids = set(fail_ids)
        self.sent = []
        self.acks = []
        self.triggered = 0
        self.logs = []

    def check(self):
        return self.check_resp

    def send(self, text):
        self.sent.append(text)
        # 전송 순서대로 id를 맞추려고 텍스트에 든 id 표시로 실패를 흉내낸다.
        if any(f in text for f in self.fail_ids):
            raise RuntimeError("telegram down")
        return 1000 + len(self.sent)

    def ack(self, acks):
        self.acks.append(acks)

    def trigger(self):
        self.triggered += 1

    def log(self, msg):
        self.logs.append(msg)

    def run(self):
        return signals.run_check(self.check, self.send, self.ack, self.trigger, self.log, NOW)


def resp(pending, explain=False):
    return {"mode": "live", "phase": "compute", "pending": pending, "explainNeeded": explain}


class SignalsTest(unittest.TestCase):
    def test_sends_then_acks_only_successes(self):
        f = Fake(resp([
            {"id": "a", "text": "ok-A", "createdAt": iso(1)},
            {"id": "b", "text": "FAIL-B", "createdAt": iso(1)},
        ]), fail_ids=["FAIL-B"])
        f.run()
        self.assertEqual(len(f.sent), 2)
        self.assertEqual(f.acks, [[{"id": "a", "messageId": 1001}]])
        self.assertTrue(f.logs)  # 실패는 로그 한 줄

    def test_delayed_prefix_after_30_minutes(self):
        f = Fake(resp([
            {"id": "a", "text": "late", "createdAt": iso(31)},
            {"id": "b", "text": "fresh", "createdAt": iso(29)},
        ]))
        f.run()
        self.assertEqual(f.sent, ["(지연) late", "fresh"])

    def test_triggers_explain_only_when_needed(self):
        f = Fake(resp([], explain=False))
        f.run()
        self.assertEqual(f.triggered, 0)
        g = Fake(resp([], explain=True))
        g.run()
        self.assertEqual(g.triggered, 1)

    def test_no_stdout_on_success(self):
        f = Fake(resp([{"id": "a", "text": "x", "createdAt": iso(1)}], explain=True))
        buf = io.StringIO()
        with redirect_stdout(buf):
            f.run()
        self.assertEqual(buf.getvalue(), "")
        self.assertEqual(f.logs, [])

    def test_409_still_sends_pending(self):
        # 409(이미 처리한 슬롯)도 본문의 pending은 보낸다 — 재시도 때 밀린 것을 비우려고.
        r = resp([{"id": "a", "text": "x", "createdAt": iso(1)}])
        r["error"] = "이미 처리한 슬롯"
        f = Fake(r)
        f.run()
        self.assertEqual(f.sent, ["x"])


class MalformedItemTest(unittest.TestCase):
    def test_malformed_item_does_not_block_ack_of_sent(self):
        f = Fake(resp([
            {"id": "a", "text": "ok", "createdAt": iso(1)},
            {"id": "b", "createdAt": iso(1)},  # text 없음
            {"id": "c", "text": "ok2", "createdAt": iso(1)},
        ]))
        f.run()
        self.assertEqual([a["id"] for a in f.acks[0]], ["a", "c"])
        self.assertEqual(len(f.logs), 1)


class SummaryTest(unittest.TestCase):
    def _run(self, status, body):
        sent, logs = [], []
        rc = signals.run_summary(lambda: (status, body), lambda t: sent.append(t) or 1, logs.append)
        return rc, sent, logs

    def test_204_closed_day_sends_nothing(self):
        rc, sent, logs = self._run(204, None)
        self.assertEqual((rc, sent, logs), (0, [], []))

    def test_200_sends_text(self):
        rc, sent, _ = self._run(200, {"text": "📋 요약"})
        self.assertEqual((rc, sent), (0, ["📋 요약"]))

    def test_error_status_logs_and_fails(self):
        rc, sent, logs = self._run(503, {"error": "x"})
        self.assertEqual((rc, sent), (1, []))
        self.assertEqual(len(logs), 1)


class ExplainInputTest(unittest.TestCase):
    def test_summary_text(self):
        import explain_input
        out = explain_input.render({
            "incidentKey": "k", "grade": "red", "openedAt": "2027-03-02T01:10:00.000Z",
            "members": [{"signal": "NQ_DROP", "group": "abroad", "at": "2027-03-02T01:10:00.000Z"}],
            "mode": "shadow",
        })
        self.assertIn("10:10", out)
        self.assertIn("red", out)
        self.assertIn("NQ_DROP", out)
        self.assertIn("shadow", out)

    def _main(self, claim_fn):
        import explain_input
        buf = io.StringIO()
        with redirect_stdout(buf):
            explain_input.main(claim_fn)
        return buf.getvalue().strip().splitlines()

    def test_main_204_skips(self):
        self.assertEqual(self._main(lambda: None)[-1], '{"wakeAgent": false}')

    def test_main_exception_skips(self):
        def boom():
            raise RuntimeError("x")
        self.assertEqual(self._main(boom)[-1], '{"wakeAgent": false}')

    def test_main_malformed_body_skips(self):
        self.assertEqual(self._main(lambda: {"grade": "red"})[-1], '{"wakeAgent": false}')
        self.assertEqual(self._main(lambda: ["x"])[-1], '{"wakeAgent": false}')

    def test_main_happy_path_has_incident_number(self):
        lines = self._main(lambda: {"incidentKey": "k", "grade": "red", "openedAt": "2027-03-02T01:10:00Z",
                                    "members": [], "mode": "live", "incidentNo": 3})
        self.assertIn("사건 #3", "\n".join(lines))
        self.assertNotEqual(lines[-1], '{"wakeAgent": false}')


if __name__ == "__main__":
    unittest.main()
