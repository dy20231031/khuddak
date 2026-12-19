# PC↔모바일 월 이동·월별 산출물 일관성 (`cross-device-monthly`)

이슈 #21의 교차 기기 월별 시나리오를 실제 HTTP 경계에서 검증하는 회귀 테스트입니다.
기준 커밋은 `6052664`(`origin/ax/ax20/integration`)이며 작업 브랜치는 `pc1/cross-device-monthly`, 작업 경로는 `cross-device-monthly` 워크트리입니다.

**변경 범위는 새 파일 두 개뿐입니다.**

- `server/test/cross-device-monthly.test.ts` — 시나리오 회귀 테스트
- `server/docs/cross-device-monthly.md` — 이 문서

`package.json`, `README.md`, `app.ts`, `store.ts`, `domain.ts`, `lookup.ts`, `mobile-export.ts`, `xlsx.ts`, `xlsx-reader.ts` 등 기존 파일은 수정하지 않았습니다. 따라서 `npm test` 스크립트에는 새 테스트를 넣지 않았고, 아래 두 명령으로 각각 실행합니다.

```powershell
cd server
node --disable-warning=ExperimentalWarning --experimental-strip-types --test test/cross-device-monthly.test.ts
npm test
```

## 테스트 설계

- **실제 HTTP만 사용**: `createApp({ dataDir })`로 앱을 띄우고 `app.listen(0, '127.0.0.1')`으로 임의 포트를 받습니다. `createClient(baseUrl)`가 `pcClient`와 `mobileClient`를 각각 만들며, 두 클라이언트 모두 `fetch`로 같은 앱의 같은 `base URL`에 요청합니다. 앱 내부 함수(`store`, `summarize` 등)를 직접 호출하지 않습니다.
- **소켓 정리**: 모든 요청에 `Connection: close` 헤더를 보냅니다. `app.close()` 후 재시작·종료가 keep-alive 소켓 때문에 지연되지 않게 하기 위해서입니다.
- **격리된 저장소**: 테스트마다 `mkdtempSync(join(tmpdir(), ...))`로 새 `dataDir`를 만들고 `t.after`에서 앱 종료와 디렉터리 삭제를 수행합니다. 저장소나 실제 `server/data/`에는 의존하지 않습니다.
- **재시작**: `app.close()` 후 같은 `dataDir`로 `createApp`을 다시 만들어 `listen(0)`합니다. 새 포트(= 새 base URL)임을 확인한 뒤 새 클라이언트로 조회합니다.
- **XLSX 검증**: 서버가 내려준 바이트를 `readXlsx`로 파싱해 셀 값을 확인하고, 번들 Python의 `openpyxl`이 있으면 같은 파일을 다시 열어 교차 확인합니다. Python 경로는 기존 테스트와 같은 `~/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe`이며, 없으면 `t.skip('bundled Python/openpyxl runtime is unavailable')`로 그 부분만 건너뜁니다.

## 시나리오와 단언

기준 데이터는 합성 조회표(`lookup.ts`)의 `1001`(합성직원 하나·합성개발1팀), `A-2002`(합성직원 둘·합성재무팀), `2003`(합성직원 셋·합성재무팀)입니다.

