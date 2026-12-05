// kis-token.mjs의 타입 선언 — tsc는 .mjs를 직접 타입 추론하지 못하므로 여기 명시한다.
export interface KisTokenOptions {
  base: string;
  appKey: string;
  appSecret: string;
  /** 기본: process.env.KIS_TOKEN_FILE ?? "data/.kis-token.json" */
  file?: string;
  /** 남은 유효시간이 이보다 짧으면 재발급. 기본 30분. */
  minValidMs?: number;
  now?: () => number;
  fetchImpl?: typeof fetch;
}
export declare function getKisToken(opts: KisTokenOptions): Promise<string>;
