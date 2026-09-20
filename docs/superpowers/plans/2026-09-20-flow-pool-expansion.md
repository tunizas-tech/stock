# 수급 종목 풀 확장(30 → KOSPI200+KOSDAQ150+보유) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `data/flow/<ticker>.json`을 매일 쌓는 종목을 30개(관측소)에서 KOSPI200+KOSDAQ150+보유종목(~360)으로 늘려, `/portfolio`의 KR 보유 전부에 수급평단이 붙고 관측소는 지금과 똑같이 30종목만 본다.

**Architecture:** 종목 목록의 단일 소스를 `src/lib/flow/pool.json`으로 옮기고 `universe.ts`와 스크립트 둘 다 그 JSON을 import한다(인라인 복제 3벌 제거). 적재 스크립트는 "관측소 → 보유 → 나머지" 순서로 돌되 종목 하나의 실패가 전체를 멈추지 않게 격리하고, 끝에 성공/건너뜀 요약과 exit code로 상태를 알린다. 서버 읽기 쪽은 `readdirSync` 전체 로드를 `loadFlowsFor(관측소 티커)`로 바꿔 파일이 360개가 돼도 관측소 계산량이 그대로다. 순수 로직은 `scripts/lib/*.mjs`에 두고 `src/**/*.test.ts`에서 import해 TDD한다.

**Tech Stack:** Node 24 (`import … with { type: "json" }`), Next.js 14 (`resolveJsonModule`), TypeScript, vitest(node env, `src/**/*.test.ts`만), `pg`(보유종목 조회), gstack `browse` 바이너리(네이버 백필).

**Spec:** `docs/superpowers/specs/2026-09-20-flow-pool-expansion-design.md` — §3 풀 JSON·universe, §4 flow-fetch, §5 백필, §6 읽기 쪽, §7 테스트, §8 문서, §9 운영, §10 범위 밖.

## Global Constraints

- **풀 JSON 스키마(spec §3)**: `{ updatedAt, source, stocks: [{ ticker, name, market: "KOSPI"|"KOSDAQ", sector: string|null, observatory: boolean, krxIndustry?: string }] }`. 현재 30종목은 `observatory: true` + `sector` 값 있음, 나머지는 `sector: null`, `observatory: false`. `FLOW_UNIVERSE`(observatory 30, 기존 `FlowStock` 타입·순서 그대로)와 `FLOW_SECTORS`는 **기존 import 3곳(`portfolio/sector.ts`, `journal/snapshot.ts`, `journal/agent-input.ts`) 수정 없이** 그대로 동작해야 한다.
- **보유종목은 런타임 합집합**(spec §3): pool.json에 넣지 않는다. 스크립트가 `DATABASE_URL`이 있을 때만 `select distinct ticker, name from holdings where market = 'KR'`로 읽어 합친다(`backtest-fetch.mjs` [5]와 같은 guard 패턴: 없으면 "건너뜀" 로그, 쿼리 실패는 경고 로그 후 계속).
- **flow-fetch(spec §4)**: 순서 관측소 → 보유 → 나머지, 종목 간 `GAP_MS=1500` 유지, 종목 하나 실패(4회 재시도 후 throw)는 **그 종목만 건너뛰고** 계속, 끝에 `완료: 성공 N / 건너뜀 M / 소요 S초` 한 줄, 건너뜀이 전체의 10% 초과면 `exit 1`(Coolify 예약작업 화면에 실패로 보이게). KIS 시장코드 `J` 유지(NX·UN과 순매수 금액·수량 동일 검증됨).
- **백필(spec §5)**: `--years` 기본 1, 새 옵션 `--only-missing`(`data/flow/<ticker>.json`이 이미 있으면 건너뜀), 대상은 flow-fetch와 같은 순서·같은 보유 합집합. 서버로는 **새 파일만** 옮긴다(기존 30종목 파일은 서버가 더 최신).
- **읽기 쪽(spec §6)**: 관측소·스냅샷의 `flows`는 `loadFlowsFor(FLOW_UNIVERSE 티커)`로만 읽는다(readdir 금지). `stockCandlesFor`는 **candles 먼저, flow close는 대체**로 뒤집는다(풀 확장 후엔 close만 있는 flow 파일이 대부분의 종목에 생겨 진짜 OHLC를 가리게 되므로). `/portfolio` 수급평단 표시 조건은 `universeSector(...)` → `h.market === "KR"`. `/api/flow`는 파일이 있으면 그대로(404+hint 로직 유지), `sector: null` 파일도 응답한다.
- **KRX CSV**: EUC-KR(CP949)로 내려온다. `TextDecoder("utf-8", { fatal: true })`로 먼저 시도하고 실패하면 `TextDecoder("euc-kr")`. 열 이름 `종목코드`, `종목명`은 헤더에서 위치를 찾는다(열 순서 고정 금지). 자동 다운로드는 불가(검증됨) — 사용자가 CSV 2개를 내려받는다.
- 브랜치 `feat/flow-pool-expansion`. TDD: RED를 실제로 확인한 뒤 GREEN. `next build`는 dev 서버가 떠 있을 때 돌리지 않는다. **push·서버 반영은 사용자 OK 후에만.** 시크릿(KIS 키·DB URL)은 `.env.local`에서 `node --env-file=…`로만 쓰고 값은 절대 출력하지 않는다. 서버 명령은 `ssh -i ~/.ssh/oci_coolify ubuntu@129.225.167.219`, docker는 `sudo docker`.
- 주석은 기존 코드처럼 국문으로 "왜". 커밋 트레일러 두 줄:
  `Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>` / `Claude-Session: https://claude.ai/code/session_01MadX5txAYgeg3PS1TbdBNu`
- 학습 모드: 각 Task 첫머리 "왜" 한 문단 + 개념 하나. 안전한 명령(테스트·git status·diff)은 사용자가 `! <cmd>`로 직접 칠 수 있게 그대로 적는다.

## File Structure

| 파일 | 역할 |
|---|---|
| `src/lib/flow/pool.json` (새) | 종목 풀 단일 소스. Task 1에서 30종목으로 시작, Task 2에서 KRX CSV로 ~350으로 확장 |
| `src/lib/flow/universe.ts` (수정) | pool.json을 import해 `FLOW_POOL`(전체)·`FLOW_UNIVERSE`(observatory만)·`FLOW_SECTORS` export. `FlowStock` 타입 불변 |
| `src/lib/flow/pool.test.ts`, `universe.test.ts` (새) | 스키마 불변식(6자리·중복 없음·observatory 30·sector 규칙), `FLOW_UNIVERSE` 순서 고정 |
| `scripts/lib/krx-csv.mjs` + `.d.mts` (새) | `parseKrxCsv`, `mergePool`, `formatPool` — CSV → pool.json 순수 변환 |
| `src/lib/flow/krx-csv.test.ts` (새) | 위 순수 함수 테스트 |
| `scripts/pool-from-krx.mjs` (새) | CLI: CSV 2개 읽어(인코딩 판별) pool.json 덮어쓰기. npm `pool:from-krx` |
| `scripts/lib/flow-targets.mjs` + `.d.mts` (새) | `orderTargets`, `runIsolated`, `summarize`, `selectBackfillTargets` — 적재 순서·실패 격리·요약 순수 로직 |
| `src/lib/flow/flow-targets.test.ts` (새) | 위 함수 테스트(가짜 loader로 실패 격리·10% 규칙) |
| `scripts/lib/flow-backfill-args.mjs` + `.d.mts` (새) | `parseBackfillArgs` — `--years/--ticker/--only-missing` (flow-backfill.mjs는 import 시 실행되므로 분리) |
| `src/lib/flow/flow-backfill-args.test.ts` (새) | 위 함수 테스트 |
| `scripts/lib/holdings.mjs` + `.d.mts` (새) | `loadHoldingStocks(log)` — DATABASE_URL guard + pg 조회, 절대 throw 안 함 |
| `scripts/flow-fetch.mjs` (수정) | 인라인 FLOW_UNIVERSE 제거 → pool.json import + 보유 합집합 + `runIsolated` + 요약/exit code |
| `scripts/flow-backfill.mjs` (수정) | 인라인 FLOW_UNIVERSE 제거, `--only-missing`, years 기본 1, 보유 합집합, `selectBackfillTargets` |
| `src/lib/server/flow-files.ts` (새) | `FLOW_DIR`, `loadFlowsFor(tickers, dir?)` — 지정 티커 파일만 읽기 |
| `src/lib/server/flow-files.test.ts` (새) | 실제 임시 디렉터리로 존재/손상/누락 케이스 |
| `src/app/api/observatory/route.ts` (수정) | 자체 `loadAllFlows` 삭제 → `loadFlowsFor(FLOW_UNIVERSE 티커)` |
| `src/lib/server/snapshot-data.ts` (수정) | 자체 `loadAllFlows` 삭제 → `loadFlowsFor`, `stockCandlesFor` 우선순위 뒤집기 + export |
| `src/lib/server/snapshot-data.test.ts` (새) | `stockCandlesFor`: candles 있으면 candles, 없으면 flow close |
| `src/lib/flow/avg-price.ts` (수정) | `FlowFile` 타입(sector `string|null`), `AvgPriceView.sector: string \| null` |
| `src/app/api/flow/route.ts` (수정) | `loadFlow`가 `FlowFile` 반환 |
| `src/components/SupplyAvgPrice.tsx`, `src/app/portfolio/page.tsx` (수정) | `<tr>/<td>`를 컴포넌트 안으로, 표시 조건 `h.market === "KR"` |
| `docs/deploy-coolify.md`, `~/Desktop/AI/Coolify/RUNBOOK.md` (수정) | 예약작업 20:30·소요시간, 풀 확장 운영 절차 |

---

### Task 0: 브랜치

**왜:** 이번 작업은 스크립트·서버 읽기·UI를 모두 건드리고 마지막에 밤새 백필과 서버 파일 이동이 따라온다. main을 언제든 배포 가능한 상태로 두려면 별도 브랜치에서 작업하고 `--no-ff`로 합치는 지금까지의 방식을 그대로 쓴다. **개념: 브랜치는 "되돌릴 수 있는 실험 공간"** — 중간에 방향이 바뀌어도 main은 무사하다.

- [ ] **Step 1: main 최신 확인 후 브랜치 생성**

```bash
cd ~/Desktop/AI/stock && git status --short && git log --oneline -1
git switch -c feat/flow-pool-expansion
```

Expected: 작업 트리 깨끗(`docs/`만 unpushed 커밋), `Switched to a new branch 'feat/flow-pool-expansion'`.

---

### Task 1: pool.json 단일 소스 + universe.ts가 JSON을 읽게

**왜:** 지금은 같은 30종목 목록이 `universe.ts`, `flow-fetch.mjs`, `flow-backfill.mjs` 세 곳에 복제돼 있다("종목 바꿀 때 세 파일 함께 고쳐라" 주석까지). 360종목이 되면 그 방식은 유지 불가능하다. 먼저 **데이터를 코드에서 떼어 JSON 한 파일로** 만들고, TS와 `.mjs` 둘 다 그 파일을 import하게 한다. 이 Task는 종목 수를 늘리지 않는다 — 30종목 그대로 옮기고 기존 테스트가 전부 초록인지만 본다. **개념: 단일 소스(single source of truth)** — 같은 사실을 두 곳에 적는 순간 둘은 언젠가 어긋난다.

**Files:**
- Create: `src/lib/flow/pool.json`, `src/lib/flow/pool.test.ts`, `src/lib/flow/universe.test.ts`
- Modify: `src/lib/flow/universe.ts`

**Interfaces:**
- Produces: `FLOW_POOL: PoolStock[]`, `PoolStock { ticker; name; market: "KOSPI"|"KOSDAQ"; sector: string|null; observatory: boolean; krxIndustry?: string }`, `FLOW_UNIVERSE: FlowStock[]`(불변), `FLOW_SECTORS: string[]`(불변). 스크립트는 `import pool from "../src/lib/flow/pool.json" with { type: "json" }`로 같은 파일을 읽는다(Task 4·5).

- [ ] **Step 1: 실패하는 테스트 — pool.json 불변식**

`src/lib/flow/pool.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import pool from "./pool.json";

// pool.json은 손으로도, scripts/pool-from-krx.mjs로도 바뀐다. 어느 쪽이든
// 이 불변식이 깨지면 flow-fetch가 잘못된 티커를 KIS에 던지거나 관측소가 빈다.
describe("pool.json", () => {
  it("티커는 6자리 숫자이고 중복이 없다", () => {
    const tickers = pool.stocks.map((s) => s.ticker);
    for (const t of tickers) expect(t).toMatch(/^\d{6}$/);
    expect(new Set(tickers).size).toBe(tickers.length);
  });

  it("market은 KOSPI 또는 KOSDAQ", () => {
    for (const s of pool.stocks) expect(["KOSPI", "KOSDAQ"]).toContain(s.market);
  });

  it("observatory 종목은 정확히 30개이고 전부 sector가 있다", () => {
    const obs = pool.stocks.filter((s) => s.observatory);
    expect(obs).toHaveLength(30);
    for (const s of obs) expect(typeof s.sector).toBe("string");
  });

  it("observatory가 아닌 종목은 sector가 null", () => {
    for (const s of pool.stocks.filter((s) => !s.observatory)) expect(s.sector).toBeNull();
  });

  it("updatedAt·source가 있다", () => {
    expect(pool.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(typeof pool.source).toBe("string");
  });
});
```

