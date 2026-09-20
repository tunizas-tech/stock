# 수급 종목 풀 확장 설계 (30 → KOSPI200+KOSDAQ150+보유, ~360)

작성 2026-09-20. 상태: 사용자 승인(채팅) → 구현 계획은 `docs/superpowers/plans/`에 별도.

## 1. 목표

종목별 수급 파일(`data/flow/{ticker}.json`)을 관측소 30종목에서 KOSPI200 + KOSDAQ150 + 보유종목(~360)으로 늘려, **보유·관심 종목 어느 것이든** `/api/flow`와 `/portfolio` "큰손 평단" 카드가 뜨게 한다. 수급평단 2단계(외국인 수익/손실 종목 목록, 롤링 시리즈)의 데이터 기반.

**바뀌지 않는 것**: 관측소(`/api/observatory`)의 산업별 집계·차트는 기존 30종목만 본다. 12개 산업 분류와 포트폴리오 산업 드롭다운도 그대로.

## 2. 사전 확인 결과 (2026-09-20 스파이크)

KIS `inquire-investor`를 시장구분 `J`/`NX`/`UN`으로 같은 종목에 호출 비교(005930, 009540):

- 투자자별 순매수 **금액·수량은 세 코드 모두 동일** — 시장구분으로 고를 수 있는 값이 아니다.
- **종가만 다름**: `J` = KRX 정규장 종가, `NX`/`UN` = NXT 애프터마켓 마지막가.

결정: 시장구분 **`J` 유지**(기존 5년치·`data/candles`가 전부 KRX 종가라 섞이면 평단 위치 바가 틀어짐). 수집 시각은 NXT 마감(20:00) 이후인 **20:30 KST**로 이동. 이 스파이크는 "세 코드의 금액이 같다"만 보여주고 **NXT 체결이 그 금액에 포함되는지·언제 확정되는지는 말해주지 않는다** — 20:30은 헤지다. 어느 쪽이든 30일 창을 매일 덮어쓰므로 18:00 값이 나중에 바뀌어도 다음날 자동 정정되고, 늦게 받아서 잃는 건 없다. 실제 차이는 §7 (1)에서 한 번 기록한다.

## 3. 종목 풀 단일 소스 — `src/lib/flow/pool.json`

현재 30종목 배열이 `src/lib/flow/universe.ts`, `scripts/flow-fetch.mjs`, `scripts/flow-backfill.mjs` 세 곳에 복사돼 있다("같이 고쳐라" 주석). JSON 한 파일로 합친다 — `.ts`와 `.mjs` 모두 import 가능(Node 22 JSON import, TS `resolveJsonModule`).

```json
{
  "updatedAt": "2026-09-20",
  "source": "KRX 정보데이터시스템 KOSPI200/KOSDAQ150 구성종목 (2026-09 기준)",
  "stocks": [
    { "ticker": "005930", "name": "삼성전자", "market": "KOSPI", "sector": "반도체", "observatory": true },
    { "ticker": "012450", "name": "한화에어로스페이스", "market": "KOSPI", "sector": null, "observatory": false, "krxIndustry": "운송장비·부품" }
  ]
}
```

| 필드 | 의미 |
|---|---|
| `ticker` | 6자리 |
| `name` | 종목명 |
| `market` | `KOSPI` \| `KOSDAQ` |
| `sector` | 12개 산업 분류(수작업). observatory 30만 값이 있고 나머지는 `null` |
| `observatory` | `true` = 기존 30종목. 관측소 집계 대상 |
| `krxIndustry` | KRX 업종명(선택). 나중에 산업 매핑할 때 참고용. 현재 코드는 읽지 않음 |

규칙:
- `ticker` 중복 없음. `observatory: true`는 정확히 기존 30종목(변경 없음).
- KOSPI200/KOSDAQ150 정기변경(6월·12월)마다 파일을 갱신한다. 빠진 종목의 flow 파일은 지우지 않는다(수집만 멈춤).
- `universe.ts`는 이 JSON을 읽어 **`FLOW_UNIVERSE`(= observatory 30, 기존 타입 `FlowStock` 그대로)**와 새 **`FLOW_POOL`(전체)**을 export. 기존 import 6곳(`portfolio/sector.ts`, `journal/snapshot.ts`, `journal/agent-input.ts` 등)은 수정 없음.
- 두 스크립트의 복사본 배열은 삭제하고 JSON import로 교체.

