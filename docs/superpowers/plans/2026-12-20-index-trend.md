# 지수 추세 현황판 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 홈 맨 위에 8개 지수의 단기(20)·중기(60)·장기(200)일 추세(↑ 상승 / ↓ 하락 / → 전환 중)를 보여준다.

**Architecture:** 계산은 순수 함수(`src/lib/trend/trend.ts`), 서버 라우트 `GET /api/trend`가 `data/candles/*-D.json`을 mtime 캐시로 읽어 계산해 돌려주고, 홈의 `TrendTable` 컴포넌트가 표로 그린다. 홈의 지수 차트 선택 상태를 페이지로 끌어올려 표 행 클릭이 차트를 바꾸게 한다.

**Tech Stack:** Next.js 14 App Router, TypeScript, vitest(node, `src/**/*.test.ts`), Tailwind(기존 클래스).

**Spec:** `docs/superpowers/specs/2026-12-20-index-trend-design.md`

## Global Constraints

- 작업 위치: worktree `/Users/kwonjongju/Desktop/AI/stock-market-signals`, 브랜치 `feat/index-trend`. push·병합은 사용자 OK 후.
- 커밋 끝 두 줄: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` / `Claude-Session: https://claude.ai/code/session_01G1MDzckTyui1WnMPMjN8Fk`. 주석은 국문 "왜".
- TDD(RED 확인 후 GREEN). 커밋 전 `npx vitest run && npx tsc --noEmit && npm run lint`.
- 기간 `[20, 60, 200]`, 기울기 비교 5거래일 전, 표시 값 `(종가−SMA)/SMA×100` 소수 첫째 자리, 캔들 `n + 5`개 미만이면 칸 `null`("—"), 오래됨 = 마지막 캔들 날짜가 오늘(KST)보다 **5 달력일 초과** 이전.
- 상승: 종가 > SMA **그리고** SMA > 5거래일 전 SMA. 하락: 종가 < SMA **그리고** SMA < 5거래일 전 SMA. 그 외 전환 중.
- 대상 순서·키·라벨 고정: `KR-0001` 코스피, `KR-1001` 코스닥, `US-COMP` 나스닥, `US-SPX` S&P 500, `US-.DJI` 다우, `US-SOXX` 반도체, `US-XLK` 기술, `US-XLV` 헬스케어.
- 화면 고정 문구: 제목 `지수 추세`, 옆 `현황판 · 매매 신호 아님`. 색: 상승 빨강, 하락 파랑, 전환 중 회색. 예측처럼 읽히는 문구 금지.
- 기존 `sma`(`src/lib/backtest/indicators.ts`)와 `readJsonCached`(`src/lib/server/file-cache.ts`), `todayKst`(`src/lib/kst.ts`) 재사용. 새 의존성 금지.

## Review Focus

1. **신규 상장 ETF처럼 캔들이 200+5개 미만** → 그 칸만 "—", 다른 칸·행은 정상. Task 1 `short history gives null cell`.
2. **이동평균이 5일 전과 정확히 같거나 종가가 SMA와 같음** → 전환 중(상승·하락으로 기울지 않음). Task 1 `ties are transition`.
3. **캔들 파일 하나가 없거나 깨짐** → 그 행만 `error`, 나머지 7행 정상, 200 응답. Task 2 `missing or broken file only fails that row`.
4. **미국 지수 월요일 아침**(마지막 봉이 금요일, 3일 전) → 오래됨 아님. 6일 전이면 오래됨. Task 1 `staleness uses 5 calendar days`.
5. **캔들 배열이 날짜 오름차순이 아닌 경우는 없다고 가정하지 않는다** → 계산 전 날짜로 정렬. Task 1 `unsorted candles are sorted by date`.

---

### Task 1: 추세 계산 순수 함수

