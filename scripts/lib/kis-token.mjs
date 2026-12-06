// KIS 접근토큰 공용 파일 캐시 — Next.js 앱(kis.ts)과 수집 스크립트가 같은 토큰을 쓴다.
// tokenP는 발급 자체에 분당 제한이 있어, 프로세스마다 따로 받으면 서로 쫓아내고 발급이 막힌다.
// 한 번만 시도하고 실패하면 throw한다. 재시도·대기·로그는 호출부 몫이다.
// 잠금은 없다: 동시에 두 프로세스가 발급하면 마지막 rename이 이기고, 둘 다 유효한 토큰이다.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const DEFAULT_MIN_VALID_MS = 30 * 60 * 1000;

// 같은 디렉터리에 임시 파일로 쓴 뒤 rename — 중간에 죽어도 캐시 파일은 항상 온전하다.
async function atomicWrite(path, data) {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmp, data);
  await rename(tmp, path);
}

export async function getKisToken(opts) {
  const { base, appKey, appSecret } = opts;
  const file = opts.file ?? process.env.KIS_TOKEN_FILE ?? "data/.kis-token.json";
  const minValidMs = opts.minValidMs ?? DEFAULT_MIN_VALID_MS;
  const now = opts.now ?? Date.now;
  // 테스트가 globalThis.fetch를 바꿔치기하므로 호출 시점에 읽는다.
  const doFetch = opts.fetchImpl ?? ((...a) => globalThis.fetch(...a));

  // 키를 바꾼 뒤(모의↔실전 계정, 재발급) 옛 키의 토큰을 계속 쓰지 않도록 appKey 지문을 함께 저장·비교한다.
  // 키 자체는 파일에 남기지 않는다(sha256 앞 12자리).
  const keyHash = createHash("sha256").update(String(appKey)).digest("hex").slice(0, 12);

  try {
    const c = JSON.parse(await readFile(file, "utf8"));
    // 실전 토큰을 모의 서버에(또는 반대로) 재사용하면 안 되므로 발급처·키가 같을 때만 쓴다(지문 없는 옛 파일은 재발급).
    if (
      c && c.base === base && c.keyHash === keyHash &&
      typeof c.token === "string" && c.expiresAt - now() >= minValidMs
    ) {
      return c.token;
    }
  } catch {
    // 파일 없음·손상 — 새로 발급하고 덮어쓴다.
  }

  const res = await doFetch(`${base}/oauth2/tokenP`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ grant_type: "client_credentials", appkey: appKey, appsecret: appSecret }),
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    // 본문이 JSON이 아님 — 아래에서 HTTP 상태로 보고한다.
  }
  if (!body || !body.access_token) {
    throw new Error(`KIS 토큰 발급 실패: ${body?.error_description ?? body?.msg1 ?? `HTTP ${res.status}`}`);
  }
  // 캐시 저장 실패(읽기 전용 FS 등)로 이미 받은 유효 토큰을 버리면 요청마다 tokenP(분당 1회 제한)를 태운다.
  try {
    await atomicWrite(
      file,
      JSON.stringify({ token: body.access_token, expiresAt: now() + (body.expires_in - 120) * 1000, base, keyHash })
    );
  } catch (e) {
    console.warn(`KIS 토큰 캐시 저장 실패 (${file}) — 이번 토큰만 사용합니다: ${e.code ?? e.message}`);
  }
  return body.access_token;
}
