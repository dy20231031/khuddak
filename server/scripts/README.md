# demo-seed: 합성 영수증 시드

`scripts/seed-demo.ts`는 로컬 `khuddak` 서버의 실제 HTTP API(`/api/receipts`)를 호출해
합성 영수증 3건을 등록합니다. 데이터베이스 파일을 직접 수정하지 않으며, 네트워크는
지정한 `baseUrl`(기본적으로 로컬호스트)로만 사용합니다.

## 생성되는 데이터

`month`로 지정한 달의 19일·20일·21일에 합성 영수증 3건을 만듭니다.

| 합성 가맹점 | 직원 | paidOn | 승인번호 | 합계 | 지급액(expenseAmount) |
| --- | --- | --- | --- | ---: | ---: |
| 합성 가맹점 A | 1001 | `YYYY-MM-19` | `00001001` | 16,000 | 15,000 (동반인 2명) |
| 합성 가맹점 B | 1001 | `YYYY-MM-20` | `00001007` | 16,000 | 14,500 |
| 합성 가맹점 C | 2003 | `YYYY-MM-21` | 없음(`null`) | 5,000 | 5,000 |

예를 들어 `month=2026-11`이면 `paidOn`은 `2026-11-19`, `2026-11-20`, `2026-11-21`이고,
월별 집계 합계는 `receiptCount=3`, `totalAmount=37000`, `expenseAmount=34500`입니다.
기본 `month`는 `2026-12`입니다. `month`는 실제 달력의 `YYYY-MM` 형식이어야 하며,
그 외 값은 네트워크 요청 전에 오류로 거부됩니다.

## 사전 준비: 서버 실행

Node.js 24 이상이 필요합니다. 별도 터미널에서 서버를 먼저 실행합니다.

```powershell
cd server
npm start
```

기본 주소는 `http://127.0.0.1:8787`입니다. `HOST`, `PORT`, `KHUDDAK_DATA_DIR` 환경변수로
루프백 주소와 별도의 합성 데이터 디렉터리를 바꿀 수 있습니다. 시드 대상 서버가 준비되었는지는
`GET http://127.0.0.1:8787/api/receipts?month=2026-12` 응답(`200`)으로 확인할 수 있습니다.

## CLI 사용법

`server` 디렉터리에서 실행합니다.

```powershell
node --disable-warning=ExperimentalWarning --experimental-strip-types scripts/seed-demo.ts
node --disable-warning=ExperimentalWarning --experimental-strip-types scripts/seed-demo.ts --month 2026-11 --base-url http://127.0.0.1:8787 --timeout-ms 5000
node --disable-warning=ExperimentalWarning --experimental-strip-types scripts/seed-demo.ts --help
```

| 옵션 | 기본값 | 설명 |
| --- | --- | --- |
| `--base-url <URL>` | `KHUDDAK_BASE_URL` 또는 `http://127.0.0.1:8787` | 접속할 서버 주소. 끝의 `/`는 제거해 사용합니다. |
| `--month <YYYY-MM>` | `2026-12` | 시드할 월. 해당 월의 19~21일에 영수증을 만듭니다. |
| `--timeout-ms <ms>` | `5000` | 요청당 타임아웃(밀리초). `0`이면 타임아웃을 비활성화합니다. |
| `-h`, `--help` | - | 사용법을 출력하고 네트워크 요청 없이 성공으로 종료합니다. |

`--base-url=...`, `--month=...`, `--timeout-ms=...` 형식도 지원합니다. 알 수 없는 인자나
값이 없는 옵션은 오류로 처리됩니다.

## 재실행과 월별 격리

시드는 먼저 `GET /api/receipts?month=<month>`로 같은 달의 기존 영수증을 읽고, 식별키
(사업자번호·`paidOn`·승인번호·합계)가 이미 있으면 수정하지 않고 `skipped`에 담습니다.
없는 영수증만 `POST /api/receipts`로 등록합니다.

- 같은 달에서 다시 실행하면 중복을 만들지 않고 `생성 0건, 건너뜀 3건`이 됩니다.
- 다른 달(`2026-12` 등)에 실행하면 그 달에 새 영수증 3건을 만들며, 기존 달의 영수증은
  변경하지 않습니다.