| 단계 | 요청 | 확인하는 값 |
| --- | --- | --- |
| 1. PC 11월 등록 | `pcClient` → `POST /api/receipts` | `201`과 `id`. `paidOn '2026-11-28'`, `approvalNo '00001001'`(문자열·앞자리 0), `total 16000`, `taxableSupply 10000`, `exempt 5000`, `vat 1000`, `expenseAmount 15000`, `purposeAccount SYN-EXP-01`, `purposeSubAccount SYN-EXP-01-01`, `projectId SYN-PRJ-001`, 동반자 내부 `1001` + 외부 `합성 외부인`(2명) |
| 2. 모바일 조회 | `mobileClient` → `GET /api/receipts/:id`, `GET /api/receipts?month=2026-11&employeeNo=A-2002`, `GET /api/receipts?month=2026-11` | 단건이 PC 등록 응답과 동일. 11월 사원 필터 1건, 전체 1건, id도 같음 |
| 3. 모바일 12월 이동 | `mobileClient` → `PATCH /api/receipts/:id` | `200`, **같은 `id` 유지**. `paidOn '2026-12-19'`, `total 22000`, `taxableSupply 14000`, `exempt 6000`, `vat 2000`, `expenseAmount 20000`, `purposeAccount SYN-EXP-02`, `purposeSubAccount SYN-EXP-02-01`, `projectId SYN-PRJ-002`. 동반자는 내부 `1001` + 외부 `합성 외부인2`로 교체(`totalCompanions 2`). `approvalNo`는 보내지 않아 `'00001001'` 유지. `employeeName '합성직원 둘'`, `department '합성재무팀'` 재확인 |
| 4. PC 재조회 | `pcClient` → `GET /api/receipts/:id`, `GET /api/summary`, `GET /api/receipts` (11월·12월, 사원·부서 필터) | 단건이 모바일 PATCH 응답과 동일. 11월 `employeeNo=A-2002`/`department=합성재무팀` 요약은 `total` 모두 0, `byEmployee []`, `byDepartment []`; 11월 목록 0건. 12월 사원·부서 필터는 1건·22,000원·비용 20,000원. 같은 확인을 `mobileClient`에도 반복 |
| 5. 2003 신규 등록 | `mobileClient` → `POST /api/receipts` | `201`, 다른 `id`. `2003`/`합성직원 셋`/`합성재무팀`, `paidOn '2026-12-21'`, `approvalNo null`, `total 5000`, `taxableSupply 5000`, `exempt 0`, `vat 0`, `expenseAmount 5000`, 계정·프로젝트 없음(`null`), 동반자 0명 |
| 5. 12월 요약 | `pcClient` → `GET /api/summary?month=2026-12` | `total`: `receiptCount 2`, `totalAmount 27000`, `expenseAmount 25000`, `missingTotalCount 0`, `missingExpenseCount 0`. `byEmployee`: `A-2002` 1건(22,000/20,000), `2003` 1건(5,000/5,000). `byDepartment`: `합성재무팀` 2건(27,000/25,000) |
| 6. 0과 null 구분 | 별도 테스트 | 아래 “0원과 null” 절 참고 |
| 7. 산출물 | `pcClient` → `GET /api/exports/receipts.xlsx?month=2026-12`, `GET /api/exports/receipts-mobile-draft.xlsx?month=2026-12`, 11월 필터 두 경로 | 아래 “XLSX 산출물” 절 참고 |
| 8. 재시작 유지 | `app.close()` → 같은 `dataDir`로 새 앱·새 포트 | base URL이 달라짐. 12월 두 영수증이 같은 `id`·값으로 남고, 11월 목록/요약은 0건·0원. 12월 요약 합계 27,000/25,000 유지 |
| 9. 삭제 일관성 | `mobileClient` → `DELETE /api/receipts/:id` | `204`(빈 본문), PC·모바일 `GET` 모두 `404 NOT_FOUND`, 재삭제도 `404`. 12월 목록·요약은 2003 한 건만(`receiptCount 1`, `totalAmount 5000`, `expenseAmount 5000`). 12월 두 XLSX에서 삭제한 `receipt.id`·승인번호·가맹점이 사라지고 2003 행/`SYN-PRJ-002` 같은 삭제 건 전용 값이 남지 않음. 11월은 계속 0건 |

### 요약 응답 구조에 대한 주의

시나리오 표의 “과세 공급가액 합계 19,000원”(A-2002 14,000 + 2003 5,000)은 **영수증 행 값의 합**입니다. `app.ts`의 `summarize()`는 `total`·`byEmployee`·`byDepartment`에 `totalAmount`·`expenseAmount`·누락 건수만 집계하며 `taxableSupply` 집계 필드는 없습니다. 테스트는 실제 응답 구조대로 `taxableSupply` 필드가 `total`에 없음을 확인하고, 19,000원은 `GET /api/receipts?month=2026-12`의 `taxableSupply` 합으로 검증합니다. `filters`도 실제 반환값(`employeeNo`는 정규화된 `A2002`)에 맞춰 단언합니다.

## XLSX 산출물

### 일반 내보내기 `receipts.xlsx` (`month=2026-12`)

- 시트: `요약`, `영수증`. `Content-Disposition`에 `receipts-2026-12.xlsx`, `Content-Type`은 `spreadsheetml.sheet`.
- `요약` 9열 헤더 그대로. 행 순서는 `전체` → `byEmployee`(사번 정렬상 `2003` 다음 `A-2002`) → `byDepartment`.
  - 전체: 건수 2, 총액 27,000, 비용처리 25,000, 미인식 0/0
  - 개인 2003: 1건, 5,000, 5,000
  - 개인 A-2002: 1건, 22,000, 20,000
  - 부서 합성재무팀: 2건, 27,000, 25,000