- [ ] **Step 2: RED 확인**

Run: `cd ~/Desktop/AI/stock && npx vitest run src/lib/flow/pool.test.ts`
Expected: FAIL — `Failed to resolve import "./pool.json"` (파일 없음).

- [ ] **Step 3: pool.json을 현재 30종목으로 생성**

기존 `universe.ts`의 30종목을 같은 순서로 옮긴다. 손으로 치지 말고 한 번 생성한다(현재 universe.ts가 아직 배열을 갖고 있을 때):

```bash
cd ~/Desktop/AI/stock && node --input-type=module -e '
import { readFileSync, writeFileSync } from "node:fs";
const src = readFileSync("src/lib/flow/universe.ts", "utf8");
const re = /ticker:\s*"(\d{6})",\s*name:\s*"([^"]+)",\s*sector:\s*"([^"]+)"/g;
const stocks = [];
for (const m of src.matchAll(re)) stocks.push({ ticker: m[1], name: m[2], market: "KOSPI", sector: m[3], observatory: true });
if (stocks.length !== 30) throw new Error(`30종목이어야 하는데 ${stocks.length}`);
const lines = stocks.map((s) => "    " + JSON.stringify(s));
const out = `{\n  "updatedAt": "2026-09-21",\n  "source": "src/lib/flow/universe.ts 30종목 이관 (KRX CSV 병합 전)",\n  "stocks": [\n${lines.join(",\n")}\n  ]\n}\n`;
writeFileSync("src/lib/flow/pool.json", out);
console.log("wrote", stocks.length);
'
head -6 src/lib/flow/pool.json
```

Expected: `wrote 30`, 첫 종목 `005930 삼성전자 반도체`. 한 종목이 한 줄이라 나중에 diff가 종목 단위로 읽힌다(이 형식은 Task 2의 `formatPool`이 그대로 유지한다).

- [ ] **Step 4: GREEN 확인**

Run: `npx vitest run src/lib/flow/pool.test.ts`
Expected: 5 passed.

- [ ] **Step 5: 실패하는 테스트 — universe.ts가 JSON에서 파생되는지**

`src/lib/flow/universe.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import pool from "./pool.json";
import { FLOW_POOL, FLOW_SECTORS, FLOW_UNIVERSE } from "./universe";

describe("universe.ts (pool.json 파생)", () => {
  it("FLOW_POOL은 pool.json의 stocks 그대로", () => {
    expect(FLOW_POOL).toHaveLength(pool.stocks.length);
    expect(FLOW_POOL[0].ticker).toBe(pool.stocks[0].ticker);
  });

  it("FLOW_UNIVERSE는 observatory 종목만, pool.json 순서대로, 기존 3필드만 갖는다", () => {
    const expected = pool.stocks
      .filter((s) => s.observatory)
      .map(({ ticker, name, sector }) => ({ ticker, name, sector }));
    expect(FLOW_UNIVERSE).toEqual(expected);
    expect(FLOW_UNIVERSE).toHaveLength(30);
  });

  it("관측소 순서 고정 — 첫 종목 삼성전자, 마지막 CJ제일제당(기존 유니버스와 동일)", () => {
    expect(FLOW_UNIVERSE[0]).toEqual({ ticker: "005930", name: "삼성전자", sector: "반도체" });
    expect(FLOW_UNIVERSE.at(-1)).toEqual({ ticker: "097950", name: "CJ제일제당", sector: "소비재" });
  });

  it("FLOW_SECTORS는 정렬된 12개 고유 섹터", () => {
    expect(FLOW_SECTORS).toEqual([...new Set(FLOW_UNIVERSE.map((s) => s.sector))].sort());
    expect(FLOW_SECTORS).toHaveLength(12);
  });
});
```

- [ ] **Step 6: RED 확인**

Run: `npx vitest run src/lib/flow/universe.test.ts`
Expected: FAIL — `FLOW_POOL` export 없음(`undefined`).

- [ ] **Step 7: universe.ts를 JSON 파생으로 교체**

`src/lib/flow/universe.ts` 전체를 아래로 바꾼다(기존 30종목 배열과 그 주석은 삭제 — 목록은 이제 pool.json에 있다):

```ts
// 수급 종목 풀의 단일 소스는 pool.json이다. 이 파일은 그 JSON에서 두 뷰를 파생한다:
//   FLOW_POOL     — 풀 전체(KOSPI200+KOSDAQ150, 보유종목은 스크립트가 런타임에 합친다)
//   FLOW_UNIVERSE — 관측소가 보는 30종목(observatory: true). 타입·순서는 예전 인라인
//                   배열과 동일해서 portfolio/sector.ts, journal/snapshot.ts,
//                   journal/agent-input.ts는 손대지 않는다.
// 스크립트(scripts/flow-fetch.mjs, flow-backfill.mjs)는 .ts를 못 읽으므로 같은
// pool.json을 `with { type: "json" }`으로 직접 import한다 — 복제본은 더 이상 없다.
import pool from "./pool.json";

export type PoolMarket = "KOSPI" | "KOSDAQ";

export interface PoolStock {
  ticker: string;
  name: string;
  market: PoolMarket;
  /** 12개 산업 분류(수작업). observatory 30만 값이 있고 나머지는 null */
  sector: string | null;
  /** true면 관측소 12섹터 집계에 들어간다 */
  observatory: boolean;
  /** KRX CSV의 업종명(참고용, 집계에 안 씀) */
  krxIndustry?: string;
}

export interface FlowStock {
  ticker: string;
  name: string;
  sector: string;
}

export const FLOW_POOL: PoolStock[] = pool.stocks as PoolStock[];

export const FLOW_UNIVERSE: FlowStock[] = FLOW_POOL.filter(
  (s): s is PoolStock & { sector: string } => s.observatory && s.sector !== null,
).map(({ ticker, name, sector }) => ({ ticker, name, sector }));

export const FLOW_SECTORS: string[] = [...new Set(FLOW_UNIVERSE.map((s) => s.sector))].sort();
```

- [ ] **Step 8: GREEN + 전체 회귀 + 타입**

Run: `npx vitest run && npx tsc --noEmit && npm run lint`
Expected: 전부 통과(기존 sector/snapshot/agent-input 테스트 포함). `tsc`가 `pool.json` import를 받아들이는 건 `tsconfig.json`의 `resolveJsonModule: true` 덕분.

- [ ] **Step 9: 커밋**

```bash
git add src/lib/flow/pool.json src/lib/flow/pool.test.ts src/lib/flow/universe.ts src/lib/flow/universe.test.ts
git commit -m "feat(flow): 종목 풀 단일 소스 pool.json + universe.ts JSON 파생" -m "Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>" -m "Claude-Session: https://claude.ai/code/session_01MadX5txAYgeg3PS1TbdBNu"
```

---

### Task 2: KRX CSV → pool.json 변환기(`pool-from-krx.mjs`)와 실제 풀 확장

**왜:** KRX 정보데이터시스템은 자동 다운로드를 막는다(curl은 "LOGOUT", 페이지 내 fetch는 HTML — 검증됨). 그래서 사용자가 코스피200·코스닥150 구성종목 CSV 2개를 내려받고, 스크립트가 그걸 pool.json으로 바꾼다. 변환의 핵심은 **기존 30종목의 `sector`·`observatory`를 잃지 않는 병합**이고, 함정은 KRX CSV가 EUC-KR이라는 점이다. 파싱·병합·출력은 순수 함수로 두고 파일 IO만 CLI에 남긴다. **개념: 파싱(문자열→구조)과 IO(파일 읽기)를 분리**하면 실제 KRX 파일 없이도 테스트할 수 있다.

**Files:**
- Create: `scripts/lib/krx-csv.mjs`, `scripts/lib/krx-csv.d.mts`, `src/lib/flow/krx-csv.test.ts`, `scripts/pool-from-krx.mjs`
- Modify: `package.json`(scripts), `src/lib/flow/pool.json`(변환 결과)

**Interfaces:**
- Produces: `parseKrxCsv(text: string): { ticker: string; name: string; krxIndustry?: string }[]`, `mergePool(prevStocks: PoolStock[], kospi: KrxRow[], kosdaq: KrxRow[], updatedAt: string): Pool`, `formatPool(pool: Pool): string`(한 종목 한 줄).

- [ ] **Step 1: 실패하는 테스트 — 파싱**

`src/lib/flow/krx-csv.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { formatPool, mergePool, parseKrxCsv } from "../../../scripts/lib/krx-csv.mjs";

const KOSPI_CSV = [
  "종목코드,종목명,업종명,종가,대비,등락률,시가총액",
  '"005930","삼성전자","전기·전자","70000","0","0.00","418000000000000"',
  '"012450","한화에어로스페이스","운송장비·부품","900000","0","0.00","41000000000000"',
  '"000100","유한양행","제약","110000","0","0.00","8000000000000"',
].join("\r\n");

const KOSDAQ_CSV = [
  "\uFEFF종목코드,종목명,업종명,종가",
  '"247540","에코프로비엠","일반전기전자","250000"',
  '"196170","알테오젠","제약","400000"',
].join("\n");

describe("parseKrxCsv", () => {
  it("헤더에서 종목코드·종목명·업종명 열을 찾아 행으로 만든다 (BOM·CRLF·따옴표 무시)", () => {
    expect(parseKrxCsv(KOSDAQ_CSV)).toEqual([
      { ticker: "247540", name: "에코프로비엠", krxIndustry: "일반전기전자" },
      { ticker: "196170", name: "알테오젠", krxIndustry: "제약" },
    ]);
  });

  it("따옴표 안의 쉼표를 열 구분자로 오해하지 않는다", () => {
    const csv = ['종목코드,종목명,업종명', '"005380","현대차","운송장비, 부품"'].join("\n");
    expect(parseKrxCsv(csv)).toEqual([{ ticker: "005380", name: "현대차", krxIndustry: "운송장비, 부품" }]);
  });

  it("종목코드 열이 없으면 throw", () => {
    expect(() => parseKrxCsv("코드,이름\n005930,삼성전자")).toThrow(/종목코드/);
  });

  it("6자리가 아닌 코드 행은 throw (열 위치가 밀린 파일을 조용히 받지 않는다)", () => {
    expect(() => parseKrxCsv("종목코드,종목명\n삼성전자,005930")).toThrow(/6자리/);
  });
});

const PREV = [
  { ticker: "005930", name: "삼성전자", market: "KOSPI" as const, sector: "반도체", observatory: true },
  { ticker: "012450", name: "한화에어로스페이스", market: "KOSPI" as const, sector: "방산", observatory: true },
  { ticker: "999999", name: "옛종목", market: "KOSPI" as const, sector: null, observatory: false },
];

describe("mergePool", () => {
  const merged = mergePool(PREV, parseKrxCsv(KOSPI_CSV), parseKrxCsv(KOSDAQ_CSV), "2026-09-21");

  it("observatory 종목이 기존 순서대로 맨 앞에 오고 sector·observatory를 유지한다", () => {
    expect(merged.stocks[0]).toMatchObject({ ticker: "005930", sector: "반도체", observatory: true, krxIndustry: "전기·전자" });
    expect(merged.stocks[1]).toMatchObject({ ticker: "012450", sector: "방산", observatory: true });
  });

  it("CSV에만 있는 종목은 sector null·observatory false로 뒤에 붙고 market은 어느 CSV 출신인지", () => {
    const yuhan = merged.stocks.find((s) => s.ticker === "000100");
    expect(yuhan).toEqual({ ticker: "000100", name: "유한양행", market: "KOSPI", sector: null, observatory: false, krxIndustry: "제약" });
    expect(merged.stocks.find((s) => s.ticker === "247540")?.market).toBe("KOSDAQ");
  });

  it("CSV에서 빠진 비-observatory 종목은 버린다 (지수 편출 반영)", () => {
    expect(merged.stocks.find((s) => s.ticker === "999999")).toBeUndefined();
  });

  it("observatory 종목이 CSV에 없어도 남긴다 (관측소 30은 지수 편출과 무관)", () => {
    const prev = [{ ticker: "128940", name: "한미약품", market: "KOSPI" as const, sector: "제약바이오", observatory: true }];
    const out = mergePool(prev, parseKrxCsv(KOSPI_CSV), [], "2026-09-21");
    expect(out.stocks.find((s) => s.ticker === "128940")).toMatchObject({ sector: "제약바이오", observatory: true, market: "KOSPI" });
  });

  it("같은 티커가 두 CSV에 모두 있으면 throw", () => {
    expect(() => mergePool([], parseKrxCsv(KOSPI_CSV), parseKrxCsv(KOSPI_CSV), "2026-09-21")).toThrow(/중복/);
  });

  it("updatedAt·source를 채운다", () => {
    expect(merged.updatedAt).toBe("2026-09-21");
    expect(merged.source).toMatch(/KRX/);
  });
});

describe("formatPool", () => {
  it("한 종목이 한 줄, 유효한 JSON, 끝에 개행", () => {
    const text = formatPool(mergePool(PREV, parseKrxCsv(KOSPI_CSV), [], "2026-09-21"));
    expect(text.endsWith("\n")).toBe(true);
    const lines = text.split("\n").filter((l) => l.includes('"ticker"'));
    expect(lines).toHaveLength(3); // 005930, 012450, 000100
    expect(JSON.parse(text).stocks).toHaveLength(3);
  });
});
```

