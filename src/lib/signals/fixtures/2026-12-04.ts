// 2026-12-04 장중 재현 회차(09:05~13:00 KST, 5분 간격). KIS 단위: 외국인 현물 백만원, 선물 계약, 코스피 지수.
// 보도 숫자(외국인 현물 +7,012억 → +3,880억·60분 -3,132억, 코스피 고점 5,682.55 → 5,551, 나스닥 선물 -1.2% 10:45 봉)에
// 맞춰 키프레임 사이를 선형으로 채운 그럴듯한 값이다. 실제 체결 기록이 아니다 — 엔진 계산 확인용(기준값 검증 아님).
import type { Reading, RoundRecord } from "../types";

export const FIXTURE_DATE = "2026-12-04";

const MIN = 60_000;
const kstMs = (hm: string) => Date.parse(`${FIXTURE_DATE}T${hm}:00+09:00`);
const iso = (ms: number) => new Date(ms).toISOString();

/** 키프레임 [시각, 값] 사이 선형 보간(시각 = 회차 시각). */
function interp(keys: [string, number][], ms: number): number {
  const pts = keys.map(([hm, v]) => [kstMs(hm), v] as const);
  if (ms <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    const [t1, v1] = pts[i];
    const [t0, v0] = pts[i - 1];
    if (ms <= t1) return v0 + ((v1 - v0) * (ms - t0)) / (t1 - t0);
  }
  return pts[pts.length - 1][1];
}

const round2 = (v: number) => Math.round(v * 100) / 100;

// 외국인 현물: 아침에 +7,000억 근처까지 올라 10:30 +7,012억, 이후 급감해 10:55 +3,880억(60분 전 09:55 +7,000억),
// 12시 넘어 0 아래로.
const SPOT: [string, number][] = [
  ["09:05", 50_000], ["09:50", 698_000], ["09:55", 700_000], ["10:30", 701_200],
  ["10:35", 680_000], ["10:50", 470_000], ["10:55", 388_000], ["11:15", 300_000],
  ["12:00", 80_000], ["12:15", -20_000], ["13:00", -150_000],
];
// 외국인 선물: 60분 -3,000계약에는 못 미치게 오르내림.
const FUT: [string, number][] = [
  ["09:05", -200], ["10:30", 1_500], ["11:30", -1_200], ["13:00", -2_500],
];
// 코스피: 09:40 고점 5,682.55, 10:50 5,575(-1.9%), 10:55 5,551(-2.3%).
const KOSPI: [string, number][] = [
  ["09:05", 5_640], ["09:40", 5_682.55], ["10:50", 5_575], ["10:55", 5_551], ["13:00", 5_498],
];
// 나스닥 선물(전일 21,000): 봉 시각 기준. 10:40 봉 -0.9%, 10:45 봉 -1.2%. 회차는 봉보다 10분 늦게 본다.
const NQ_PREV = 21_000;
const NQ_BY_BAR: [string, number][] = [
  ["08:55", 20_895], ["10:40", 20_811], ["10:45", 20_748], ["13:00", 20_706],
];
// VIX(전일 16): 11:05 회차부터 +10% 이상.
const VIX_PREV = 16;
const VIX: [string, number][] = [["09:05", 16.6], ["11:00", 17.3], ["11:05", 17.7], ["13:00", 17.9]];
// 원/달러(전일 1,465): +10원 미만에서 움직임.
const KRW_PREV = 1_465;
const KRW: [string, number][] = [["09:05", 1_468], ["11:00", 1_473], ["13:00", 1_472]];

const ok = (value: number, extra: Partial<Reading> = {}): Reading => ({ value, ok: true, ...extra });

export const ROUNDS_2026_12_04: RoundRecord[] = (() => {
  const out: RoundRecord[] = [];
  for (let t = kstMs("09:05"); t <= kstMs("13:00"); t += 5 * MIN) {
    const nqBar = t - 10 * MIN;
    out.push({
      slot: iso(t),
      kind: "compute",
      status: "ok",
      data: {
        frgnSpot: ok(Math.round(interp(SPOT, t))),
        frgnFut: ok(Math.round(interp(FUT, t))),
        kospi: ok(round2(interp(KOSPI, t))),
        nq: ok(round2(interp(NQ_BY_BAR, nqBar)), { prevClose: NQ_PREV, sourceAt: iso(nqBar) }),
        vix: ok(round2(interp(VIX, t)), { prevClose: VIX_PREV, sourceAt: iso(t - 10 * MIN) }),
        krw: ok(round2(interp(KRW, t)), { prevClose: KRW_PREV, sourceAt: iso(t - 5 * MIN) }),
      },
    });
  }
  return out;
})();
