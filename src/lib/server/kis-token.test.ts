import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getKisToken } from "../../../scripts/lib/kis-token.mjs";

// 실제 임시 디렉터리 + fetch 스텁. 저장소 data/ 에는 쓰지 않는다.
const BASE = "https://vts.example:29443";
let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "kis-token-"));
  file = join(dir, "token.json");
});
afterEach(() => rm(dir, { recursive: true, force: true }));

function stub(body: unknown = { access_token: "new-tok", expires_in: 86400 }) {
  return vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => body });
}
const opts = (over: object = {}) => ({ base: BASE, appKey: "k", appSecret: "s", file, ...over });

describe("getKisToken", () => {
  it("reuses cached token when base matches and >= minValidMs left", async () => {
    const now = 1_000_000;
    const { createHash } = await import("node:crypto");
    const keyHash = createHash("sha256").update("k").digest("hex").slice(0, 12);
    await writeFile(file, JSON.stringify({ token: "cached", expiresAt: now + 31 * 60_000, base: BASE, keyHash }));
    const f = stub();
    const t = await getKisToken(opts({ now: () => now, fetchImpl: f }));
    expect(t).toBe("cached");
    expect(f).not.toHaveBeenCalled();
  });

  it("ignores cache from a different base", async () => {
    const now = 1_000_000;
    await writeFile(file, JSON.stringify({ token: "cached", expiresAt: now + 3_600_000, base: "https://real.example" }));
    const f = stub();
    const t = await getKisToken(opts({ now: () => now, fetchImpl: f }));
    expect(t).toBe("new-tok");
    expect(f).toHaveBeenCalledTimes(1);
    const saved = JSON.parse(await readFile(file, "utf8"));
    expect(saved.base).toBe(BASE);
    expect(saved.expiresAt).toBe(now + (86400 - 120) * 1000);
  });

  it("ignores cache from a different appKey", async () => {
    const now = 1_000_000;
    const { createHash } = await import("node:crypto");
    const keyHash = (k: string) => createHash("sha256").update(k).digest("hex").slice(0, 12);
    // 다른 키로 받은 토큰 → 재발급
    await writeFile(file, JSON.stringify({ token: "other", expiresAt: now + 3_600_000, base: BASE, keyHash: keyHash("other-key") }));
    const f = stub();
    expect(await getKisToken(opts({ now: () => now, fetchImpl: f }))).toBe("new-tok");
    const saved = JSON.parse(await readFile(file, "utf8"));
    expect(saved.keyHash).toBe(keyHash("k"));
    expect(JSON.stringify(saved)).not.toContain('"k"');
    // 같은 키 → 재사용
    const g = stub();
    expect(await getKisToken(opts({ now: () => now, fetchImpl: g }))).toBe("new-tok");
    expect(g).not.toHaveBeenCalled();
    // 필드가 없는 옛 캐시 → 재발급
    await writeFile(file, JSON.stringify({ token: "old", expiresAt: now + 3_600_000, base: BASE }));
    const h = stub();
    expect(await getKisToken(opts({ now: () => now, fetchImpl: h }))).toBe("new-tok");
    expect(h).toHaveBeenCalledTimes(1);
  });

  it("reissues when less than minValidMs left", async () => {
    const now = 1_000_000;
    await writeFile(file, JSON.stringify({ token: "old", expiresAt: now + 10 * 60_000, base: BASE }));
    const f = stub();
    expect(await getKisToken(opts({ now: () => now, fetchImpl: f }))).toBe("new-tok");
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("corrupt cache file is ignored and overwritten", async () => {
    await writeFile(file, "{not json");
    const f = stub();
    expect(await getKisToken(opts({ fetchImpl: f }))).toBe("new-tok");
    expect(JSON.parse(await readFile(file, "utf8")).token).toBe("new-tok");
  });

  it("writes atomically", async () => {
    await getKisToken(opts({ fetchImpl: stub() }));
    const names = await readdir(dir);
    expect(names).toEqual(["token.json"]);
    expect(names.some((n) => n.includes(".tmp-"))).toBe(false);
  });

  it("throws with KIS message when tokenP has no access_token", async () => {
    const f = stub({ error_description: "접근토큰 발급 잠시 후 다시 시도하세요(1분당 1회)" });
    await expect(getKisToken(opts({ fetchImpl: f }))).rejects.toThrow(/1분당 1회/);
  });

  it("returns token even when cache file cannot be written", async () => {
    // 일반 파일 아래 경로 → mkdir/writeFile이 ENOTDIR로 실패한다.
    await writeFile(join(dir, "plain"), "x");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const t = await getKisToken(opts({ file: join(dir, "plain", "sub", "token.json"), fetchImpl: stub() }));
    expect(t).toBe("new-tok");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