- `영수증` 18열 헤더는 `app.ts`의 `receiptRows()` 순서 그대로입니다. A-2002 행: `paidOn '2026-12-19'`, 가맹점 `합성 가맹점 A`, 사업자번호 `000-00-00000`, 승인번호 `'00001001'`, 총액 22,000, 과세 공급가액 14,000, 면세 6,000, 부가세 2,000, 비용처리 20,000, 사번 `A-2002`, 사원명 `합성직원 둘`, 부서 `합성재무팀`, 프로젝트 `SYN-PRJ-002`, 동반인원 2, 계정 `SYN-EXP-02`, 세목 `SYN-EXP-02-01`, 이미지파일 빈칸. 2003 행: 승인번호 빈칸, 총액·과세 공급가액·비용처리 5,000, 면세·부가세 숫자 0, 프로젝트·계정 없음.

### 모바일 초안 `receipts-mobile-draft.xlsx` (`month=2026-12`)

- 시트: `모바일입력_초안`, `매핑상태`, `상세`. 응답 헤더는 `X-Mobile-Mapping-Version`이 `mapping-2026-12-19-v3`, `X-Mobile-Mapped-Columns: 16/26`, `X-Mobile-Pending-Columns: 10/26`입니다.
- 26열 본문 A~Z에서 A-2002 행:
  - A `'2026-12-19'`, C `'토'`, D `'00001001'`, G `합성 가맹점 A`, H `000-00-00000`
  - J `22000`, K `2000`, P `22000`, Q `14000`(비용처리 금액 20,000이 아님)
  - R `합성 업무추진비`(코드 `SYN-EXP-02`가 아닌 명칭), S 빈칸
  - T `거래처`, U `합성 가맹점 A`, V `계정세목`, W `합성 회의 다과`(코드 `SYN-EXP-02-01`이 아닌 명칭)
  - X `합성직원 둘`, Y `합성재무팀`
  - 대기 열 B·E·F·I·L·M·N·O·S·Z는 모두 빈칸
- 2003 행: C `'월'`, D 빈칸, J·P·Q `5000`, **K는 숫자 `0`(빈칸 아님)**, R·S·V·W·Z는 빈칸, T는 `거래처`, U `합성 가맹점 B`, X `합성직원 셋`, Y `합성재무팀`.
- `상세` 18열: A-2002는 영수증 `id`, `'2026-12-19'`, 승인번호 `'00001001'`, 가맹점, `A-2002`/`합성직원 둘`/`합성재무팀`, 프로젝트 `SYN-PRJ-002`, 동반인원 2, 내부 `1001 합성직원 하나`, 외부 `합성 외부인2`, 총액 22,000, 부가세 2,000, 과세 공급가액 14,000, 면세 6,000, 비용처리 20,000, 계정 코드 `SYN-EXP-02`, 세목 코드 `SYN-EXP-02-01`입니다. 2003은 승인번호·프로젝트·계정 코드가 빈칸이고 부가세·면세가 숫자 0, 비용처리 5,000입니다.
- `매핑상태`는 헤더 포함 27행, 확정 16개·대기 10개이며 S는 `대기`/`빈칸`입니다.
- 26열 본문에는 영수증 `id`나 계정 코드가 나오지 않고 상세 시트에만 보존됩니다.

### 11월 필터와 삭제 후

- `month=2026-11`로 두 XLSX를 받으면 일반 내보내기 `요약`은 전체 0건·0원·누락 0/0 한 행만, `영수증`은 헤더 한 행만 남습니다. 모바일 초안은 `모바일입력_초안`·`상세` 모두 헤더 한 행, `매핑상태`는 27행 그대로입니다. 즉 12월로 옮긴 A-2002와 12월 신규 2003이 11월 산출물에 섞이지 않습니다.
- A-2002 삭제 후 12월 두 XLSX를 다시 받으면 일반 `영수증`·모바일 `상세` 모두 2003 한 행만 남고, 삭제한 `receipt.id`, 승인번호 `'00001001'`, 가맹점 `합성 가맹점 A`, 프로젝트 `SYN-PRJ-002`, `A-2002`가 사라집니다. 일반 `요약`은 전체 1건 5,000/5,000, 개인 2003 1건, 부서 합성재무팀 1건으로 재집계됩니다.
- openpyxl로도 12월 일반/모바일 파일의 시트 이름과 `요약`·`영수증`·`모바일입력_초안`·`상세` 셀 값을 `readXlsx` 결과와 동일하게 확인합니다.

## 0원과 null

별도 테스트가 새 `dataDir`에서 다음을 확인합니다.

1. 2003의 `vat: 0`은 실제 0원입니다. 응답에서 `vat === 0`(숫자), `expenseAmount === 5000`이며 `null`이 아닙니다.
2. 1001(합성직원 하나·합성개발1팀)의 `total 9000`, `vat null` 영수증은 `expenseAmount === null`입니다.
3. 1001의 `total null`, `vat null`, `approvalNo '00001002'` 영수증은 `total`·`expenseAmount`가 `null`이고 승인번호 앞자리 0은 문자열로 보존됩니다.