- 일부 POST가 실패하거나 타임아웃된 뒤 다시 실행하면 이미 등록된 건은 건너뛰고 남은 건만
  등록하므로 안전하게 재시도할 수 있습니다.

## 실패 및 타임아웃 동작

각 요청은 기본 5000ms의 타임아웃을 가지며, `timeoutMs > 0`이면 요청마다 새
`AbortSignal.timeout(timeoutMs)`를 `fetch`에 전달합니다. `timeoutMs: 0`(CLI
`--timeout-ms 0`)이면 신호를 만들지 않아 타임아웃을 비활성화합니다.

- 타임아웃은 `건너뜀`으로 처리하지 않습니다. `요청 시간 초과 (Nms)` 오류를 던지고 즉시
  중단합니다. CLI에서는 `demo-seed 실패: ...`를 표준 오류로 출력하고 종료 코드 `1`로
  끝납니다.
- HTTP 비정상 응답(예: `HTTP 422`, `HTTP 500`), 응답 JSON 해석 실패, 연결 실패도 같은
  방식으로 오류를 던지며 조용히 넘어가지 않습니다.
- 자동 재시도는 하지 않습니다. 타임아웃 시점에 이미 등록된 영수증이 있을 수 있으므로
  오류 메시지를 확인한 뒤 같은 명령을 다시 실행해 나머지만 등록하세요.

## 수동 검증 5단계

1. 터미널 1에서 `cd server; npm start`로 서버를 띄우고 `http://127.0.0.1:8787`에서
   수신 중인지 확인합니다.
2. `node --disable-warning=ExperimentalWarning --experimental-strip-types scripts/seed-demo.ts --help`
   를 실행합니다. 네트워크 요청 없이 옵션 안내가 출력되고 종료 코드가 `0`이어야 합니다.
3. `--month 2026-11`로 시드를 실행합니다. `생성 3건, 건너뜀 0건 (2026-11)`이 출력되어야
   합니다.
4. 같은 `--month 2026-11` 명령을 한 번 더 실행합니다. `생성 0건, 건너뜀 3건 (2026-11)`이
   출력되고, `GET /api/receipts?month=2026-11`의 `count`가 3이며 각 `paidOn`이
   `2026-11-19`, `2026-11-20`, `2026-11-21`이어야 합니다. `GET /api/summary?month=2026-11`의
   `total.receiptCount`는 3, `total.totalAmount`는 37000, `total.expenseAmount`는 34500입니다.
5. `--month 2026-12`로 시드를 실행합니다. `생성 3건, 건너뜀 0건 (2026-12)`이 출력되고,
   `GET /api/receipts?month=2026-11`과 `GET /api/receipts?month=2026-12`가 각각 `count=3`이어야
   합니다. 이어서 존재하지 않는 포트의 `--base-url`로 실행해 `demo-seed 실패:` 메시지와
   종료 코드 `1`을 확인합니다.

## 성공 기준 3가지

1. 지정한 달의 19·20·21일에 합성 영수증이 정확히 3건 생성되고(`생성 3건, 건너뜀 0건`),
   목록 조회의 `paidOn`과 월별 합계가 위 기대값과 일치합니다.
2. 같은 달에 재실행해도 `생성 0건, 건너뜀 3건`이며 영수증 ID와 건수가 변하지 않습니다.
3. 다른 달에 실행해도 기존 달의 데이터가 유지되고, 잘못된 입력·HTTP 오류·타임아웃은
   건너뜀으로 숨지 않고 오류(CLI는 0이 아닌 종료 코드)로 드러납니다.

## 테스트

`server` 디렉터리에서 실행합니다.

```powershell
node --disable-warning=ExperimentalWarning --experimental-strip-types --test test/demo-seed.test.ts
npm test
```

`demo-seed.test.ts`는 실제 로컬 HTTP 서버를 임시 데이터 디렉터리로 띄워 월별 생성·재실행·
월 격리·타임아웃·오류·CLI 동작을 검증합니다.