- [ ] **Step 2: RED 확인**

Run: `npx vitest run src/lib/flow/krx-csv.test.ts`
Expected: FAIL — `Failed to resolve import "../../../scripts/lib/krx-csv.mjs"`.

- [ ] **Step 3: 순수 함수 구현**

`scripts/lib/krx-csv.mjs`:

```js
// KRX 정보데이터시스템 "지수 구성종목" CSV → pool.json 변환의 순수 부분.
// 파일 읽기·인코딩 판별은 scripts/pool-from-krx.mjs가 맡고, 여기는 문자열만 받는다
// (그래서 src/lib/flow/krx-csv.test.ts가 실제 KRX 파일 없이 검증할 수 있다).
//
// KRX CSV의 열 순서는 화면 설정에 따라 달라질 수 있어 헤더 이름으로 찾는다.
// 값은 따옴표로 감싸져 오고 업종명에 쉼표가 들어갈 수 있어 따옴표를 인식하는
// 분리기를 쓴다.

// 따옴표 안의 쉼표를 보존하며 한 줄을 셀 배열로 나눈다. ""는 따옴표 이스케이프.
export function splitCsvLine(line) {
  const cells = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      cells.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells.map((c) => c.trim());
}

/** @returns {{ ticker: string, name: string, krxIndustry?: string }[]} */
export function parseKrxCsv(text) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length === 0) throw new Error("빈 CSV");
  const header = splitCsvLine(lines[0]);
  const codeIdx = header.indexOf("종목코드");
  const nameIdx = header.indexOf("종목명");
  const industryIdx = header.indexOf("업종명");
  if (codeIdx < 0 || nameIdx < 0) {
    throw new Error(`헤더에 종목코드/종목명 열이 없습니다: ${header.join(" | ")}`);
  }
  return lines.slice(1).map((line, i) => {
    const cells = splitCsvLine(line);
    const ticker = cells[codeIdx] ?? "";
    if (!/^\d{6}$/.test(ticker)) {
      throw new Error(`${i + 2}번째 줄 종목코드가 6자리가 아닙니다: "${ticker}"`);
    }
    const row = { ticker, name: cells[nameIdx] ?? "" };
    if (industryIdx >= 0 && cells[industryIdx]) row.krxIndustry = cells[industryIdx];
    return row;
  });
}

/**
 * 기존 pool + 두 CSV → 새 pool.
 *  - observatory 종목은 기존 순서대로 맨 앞, sector·observatory 보존. CSV에서 빠져도 남긴다
 *    (관측소 30은 지수 편출과 무관하게 계속 봐야 시계열이 안 끊긴다).
 *  - CSV에만 있는 종목은 sector null / observatory false로 뒤에 붙는다.
 *  - 기존에 있었지만 이번 CSV에 없는 비-observatory 종목은 버린다(편출 반영).
 */
export function mergePool(prevStocks, kospi, kosdaq, updatedAt) {
  const marketOf = new Map(); // ticker -> "KOSPI" | "KOSDAQ"
  const csvRow = new Map(); // ticker -> row
  for (const [market, rows] of [["KOSPI", kospi], ["KOSDAQ", kosdaq]]) {
    for (const r of rows) {
      if (marketOf.has(r.ticker)) throw new Error(`중복 티커 ${r.ticker}(${r.name}) — 두 CSV에 모두 있습니다`);
      marketOf.set(r.ticker, market);
      csvRow.set(r.ticker, r);
    }
  }

  const stocks = [];
  const seen = new Set();
  for (const p of prevStocks) {
    if (!p.observatory) continue;
    const row = csvRow.get(p.ticker);
    const entry = {
      ticker: p.ticker,
      name: p.name,
      market: marketOf.get(p.ticker) ?? p.market,
      sector: p.sector,
      observatory: true,
    };
    const industry = row?.krxIndustry ?? p.krxIndustry;
    if (industry) entry.krxIndustry = industry;
    stocks.push(entry);
    seen.add(p.ticker);
  }
  for (const [ticker, row] of csvRow) {
    if (seen.has(ticker)) continue;
    const entry = { ticker, name: row.name, market: marketOf.get(ticker), sector: null, observatory: false };
    if (row.krxIndustry) entry.krxIndustry = row.krxIndustry;
    stocks.push(entry);
    seen.add(ticker);
  }

  return {
    updatedAt,
    source: `KRX 정보데이터시스템 지수 구성종목 CSV (코스피200 ${kospi.length} + 코스닥150 ${kosdaq.length}) + 관측소 30 보존`,
    stocks,
  };
}

// 한 종목이 한 줄 — git diff가 "어느 종목이 들어오고 나갔나"로 읽힌다.
export function formatPool(pool) {
  const lines = pool.stocks.map((s) => "    " + JSON.stringify(s));
  return `{\n  "updatedAt": ${JSON.stringify(pool.updatedAt)},\n  "source": ${JSON.stringify(pool.source)},\n  "stocks": [\n${lines.join(",\n")}\n  ]\n}\n`;
}
```

`scripts/lib/krx-csv.d.mts`:

```ts
// krx-csv.mjs의 타입 선언 — tsc는 .mjs를 직접 타입 추론하지 못하므로 여기 명시한다.
import type { PoolStock } from "../../src/lib/flow/universe";

export interface KrxRow {
  ticker: string;
  name: string;
  krxIndustry?: string;
}
export interface Pool {
  updatedAt: string;
  source: string;
  stocks: PoolStock[];
}
export declare function splitCsvLine(line: string): string[];
export declare function parseKrxCsv(text: string): KrxRow[];
export declare function mergePool(prevStocks: PoolStock[], kospi: KrxRow[], kosdaq: KrxRow[], updatedAt: string): Pool;
export declare function formatPool(pool: Pool): string;
```

- [ ] **Step 4: GREEN 확인**

Run: `npx vitest run src/lib/flow/krx-csv.test.ts && npx tsc --noEmit`
Expected: 11 passed, tsc 통과.

- [ ] **Step 5: CLI 작성**

`scripts/pool-from-krx.mjs`:

```js
// KRX 구성종목 CSV 2개 → src/lib/flow/pool.json
//   npm run pool:from-krx -- ~/Downloads/kospi200.csv ~/Downloads/kosdaq150.csv
//
// KRX 정보데이터시스템은 자동 다운로드를 막는다(2026-09-20 검증: curl은 "LOGOUT",
// 페이지 안 fetch는 HTML). 그래서 사람이 내려받는다:
//   data.krx.co.kr → 지수 → 주가지수 → 구성종목 → 코스피 200 / 코스닥 150 → CSV 다운로드
// 내려온 파일은 EUC-KR(CP949)이다 — UTF-8로 먼저 시도하고 실패하면 EUC-KR로 읽는다.
import { readFileSync, writeFileSync } from "node:fs";
import { formatPool, mergePool, parseKrxCsv } from "./lib/krx-csv.mjs";
import { todayKst } from "./lib/kst.mjs";

const POOL_FILE = "src/lib/flow/pool.json";

function decode(buf) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder("euc-kr").decode(buf);
  }
}

const [kospiPath, kosdaqPath] = process.argv.slice(2);
if (!kospiPath || !kosdaqPath) {
  console.error("사용법: node scripts/pool-from-krx.mjs <kospi200.csv> <kosdaq150.csv>");
  process.exit(1);
}

const kospi = parseKrxCsv(decode(readFileSync(kospiPath)));
const kosdaq = parseKrxCsv(decode(readFileSync(kosdaqPath)));
const prev = JSON.parse(readFileSync(POOL_FILE, "utf8"));
const next = mergePool(prev.stocks, kospi, kosdaq, todayKst());
writeFileSync(POOL_FILE, formatPool(next));

const obs = next.stocks.filter((s) => s.observatory).length;
console.log(`코스피200 ${kospi.length} + 코스닥150 ${kosdaq.length} → pool.json ${next.stocks.length}종목 (관측소 ${obs})`);
console.log(`  기존 ${prev.stocks.length} → ${next.stocks.length} (${POOL_FILE})`);
```

`package.json` scripts에 추가(`"flow:backfill"` 줄 아래):

```json
    "pool:from-krx": "node scripts/pool-from-krx.mjs",
```

- [ ] **Step 6: 커밋(변환기)**

```bash
npm run lint && git add scripts/lib/krx-csv.mjs scripts/lib/krx-csv.d.mts src/lib/flow/krx-csv.test.ts scripts/pool-from-krx.mjs package.json
git commit -m "feat(flow): KRX 구성종목 CSV → pool.json 변환기" -m "Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>" -m "Claude-Session: https://claude.ai/code/session_01MadX5txAYgeg3PS1TbdBNu"
```

- [ ] **Step 7: 사용자 단계 — CSV 2개 내려받기 (사용자가 한다)**

사용자에게 안내: 브라우저에서 https://data.krx.co.kr → 기본통계 → 지수 → 주가지수 → **구성종목** → 지수명 "코스피 200" 조회 → 우상단 **CSV** 다운로드 → 같은 방법으로 "코스닥 150". 두 파일 경로(예: `~/Downloads/data_….csv`)를 알려달라고 한다. 파일 이름은 KRX가 정한 대로여도 된다.

- [ ] **Step 8: 변환 실행 + 불변식 테스트**

```bash
cd ~/Desktop/AI/stock && npm run pool:from-krx -- "<kospi200.csv 경로>" "<kosdaq150.csv 경로>"
npx vitest run src/lib/flow/pool.test.ts src/lib/flow/universe.test.ts
git diff --stat src/lib/flow/pool.json
```

Expected: `코스피200 200 + 코스닥150 150 → pool.json 3xx종목 (관측소 30)`(관측소 30이 코스피200 안에 있으면 350, 아닌 게 있으면 그만큼 더). 테스트 9개 전부 통과 — 특히 "observatory 정확히 30". 30이 아니면 CSV 파일이 뒤바뀌었거나 인코딩 문제이니 `head -3 <csv> | iconv -f cp949 -t utf-8`로 헤더를 눈으로 확인한다.

- [ ] **Step 9: 커밋(풀 데이터)**

```bash
git add src/lib/flow/pool.json
git commit -m "data(flow): pool.json을 KOSPI200+KOSDAQ150(+관측소 30)로 확장" -m "Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>" -m "Claude-Session: https://claude.ai/code/session_01MadX5txAYgeg3PS1TbdBNu"
```

---

### Task 3: 적재 순서·실패 격리·요약 — `scripts/lib/flow-targets.mjs`

**왜:** 30종목일 때는 "하나 실패하면 전체 throw"가 오히려 안전했다(45초짜리 작업, 다시 돌리면 된다). 360종목·10분짜리 작업에서는 300번째 종목의 일시 오류가 앞 299개의 성공을 무의미하게 만들면 안 되고, 반대로 절반이 실패했는데 "완료"라고 끝나도 안 된다. 그래서 (1) 중요한 것부터(관측소 → 보유 → 나머지), (2) 종목 단위로 격리, (3) 끝에 요약 + 10% 규칙으로 exit code. 이 세 가지는 네트워크 없이도 검증할 수 있는 순수 로직이라 KIS 호출과 분리해 먼저 만든다. **개념: 의존성 주입** — `runIsolated`는 "종목 하나를 적재하는 함수"와 "sleep"을 인자로 받는다. 테스트에선 가짜를 넣고, 실전에선 진짜 `loadStock`을 넣는다.

**Files:**
- Create: `scripts/lib/flow-targets.mjs`, `scripts/lib/flow-targets.d.mts`, `src/lib/flow/flow-targets.test.ts`

**Interfaces:**
- Produces:
  - `orderTargets(pool: PoolStock[], holdings: {ticker;name}[]): TargetStock[]` — `TargetStock = { ticker; name; market: PoolMarket|null; sector: string|null; observatory: boolean }`
  - `runIsolated(targets, loadOne: (stock) => Promise<R>, { gapMs, sleep, log }): Promise<{ results: (R & {stock})[]; failed: { stock; error: string }[] }>`
  - `summarize({results, failed}, elapsedMs): { line: string; exitCode: 0|1 }`
  - `selectBackfillTargets(ordered, { ticker, onlyMissing, exists }): TargetStock[]`

- [ ] **Step 1: 실패하는 테스트**

