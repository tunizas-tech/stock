import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearFileCache } from "./file-cache";
import { loadTrendRows } from "./trend-data";

const KEYS = ["KR-0001", "KR-1001", "US-COMP", "US-SPX", "US-.DJI", "US-SOXX", "US-XLK", "US-XLV"];
const LABELS = ["코스피", "코스닥", "나스닥", "S&P 500", "다우", "반도체", "기술", "헬스케어"];

let dir: string;

/** 2025-01-01부터 n일, 종가 1..n(상승) — 마지막 날짜를 돌려준다. */
function writeRising(key: string, n = 260): string {
  const start = Date.parse("2025-01-01T00:00:00Z");
  const candles = Array.from({ length: n }, (_, i) => ({
    date: new Date(start + i * 86_400_000).toISOString().slice(0, 10),
    open: i + 1, high: i + 1, low: i + 1, close: i + 1,
  }));
  writeFileSync(join(dir, `${key}-D.json`), JSON.stringify({ label: key, candles }));
  return candles.at(-1)!.date;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "trend-"));
  clearFileCache();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("loadTrendRows", () => {
  it("returns eight rows in fixed order", () => {
    let last = "";
    for (const k of KEYS) last = writeRising(k);
    const rows = loadTrendRows({ dir, today: last });
    expect(rows.map((r) => r.key)).toEqual(KEYS);
    expect(rows.map((r) => r.label)).toEqual(LABELS);
    expect(rows.map((r) => r.indexCode)).toEqual(["0001", "1001", "COMP", "SPX", ".DJI", undefined, undefined, undefined]);
    expect(rows.map((r) => r.market)).toEqual(["KR", "KR", "US", "US", "US", "US", "US", "US"]);
    expect(rows[0].cells[200]?.dir).toBe("up");
    expect(rows.every((r) => r.error === undefined)).toBe(true);
  });

  it("missing or broken file only fails that row", () => {
    let last = "";
    for (const k of KEYS) last = writeRising(k);
    unlinkSync(join(dir, "US-XLV-D.json"));
    writeFileSync(join(dir, "US-SOXX-D.json"), "{");
    const rows = loadTrendRows({ dir, today: last });
    const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
    for (const k of ["US-XLV", "US-SOXX"]) {
      expect(byKey[k].error).toBe("데이터 읽기 실패");
      expect(byKey[k].cells).toEqual({ 20: null, 60: null, 200: null });
      expect(byKey[k].stale).toBe(true);
      expect(byKey[k].lastDate).toBeNull();
    }
    expect(rows.filter((r) => r.error === undefined)).toHaveLength(6);
    expect(byKey["KR-0001"].cells[20]?.dir).toBe("up");
  });

  it("malformed candles shape fails that row", () => {
    let last = "";
    for (const k of KEYS) last = writeRising(k);
    writeFileSync(join(dir, "US-XLK-D.json"), JSON.stringify({ candles: [{ date: "2025-01-01", close: "abc" }] }));
    const row = loadTrendRows({ dir, today: last }).find((r) => r.key === "US-XLK")!;
    expect(row.error).toBe("데이터 읽기 실패");
  });

  it("today is injectable", () => {
    let last = "";
    for (const k of KEYS) last = writeRising(k);
    expect(loadTrendRows({ dir, today: last })[0].stale).toBe(false);
    expect(loadTrendRows({ dir, today: "2030-01-01" })[0].stale).toBe(true);
  });
});
