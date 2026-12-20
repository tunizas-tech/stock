// 지수 추세 현황판의 서버 쪽 — 일봉 파일을 mtime 캐시로 읽어 계산한다.
// 파일 하나가 없거나 깨져도 그 행만 오류로 두고 나머지는 그린다(현황판이 통째로 비면 안 된다).
import { readJsonCached } from "@/lib/server/file-cache";
import { todayKst } from "@/lib/kst";
import { computeTrend, type TrendRowCalc } from "@/lib/trend/trend";
import { TREND_TARGETS, type TrendTarget } from "@/lib/trend/targets";

export interface TrendRow extends TrendRowCalc, TrendTarget {
  error?: string;
}

type Closes = { date: string; close: number }[];

/** { candles: [{date: string, close: number}] }만 받아들인다. 형식이 다르면 throw → 캐시되지 않고 undefined. */
function parseCandles(raw: unknown): Closes {
  const candles = (raw as { candles?: unknown })?.candles;
  if (!Array.isArray(candles)) throw new Error("candles 배열 없음");
  return candles.map((c) => {
    const { date, close } = (c ?? {}) as { date?: unknown; close?: unknown };
    if (typeof date !== "string" || typeof close !== "number" || !Number.isFinite(close)) {
      throw new Error("캔들 형식 오류");
    }
    return { date, close };
  });
}

export function loadTrendRows(opts: { dir?: string; today?: string } = {}): TrendRow[] {
  const dir = opts.dir ?? "data/candles";
  const today = opts.today ?? todayKst();
  return TREND_TARGETS.map((t) => {
    const candles = readJsonCached(`${dir}/${t.key}-D.json`, parseCandles);
    if (!candles) {
      return { ...t, lastDate: null, stale: true, cells: { 20: null, 60: null, 200: null }, error: "데이터 읽기 실패" };
    }
    return { ...t, ...computeTrend(candles, today) };
  });
}
