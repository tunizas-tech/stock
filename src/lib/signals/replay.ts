// 쌓인 회차를 다른 기준값으로 다시 돌리는 순수 함수(Task 8). DB 읽기는 CLI 스크립트가 맡는다.
// 엔진·문구 코드는 check 라우트와 같은 것을 쓴다 — 그래야 replay 결과가 실제 알림과 어긋나지 않는다.
import { evaluateDay, gradedIncidents, type DayResult } from "./engine";
import { formatAlert } from "./format";
import type { Thresholds } from "./thresholds";
import type { RoundRecord } from "./types";

export function replayDays(
  days: { date: string; rounds: RoundRecord[] }[],
  th: Thresholds,
): { date: string; alerts: string[]; extremes: DayResult["extremes"] }[] {
  return days.map(({ date, rounds }) => {
    const day = evaluateDay(date, rounds, th);
    // 번호 규칙은 check 라우트와 같다(등급 있는 사건만, 시간순).
    const graded = gradedIncidents(day.incidents);
    const alerts: string[] = [];
    for (const ev of day.alerts) {
      const idx = graded.findIndex((i) => i.key === ev.incidentKey);
      if (idx < 0) continue;
      alerts.push(formatAlert(ev, graded[idx], day, rounds, idx + 1, th));
    }
    return { date, alerts, extremes: day.extremes };
  });
}