`src/lib/flow/flow-targets.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { orderTargets, runIsolated, selectBackfillTargets, summarize } from "../../../scripts/lib/flow-targets.mjs";

const POOL = [
  { ticker: "005930", name: "삼성전자", market: "KOSPI" as const, sector: "반도체", observatory: true },
  { ticker: "000100", name: "유한양행", market: "KOSPI" as const, sector: null, observatory: false },
  { ticker: "247540", name: "에코프로비엠", market: "KOSDAQ" as const, sector: null, observatory: false },
  { ticker: "009540", name: "HD한국조선해양", market: "KOSPI" as const, sector: "조선", observatory: true },
];

describe("orderTargets", () => {
  it("관측소 → 보유 → 나머지 순서, 중복 없음", () => {
    const out = orderTargets(POOL, [
      { ticker: "247540", name: "에코프로비엠" },
      { ticker: "005930", name: "삼성전자" }, // 관측소이기도 함 — 앞에서 이미 나옴
    ]);
    expect(out.map((s) => s.ticker)).toEqual(["005930", "009540", "247540", "000100"]);
  });

  it("풀에 없는 보유종목은 market null·sector null·observatory false로 합쳐진다", () => {
    const out = orderTargets(POOL, [{ ticker: "003670", name: "포스코퓨처엠" }]);
    expect(out[2]).toEqual({ ticker: "003670", name: "포스코퓨처엠", market: null, sector: null, observatory: false });
  });

  it("보유가 없으면 관측소 → 나머지", () => {
    expect(orderTargets(POOL, []).map((s) => s.ticker)).toEqual(["005930", "009540", "000100", "247540"]);
  });
});

describe("runIsolated", () => {
  const targets = orderTargets(POOL, []);
  const noSleep = async () => {};

  it("한 종목이 throw해도 나머지는 계속 돌고, failed에 종목·메시지가 남는다", async () => {
    const calls: string[] = [];
    const loadOne = async (s: { ticker: string }) => {
      calls.push(s.ticker);
      if (s.ticker === "009540") throw new Error("조회 실패 HD한국조선해양(009540): EGW00201");
      return { added: 1 };
    };
    const out = await runIsolated(targets, loadOne, { gapMs: 0, sleep: noSleep, log: () => {} });
    expect(calls).toEqual(["005930", "009540", "000100", "247540"]);
    expect(out.results.map((r) => r.stock.ticker)).toEqual(["005930", "000100", "247540"]);
    expect(out.failed).toEqual([{ stock: targets[1], error: "조회 실패 HD한국조선해양(009540): EGW00201" }]);
  });

  it("종목 사이에만 gapMs만큼 sleep한다 (마지막 뒤엔 안 잔다)", async () => {
    const slept: number[] = [];
    await runIsolated(targets, async () => ({}), { gapMs: 1500, sleep: async (ms: number) => { slept.push(ms); }, log: () => {} });
    expect(slept).toEqual([1500, 1500, 1500]);
  });

  it("실패한 종목은 log로 알린다", async () => {
    const logged: string[] = [];
    await runIsolated(targets.slice(0, 1), async () => { throw new Error("boom"); }, { gapMs: 0, sleep: noSleep, log: (m: string) => logged.push(m) });
    expect(logged.join("\n")).toMatch(/건너뜀.*삼성전자\(005930\).*boom/);
  });
});

describe("summarize", () => {
  const ok = (n: number) => Array.from({ length: n }, (_, i) => ({ stock: { ticker: String(i).padStart(6, "0"), name: `s${i}` } }));
  const bad = (n: number) => Array.from({ length: n }, (_, i) => ({ stock: { ticker: `9${i}`.padStart(6, "0"), name: `f${i}` }, error: "x" }));

  it("성공 N / 건너뜀 M / 소요 S초 한 줄", () => {
    const { line, exitCode } = summarize({ results: ok(350), failed: bad(3) }, 612_000);
    expect(line).toBe("완료: 성공 350 / 건너뜀 3 / 소요 612초");
    expect(exitCode).toBe(0);
  });

  it("건너뜀이 전체의 10%를 넘으면 exit 1", () => {
    expect(summarize({ results: ok(89), failed: bad(11) }, 0).exitCode).toBe(1);
    expect(summarize({ results: ok(90), failed: bad(10) }, 0).exitCode).toBe(0); // 정확히 10%는 통과
  });

  it("전부 실패(토큰 문제 등)면 exit 1", () => {
    expect(summarize({ results: [], failed: bad(5) }, 0).exitCode).toBe(1);
  });
});

describe("selectBackfillTargets", () => {
  const ordered = orderTargets(POOL, []);

  it("--ticker는 그 종목만", () => {
    expect(selectBackfillTargets(ordered, { ticker: "000100", onlyMissing: false, exists: () => true }).map((s) => s.ticker)).toEqual(["000100"]);
  });

  it("--only-missing은 파일이 없는 종목만 (exists 콜백으로 판단)", () => {
    const has = new Set(["005930", "009540"]);
    const out = selectBackfillTargets(ordered, { ticker: null, onlyMissing: true, exists: (t: string) => has.has(t) });
    expect(out.map((s) => s.ticker)).toEqual(["000100", "247540"]);
  });

  it("--ticker가 풀·보유에 없으면 빈 배열 (호출자가 FAIL 처리)", () => {
    expect(selectBackfillTargets(ordered, { ticker: "111111", onlyMissing: false, exists: () => false })).toEqual([]);
  });
});
```

- [ ] **Step 2: RED 확인**

Run: `npx vitest run src/lib/flow/flow-targets.test.ts`
Expected: FAIL — 모듈 없음.

- [ ] **Step 3: 구현**

`scripts/lib/flow-targets.mjs`:

```js
// flow-fetch.mjs / flow-backfill.mjs가 공유하는 순수 로직 — 어떤 종목을 어떤
// 순서로 돌리고, 하나가 실패하면 어떻게 하고, 끝에 무엇을 보고할지.
// 네트워크·파일 IO는 전부 인자로 받는다(테스트: src/lib/flow/flow-targets.test.ts).

/**
 * 관측소 → 보유 → 나머지. 중요한 것부터 — KIS가 중간에 죽어도 관측소 30과
 * 내 보유는 이미 끝나 있게. 보유종목이 풀 밖이면(코스피200·코스닥150 밖의
 * 소형주) market null로 합친다 — flow-fetch는 market을 안 쓰므로 문제 없다.
 */
export function orderTargets(pool, holdings) {
  const byTicker = new Map(pool.map((s) => [s.ticker, s]));
  const out = [];
  const seen = new Set();
  const push = (s) => {
    if (seen.has(s.ticker)) return;
    seen.add(s.ticker);
    out.push({ ticker: s.ticker, name: s.name, market: s.market ?? null, sector: s.sector ?? null, observatory: !!s.observatory });
  };
  for (const s of pool) if (s.observatory) push(s);
  for (const h of holdings) push(byTicker.get(h.ticker) ?? { ticker: h.ticker, name: h.name, market: null, sector: null, observatory: false });
  for (const s of pool) push(s);
  return out;
}

/**
 * 종목 단위 격리 실행. loadOne이 throw하면 그 종목만 failed에 적고 계속한다.
 * 30종목 시절엔 "하나 실패 = 전체 throw"가 맞았지만 360종목·10분 작업에선
 * 300번째의 일시 오류가 앞 299개를 버리게 하면 안 된다.
 */
export async function runIsolated(targets, loadOne, { gapMs, sleep, log }) {
  const results = [];
  const failed = [];
  for (let i = 0; i < targets.length; i++) {
    const stock = targets[i];
    try {
      const r = await loadOne(stock);
      results.push({ ...r, stock });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      failed.push({ stock, error });
      log(`  건너뜀 ${stock.name}(${stock.ticker}): ${error}`);
    }
    if (i < targets.length - 1) await sleep(gapMs);
  }
  return { results, failed };
}

/**
 * 마지막 한 줄 + exit code. 건너뜀이 10%를 넘으면 1 — Coolify 예약작업 화면에
 * "실패"로 보이게 하는 유일한 수단이 exit code다(별도 알림은 아직 없다).
 */
export function summarize({ results, failed }, elapsedMs) {
  const total = results.length + failed.length;
  const line = `완료: 성공 ${results.length} / 건너뜀 ${failed.length} / 소요 ${Math.round(elapsedMs / 1000)}초`;
  const exitCode = total === 0 || failed.length > total * 0.1 ? 1 : 0;
  return { line, exitCode };
}

/** 백필 대상: --ticker면 그 종목만, --only-missing이면 파일 없는 종목만. */
export function selectBackfillTargets(ordered, { ticker, onlyMissing, exists }) {
  let out = ordered;
  if (ticker) out = out.filter((s) => s.ticker === ticker);
  if (onlyMissing) out = out.filter((s) => !exists(s.ticker));
  return out;
}
```

`scripts/lib/flow-targets.d.mts`:

```ts
// flow-targets.mjs의 타입 선언 — tsc는 .mjs를 직접 타입 추론하지 못하므로 여기 명시한다.
import type { PoolMarket } from "../../src/lib/flow/universe";

export interface TargetStock {
  ticker: string;
  name: string;
  market: PoolMarket | null;
  sector: string | null;
  observatory: boolean;
}
export interface HoldingStock {
  ticker: string;
  name: string;
}
export interface PoolLike {
  ticker: string;
  name: string;
  market?: PoolMarket | null;
  sector?: string | null;
  observatory?: boolean;
}
export declare function orderTargets(pool: PoolLike[], holdings: HoldingStock[]): TargetStock[];
export declare function runIsolated<S extends { ticker: string; name: string }, R extends object>(
  targets: S[],
  loadOne: (stock: S) => Promise<R>,
  opts: { gapMs: number; sleep: (ms: number) => Promise<void>; log: (msg: string) => void },
): Promise<{ results: (R & { stock: S })[]; failed: { stock: S; error: string }[] }>;
export declare function summarize(
  out: { results: { stock: unknown }[]; failed: { stock: unknown; error: string }[] },
  elapsedMs: number,
): { line: string; exitCode: 0 | 1 };
export declare function selectBackfillTargets<S extends { ticker: string }>(
  ordered: S[],
  opts: { ticker: string | null; onlyMissing: boolean; exists: (ticker: string) => boolean },
): S[];
```

- [ ] **Step 4: GREEN 확인**

Run: `npx vitest run src/lib/flow/flow-targets.test.ts && npx tsc --noEmit`
Expected: 12 passed, tsc 통과.

- [ ] **Step 5: 커밋**

```bash
git add scripts/lib/flow-targets.mjs scripts/lib/flow-targets.d.mts src/lib/flow/flow-targets.test.ts
git commit -m "feat(flow): 적재 순서·실패 격리·요약 순수 로직 (flow-targets.mjs)" -m "Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>" -m "Claude-Session: https://claude.ai/code/session_01MadX5txAYgeg3PS1TbdBNu"
```

---

### Task 4: `flow-fetch.mjs` 리팩터 — pool.json + 보유 합집합 + 격리 + 요약

**왜:** 이제 부품이 다 있으니 실제 적재 스크립트를 바꾼다. 바뀌는 건 "어떤 종목을(pool+보유), 어떤 순서로(orderTargets), 실패하면 어떻게(runIsolated), 끝에 뭘 말할지(summarize)"뿐이고, KIS 호출·토큰·병합·atomicWrite는 한 글자도 안 건드린다. 보유 조회는 `backtest-fetch.mjs` [5]의 guard 패턴을 따로 떼어 `holdings.mjs`로 만든다 — 백필도 같은 걸 쓴다. **개념: 리팩터의 안전선** — 검증된 부분(KIS 호출)은 그대로 두고 껍데기(루프)만 갈아 끼우면, 문제가 생겼을 때 의심할 곳이 좁다.

**Files:**
- Create: `scripts/lib/holdings.mjs`, `scripts/lib/holdings.d.mts`
- Modify: `scripts/flow-fetch.mjs`(헤더 주석·인라인 FLOW_UNIVERSE·실행부)

**Interfaces:**
- Consumes: Task 3의 `orderTargets/runIsolated/summarize`, Task 1의 `pool.json`.
- Produces: `loadHoldingStocks(log: (msg) => void): Promise<{ticker; name}[]>` — DATABASE_URL 없거나 쿼리 실패 시 `[]`(절대 throw 안 함). `loadStock`은 이제 `stock.sector`가 `null`일 수 있어 파일에 `sector: null`이 기록된다(spec §3).

- [ ] **Step 1: holdings.mjs (IO만 있는 얇은 모듈 — 테스트는 Step 6의 실제 실행으로 대신한다)**

`scripts/lib/holdings.mjs`:

```js
// 보유종목(KR) 조회 — flow-fetch/flow-backfill이 풀에 런타임으로 합치는 목록.
// backtest-fetch.mjs [5]와 같은 규칙: DATABASE_URL 없으면 건너뛰고, 쿼리 실패는
// 경고만 남기고 계속한다. 보유 조회가 안 된다고 관측소 적재까지 멈추면 안 된다.
import pg from "pg";

/** @returns {Promise<{ ticker: string, name: string }[]>} */
export async function loadHoldingStocks(log) {
  if (!process.env.DATABASE_URL) {
    log("  보유종목: DATABASE_URL 없음, 건너뜀");
    return [];
  }
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const { rows } = await pool.query("select distinct ticker, name from holdings where market = 'KR' order by ticker");
    log(`  보유종목: ${rows.length}종목`);
    return rows.map((r) => ({ ticker: String(r.ticker), name: String(r.name) }));
  } catch (e) {
    log(`  경고: 보유종목 조회 실패 — 풀만 적재합니다 (${e.message})`);
    return [];
  } finally {
    await pool.end();
  }
}
```

