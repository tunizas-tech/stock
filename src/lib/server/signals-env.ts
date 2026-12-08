// 신호 라우트 공용 환경 해석. 모드·KIS 접속 설정을 한 곳에서 읽는다.
export type SignalsMode = "shadow" | "live" | "off";

/** 미설정·알 수 없는 값은 shadow — 실수로 live(실제 알림)가 켜지지 않게 한다. */
export function signalsMode(env: Record<string, string | undefined> = process.env): SignalsMode {
  const m = env.SIGNALS_MODE;
  return m === "live" || m === "off" ? m : "shadow";
}

const REAL_KIS_BASE = "https://openapi.koreainvestment.com:9443";

export function kisBase(env: Record<string, string | undefined> = process.env): string {
  // kis.ts와 같게 끝 슬래시를 떼어 `${base}/uapi/...`가 `//`가 되지 않게 한다.
  return env.KIS_BASE_URL?.replace(/\/+$/, "") || REAL_KIS_BASE;
}

/** §8: 운영은 모의서버(openapivts)에만 붙는다 — 실전 서버에 이 기능의 호출이 가지 않게 한다. */
export function kisIsMock(env: Record<string, string | undefined> = process.env): boolean {
  // 문자열 포함 검사는 `https://실전서버/?openapivts` 같은 URL에 속는다 — 호스트명만 본다.
  try {
    return new URL(kisBase(env)).hostname.startsWith("openapivts");
  } catch {
    return false;
  }
}