**보유종목 자동 포함**: 파일에 적지 않고 런타임에 합친다. `flow-fetch.mjs`가 시작 시 `DATABASE_URL`이 있으면 `holdings`(market='KR')를 읽어 풀에 없는 티커를 그날 수집 대상에 더한다(`scripts/backtest-fetch.mjs` [5]절의 `DATABASE_URL` 가드 + `pg.Pool` 패턴 재사용 — `journal-tickers.mjs`는 일지 종목용 순수 함수라 해당 없음). DB가 없으면(로컬 백필 등) 풀만 사용하고 경고 한 줄.

**목록 출처**: KRX 정보데이터시스템(data.krx.co.kr) 지수 구성종목 CSV. 자동 다운로드를 먼저 시도하고, 막히면 사용자가 CSV 2개를 받아 `scripts/pool-from-krx.mjs`로 변환한다(CSV → pool.json, 기존 30종목의 `sector`/`observatory`는 보존).

## 4. 매일 수집 — `scripts/flow-fetch.mjs`

- 대상 = `FLOW_POOL` ∪ 보유(KR). 순서: observatory 30 → 보유 → 나머지 (중간에 죽어도 중요한 것부터 확보).
- KIS 호출은 지금처럼 **직렬 1.5초 간격** 유지(`GAP_MS` 불변). 360종목 ≈ 9~12분. 20:30 실행이라 시간은 문제 없음.
- **실패 격리**: 종목 하나가 4회 재시도 후에도 실패하면 **건너뛰고 계속**, 실패 목록을 끝에 출력. 실패 건수가 대상의 10%를 넘으면 `exit 1`. 예약작업 실패 알림은 아직 없으므로 Coolify UI의 실행 로그에서만 보인다(알림은 별도 과제). 현재의 "하나 실패 → 전체 throw"는 30에선 괜찮았지만 360에선 매일 터진다.
- 병합 의미론(30일 창 overlay, 삭제 없음), `rt_cd` 검사, 토큰 캐시, `atomicWrite`는 그대로.
- 마지막 줄에 요약 출력: `성공 N / 건너뜀 M / 소요 S초` — 서버 로그에서 한 줄로 확인.
- 예약작업: Coolify `flow:fetch` **18:00 → 20:30 KST**. 18:05 `backtest:fetch`, 18:10 뉴스는 그대로.

## 5. 백필 — `scripts/flow-backfill.mjs` (Mac에서 1회)

- 새 옵션 `--only-missing`: `data/flow/{ticker}.json`이 없는 종목만. 기본 `--years 1`(네이버 20행/페이지 → 13페이지, 페이지당 1초 대기 + 헤드리스 크롬 로드 1~3초 ≈ 30~50초/종목 → 330종목 ≈ **2~4시간**, 밤에 걸어둔다). 중단돼도 재실행하면 이어감.
- 대상은 `FLOW_POOL` ∪ 보유(KR). 로컬 `.env.local`에 `DATABASE_URL`(로컬 Postgres 사본)이 있으므로 §3과 같은 방식으로 보유를 합친다. DB가 없으면 풀만.
- 네이버엔 개인 컬럼이 없어 `individual: 0`(구조적 0)은 기존과 동일. KIS 날짜가 항상 우선.
- **서버 이관**: 새로 만든 330개 파일만 `tar` → `docker cp` → `/app/data/flow`(기존 seed 절차, `docs/deploy-coolify.md`). **기존 30종목 파일은 복사하지 않는다**(서버 쪽이 더 최신). 이관 후 서버에서 `ls data/flow | wc -l` ≈ 360 확인.

## 6. 읽는 쪽