**Files:**
- Create: `src/lib/trend/trend.ts`, `src/lib/trend/trend.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type TrendDir = "up" | "down" | "transition";
  export interface TrendCell { dir: TrendDir; pct: number }            // pct는 소수 첫째 자리로 반올림된 값
  export const TREND_PERIODS = [20, 60, 200] as const;
  export type TrendPeriod = (typeof TREND_PERIODS)[number];
  export interface TrendRowCalc { lastDate: string | null; stale: boolean; cells: Record<TrendPeriod, TrendCell | null> }
  export function trendCell(closes: number[], period: number, lag?: number /* 기본 5 */): TrendCell | null;
  export function computeTrend(candles: { date: string; close: number }[], todayKst: string): TrendRowCalc;
  ```

- [ ] **Step 1: 실패하는 테스트** (`trend.test.ts`)
  - `rising series is up in all periods` → 종가 1..300 → 20·60·200 모두 `dir:"up"`, pct > 0
  - `falling series is down` → 300..1 → 모두 `"down"`
  - `price below rising average is transition` → 1..250 상승 후 마지막 3개를 크게 하락(평균은 여전히 상승, 종가는 20일선 아래) → 20일 칸 `"transition"`
  - `ties are transition` → 상수 100이 230개 → 모두 `"transition"`, pct 0
  - `pct is rounded to one decimal` → 마지막 종가가 SMA 대비 +3.24…% 인 구성 → `pct === 3.2`
  - `short history gives null cell` → 100개 → 20·60 칸 값 있음, 200 칸 `null`; 24개 → 20 칸 `null`(20+5 미만)
  - `staleness uses 5 calendar days` → 마지막 `2026-12-18`, today `2026-12-21` → `stale:false`; today `2026-12-24` → `true`(6일)
  - `unsorted candles are sorted by date` → 오름차순 입력과 섞은 입력의 결과가 같음
  - `empty candles` → `lastDate:null`, `stale:true`, 모든 칸 `null`
- [ ] **Step 2: RED** `npx vitest run src/lib/trend/trend.test.ts` → 모듈 없음
- [ ] **Step 3: 구현** — `sma`를 종가 배열에 적용, 마지막 인덱스 i와 i−lag의 SMA 비교. 달력일 차는 `Date.parse(date+"T00:00:00Z")` 차이로 계산(시간대 무관).
- [ ] **Step 4: GREEN** 같은 명령
- [ ] **Step 5: 커밋** `feat(trend): 단·중·장기 추세 계산`

---

### Task 2: `GET /api/trend`

**Files:**
- Create: `src/lib/trend/targets.ts`, `src/lib/server/trend-data.ts`, `src/lib/server/trend-data.test.ts`, `src/app/api/trend/route.ts`

**Interfaces:**
- Consumes: `computeTrend`, `TrendRowCalc` (Task 1); `readJsonCached` (file-cache); `todayKst` (kst).
- Produces:
  ```ts
  // targets.ts
  export interface TrendTarget { key: string /* 예 "KR-0001" */; label: string; market: "KR" | "US"; indexCode?: string /* 홈 INDICES의 code와 같을 때만: 0001,1001,COMP,SPX,.DJI */ }
  export const TREND_TARGETS: TrendTarget[];   // Global Constraints의 8개, 그 순서
  // trend-data.ts
  export interface TrendRow extends TrendRowCalc { key: string; label: string; market: "KR" | "US"; indexCode?: string; error?: string }
  export function loadTrendRows(opts?: { dir?: string /* 기본 "data/candles" */; today?: string /* 기본 todayKst() */ }): TrendRow[];
  // route.ts: GET → 200 { asOf: string /* today KST */, rows: TrendRow[] }, runtime "nodejs", dynamic "force-dynamic"
  ```
  파일 경로 `${dir}/${key}-D.json`, 파싱은 `{ candles: [{date, close}] }`만 검증(배열 아님·숫자 아님 → 그 행 `error: "데이터 읽기 실패"`, `cells` 전부 null, `stale:true`, `lastDate:null`).

