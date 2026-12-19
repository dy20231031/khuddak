# 세션 1 백엔드 · AX-02-B1

개발1의 첫 백엔드 수직 흐름입니다. 외부 의존성 없이 Node.js 24의 내장 HTTP·SQLite·zlib만 사용합니다.
기준 커밋은 `23a595e`, 작업 브랜치는 `codex/backend-mvp`이며 변경 범위는 `server/`입니다.

> 아래 명령은 로그인 없는 합성 시험 서버 전용입니다. 실제 시연과 웹·계정·권한·보완 요청·OCR은 [통합 앱 실행 안내](../README.md)를 따르세요. 통합 데이터 폴더의 재사용과 외부 바인딩은 차단됩니다.

## 실행

```powershell
cd server
npm test
npm start
```

- 기본 주소: `http://127.0.0.1:8787`
- 저장 위치 기본값: `server/data/` (`server/.gitignore`로 Git 제외)
- 선택 환경 변수: `PORT`, `HOST`, `KHUDDAK_DATA_DIR`
- 종료: `Ctrl+C`

SQLite 파일은 `server/data/khuddak.sqlite`, 업로드 이미지는 `server/data/uploads/`에 있습니다.
합성 확인 외의 실제 고객·회사 자료를 이 경로에 넣지 않습니다.

## 같은 출처 `/api` 계약

모든 JSON 오류는 `{"error":{"code":"...","message":"..."}}` 형식입니다. 잘못된 날짜·금액·키는 `422`, 없는 자원은 `404`, 너무 큰 본문은 `413`입니다.

| 메서드 | 경로 | 역할 |
|---|---|---|
| GET | `/api/health` | 저장 방식과 **합성 또는 JSON 입력** 연동 상태 확인 |
| GET | `/api/lookups/employees?q=` | 합성 사원 검색(정규화 사번·이름·부서) |
| GET | `/api/lookups/projects?q=` | 합성 프로젝트 검색 |
| GET | `/api/lookups/accounts` | 합성 계정과목·세부계정 목록 |
| POST | `/api/receipts` | JSON 또는 multipart 영수증 등록(선택 `Idempotency-Key`) |
| GET | `/api/receipts?month=&employeeNo=&department=` | 월·사원·부서 필터 목록 |
| GET | `/api/receipts/:id` | 영수증 단건 조회 |
| GET | `/api/receipts/:id/image` | 저장한 이미지 파일 조회 |
| PATCH | `/api/receipts/:id` | 영수증 메타데이터 부분 수정 |
| DELETE | `/api/receipts/:id` | 영수증과 연결 이미지 삭제 |
| GET | `/api/summary?month=&employeeNo=&department=` | 개인·부서·전체 건수와 합계 |
| POST | `/api/erp/import` | ERP 후보 JSON을 한 트랜잭션으로 입력 |
| GET | `/api/erp/candidates?businessNo=&paidOn=&approvalNo=` | 개발2 `review.ts`에 넘길 후보 조회 |
| GET | `/api/exports/receipts.xlsx?month=&employeeNo=&department=` | 요약·영수증 2시트 XLSX 다운로드 |

### 영수증 등록

`multipart/form-data`는 문자열 필드 `metadata`(JSON)와 선택 파일 `image`를 받습니다.
JSON 요청은 이미지 없이 메타데이터만 등록합니다.

```json
{
  "employeeNo": "1001",
  "merchantName": "합성 가맹점 A",
  "businessNo": "000-00-00000",
  "paidOn": "2026-12-19",
  "approvalNo": "00001001",
  "total": 16000,
  "taxableSupply": 10000,
  "exempt": 5000,
  "vat": 1000,
  "purposeAccount": "SYN-EXP-01",
  "purposeSubAccount": "SYN-EXP-01-01",
  "projectId": "SYN-PRJ-001",
  "companions": [
    { "type": "internal", "employeeNo": "A-2002" },
    { "type": "external", "name": "합성 외부인" }
  ]
}
```