`scripts/lib/holdings.d.mts`:

```ts
// holdings.mjs의 타입 선언 — tsc는 .mjs를 직접 타입 추론하지 못하므로 여기 명시한다.
export declare function loadHoldingStocks(log: (msg: string) => void): Promise<{ ticker: string; name: string }[]>;
```

- [ ] **Step 2: flow-fetch.mjs — import와 인라인 목록 교체**

`scripts/flow-fetch.mjs` 상단 import 블록을 다음으로 바꾸고, `// src/lib/flow/universe.ts와 같은 목록이다. …` 주석부터 `];`까지의 **인라인 `FLOW_UNIVERSE` 배열 전체를 삭제**한다:

```js
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { existsSync } from "node:fs";
// 종목 풀의 단일 소스. .ts는 못 읽지만 JSON은 Node 22+가 바로 import한다.
import pool from "../src/lib/flow/pool.json" with { type: "json" };
import { loadHoldingStocks } from "./lib/holdings.mjs";
import { orderTargets, runIsolated, summarize } from "./lib/flow-targets.mjs";
```

헤더 주석의 첫 줄 아래에 한 단락 추가:

```js
// 2026-09-21 풀 확장: 종목은 src/lib/flow/pool.json(KOSPI200+KOSDAQ150, 관측소 30
// 포함) + DB 보유종목(KR)의 합집합이다. 관측소 → 보유 → 나머지 순서로 돌고,
// 종목 하나의 실패는 그 종목만 건너뛴다(scripts/lib/flow-targets.mjs). 건너뜀이
// 10%를 넘으면 exit 1 — Coolify 예약작업 화면이 실패로 보이는 유일한 경로.
```

`loadStock`의 `sector: stock.sector,` 줄은 그대로 둔다 — 풀 종목은 `null`이 들어가고, 읽는 쪽(Task 8의 `FlowFile`)이 이를 허용한다.

- [ ] **Step 3: flow-fetch.mjs — 실행부 교체**

`await mkdir(OUT_DIR, …)`부터 파일 끝까지를 아래로 바꾼다:

```js
await mkdir(OUT_DIR, { recursive: true });
const startedAt = Date.now();

console.log("\n[1] 토큰");
const token = await getToken();

console.log("\n[2] 대상 종목");
const holdings = await loadHoldingStocks(console.log);
const targets = orderTargets(pool.stocks, holdings);
const obsCount = targets.filter((s) => s.observatory).length;
console.log(`  풀 ${pool.stocks.length} + 보유 ${holdings.length} → ${targets.length}종목 (관측소 ${obsCount} 먼저)`);

console.log(`\n[3] 투자자별 수급 적재 (${targets.length}종목, 약 ${Math.round((targets.length * GAP_MS) / 1000)}초)`);
const outcome = await runIsolated(targets, (stock) => loadStock(token, stock), { gapMs: GAP_MS, sleep, log: console.log });

const { results, failed } = outcome;
const allFrom = results.map((r) => r.from).filter(Boolean).sort()[0];
const allTo = results.map((r) => r.to).filter(Boolean).sort().at(-1);
const noNewCount = results.filter((r) => r.added === 0).length;

console.log(`\n전체 저장 구간: ${allFrom} ~ ${allTo}`);
console.log(`신규 없음: ${noNewCount}/${results.length}종목 (같은 날 재실행이면 정상)`);
if (failed.length > 0) {
  console.log(`건너뜀 목록: ${failed.map((f) => `${f.stock.name}(${f.stock.ticker})`).join(", ")}`);
}
const { line, exitCode } = summarize(outcome, Date.now() - startedAt);
console.log(line);
process.exit(exitCode);
```

- [ ] **Step 4: 정적 검사**

Run: `npm run lint && node --check scripts/flow-fetch.mjs && npx vitest run`
Expected: 전부 통과. (`node --check`는 실행 없이 문법만 본다 — `with { type: "json" }` 구문이 Node 24에서 받아들여지는지 여기서 확인된다.)

- [ ] **Step 5: 단일 종목 실전 확인 (사용자가 직접 쳐도 됨)**

`.env.local`에 `KIS_APP_KEY/SECRET`·`DATABASE_URL`(로컬 stock-pg)이 있다. 전체 360종목을 돌리기 전에 실패 격리가 실제로 도는지 보기 위해, 로컬 dev DB로 보유만 돌려본다 — 보유 조회 로그와 "관측소 먼저" 순서를 확인한다:

```bash
cd ~/Desktop/AI/stock && ls data/flow > data/flow-before-expansion.txt && wc -l data/flow-before-expansion.txt   # Task 10 백필 대상 기준(확장 전 파일 목록) — 반드시 먼저
npm run flow:fetch 2>&1 | tee data/flow-fetch-first.log | tail -8
grep -c "건너뜀 " data/flow-fetch-first.log
```

Expected: `[2] 대상 종목`에 `보유종목: N종목`, `풀 3xx + 보유 N → 3xx종목 (관측소 30 먼저)`; 약 9~12분 뒤 `완료: 성공 3xx / 건너뜀 0~수 / 소요 5xx~7xx초`; exit code 0(`echo $?`). 상장폐지·거래정지 종목이 있으면 건너뜀에 잡히는 게 정상이다(KIS `EGW00123` 등). **10% 초과면 멈추고 사용자에게 보고** — 토큰·키 문제일 가능성이 크다.

이 실행이 `data/flow/`에 새 파일 ~330개(각 30거래일)를 만든다. 이 파일들은 Task 10에서 백필로 1년치가 채워진다. 파일 수: `ls data/flow | wc -l`.

- [ ] **Step 6: 커밋**

```bash
git add scripts/lib/holdings.mjs scripts/lib/holdings.d.mts scripts/flow-fetch.mjs
git commit -m "feat(flow): flow-fetch를 풀+보유 합집합·실패 격리·요약/exit code로" -m "Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>" -m "Claude-Session: https://claude.ai/code/session_01MadX5txAYgeg3PS1TbdBNu"
```

---

### Task 5: `flow-backfill.mjs` — `--only-missing`, years 기본 1, 같은 대상 목록

**왜:** 새로 들어온 ~330종목은 flow-fetch가 30거래일밖에 못 준다. 수급평단 60일 창과 관측소 비교를 위해 네이버에서 1년치(≈13페이지/종목)를 채운다. 기존 30종목은 이미 5년치가 있으니 **파일이 없는 종목만** 돌아야 하고(`--only-missing`), 대상·순서는 flow-fetch와 정확히 같아야 "fetch는 됐는데 backfill은 빠진 종목"이 생기지 않는다. **개념: 멱등성(idempotent)** — `--only-missing`이 있으면 스크립트를 몇 번 다시 돌려도 이미 한 일은 반복하지 않는다. 밤새 돌리다 끊겨도 그냥 다시 실행하면 된다.

**Files:**
- Modify: `scripts/flow-backfill.mjs`(헤더·import·인라인 목록·parseArgs·실행부)
- Test: `src/lib/flow/flow-backfill-args.test.ts`(새, `parseArgs`만)

**Interfaces:**
- Consumes: Task 3 `orderTargets/selectBackfillTargets`, Task 4 `loadHoldingStocks`, Task 1 `pool.json`.
- Produces: `parseArgs(argv): { years: number; ticker: string|null; onlyMissing: boolean }` (export).

- [ ] **Step 1: 실패하는 테스트 — parseArgs**

`parseArgs`는 현재 파일 안의 비-export 함수라 테스트하려면 export가 필요하다. 그런데 `flow-backfill.mjs`는 import 시점에 실행부가 돌아버린다(top-level `await`). 그래서 `parseArgs`를 `scripts/lib/flow-targets.mjs` 옆의 새 파일로 뺀다.

`src/lib/flow/flow-backfill-args.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { parseBackfillArgs } from "../../../scripts/lib/flow-backfill-args.mjs";

describe("parseBackfillArgs", () => {
  it("기본값: years 1, ticker null, onlyMissing false", () => {
    expect(parseBackfillArgs([])).toEqual({ years: 1, ticker: null, onlyMissing: false });
  });

  it("--years 5 --ticker 005930 --only-missing", () => {
    expect(parseBackfillArgs(["--years", "5", "--ticker", "005930", "--only-missing"])).toEqual({
      years: 5,
      ticker: "005930",
      onlyMissing: true,
    });
  });

  it("--years가 숫자가 아니거나 0 이하면 throw", () => {
    expect(() => parseBackfillArgs(["--years", "abc"])).toThrow(/--years/);
    expect(() => parseBackfillArgs(["--years", "0"])).toThrow(/--years/);
  });
});
```

- [ ] **Step 2: RED 확인**

Run: `npx vitest run src/lib/flow/flow-backfill-args.test.ts`
Expected: FAIL — 모듈 없음.

- [ ] **Step 3: 구현 + 선언**

`scripts/lib/flow-backfill-args.mjs`:

```js
// flow-backfill.mjs의 CLI 인자. 파일을 따로 뺀 이유: flow-backfill.mjs는 import되는
// 순간 실행부가 돌아서 테스트에서 불러올 수 없다.
//   --years N        몇 년치(기본 1 — 풀 확장 후 신규 종목 기본값. 관측소 30은 5년치가 이미 있다)
//   --ticker 6자리   한 종목만
//   --only-missing   data/flow/<ticker>.json이 없는 종목만 (재실행해도 한 일은 반복 안 함)
export function parseBackfillArgs(argv) {
  let years = 1;
  let ticker = null;
  let onlyMissing = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--years") years = Number(argv[++i]);
    else if (argv[i] === "--ticker") ticker = argv[++i];
    else if (argv[i] === "--only-missing") onlyMissing = true;
  }
  if (!Number.isFinite(years) || years <= 0) {
    throw new Error(`--years 값이 올바르지 않습니다: ${years}`);
  }
  return { years, ticker, onlyMissing };
}
```

`scripts/lib/flow-backfill-args.d.mts`:

```ts
// flow-backfill-args.mjs의 타입 선언 — tsc는 .mjs를 직접 타입 추론하지 못하므로 여기 명시한다.
export declare function parseBackfillArgs(argv: string[]): { years: number; ticker: string | null; onlyMissing: boolean };
```

- [ ] **Step 4: GREEN 확인**

Run: `npx vitest run src/lib/flow/flow-backfill-args.test.ts`
Expected: 3 passed.

- [ ] **Step 5: flow-backfill.mjs 수정**

(a) 헤더 주석 1~3행을 다음으로:

```js
// 일일 투자자별 수급 "관측소"의 시계를 과거로 되돌리는 백필(기본 1년).
//   npm run flow:backfill -- --only-missing            (풀 확장 후 신규 종목만, 1년치)
//   npm run flow:backfill -- --years 5 --ticker 005930 (단일 종목)
```

(b) import 블록 끝에 추가:

```js
import pool from "../src/lib/flow/pool.json" with { type: "json" };
import { loadHoldingStocks } from "./lib/holdings.mjs";
import { orderTargets, selectBackfillTargets } from "./lib/flow-targets.mjs";
import { parseBackfillArgs } from "./lib/flow-backfill-args.mjs";
```

(c) `// src/lib/flow/universe.ts와 같은 목록이다.` 주석부터 `];`까지 **인라인 `FLOW_UNIVERSE` 삭제**. `// ── CLI 인자 ──`부터 `function parseArgs … }`까지 **삭제**(Step 3의 모듈로 옮겼다).

(d) `// ── 실행 ──`부터 `await mkdir(OUT_DIR, { recursive: true });`까지를 아래로:

```js
// ── 실행 ──
const { years, ticker, onlyMissing } = parseBackfillArgs(process.argv.slice(2));
const pageBudget = Math.ceil((years * 250) / ROWS_PER_PAGE);

if (!existsSync(BROWSE)) {
  console.error(`FAIL browse 바이너리를 찾을 수 없습니다: ${BROWSE}`);
  process.exit(1);
}

await mkdir(OUT_DIR, { recursive: true });

// flow-fetch.mjs와 같은 합집합·같은 순서(관측소 → 보유 → 나머지). DATABASE_URL은
// npm 스크립트가 .env.local을 안 넣으므로 필요하면 `node --env-file=.env.local`로 직접 실행.
const holdings = await loadHoldingStocks(console.log);
const ordered = orderTargets(pool.stocks, holdings);
const targets = selectBackfillTargets(ordered, {
  ticker,
  onlyMissing,
  exists: (t) => existsSync(`${OUT_DIR}/${t}.json`),
});
if (ticker && targets.length === 0) {
  console.error(`FAIL --ticker ${ticker} 는 풀·보유종목에 없습니다.`);
  process.exit(1);
}
if (targets.length === 0) {
  console.log("\n대상 없음 — 모든 종목의 파일이 이미 있습니다 (--only-missing).");
  process.exit(0);
}

console.log(
  `\n[1] 네이버 금융 수급 백필 (${targets.length}종목${onlyMissing ? ", 파일 없는 종목만" : ""}, ${years}년 ≈ ${pageBudget}페이지/종목, 약 ${Math.round((targets.length * pageBudget * (GAP_MS + 1500)) / 60000)}분)`
);
console.log(`    출처: https://finance.naver.com/item/frgn.naver?code=<티커>&page=<N>`);
```

`const results = []; for (const stock of targets) …` 이하 요약 출력은 그대로 둔다(백필은 페이지 단위 재시도가 이미 있고, 한 종목이 끝내 실패하면 throw로 멈추는 편이 낫다 — 다시 `--only-missing`으로 실행하면 그 종목부터 이어진다).

(e) `package.json`의 `"flow:backfill"`을 `.env.local`을 읽게 바꾼다(보유종목 합집합을 위해):

```json
    "flow:backfill": "node --env-file-if-exists=.env.local scripts/flow-backfill.mjs",