- [ ] **Step 1: 실패하는 테스트** (`trend-data.test.ts`, 실제 임시 디렉터리)
  - `returns eight rows in fixed order` → 8개 파일 작성 → `rows.map(r=>r.key)`가 Global Constraints 순서, `label`도 일치, `indexCode`는 앞 5개만
  - `missing or broken file only fails that row` → `US-XLV-D.json` 없음, `US-SOXX-D.json`은 `"{"` → 그 두 행만 `error`, 나머지 6행 `cells` 계산됨
  - `today is injectable` → `today` 주입값으로 `stale` 계산
- [ ] **Step 2: RED** `npx vitest run src/lib/server/trend-data.test.ts`
- [ ] **Step 3: 구현** targets.ts, trend-data.ts(`readJsonCached` 사용), route.ts(얇게 `loadTrendRows()` 호출)
- [ ] **Step 4: GREEN + 전체** `npx vitest run && npx tsc --noEmit && npm run lint`
- [ ] **Step 5: 커밋** `feat(trend): GET /api/trend`

---

### Task 3: 홈 "지수 추세" 표

**Files:**
- Create: `src/components/TrendTable.tsx`, `src/lib/trend/format.ts`, `src/lib/trend/format.test.ts`
- Modify: `src/app/page.tsx` (`IndexChartSection`의 `selected` 상태를 `DashboardPage`로 올려 표·차트가 공유; 표를 홈 맨 위 — `PageHeader` 바로 아래 — 에 배치)

**Interfaces:**
- Consumes: `GET /api/trend` 응답(Task 2의 `TrendRow`), 홈의 `INDICES`.
- Produces:
  ```ts
  // format.ts
  export function cellLabel(cell: TrendCell | null): string;   // up → "↑ +3.2%", down → "↓ -2.1%", transition → "→ +0.4%", null → "—"
  export function cellTone(cell: TrendCell | null): "up" | "down" | "flat" | "none";
  // TrendTable.tsx
  export function TrendTable(props: { onSelectIndex: (indexCode: string) => void; selectedCode?: string }): JSX.Element;
  ```
  열: 지수 | 단기(20일) | 중기(60일) | 장기(200일) | 기준일. 기준일 칸에 `stale`이면 "데이터 오래됨", `error`면 행 전체에 그 문구. 색 클래스: up `text-red-600`, down `text-blue-600`, flat `text-muted`. `indexCode`가 있는 행만 클릭(버튼 역할, 키보드 접근) → `onSelectIndex(indexCode)`. 로딩 중 "불러오는 중…", 실패 시 "지수 추세를 불러오지 못했습니다".

- [ ] **Step 1: 실패하는 테스트** (`format.test.ts`)
  - `labels by direction with signed one-decimal pct` → `{up,3.2}`→`"↑ +3.2%"`, `{down,-2.1}`→`"↓ -2.1%"`, `{transition,0}`→`"→ 0.0%"`, `null`→`"—"`
  - `tone by direction` → up/down/flat/none
- [ ] **Step 2: RED** `npx vitest run src/lib/trend/format.test.ts`
- [ ] **Step 3: 구현** format.ts → TrendTable.tsx → page.tsx 상태 끌어올리기
- [ ] **Step 4: GREEN + 전체** `npx vitest run && npx tsc --noEmit && npm run lint`, 그리고 dev 서버가 꺼진 상태에서 `npx next build` 성공 확인
- [ ] **Step 5: 커밋** `feat(trend): 홈 지수 추세 표`

---

## Self-review
- Spec coverage: 규칙·기간·pct·데이터 부족 → T1; 대상 8개·API·파일 오류 → T2; 위치·문구·색·클릭·오래됨 표시 → T3. 비목표(신호·알림·새 수집·별도 페이지) 없음.
- Types: `TrendCell`/`TrendRowCalc`(T1) → `TrendRow`(T2) → `TrendTable`(T3) 일치. `indexCode` 값이 홈 `INDICES.code`와 같음.
- Review Focus 5개 모두 소속 테스트 있음.