12월 요약(3건)은 `total`: `receiptCount 3`, `totalAmount 14000`, `expenseAmount 5000`, `missingTotalCount 1`, `missingExpenseCount 2`입니다. `byEmployee`는 2003이 건수 1·5,000·5,000·누락 0/0, 1001이 건수 2·총액 9,000·비용처리 0·`missingTotalCount 1`·`missingExpenseCount 2`입니다. 같은 값이 `byDepartment`와 일반 XLSX `요약` 행에도 반영됩니다.

모바일 초안에서 2003의 K열은 `0`이지만 `vat null` 영수증의 K열은 빈칸이고, 2003의 상세 비용처리 금액은 `5000`이지만 미인식 건은 빈칸입니다. 일반 XLSX의 부가세·면세·비용처리 열과 `approvalNo` 빈칸 여부도 같은 규칙을 따릅니다. 즉 서버·요약·두 XLSX 어디에서도 `null`을 0으로 바꾸지 않습니다.

## 테스트 구성

`server/test/cross-device-monthly.test.ts`는 `node:test`와 `assert/strict`만 사용하며 상위 `test()` 3개로 구성됩니다.

1. `PC 등록 → 모바일 12월 이동 → 양쪽 조회·집계 일치 → 재시작 유지 → 삭제 후 일관성` — 시나리오 1~5, 8, 9의 목록·요약·단건·재시작·삭제.
2. `12월 두 XLSX는 이동된 A-2002와 신규 2003만 싣고, 11월 XLSX는 비며, 삭제 후 산출물에서도 빠진다` — 시나리오 7과 9의 XLSX 부분, 11월 필터, openpyxl 교차 확인.
3. `실제 0원과 미인식 null은 금액·승인번호·요약 누락 건수·XLSX 셀에서 구분된다` — 시나리오 6.

## 검증 결과

2026-12-19, Windows PowerShell, Node `v24.14.0`, 번들 Python/openpyxl `3.1.5` 환경에서 실행했습니다.

```text
$ cd server
$ node --disable-warning=ExperimentalWarning --experimental-strip-types --test test/cross-device-monthly.test.ts
✔ PC 등록 → 모바일 12월 이동 → 양쪽 조회·집계 일치 → 재시작 유지 → 삭제 후 일관성 (552.6495ms)
✔ 12월 두 XLSX는 이동된 A-2002와 신규 2003만 싣고, 11월 XLSX는 비며, 삭제 후 산출물에서도 빠진다 (2389.447ms)
✔ 실제 0원과 미인식 null은 금액·승인번호·요약 누락 건수·XLSX 셀에서 구분된다 (51.5986ms)
ℹ tests 3
ℹ pass 3
ℹ fail 0
ℹ skipped 0
ℹ duration_ms 3634.4247
```

```text
$ npm test
ℹ tests 30
ℹ pass 30
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 6093.8832
```

개별 테스트 시간과 전체 `duration_ms`는 실행 환경에 따라 달라질 수 있습니다. 세 번째 테스트의 openpyxl 교차 확인은 번들 Python이 없는 환경에서는 해당 부분만 `skipped`로 표시되고 나머지 HTTP·`readXlsx` 단언은 그대로 실행됩니다.

## 한계와 남은 일

- 이 작업은 회귀 테스트와 문서만 추가했습니다. 시나리오를 수행하면서 `app.ts`, `store.ts`, `domain.ts`, `lookup.ts`, `mobile-export.ts`, `package.json`, `README.md`의 동작 변경이 필요하다는 실패는 발견하지 못했습니다(모든 단언 통과).
- `npm test` 스크립트에는 새 테스트가 포함되지 않습니다. 기존 파일 수정 금지 범위를 지키기 위해서이며, CI에 넣으려면 별도 후속 작업으로 `package.json`의 `test` 스크립트에 `test/cross-device-monthly.test.ts`를 추가해야 합니다.
- 테스트는 합성 조회표(`lookup.ts`)의 사번·부서·계정·프로젝트 명칭을 기준으로 합니다. 실제 조직/계정 데이터나 다른 매핑 버전이 들어오면 픽스처와 기대 명칭을 함께 갱신해야 합니다.
- `openpyxl` 교차 확인은 번들 Python 경로에 의존합니다. 경로가 없는 환경에서는 `readXlsx` 검증까지만 수행하고 openpyxl 부분은 건너뜁니다.