- 이미지는 실제 내용이 PNG·JPEG·WebP인 파일만 5 MiB 이하로 받습니다.
- 사원·부서는 요청값을 신뢰하지 않고 합성 조직 조회 결과로 채웁니다.
- 내부 동반자는 합성 사원 조회, 외부인은 직접 입력이며 `totalCompanions`는 서버가 계산합니다.
- `approvalNo`는 문자열 또는 `null`입니다. 앞자리 `0`을 보존하며 숫자형은 거부합니다.
- 사업자번호·사원번호는 원래 표기를 보존하고 비교용 정규화 값을 따로 저장합니다.
- 금액은 원 단위 안전한 정수 또는 `null`입니다. 실제 `0`과 미인식 `null`을 구분하며 문자형 숫자를 `0`으로 바꾸지 않습니다.
- `expenseAmount`는 `total - vat`이며 둘 중 하나가 `null`이면 `null`입니다. `vat > total`은 거부합니다.
- 승인번호·금액이 같거나 비슷한 영수증도 서버가 임의 병합하지 않습니다.

### 멱등 등록(`Idempotency-Key`)

`POST /api/receipts`는 선택 헤더 `Idempotency-Key`로 같은 요청의 재전송을 안전하게 처리합니다. 헤더 이름은 HTTP 규칙대로 대소문자를 구분하지 않으며, 값은 앞뒤 공백을 제거한 뒤 1~200자여야 합니다. 값의 형식은 제한하지 않습니다(예: UUID, 임의 문자열). 헤더가 아예 없으면 기존처럼 매 요청을 새 영수증으로 등록합니다.

| 상황 | 응답 |
|---|---|
| 처음 보는 키 + 유효한 요청 | `201` `{ "receipt": ... }` |
| 같은 키 + 같은 내용(최초 영수증이 남아 있음) | `200` `{ "receipt": ... }` — 최초 등록과 같은 `receipt.id`, 저장값, 이미지 파일을 그대로 반환 |
| 같은 키 + 다른 내용 | `409` `{"error":{"code":"IDEMPOTENCY_KEY_CONFLICT",...}}` — 기존 영수증과 멱등 기록은 바꾸지 않음 |
| 같은 키 + 같은 내용이지만 최초 영수증이 `DELETE`됨 | `410` `{"error":{"code":"IDEMPOTENCY_KEY_GONE",...}}` — 삭제된 영수증을 다시 만들지 않음 |
| 헤더가 있으나 공백이거나 200자를 초과하는 등 잘못된 값 | `422` `{"error":{"code":"INVALID_IDEMPOTENCY_KEY",...}}` |

요청 내용 지문(fingerprint)은 원문 바이트가 아니라 **의미 내용**으로 계산합니다.

- 메타데이터 JSON은 키 순서·공백·중첩 객체 키 순서를 무시한 canonical JSON으로 정규화합니다. 배열 순서와 값의 타입, 누락과 `null`은 구분합니다.
- `multipart/form-data`의 boundary·part 순서·파일 이름(`filename`)은 지문에 포함하지 않습니다.
- 메타데이터 canonical JSON과 이미지 바이트(없으면 이미지 없음 표시)를 길이와 함께 구분해 SHA-256을 계산하고, 소문자 64자 hex를 SQLite `receipt_idempotency.request_hash`에 저장합니다.

멱등 기록은 `receipt_idempotency (key TEXT PRIMARY KEY, request_hash TEXT NOT NULL, receipt_id TEXT NOT NULL, created_at TEXT NOT NULL)` 테이블에 `CREATE TABLE IF NOT EXISTS`로 추가됩니다. 영수증 생성과 멱등 기록은 한 `BEGIN IMMEDIATE` 트랜잭션으로 커밋/롤백하므로, 같은 키의 동시 요청이 여러 건이어도 하나만 `201`로 등록되고 나머지는 `200`으로 같은 영수증을 반환합니다.