| 위치 | 변경 |
|---|---|
| `src/app/api/observatory/route.ts` `loadAllFlows()` | 디렉터리 전체 대신 **`FLOW_UNIVERSE`(30) 티커의 파일만** 읽는다. 관측소 응답 크기·파싱량 불변 |
| `src/lib/server/snapshot-data.ts` `loadAllFlows()` | 동일하게 30만 |
| `src/lib/server/snapshot-data.ts` `stockCandlesFor()` | **회귀 방지**: 지금은 flow 파일(close만, `open=high=low=close` 가짜 봉)을 `data/candles`보다 우선한다(:79). 360종목에 flow가 생기면 일지 종목의 진짜 OHLC가 가짜 봉으로 바뀐다 → **우선순위를 뒤집는다**: `data/candles/KR-{t}-D.json` 먼저, 없을 때만 flow close. 테스트로 고정 |
| `src/app/api/flow/route.ts` | 변경 없음(파일 하나) |
| `src/app/portfolio/page.tsx` + `src/components/SupplyAvgPrice.tsx` | 표시 조건 `universeSector(...)` truthy 를 **`market === "KR"`**로 완화. `SupplyAvgPrice`는 이미 `/api/flow` 실패 시 `return null`(:18,:24)이지만 바깥 `<tr>`이 page.tsx에 있어 **빈 줄이 남는다** → `<tr>`/`<td>`를 컴포넌트 안으로 옮겨 404면 아무것도 안 그린다 |

공통 헬퍼: `src/lib/server/flow-files.ts`에 `loadFlowsFor(tickers)` 하나 두고 두 `loadAllFlows`가 쓴다(중복 제거).

## 7. 테스트

- `pool.test.ts`: 티커 6자리·중복 없음, `observatory: true`가 정확히 30이고 기존 `FLOW_UNIVERSE` 티커 집합과 같음, `market` 값 검사.
- `universe.test.ts`: `FLOW_UNIVERSE`가 JSON의 observatory와 일치, `FLOW_POOL ⊇ FLOW_UNIVERSE`.
- `flow-files.test.ts`: `loadFlowsFor`가 지정 티커만 읽고 없는 파일·깨진 파일은 건너뜀(임시 디렉터리).
- `flow-fetch` 실패 격리: fetch를 주입 가능하게 분리(`fetchInvestorFlow(token, stock, fetchImpl)`)하고, 한 종목이 계속 실패해도 나머지가 저장되고 요약에 `건너뜀 1`이 나오는지. 실패 10% 초과 시 exit code 1.
- `snapshot-data.test.ts`: candles 파일과 flow 파일이 둘 다 있으면 candles(진짜 OHLC)를 쓰고, candles가 없을 때만 flow close 봉.
- 수동 검증: (1) 첫 평일 18:00과 20:30에 스파이크 스크립트로 같은 종목 호출해 숫자 차이 기록(결정엔 영향 없음, 기록용). (2) 서버 20:30 로그 `성공 N / 건너뜀 M / 소요`. (3) `/portfolio`에서 비관측소 보유종목(예: 삼성물산 028260)에 카드 표시.

## 8. 용량·운영

- 파일: 30종목 5.4MB → +330×1년 ≈ +12MB. 매일 +~53KB. 서버 볼륨 `/app/data` 여유 충분.
- 실행 시간: 45초 → 9~12분(20:30 시작, 21:00 전 종료).
- 문서 갱신: `docs/deploy-coolify.md` 예약작업 표(20:30, 소요), 종목 수·행 수 문구; RUNBOOK M12 항목.

## 9. 위험

| 위험 | 대응 |
|---|---|
| KIS 초당 제한으로 간헐 실패 증가 | 1.5초 직렬 유지 + 실패 격리 + 다음날 30일 창 병합이 빈 날을 메움 |
| KRX 구성종목 다운로드 자동화 실패 | 수동 CSV 경로를 처음부터 준비(`pool-from-krx.mjs`) |
| 네이버 백필 중단 | `--only-missing`으로 재개 가능 |
| 서버 이관 때 30종목 덮어씀 | 새 파일만 tar에 포함(스크립트에서 목록으로 명시) |
| 관측소가 360으로 번져 의미 변질 | 읽기 헬퍼가 `FLOW_UNIVERSE`로 한정, 테스트로 고정 |

## 10. 범위 밖

수급평단 2단계(목록·롤링 시리즈), 12개 산업 분류를 330종목에 부여, KRX 정기변경 자동 반영, 병렬 호출.