```

- [ ] **Step 6: 정적 검사 + 단일 종목 실전(작게)**

```bash
npm run lint && node --check scripts/flow-backfill.mjs && npx vitest run
npm run flow:backfill -- --ticker 005930 --years 1 --only-missing
```

Expected: lint·테스트 통과. 두 번째 명령은 `005930.json`이 이미 있으므로 `대상 없음 — 모든 종목의 파일이 이미 있습니다`로 exit 0. 이어서 풀에서 관측소 밖 한 종목을 골라(예: pool.json에서 `observatory: false`인 첫 티커) 1년치 백필이 실제로 도는지 본다:

```bash
T=$(node -e 'const p=require("./src/lib/flow/pool.json");console.log(p.stocks.find(s=>!s.observatory).ticker)')
npm run flow:backfill -- --ticker "$T" --years 1
node -e "const f=require('./data/flow/$T.json');console.log(f.name,f.sector,f.days.length,f.days[0].date,f.days.at(-1).date)"
```

Expected: 약 13페이지 순회, `days.length` ≈ 240~250(Task 4에서 받은 30일 + 네이버 ~220일), `sector null`, 첫 날짜가 약 1년 전.

- [ ] **Step 7: 커밋**

```bash
git add scripts/flow-backfill.mjs scripts/lib/flow-backfill-args.mjs scripts/lib/flow-backfill-args.d.mts src/lib/flow/flow-backfill-args.test.ts package.json
git commit -m "feat(flow): flow-backfill --only-missing, 기본 1년, 풀+보유 대상" -m "Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>" -m "Claude-Session: https://claude.ai/code/session_01MadX5txAYgeg3PS1TbdBNu"
```

---

### Task 6: `loadFlowsFor` — 관측소·스냅샷이 관측소 30 파일만 읽게

**왜:** 관측소(`/api/observatory`)와 매매 스냅샷(`snapshot-data.ts`)은 지금 `readdirSync("data/flow")`로 **폴더의 모든 파일**을 읽어 섹터 집계에 넣는다. 파일이 360개가 되면 (1) 요청마다 360개 JSON 파싱, (2) `sector: null`인 330종목이 집계에 섞여 들어가 관측소가 깨진다. 읽을 파일을 **관측소 티커 목록으로 지정**하면 두 문제가 한 번에 사라지고, 두 곳의 복제된 `loadAllFlows`도 한 함수로 합쳐진다. **개념: 화이트리스트 읽기** — "폴더에 있는 것 전부"가 아니라 "내가 아는 것만" 읽으면 폴더에 뭐가 추가돼도 동작이 안 변한다.

**Files:**
- Create: `src/lib/server/flow-files.ts`, `src/lib/server/flow-files.test.ts`
- Modify: `src/app/api/observatory/route.ts:58-71,103`, `src/lib/server/snapshot-data.ts`(`loadAllFlows` 삭제·`FLOW_DIR` import·`loadSnapshotInputs`)

**Interfaces:**
- Produces: `export const FLOW_DIR = "data/flow"`, `export function loadFlowsFor(tickers: readonly string[], dir = FLOW_DIR): StockFlow[]` — 없는 파일·손상 파일은 조용히 뺀다, 순서는 `tickers` 순.

- [ ] **Step 1: 실패하는 테스트 (실제 임시 디렉터리 — fs mock 없이)**

`src/lib/server/flow-files.test.ts`:

```ts
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadFlowsFor } from "./flow-files";

let dir: string;
const day = { date: "2026-09-19", close: 100, foreign: 1, institution: 2, individual: 3, foreignQty: 1, institutionQty: 2, individualQty: 3 };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "flow-files-"));
  writeFileSync(join(dir, "005930.json"), JSON.stringify({ ticker: "005930", name: "삼성전자", sector: "반도체", days: [day] }));
  writeFileSync(join(dir, "000660.json"), JSON.stringify({ ticker: "000660", name: "SK하이닉스", sector: "반도체", days: [day] }));
  writeFileSync(join(dir, "000100.json"), JSON.stringify({ ticker: "000100", name: "유한양행", sector: null, days: [day] }));
  writeFileSync(join(dir, "999999.json"), "{ 깨진 json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("loadFlowsFor", () => {
  it("지정한 티커의 파일만, 지정한 순서로 읽는다 (폴더의 다른 파일은 무시)", () => {
    const flows = loadFlowsFor(["000660", "005930"], dir);
    expect(flows.map((f) => f.ticker)).toEqual(["000660", "005930"]);
  });

  it("없는 파일·손상 파일은 조용히 뺀다", () => {
    const flows = loadFlowsFor(["005930", "111111", "999999"], dir);
    expect(flows.map((f) => f.ticker)).toEqual(["005930"]);
  });

  it("디렉터리가 없으면 빈 배열", () => {
    expect(loadFlowsFor(["005930"], join(dir, "없음"))).toEqual([]);
  });
});
```

- [ ] **Step 2: RED 확인**

Run: `npx vitest run src/lib/server/flow-files.test.ts`
Expected: FAIL — `./flow-files` 없음.

- [ ] **Step 3: 구현**

`src/lib/server/flow-files.ts`:

```ts
// data/flow/<ticker>.json 읽기 — 관측소(/api/observatory)와 매매 스냅샷(snapshot-data.ts)이
// 공유한다. 풀 확장(2026-09-21) 전에는 둘 다 readdirSync로 폴더 전체를 읽었는데,
// 파일이 30 → ~360개가 되면서 (1) 요청마다 360개 파싱, (2) sector: null인 풀 종목이
// 12섹터 집계에 섞이는 문제가 생겼다. 그래서 "폴더에 있는 것 전부"가 아니라
// "호출자가 아는 티커만" 읽는다 — 폴더에 뭐가 더 생겨도 관측소 동작은 안 변한다.
import { existsSync, readFileSync } from "node:fs";
import type { StockFlow } from "@/lib/flow/aggregate";

export const FLOW_DIR = "data/flow";

/** tickers 순서대로 파일을 읽는다. 없는 파일·손상 파일은 조용히 뺀다(관측소는 있는 종목만으로 그린다). */
export function loadFlowsFor(tickers: readonly string[], dir: string = FLOW_DIR): StockFlow[] {
  const flows: StockFlow[] = [];
  for (const ticker of tickers) {
    const path = `${dir}/${ticker}.json`;
    if (!existsSync(path)) continue;
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8"));
      if (parsed?.ticker && Array.isArray(parsed?.days)) flows.push(parsed as StockFlow);
    } catch {
      // 손상된 종목 파일 하나 때문에 전체를 못 그리게 하지 않는다 — 빼고 계속한다
    }
  }
  return flows;
}
```

- [ ] **Step 4: GREEN 확인**

Run: `npx vitest run src/lib/server/flow-files.test.ts`
Expected: 3 passed.

- [ ] **Step 5: 관측소 라우트 연결**

`src/app/api/observatory/route.ts`:
- import에 `import { loadFlowsFor } from "@/lib/server/flow-files";`와 `import { FLOW_UNIVERSE } from "@/lib/flow/universe";` 추가(이미 `FLOW_UNIVERSE`를 import하고 있으면 중복 추가하지 않는다).
- 파일 안의 `const FLOW_DIR = "data/flow";`와 `function loadAllFlows(): StockFlow[] { … }`(58~71행) **삭제**. `StockFlow` type import가 다른 곳에서 안 쓰이면 함께 삭제(`tsc`/lint가 알려준다).
- 103행 `const flows = loadAllFlows();` → 

```ts
  // 관측소 30종목만 — data/flow에는 풀(~360) 파일이 있지만 12섹터 집계는 관측소 것만 본다.
  const flows = loadFlowsFor(FLOW_UNIVERSE.map((s) => s.ticker));
```

- [ ] **Step 6: 관측소 테스트가 여전히 초록인지**

`src/app/api/observatory/route.test.ts`는 `node:fs`를 mock한다(`existsSync`는 dirs∪files, `readFileSync`는 files map). `loadFlowsFor`는 파일마다 `existsSync`+`readFileSync`만 쓰므로 그 mock 위에서 그대로 돈다 — 테스트의 `fsState.dirs.set("data/flow", ["005930.json"])`+`files.set("data/flow/005930.json", …)` 케이스에서 삼성전자(관측소)가 읽힌다.

Run: `npx vitest run src/app/api/observatory`
Expected: 전부 통과. 실패하면 mock의 `existsSync`가 `files` map도 보는지 확인(그래야 파일 단위 존재 확인이 된다).

- [ ] **Step 7: snapshot-data.ts 연결**

`src/lib/server/snapshot-data.ts`:
- import: `import { existsSync, readdirSync, readFileSync } from "node:fs";` 유지(캔들 로더가 쓴다). 추가: `import { FLOW_DIR, loadFlowsFor } from "@/lib/server/flow-files";`, `import { FLOW_UNIVERSE } from "@/lib/flow/universe";`
- `const FLOW_DIR = "data/flow";` 줄 **삭제**(import로 대체).
- `function loadAllFlows(): StockFlow[] { … }` **삭제**. `StockFlow` type import도 삭제.
- `loadSnapshotInputs`의 `flows: loadAllFlows(),` → `flows: loadFlowsFor(FLOW_UNIVERSE.map((s) => s.ticker)),`
- 파일 첫 줄 주석의 `수급(30종목)`은 그대로 맞다(관측소 30만 읽으므로).

Run: `npx vitest run && npx tsc --noEmit && npm run lint`
Expected: 전부 통과.

- [ ] **Step 8: 커밋**

```bash
git add src/lib/server/flow-files.ts src/lib/server/flow-files.test.ts src/app/api/observatory/route.ts src/lib/server/snapshot-data.ts
git commit -m "refactor(flow): 관측소·스냅샷이 관측소 30 파일만 읽도록 loadFlowsFor 도입" -m "Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>" -m "Claude-Session: https://claude.ai/code/session_01MadX5txAYgeg3PS1TbdBNu"
```

---

### Task 7: `stockCandlesFor` 우선순위 뒤집기 — candles 먼저, flow close는 대체

**왜:** 스냅샷의 종목 가격은 지금 "flow 파일의 close(고가·저가 없음) 먼저, 없으면 `data/candles/KR-<ticker>-D.json`"이다. 30종목일 땐 그 30종목의 진짜 OHLC 캔들이 없어서 flow close가 유일한 선택이었다. 풀이 360이 되면 **일지 종목(backtest-fetch [5]가 진짜 캔들을 받는 종목)에 flow 파일도 생겨서** close만 있는 가짜 캔들이 진짜 OHLC를 가리게 된다. 우선순위를 뒤집으면 진짜가 있으면 진짜를 쓰고, 없을 때만 close 승격본을 쓴다. 이 회귀는 spec 팩트체크에서 잡힌 것이라 테스트로 고정한다. **개념: 데이터 우선순위는 "더 진실에 가까운 쪽"** — 같은 종목의 두 소스가 있으면 정보량이 많은 쪽이 이긴다.

**Files:**
- Modify: `src/lib/server/snapshot-data.ts`(`flowCloseCandles`, `stockCandlesFor` — dir 주입·export)
- Create: `src/lib/server/snapshot-data.test.ts`

**Interfaces:**
- Produces: `export function stockCandlesFor(ticker: string, dirs = { candlesDir: CANDLES_DIR, flowDir: FLOW_DIR }): Candle[] | undefined`.

- [ ] **Step 1: 실패하는 테스트**

`src/lib/server/snapshot-data.test.ts`:

```ts
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stockCandlesFor } from "./snapshot-data";

