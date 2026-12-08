// 쌓인 회차를 다른 기준값으로 다시 돌리는 순수 함수(Task 8). DB 읽기는 CLI 스크립트가 맡는다.
// 엔진·문구 코드는 check 라우트와 같은 것을 쓴다 — 그래야 replay 결과가 실제 알림과 어긋나지 않는다.
import { evaluateDay, gradedIncidents, type DayResult } from "./engine";
import { formatAlert } from "./format";
import { DEFAULT_THRESHOLDS, type Thresholds } from "./thresholds";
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

/**
 * 기준값 파일 내용(JSON 파싱 결과)을 검증해 DEFAULT_THRESHOLDS 위에 얹는다.
 * 키 이름만 보면 null·문자열·상속된 키(toString 등)가 조용히 통과해 기준값이 0이 되거나 엉뚱해지므로
 * 키 존재·값 타입·유한 수를 모두 본다. 잘못되면 어느 키인지 적은 한국어 Error를 던진다.
 */
export function parseThresholds(raw: unknown): Thresholds {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("기준값 파일은 JSON 객체여야 합니다");
  }
  const out: Thresholds = { ...DEFAULT_THRESHOLDS };
  for (const [k, v] of Object.entries(raw)) {
    if (!Object.hasOwn(DEFAULT_THRESHOLDS, k)) throw new Error(`알 수 없는 기준값 키: ${k}`);
    const want = typeof DEFAULT_THRESHOLDS[k as keyof Thresholds];
    if (typeof v !== want) throw new Error(`기준값 "${k}"의 타입이 잘못됐습니다(${want} 필요)`);
    if (want === "number" && !Number.isFinite(v)) throw new Error(`기준값 "${k}"는 유한한 숫자여야 합니다`);
    (out as unknown as Record<string, unknown>)[k] = v;
  }
  return out;
}
