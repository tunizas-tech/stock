// 장중 시장 신호 전용 Bearer 문(설계 §5.1). AGENT_TOKEN과 별개 토큰이고, 에이전트 문처럼
// (메서드, 경로) 완전 일치만 연다 — 접두사 매칭을 하면 의도치 않은 경로가 같이 열린다.
// 설명 작업 토큰(SIGNALS_EXPLAIN_TOKEN)은 explain-claim 하나만 열어, 새도 피해가 "사건 1건 읽기"로 끝난다.
import { timingSafeEqual } from "./basic-auth";

export const SIGNAL_ROUTES = [
  { method: "POST", path: "/api/signals/check" },
  { method: "POST", path: "/api/signals/ack" },
  { method: "GET", path: "/api/signals/summary" },
  { method: "GET", path: "/api/signals/health" },
] as const;

export const EXPLAIN_ROUTES = [
  { method: "POST", path: "/api/signals/explain-claim" },
] as const;

function bearerMatches(header: string | null, token: string | undefined): boolean {
  // 토큰이 비어 있으면 어떤 헤더도 통과하지 못한다 — 미설정 = 문 닫힘.
  if (!token) return false;
  if (!header || !header.startsWith("Bearer ")) return false;
  return timingSafeEqual(header.slice(7), token);
}

export function signalsBearerOk(
  method: string,
  pathname: string,
  header: string | null,
  env: { SIGNALS_TOKEN?: string; SIGNALS_EXPLAIN_TOKEN?: string },
): boolean {
  if (SIGNAL_ROUTES.some((r) => r.method === method && r.path === pathname)) {
    return bearerMatches(header, env.SIGNALS_TOKEN);
  }
  if (EXPLAIN_ROUTES.some((r) => r.method === method && r.path === pathname)) {
    return bearerMatches(header, env.SIGNALS_EXPLAIN_TOKEN);
  }
  return false;
}