- `DELETE /api/receipts/:id`는 영수증과 이미지 파일만 지우고 멱등 기록은 남깁니다. 그래야 같은 키의 재전송에 `410 IDEMPOTENCY_KEY_GONE`을 반환하고 같은 영수증을 다시 만들어 내지 않습니다. 다른 키로 같은 내용을 보내면 새 영수증이 `201`로 등록됩니다.
- 검증 실패(`422`의 `VAT_EXCEEDS_TOTAL`·`UNKNOWN_EMPLOYEE`·`UNKNOWN_PROJECT`, `415`, `400`, `413`, 잘못된 이미지 서명 등)는 멱등 기록을 소비하지 않습니다. 이때 새로 업로드한 파일도 남기지 않으며, 같은 키로 고친 유효 요청을 다시 보내면 정상적으로 `201`로 등록됩니다.
- 재생(`200`)·충돌(`409`)·삭제됨(`410`)으로 판정된 multipart 요청이 임시로 쓴 새 이미지 파일은 즉시 삭제하고 최초 영수증의 이미지 파일은 건드리지 않습니다.
- 이미 등록된 키와 같은 내용을 보내면 그 사이에 `PATCH`로 바뀐 현재 영수증을 반환합니다. `receipt.id`와 최초 이미지 파일은 유지됩니다.

### 수정과 삭제

`PATCH`는 등록과 같은 필드 중 보낸 필드만 바꾸며 `id`, `expenseAmount`, 이미지 파일은 수정 대상이 아닙니다.
`DELETE`는 성공 시 `204`이며 DB 영수증 행과 연결 이미지를 제거합니다. `Idempotency-Key`로 등록한 영수증이면 멱등 기록은 남아 같은 키의 재전송이 `410`이 됩니다.

### 월별 집계

`total.receiptCount`는 건수, `totalAmount`는 총액이 있는 건의 합, `expenseAmount`는 비용처리 금액이 있는 건의 합입니다.
`missingTotalCount`와 `missingExpenseCount`를 함께 반환하므로 미인식 건이 합계에서 조용히 0원으로 사라지지 않습니다.
`byEmployee`와 `byDepartment`에도 같은 누락 건수와 합계가 있습니다.

### ERP 후보와 개발2 엔진 연결

```json
{
  "rows": [
    {
      "voucherId": "TEST-NORMAL-1",
      "businessNo": "000-00-00000",
      "paidOn": "2026-12-19",
      "approvalNo": "00001001",
      "total": 16000,
      "taxableSupply": 10000,
      "exempt": 5000,
      "vat": 1000
    }
  ]
}
```

- 같은 `voucherId`가 이미 있으면 `409 DUPLICATE_VOUCHER_ID`이며 그 요청의 새 행도 모두 롤백합니다.
- `GET /api/erp/candidates`는 사업자번호 정규화 값·정확한 결제일·문자열 승인번호로 후보를 찾습니다. 복수 후보를 임의로 한 건만 고르지 않습니다.
- 영수증 응답의 `businessNo`, `paidOn`, `approvalNo`, `total`, `taxableSupply`, `exempt`, `vat`는 개발2 `web/src/core/review.ts`의 `ai` 입력과 같은 이름·의미입니다.
- 후보 응답의 같은 필드와 `voucherId`는 `erpCandidates`에 바로 전달할 수 있습니다. 추가 필드 `businessNoNormalized`는 표시·디버그용입니다.
- 비교·판정·관리자 확인 상태는 개발1이 중복 구현하지 않습니다. 그 책임은 개발2의 `review.ts`에 있습니다.

### XLSX

응답 파일은 ZIP 컨테이너 안에 `xl/worksheets/sheet1.xml`, `sheet2.xml`을 가진 OOXML 통합 문서입니다.

