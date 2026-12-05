import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// KIS 토큰 캐시가 파일이라, 설정이 없으면 KIS를 스텁하는 모든 테스트가 저장소 data/.kis-token.json에 쓴다.
// 테스트 파일마다(격리된 모듈 환경마다) 임시 경로를 준다. 개별 테스트가 덮어써도 된다.
process.env.KIS_TOKEN_FILE = join(mkdtempSync(join(tmpdir(), "kis-vitest-")), "token.json");