let root: string;
let dirs: { candlesDir: string; flowDir: string };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "snapshot-data-"));
  dirs = { candlesDir: join(root, "candles"), flowDir: join(root, "flow") };
  mkdirSync(dirs.candlesDir);
  mkdirSync(dirs.flowDir);
  writeFileSync(
    join(dirs.flowDir, "005930.json"),
    JSON.stringify({ ticker: "005930", name: "삼성전자", sector: "반도체", days: [{ date: "2026-09-19", close: 70000 }] }),
  );
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("stockCandlesFor", () => {
  it("진짜 캔들(data/candles/KR-<ticker>-D.json)이 있으면 그것을 쓴다 — flow close가 OHLC를 가리면 안 된다", () => {
    writeFileSync(
      join(dirs.candlesDir, "KR-005930-D.json"),
      JSON.stringify({ candles: [{ date: "2026-09-19", open: 69000, high: 71000, low: 68500, close: 70000 }] }),
    );
    expect(stockCandlesFor("005930", dirs)).toEqual([{ date: "2026-09-19", open: 69000, high: 71000, low: 68500, close: 70000 }]);
  });

  it("진짜 캔들이 없으면 flow close를 open=high=low=close로 승격한다", () => {
    expect(stockCandlesFor("005930", dirs)).toEqual([{ date: "2026-09-19", open: 70000, high: 70000, low: 70000, close: 70000 }]);
  });

  it("둘 다 없으면 undefined", () => {
    expect(stockCandlesFor("000660", dirs)).toBeUndefined();
  });
});
```

- [ ] **Step 2: RED 확인**

Run: `npx vitest run src/lib/server/snapshot-data.test.ts`
Expected: FAIL — `stockCandlesFor`가 export되지 않음(`is not a function`).

- [ ] **Step 3: 구현**

`src/lib/server/snapshot-data.ts`에서 `flowCloseCandles`와 `stockCandlesFor`를 아래로 교체:

```ts
/** data/flow/<ticker>.json의 close만 있는 하루치를 Candle로 승격한다(open=high=low=close). */
function flowCloseCandles(ticker: string, flowDir: string): Candle[] | undefined {
  const path = `${flowDir}/${ticker}.json`;
  if (!existsSync(path)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    if (!Array.isArray(parsed?.days)) return undefined;
    return (parsed.days as { date: string; close: number }[]).map((d) => ({
      date: d.date,
      open: d.close,
      high: d.close,
      low: d.close,
      close: d.close,
    }));
  } catch {
    return undefined;
  }
}

/**
 * 종목 가격: data/candles/KR-<ticker>-D.json(진짜 OHLC) 먼저, 없으면 data/flow의 close 승격본.
 * 풀 확장(2026-09-21) 전에는 순서가 반대였다 — 30종목엔 진짜 캔들이 없어 flow가 유일했다.
 * 지금은 일지 종목(backtest-fetch [5])에 flow 파일도 같이 생기므로 close만 있는 쪽이
 * OHLC를 가리면 안 된다. dirs는 테스트용 주입.
 */