- `요약`: 전체·개인별·부서별 건수, 총액, 비용처리 금액, 미인식 건수
- `영수증`: 영수증ID, 승인일, 가맹점명, 사업자번호, 승인번호, 총액, 과세 공급가액, 면세 금액, 부가세, 비용처리 금액, 사번, 사원명, 부서, 프로젝트ID, 동반인원, 계정과목, 세부계정, 이미지파일
- 문자열은 인라인 문자열 셀로 기록하므로 승인번호·사업자번호·사번의 앞자리 `0`이 유지됩니다.
- 자동 테스트에서 생성 파일을 openpyxl로 다시 열어 시트명, 집계, 두 합성 거래의 값과 XML 특수문자를 확인합니다.

**아직 최종 모바일 26열 양식이 아닙니다.** 금액·관리항목·동반 인원·프로젝트의 열 대응은 자료 기준서 8절에 따라 아직 확정되지 않아, 현재는 의미가 확정된 정규 열만 내보냅니다.

## 오류·경계 예시

| 합성 상황 | 결과 |
|---|---|
| 총액 16,000, 부가세 1,000 | `expenseAmount: 15000` |
| 총액 16,000, 부가세 1,500 | `expenseAmount: 14500` (판정은 개발2 책임) |
| 부가세 `null` | `vat: null`, `expenseAmount: null`, 미인식 건수 증가 |
| 부가세 `0` | `vat: 0`, `expenseAmount: total` |
| 없는 사원·프로젝트·계정 | `422 UNKNOWN_*` |
| 승인번호 숫자 `1001` | `422 INVALID_APPROVAL_NO` |
| 같은 ERP `voucherId` 재입력 | `409`, 요청 전체 롤백 |

## ERP 전표 원장 XLSX 미리보기

ERP에서 내려받은 47열 전표 원장을 읽어 **저장하지 않고** 구조와 판정 재료를 먼저 확인하는 API입니다.

- `POST /api/erp/xlsx/preview` — `multipart/form-data`의 `file` 또는 XLSX MIME 원문 본문
- 선택 쿼리 `?sheet=시트명`, 최대 15MiB, 암호화·ZIP64 파일은 거부
- 시트 앞쪽 50행 안에서 `회계일`부터 `전자증빙`까지 47개 헤더를 찾고, 누락 열이 있으면 `missing` 목록을 반환
- 전표번호(B)별로 묶어 비용행(Q 차변), 부가세대급금 행(Q 차변·P 과세 공급가액·AA 결제일), 미지급금 행(R 대변 합계)을 구분합니다. 서로 인접하지 않아도 됩니다.
- 각 원본 행 번호, 계정과목, 차·대변, 사업자번호 원문·정규화 값, 결제일, 해석 오류를 `rows`·`issues`에 남깁니다.
- 응답의 `persisted: false`는 DB에 전표 후보를 쓰지 않았다는 뜻입니다.

### 이 미리보기가 아직 확정하지 않은 것

47개 문서화된 열에는 승인번호가 없습니다. 따라서 `candidate.approvalNo`는 항상 `null`이고 `blockers`에 `APPROVAL_NO_NOT_MAPPED`가 남습니다. 면세액도 원장에 별도 열이 없어 `candidate.exempt`는 `null`이며, 계산 가능한 잔액은 `derived.exemptResidual`로만 참고 제공합니다. 잔액이 음수면 0으로 보정하지 않고 `TAX_SPLIT_EXCEEDS_TOTAL` 경고를 냅니다.

같은 전표에 부가세대급금 행이 여러 개면 합산하되 `MULTIPLE_VAT_ROWS_AGGREGATED`로 표시합니다. 이 미리보기 결과는 아직 개발2 `review.ts`의 입력이나 `/api/erp/import`에 자동 연결하지 않았으며, 실제 ERP 원본 파일로도 검증하지 않았습니다. 승인번호·면세액의 실제 원천과 거래별 연결 규칙을 개발2와 확정한 뒤 별도 가져오기 단계를 추가해야 합니다.

## 월말 26열 출력 (매핑 v3 · 개발2 PR #5 검토 반영)

`GET /api/exports/receipts-mobile-draft.xlsx?month=YYYY-MM&employeeNo=&department=`는 기존 경로와 월·사원·부서 필터를 그대로 유지하면서 모바일 입력 양식 26열(A~Z)과 상세 시트를 만듭니다. 기존 정규 출력 `GET /api/exports/receipts.xlsx`(요약·영수증)는 바꾸지 않았습니다. 개발2가 승인한 범위에서 `app.ts`의 `mobileDraftSheets(receipts, lookup)` 호출로 계정 조회표를 넘겨 계정 이름을 확인합니다.

- 첫 시트 `모바일입력_초안`: A~Z 헤더 26개와 확정된 16개 열의 값. 미확정 10개 열은 추정하지 않고 빈칸(`null`)으로 둡니다.
- 둘째 시트 `매핑상태`: 열별 `확정`·`대기` 상태, 현재 출력, 검토 후보, 결정·근거를 26행으로 적습니다.
- 셋째 시트 `상세`: 26열 본문에 넣지 않기로 한 값과 미확인 코드를 영수증 단위로 보존합니다. 열은 `영수증ID, 승인일, 승인번호, 가맹점명, 사번, 사원명, 부서, 프로젝트ID, 동반인원, 내부동반자, 외부동반자, 총액, 부가세, 과세 공급가액, 면세 금액, 비용처리 금액, 비용계정코드, 계정세목코드` 순서입니다. 내부 동반자는 `사번 사원명`을 `; `로, 외부 동반자는 이름을 `; `로 잇고, 없으면 빈칸입니다.
- 응답 헤더: `X-Mobile-Mapping-Version: mapping-2026-12-19-v3`, `X-Mobile-Mapped-Columns: 16/26`, `X-Mobile-Pending-Columns: 10/26`.

### 확정 16열

| 열 | 헤더 | 출력 값 | 규칙 |
| --- | --- | --- | --- |
| A | 승인일 | `paidOn` | 결제일(승인일) `YYYY-MM-DD` 문자열 |
| C | 요일 | `paidOn`에서 계산 | 일~토 한 글자. 예: 2026-12-19 → `토`. UTC 달력 기준이며 잘못된 날짜는 빈칸 |
| D | 승인번호 | `approvalNo` | 문자열 그대로, 앞자리 `0` 보존, 미인식 `null`은 빈칸 |
| G | 가맹점명 | `merchantName` | 등록한 거래처·가맹점명 |
| H | 가맹점 사업자번호 | `businessNo` | 원래 표기 보존 |
| J | 승인금액 | `total` | 승인 총액 |
| K | 부가세 | `vat` | 실제 `0`원은 `0`, 미인식은 빈칸 |
| P | 합계금액 | `total` | 승인 총액(J와 같은 값). 비용처리 금액(`total - vat`)과 구분 |
| Q | 공급가액 | `taxableSupply` | **과세 공급가액**. 비용처리 금액(`expenseAmount`)을 쓰지 않음 |
| R | 비용계정 | `purposeAccount`의 **계정과목 명칭** | `lookup.listAccounts()`에서 찾은 명칭(예: `합성 소모품비`). 코드 `SYN-EXP-01`은 상세 시트 `비용계정코드`에만 보존. 미선택·미확인 코드는 빈칸 |
| T | 관리항목1 | `거래처` | 관리항목1 이름. U 값이 있을 때만 출력 |
| U | 관리항목값1 | `merchantName` | 관리항목1의 값(가맹점명) |
| V | 관리항목2 | `계정세목` | 관리항목2 이름. 선택한 세목이 있을 때만 출력 |
| W | 관리항목값2 | `purposeSubAccount`의 **계정세목 명칭** | `lookup.listAccounts()`에서 찾은 세목 명칭(예: `합성 사무용품`). 코드 `SYN-EXP-01-01`은 상세 시트 `계정세목코드`에만 보존. 미선택·미확인 코드는 빈칸 |
| X | 카드사용자 | `employeeName` | 조직 조회로 확인된 사용자 성명. 사번은 상세 시트에 출력 |
| Y | 카드사용부서 | `department` | 조직 조회로 확인된 사용부서 |