export function stockCandlesFor(
  ticker: string,
  dirs: { candlesDir: string; flowDir: string } = { candlesDir: CANDLES_DIR, flowDir: FLOW_DIR },
): Candle[] | undefined {
  return loadCandleFile(`${dirs.candlesDir}/KR-${ticker}-D.json`)?.candles ?? flowCloseCandles(ticker, dirs.flowDir);
}
```

`loadSnapshotInputs` 안의 `stockCandles: stockCandlesFor(ticker)`는 그대로(기본 dirs).

- [ ] **Step 4: GREEN + 회귀**

Run: `npx vitest run && npx tsc --noEmit`
Expected: 전부 통과. 스냅샷 관련 기존 테스트(`src/lib/journal/*.test.ts`, `src/app/api/journal/**`)가 초록인지 특히 본다.

- [ ] **Step 5: 커밋**

```bash
git add src/lib/server/snapshot-data.ts src/lib/server/snapshot-data.test.ts
git commit -m "fix(snapshot): 종목 가격은 진짜 캔들 우선, flow close는 대체" -m "Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>" -m "Claude-Session: https://claude.ai/code/session_01MadX5txAYgeg3PS1TbdBNu"
```

---

### Task 8: `/portfolio` — KR 보유 전부에 수급평단, `sector: null` 파일 허용

**왜:** 이 전체 작업의 사용자 눈에 보이는 결과가 여기다. 지금은 `universeSector(h.market, h.ticker)`가 truthy일 때만(=관측소 30 안) 수급평단 줄을 그린다. 풀 확장 후엔 KR 보유 대부분에 파일이 있으므로 조건을 `h.market === "KR"`로 바꾸고, 파일이 없는 종목은 컴포넌트가 이미 하듯 `null`을 돌려줘 줄을 안 그린다. 그러려면 `<tr>/<td>` 껍데기가 컴포넌트 안으로 들어가야 한다(없는 종목이 빈 줄을 남기지 않게). 그리고 풀 종목 파일은 `sector: null`이라 `/api/flow`의 타입이 이를 허용해야 한다. **개념: "그릴지 말지"의 결정은 데이터를 아는 쪽이 한다** — 페이지는 종목이 KR인지만 알고, 파일이 있는지는 컴포넌트(fetch 결과)가 안다.

**Files:**
- Modify: `src/lib/flow/avg-price.ts:100-125`, `src/app/api/flow/route.ts`, `src/components/SupplyAvgPrice.tsx`, `src/app/portfolio/page.tsx:317-323`
- Test: `src/lib/flow/avg-price.test.ts`(케이스 1개 추가)

**Interfaces:**
- Produces: `export type FlowFile = Omit<StockFlow, "sector"> & { sector: string | null }`, `buildAvgPriceView(stock: FlowFile, window)`, `AvgPriceView.sector: string | null`.

- [ ] **Step 1: 실패하는 테스트 — sector null 파일도 view가 나온다**

`src/lib/flow/avg-price.test.ts`의 `buildAvgPriceView` describe 블록 끝에 추가(기존 fixture 이름은 파일 안의 것을 쓴다 — 아래는 `days` fixture를 새로 만든 독립 케이스):

```ts
  it("풀 종목 파일(sector: null)도 view를 만들고 sector는 null로 돌려준다", () => {
    const days = Array.from({ length: 20 }, (_, i) => ({
      date: `2026-08-${String(i + 1).padStart(2, "0")}`,
      close: 10000,
      foreign: 10,
      institution: 5,
      individual: -15,
      foreignQty: 1000,
      institutionQty: 500,
      individualQty: -1500,
    }));
    const view = buildAvgPriceView({ ticker: "000100", name: "유한양행", sector: null, days }, 20);
    expect(view.sector).toBeNull();
    expect(view.actors.foreign.avgPrice).toBe(10000);
  });
```

- [ ] **Step 2: RED 확인**

Run: `npx tsc --noEmit`
Expected: `avg-price.test.ts`에서 `Type 'null' is not assignable to type 'string'`(sector). (vitest는 타입을 안 보므로 통과할 수 있다 — 이 케이스의 RED는 tsc다.)

- [ ] **Step 3: 타입 넓히기**

`src/lib/flow/avg-price.ts`:
- `AvgPriceView` 정의 위에 추가:

```ts
/** data/flow/<ticker>.json 한 파일. 풀 종목(관측소 밖)은 sector가 null이다 — StockFlow(관측소 집계용)와 그 점만 다르다. */
export type FlowFile = Omit<StockFlow, "sector"> & { sector: string | null };
```

- `AvgPriceView`의 `sector: string;` → `sector: string | null;`
- `buildAvgPriceView(stock: StockFlow, window: AvgWindow)` → `buildAvgPriceView(stock: FlowFile, window: AvgWindow)`. 본문 `sector: stock.sector,`는 그대로.

`src/app/api/flow/route.ts`:
- `import type { StockFlow } from "@/lib/flow/aggregate";` 삭제, `import { AVG_WINDOWS, buildAvgPriceView, type AvgWindow, type FlowFile } from "@/lib/flow/avg-price";`
- `loadFlow(ticker: string): FlowFile | undefined`, `return parsed as FlowFile;`

- [ ] **Step 4: GREEN**

Run: `npx tsc --noEmit && npx vitest run src/lib/flow src/app/api/flow`
Expected: 통과.

- [ ] **Step 5: 컴포넌트가 `<tr>/<td>`를 갖게**

`src/components/SupplyAvgPrice.tsx`의 `return (` 블록: 바깥 `<div className="text-xs">…</div>`를 아래로 감싼다(안쪽은 그대로):

```tsx
  return (
    <tr className="border-b border-line/60 last:border-0">
      <td className="whitespace-normal px-4 pb-3 pt-0 pl-12" colSpan={9}>
        <div className="text-xs">
          {/* …기존 내용 그대로… */}
        </div>
      </td>
    </tr>
  );
```

`if (!view) return null;` 위 주석을 갱신: `// 아직 로딩이거나 파일이 없으면(풀 밖 종목·아직 적재 전) 줄 자체를 그리지 않는다 — 빈 줄로 표를 어지럽히지 않기 위해.`

- [ ] **Step 6: 페이지 조건 교체**

`src/app/portfolio/page.tsx` 317~323행을:

```tsx
                    {/* KR 보유 전부 — 파일이 없는 종목은 컴포넌트가 줄을 만들지 않는다(풀 밖 소형주·적재 전). */}
                    {h.market === "KR" && (
                      <SupplyAvgPrice ticker={h.ticker} myAvgPrice={h.avgPrice} current={priceOf(h)} />
                    )}
```

377행 `autoSector={universeSector(h.market, h.ticker)}`는 그대로 둔다(섹터 드롭다운 기본값은 여전히 관측소 12섹터 기준).

- [ ] **Step 7: 정적 검사 + 로컬 눈 확인**

Run: `npx tsc --noEmit && npm run lint && npx vitest run`
Expected: 통과. `universeSector` import가 page.tsx에서 여전히 377행에 쓰이므로 unused 경고 없음.

로컬 dev(`npm run dev`, 이미 떠 있으면 그대로)에서 http://localhost:3000/portfolio 를 열어 KR 보유 각 행 아래에 "큰손 평단 …" 줄이 붙는지 본다 — 관측소 밖 보유(예: 보령·테크윙·삼현)에도 붙어야 한다(Task 4에서 30일치 적재됨). US 보유엔 없다. 이 확인은 사용자가 직접 브라우저로 한다. 필요하면 `/browse` 스킬(`$B goto http://localhost:3000/portfolio` → `$B text`)로 대신 본다 — `mcp__claude-in-chrome__*`은 쓰지 않는다.

- [ ] **Step 8: 커밋**

```bash
git add src/lib/flow/avg-price.ts src/lib/flow/avg-price.test.ts src/app/api/flow/route.ts src/components/SupplyAvgPrice.tsx src/app/portfolio/page.tsx
git commit -m "feat(portfolio): KR 보유 전부에 수급평단, sector null 파일 허용" -m "Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>" -m "Claude-Session: https://claude.ai/code/session_01MadX5txAYgeg3PS1TbdBNu"
```

---

### Task 9: 문서 — `deploy-coolify.md`, `RUNBOOK.md`

**왜:** 예약작업 시각(18:00→20:30)과 소요시간(45초→9~12분), 그리고 "풀을 갱신하는 법(KRX CSV → `pool:from-krx`)"과 "백필은 Mac에서 돌려 서버로 옮긴다"는 절차는 코드에 안 남는다. 다음에 이 일을 하는 사람(6개월 뒤의 우리)이 읽을 곳은 두 문서뿐이다. **개념: 운영 지식은 코드 밖에 산다** — 문서가 없으면 "왜 20:30인가"는 대화 로그 속에 묻힌다.

**Files:**
- Modify: `docs/deploy-coolify.md:99,110-127`, `~/Desktop/AI/Coolify/RUNBOOK.md`("stock 앱 (M12)" 절)

- [ ] **Step 1: deploy-coolify.md**

- 99행의 `수급 30종목 37,665행` 문구 → `수급 관측소 30종목(5년치) + 풀 ~330종목(1년치, 2026-09-21 확장)`.
- 예약작업 표(110~127행)에서 `| 18:00 | npm run flow:fetch | 45초 |` 행을:

```markdown
| 20:30 | `npm run flow:fetch` | 9~12분 | KOSPI200+KOSDAQ150+보유(~360종목, 1.5초 간격). 20:30인 이유: NXT 애프터마켓(~20:00) 종료 후 KIS 투자자별 집계가 안정된 뒤. 종목 하나 실패는 건너뛰고, 건너뜀 10% 초과면 exit 1 |
```

(표 열 수는 기존 표에 맞춘다 — 기존 표에 설명 열이 없으면 마지막 셀은 표 아래 문장으로 뺀다.)

- 표 아래에 단락 추가:

```markdown
**종목 풀 갱신(분기 1회 정도, KRX 지수 정기변경 후):** KRX 정보데이터시스템 → 지수 → 주가지수 → 구성종목 → 코스피 200 / 코스닥 150 → CSV 2개 다운로드 → `npm run pool:from-krx -- <kospi200.csv> <kosdaq150.csv>` → `npx vitest run src/lib/flow/pool.test.ts` → 커밋·push(자동배포). 새로 편입된 종목은 다음 20:30 실행부터 30거래일치가 쌓이고, 1년치가 필요하면 Mac에서 `npm run flow:backfill -- --only-missing` 후 새 파일만 서버 볼륨 `/app/data/flow`로 옮긴다(RUNBOOK M12 "풀 백필 이관" 참조). 자동 다운로드는 KRX가 막는다(curl "LOGOUT", 2026-09-20 검증).
```

- [ ] **Step 2: RUNBOOK.md (M12 절)**

`~/Desktop/AI/Coolify/RUNBOOK.md`의 "stock 앱 (M12)" 절 끝에 소절 추가:

```markdown
#### 수급 종목 풀 확장 (2026-09-21)
- 종목 단일 소스: `stock/src/lib/flow/pool.json`(KOSPI200+KOSDAQ150, 관측소 30은 `observatory: true`). 보유종목(KR)은 스크립트가 DB에서 런타임에 합친다.
- 예약작업 flow:fetch **18:00 → 20:30 KST**(UTC cron `30 11 * * *`), 소요 9~12분. 실패 종목은 건너뛰고 `완료: 성공 N / 건너뜀 M / 소요 S초`, 10% 초과 실패 시 exit 1 → Coolify 화면에 실패로 표시(알림은 아직 없음).
- **풀 백필 이관 절차**(Mac에서 1년치 백필 후 서버로 새 파일만):
  1. Mac: `cd ~/Desktop/AI/stock && npm run flow:backfill -- --only-missing` (약 3시간, 끊기면 같은 명령 재실행)
  2. Mac: 새 파일만 tar — `cd data/flow && ls *.json | sort > /tmp/local.txt`; 서버: `sudo docker exec <컨테이너> ls /app/data/flow | sort > ~/server.txt` → `scp`로 가져와 `comm -23 /tmp/local.txt server.txt`가 새 파일 목록 → `tar czf ~/flow-new.tgz -T 목록`
  3. 서버: `scp` 후 `sudo docker cp ~/flow-new.tgz <컨테이너>:/app/data/` → `sudo docker exec <컨테이너> tar xzf /app/data/flow-new.tgz -C /app/data/flow` → 검사 `sudo docker exec <컨테이너> ls /app/data/flow | wc -l`
  4. 기존 30종목 파일은 절대 덮어쓰지 않는다(서버 쪽이 더 최신).
- 컨테이너 이름은 `sudo docker ps --format '{{.Names}}' | grep zwdzpbgnxgvhzijsvbi81tn9`.
```

- [ ] **Step 3: 커밋(stock 저장소만 — RUNBOOK은 Coolify 폴더, git 저장소 아님)**

```bash
cd ~/Desktop/AI/stock && git add docs/deploy-coolify.md
git commit -m "docs: 예약작업 20:30·풀 갱신 절차" -m "Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>" -m "Claude-Session: https://claude.ai/code/session_01MadX5txAYgeg3PS1TbdBNu"
```

---

### Task 10: 운영 — 백필·서버 이관·예약작업 변경·merge·push

**왜:** 코드가 끝나도 서버의 `data/flow`에는 여전히 30개 파일뿐이다. 순서가 중요하다: **(1) 코드 배포 전에 서버 파일을 먼저 채우면** 배포 직후부터 `/portfolio`에 전부 보이고, **(2) 예약작업 시각은 배포 후 바꾼다**(예전 코드가 20:30에 돌아도 30종목이라 무해하지만, 새 코드가 18:00에 돌면 NXT 반영 전 데이터라 하루치가 어긋난다). 모든 서버 변경은 사용자 OK 후. **개념: 배포 순서는 "데이터 먼저, 코드 나중"** — `holdings.sector` 컬럼 때와 같은 원칙.

**Files:** 없음(운영 절차). 로그는 `~/Desktop/AI/stock/data/`(gitignored)에.

- [ ] **Step 1: 밤새 백필 (Mac, 사용자 OK 후 시작)**

```bash
cd ~/Desktop/AI/stock && nohup npm run flow:backfill -- --only-missing > data/backfill-pool.log 2>&1 &
tail -3 data/backfill-pool.log
```

Expected: `[1] 네이버 금융 수급 백필 (3xx종목, 파일 없는 종목만, 1년 ≈ 13페이지/종목, 약 1xx분)`. 아침에 `grep -c "페이지 순회" data/backfill-pool.log`가 대상 수와 같은지, `tail -2`가 `완료.`인지 본다. 중간에 죽었으면 같은 명령을 다시(`--only-missing`이 이미 된 종목을 건너뛴다). **주의: Task 4 Step 5에서 flow:fetch가 이미 파일을 만들었다면 `--only-missing`이 그 종목들을 건너뛴다.** 그 경우엔 Task 4 이전 파일 목록을 기준으로 해야 하므로, Task 4 Step 5를 돌리기 **전에** `ls data/flow > data/flow-before-expansion.txt`를 떠 두고, 백필은 `--only-missing` 대신 그 목록 밖 종목을 `--ticker`로 돌리는 루프를 쓴다:

```bash
cd ~/Desktop/AI/stock && for t in $(node -e 'const p=require("./src/lib/flow/pool.json");const b=new Set(require("fs").readFileSync("data/flow-before-expansion.txt","utf8").split("\n"));for(const s of p.stocks)if(!b.has(s.ticker+".json"))console.log(s.ticker)'); do npm run flow:backfill -- --ticker "$t" --years 1 >> data/backfill-pool.log 2>&1 || echo "FAIL $t" >> data/backfill-pool.log; done
```

(Task 4 Step 5 앞에 이 목록을 뜨는 명령을 그 Step에 포함한다 — 아래 Self-review에서 반영.)

- [ ] **Step 2: 로컬 최종 확인**

```bash
cd ~/Desktop/AI/stock && npx vitest run && npx tsc --noEmit && npm run lint
node -e 'const fs=require("fs");const d=fs.readdirSync("data/flow").filter(f=>f.endsWith(".json"));let short=0;for(const f of d){const j=JSON.parse(fs.readFileSync("data/flow/"+f));if(j.days.length<200)short++}console.log("files",d.length,"under200days",short)'
```

Expected: 전부 통과, `files 3xx under200days 0~수개`(신규 상장 종목은 1년이 안 돼 짧을 수 있다 — 정상).

- [ ] **Step 3: 서버로 새 파일만 이관 (사용자 OK 후)**

```bash
# Mac
cd ~/Desktop/AI/stock/data/flow && ls *.json | sort > ../flow-local.txt
ssh -i ~/.ssh/oci_coolify ubuntu@129.225.167.219 'C=$(sudo docker ps --format "{{.Names}}" | grep zwdzpbgnxgvhzijsvbi81tn9 | head -1); sudo docker exec "$C" ls /app/data/flow' | sort > ../flow-server.txt
comm -23 ../flow-local.txt ../flow-server.txt > ../flow-new.txt; wc -l ../flow-new.txt
tar czf ../flow-new.tgz -T ../flow-new.txt && ls -la ../flow-new.tgz
scp -i ~/.ssh/oci_coolify ../flow-new.tgz ubuntu@129.225.167.219:~/flow-new.tgz
# 서버
ssh -i ~/.ssh/oci_coolify ubuntu@129.225.167.219 'C=$(sudo docker ps --format "{{.Names}}" | grep zwdzpbgnxgvhzijsvbi81tn9 | head -1); sudo docker cp ~/flow-new.tgz "$C":/app/data/flow-new.tgz && sudo docker exec "$C" tar xzf /app/data/flow-new.tgz -C /app/data/flow && sudo docker exec "$C" rm /app/data/flow-new.tgz && sudo docker exec "$C" sh -c "ls /app/data/flow | wc -l"'
```

Expected: `flow-new.txt`가 ~330줄(기존 30은 빠짐), 서버 파일 수 = 30 + 새 파일 수. 기존 30종목 파일은 목록에 없으므로 덮어쓰지 않는다.

- [ ] **Step 4: merge + push (사용자 OK 후)**

```bash
cd ~/Desktop/AI/stock && git switch main && git merge --no-ff feat/flow-pool-expansion -m "merge: 수급 종목 풀 확장 (30 → KOSPI200+KOSDAQ150+보유)" -m "Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>" -m "Claude-Session: https://claude.ai/code/session_01MadX5txAYgeg3PS1TbdBNu"
git log --oneline -3
git push origin main
```

Expected: push가 main의 unpushed docs 커밋(`7e88e6a`…`b51f47a`)과 이번 merge를 함께 보낸다. GitHub 웹훅 → Coolify 자동배포. 검증: `capi GET "/deployments"`(서버 래퍼)에서 finished, 그리고

```bash
ssh -i ~/.ssh/oci_coolify ubuntu@129.225.167.219 'C=$(sudo docker ps --format "{{.Names}}" | grep zwdzpbgnxgvhzijsvbi81tn9 | head -1); sudo docker exec "$C" sh -c "wget -qO- --header=\"Authorization: Basic \$(printf %s:%s \$APP_USER \$APP_PASS | base64)\" \"http://localhost:3000/api/flow?ticker=000100\" | head -c 200"'
```

Expected: 관측소 밖 종목(예: 000100)의 `{"ticker":"000100",…,"sector":null,…}` 200 응답. 시크릿은 컨테이너 셸 안에서만 쓰이고 출력되지 않는다.

- [ ] **Step 5: Coolify 예약작업 18:00 → 20:30 (사용자 OK 후, 서버에서)**

서버 `capi` 래퍼로 scheduled task를 찾아 cron만 바꾼다(UTC: KST 20:30 = `30 11 * * *`):

```bash
ssh -i ~/.ssh/oci_coolify ubuntu@129.225.167.219 'capi GET "/applications/zwdzpbgnxgvhzijsvbi81tn9" | python3 -c "import json,sys;a=json.load(sys.stdin);print(json.dumps(a.get(\"scheduled_tasks\",a),ensure_ascii=False)[:1500])"'
```

Coolify API에 scheduled task 갱신 엔드포인트가 없으면(2026-09 기준 없을 가능성 높음) 대시보드에서 바꾼다: https://coolify.129.225.167.219.sslip.io → stock 앱 → Scheduled Tasks → flow-fetch → Frequency `30 11 * * *` → Save. 바꾼 뒤 다음날 20:45쯤 실행 로그에서 `완료: 성공 3xx / 건너뜀 M / 소요 S초`를 확인한다.

- [ ] **Step 6: 18:00 vs 20:30 비교 기록 (선택, 다음날)**

바꾸기 전날 18:00 실행분과 바꾼 뒤 20:30 실행분의 같은 날짜 `foreign`/`institution`을 삼성전자로 비교해 RUNBOOK M12 소절에 한 줄 남긴다("20:30이 18:00보다 외국인 순매수 +X백만원 반영" 또는 "차이 없음"). 차이가 없으면 spec §9의 시각 결정 근거를 "NXT 반영 대기"에서 "안전 마진"으로 고쳐 적는다.

---

## Self-review

**1. Spec coverage**
- §3 풀 JSON·universe.ts·보유 런타임 합집합 → Task 1, 2, 3(orderTargets), 4(holdings.mjs). ✅
- §4 flow-fetch 순서·격리·요약·10% exit 1·20:30 → Task 3, 4(코드), 9·10(시각). ✅
- §5 백필 `--only-missing`·`--years 1`·보유·새 파일만 이관 → Task 5, 10. ✅
- §6 `loadFlowsFor` 두 곳·`stockCandlesFor` 뒤집기·`h.market === "KR"`·`<tr>/<td>` 이동·`/api/flow` 404 유지 → Task 6, 7, 8. ✅
- §7 테스트(pool/universe/flow-files/격리/snapshot-data) → 각 Task의 RED 단계. krx-csv·flow-targets·backfill-args 테스트는 spec에 없지만 순수 로직이므로 추가. ✅
- §8 문서 → Task 9. §9 운영 → Task 10. §10 범위 밖(알림·UI 풀 표시·KRX 자동화)은 어느 Task에도 없음. ✅

**2. Placeholder scan** — "TBD/TODO/적절히/나중에" 없음. Task 4 Step 2·5(d)의 "삭제" 지시는 삭제할 범위의 시작·끝 텍스트를 명시했다. Task 8 Step 5의 `{/* …기존 내용 그대로… */}`는 기존 JSX를 옮기라는 뜻이며 새로 쓸 코드가 아니다.

**3. Type consistency**
- `PoolStock`(Task 1) ↔ `krx-csv.d.mts`·`flow-targets.d.mts`가 `universe.ts`에서 import. ✅
- `orderTargets` 출력 `TargetStock.sector: string|null` → `loadStock`이 파일에 `sector: null` 기록 → `FlowFile`(Task 8)이 읽음. `StockFlow.sector: string`은 관측소 집계용으로 유지되고 `loadFlowsFor`는 관측소 티커만 읽으므로 null이 들어오지 않는다. ✅
- `loadHoldingStocks(log)` 시그니처 Task 4·5 동일. `parseBackfillArgs` 이름 Task 5 test·구현·호출부 동일(옛 `parseArgs`는 삭제). ✅
- `stockCandlesFor(ticker, dirs)` Task 7 test·구현 동일. ✅

**4. Task 4 ↔ Task 10 순서 문제 반영** — Task 4 Step 5(첫 전체 flow:fetch)가 신규 종목 파일을 30일치로 만들어 버리면 Task 10의 `--only-missing`이 그 종목을 건너뛴다. 해결: Task 4 Step 5 **실행 전에** `ls data/flow > data/flow-before-expansion.txt`를 뜬다(아래 수정 반영). Task 10 Step 1은 그 목록 기준 루프를 기본 경로로 쓴다.