- 합성 예시(총액 16,000 · 과세 10,000 · 면세 5,000 · 부가세 1,000)에서 J=16,000, P=16,000, K=1,000, Q=10,000입니다. 비용처리 금액 15,000원은 상세 시트 `비용처리 금액`에만 기록합니다.
- R·W는 코드와 명칭이 다른 합성 조회표(`lookup`)로 실제 XLSX 재열기까지 확인했습니다. 조회표에 없는 코드는 명칭을 지어내지 않고 R·W를 빈칸으로 두며, 원래 코드는 상세 시트 `비용계정코드`·`계정세목코드`에만 남깁니다.
- 미인식 `null`과 실제 `0`원을 구분합니다. 예: 부가세 0원이면 K는 숫자 `0`, 승인번호를 읽지 못하면 D는 빈칸입니다.
- C 요일 한 글자, T `거래처`, V `계정세목`, X·Y 성명·부서명은 개발2 PR #5 검토에서 승인되었습니다.

### 대기 10열

`B 휴일여부`, `E 승인취소 여부`, `F 국내외구분`, `I 가맹점종류`, `L 부가세환급대상여부`, `M 부가세여부`, `N 면세여부`, `O 불공제여부`, `S 비용구분`, `Z 코스트센터`는 **빈칸으로 두고 추정하지 않습니다.**

- `S 비용구분`은 판관비·제조비 등 비용 성격을 뜻하며 `W`의 계정세목 명칭과 다릅니다. 확인된 원천이 없어 대기·빈칸으로 두고 사유를 `매핑상태`에 기록합니다.
- 휴일·취소·국내외·가맹점종류·환급·불공제·면세 여부의 원천이 없고, 미확정 세무 값(M·N)은 `vat`·`exempt` 유무로 추정하지 않습니다.
- 코스트센터(Z)는 영수증 데이터에 실제 필드가 없어 확인된 값이 생길 때만 출력합니다.

이 파일은 아직 재무팀 최종 ERP 업로드 양식이 아니며, 대기 10열의 원천과 최종 규격은 미확정입니다. 확정 16열만으로 실제 ERP 업로드가 가능하다고 주장하지 않습니다.
## 검증과 남은 작업

현재 자동 검사는 단위 규칙과 실제 HTTP 왕복, 이미지 바이트, SQLite 저장, ERP 원자적 입력, XLSX openpyxl 재열기를 포함합니다.
다음 작업 후보는 다음과 같으며 아직 구현 완료로 표시하지 않습니다.

1. 실제 기관 조직도·프로젝트 API 명세 수령 후 인증 어댑터 연결
2. ERP `.xlsx` 원본의 47열 해석과 계정·부가세·미지급금 행 묶음 규칙 확정
3. 모바일 26열 대기 10열(비용구분 포함)의 원천 확정과 재무팀 최종 ERP 업로드 규격 확인(현재 16/26열 확정)
4. 사원·관리자 인증과 권한, 운영 배포

## 실제 계정표를 연결한 비용구분
KHUDDAK_ACCOUNTS_XLSX가 있으면 기본 로컬 시험 서버와 인증 통합 서버에서 동일한 조회 어댑터를 사용한다. 제출 프로필에는 실자료를 넣지 않는다. [공통 기준](../docs/field-standard.md)에 따라 검증 가능한 S열이 있는 조회표는 mapping-2026-12-19-v4, 17/26 매핑, 9/26 보류다. 17은 각 행에 값이 있는 열의 수를 뜻하지 않는다. 근거가 없는 계정은 S가 비어 있다. 기존 v3 수치는 비용구분 근거가 없는 기본 합성 모드에 적용한다.
