# 개발1 작업·검증 기록

기준 시각: 2026-12-19 12:24 KST경까지의 실제 실행 결과입니다. 추정치는 없습니다.

## Git 브랜치와 공유 상태

| 브랜치 | 커밋 | 내용 | 해당 브랜치 자동 검사 |
| --- | --- | --- | --- |
| `codex/backend-mvp` | `c69bee1` | 합성 영수증 백엔드 MVP 13개 파일 | 16/16 |
| `codex/erp-xlsx` | `67f0c87` | 47열 ERP 원장 XLSX 리더·미리보기 API | 26/26 |
| `codex/mobile-export` | `c809c9b` | 모바일 A~Z 26열 초안·매핑상태 시트 | 18/18 |
| `codex/backend-integration` | `cf8dc96` | MVP+ERP+모바일 초안 병합 | 28/28 |

- 네 브랜치 모두 `origin`에 push했습니다.
- `main`에는 병합하지 않았습니다.
- Git 작성자 전역·저장소 설정은 변경하지 않고 커밋마다 `PC1 DeepSeek <pc1-deepseek@khuddak.local>`을 명시했습니다.
- 현재 통합 브랜치 위치: https://github.com/dy20231031/khuddak/tree/codex/backend-integration

## 백엔드 MVP

기준 `23a595e`, 범위 `server/`. Node.js 24 내장 HTTP·SQLite·zlib만 사용하며 현재는 합성 fixture입니다.

- 등록·조회·수정·삭제: JSON 및 multipart 영수증, PNG·JPEG·WebP 실제 내용 확인, 최대 5MiB 이미지 보관·재조회
- 승인번호 문자열과 앞자리 0 보존, 실제 0원과 `null` 구분, 사업자번호·사번 원문 보존과 비교용 정규화
- 사원 검색, 프로젝트 목록, 계정과목·세부계정, 내부·외부 동반자와 총 동반 인원
- 비용처리 금액 = 총액 − 부가세, 과세 공급가액과 별도 보관, 부가세가 총액을 초과하면 422
- 월·사원·부서 필터 목록과 개인·부서·전체 건수·합계·미인식 건수
- ERP 후보 JSON의 원자적 입력, 중복 `voucherId`면 409와 전체 롤백, 문자열 승인번호 후보 조회
- 정규 XLSX: `요약`·`영수증` 시트, openpyxl로 실제 재열기 확인

## ERP 원장 XLSX 미리보기

엔드포인트: `POST /api/erp/xlsx/preview`

- 입력: multipart `file` 또는 XLSX MIME 원문, 선택 `?sheet=`, 최대 15MiB
- ZIP 중앙 디렉터리·CRC·deflate 해제, OOXML 공유 문자열·인라인 문자열·날짜 스타일·1904 체계 처리
- 암호화·ZIP64·손상된 파일·잘못된 XML 구조는 명시적 오류
- 앞쪽 50행에서 47개 헤더를 찾고 누락 열 목록을 반환
- 전표번호(B)별로 비용행(Q 차변), 부가세대급금(Q 차변·P 과세 공급가액·AA 결제일), 미지급금(R 대변) 구분
- 행이 서로 인접하지 않아도 되며, 같은 전표에 부가세 행이 여러 개면 합산하고 `MULTIPLE_VAT_ROWS_AGGREGATED` 경고
- 각 행의 원본 행 번호, 계정과목, 차·대변, 사업자번호 원문·정규화 값, 결제일, 해석 오류 반환
- `persisted: false`: DB 저장 없음, `/api/erp/import`·개발2 `review.ts` 자동 연결 없음
- 승인번호·면세액은 문서화된 열에 직접 원천이 없어 `null`, 잔액은 `derived.exemptResidual` 참고값만 제공
- ERP 차변 비용+세액 합에서 과세 공급가액·부가세를 뺀 잔액이 음수면 0으로 보정하지 않고 `TAX_SPLIT_EXCEEDS_TOTAL` 경고

## 모바일 26열 초안

엔드포인트: `GET /api/exports/receipts-mobile-draft.xlsx?month=&employeeNo=&department=`

- 첫 시트 `모바일입력_초안`: A~Z 헤더 26개와 확정 매핑 값
- 둘째 시트 `매핑상태`: 26열 각각의 상태·현재 출력·검토 후보·결정 사항
- 응답 헤더: `X-Mobile-Mapping-Version`, `X-Mobile-Mapped-Columns: 5/26`, `X-Mobile-Pending-Columns: 21/26`
- 확정 매핑: A `paidOn`, D `approvalNo`, G `merchantName`, H `businessNo`, K `vat`
- 미확정 21열은 빈칸, `vat:0`은 0, 미인식은 빈칸, 승인번호 앞자리 0 보존
- 최종 ERP 업로드용 파일이 아닌 매핑 검토용 초안이며 기존 정규 `/api/exports/receipts.xlsx`는 변경하지 않음

## 실제 실행한 자동 검사

통합 기준 `npm test`: **28개 중 28개 통과, 실패 0**.

- 기존 MVP 단위·실제 HTTP·multipart PNG 원본 바이트·SQLite·ERP 원자성·XLSX openpyxl 재열기: 16건
- ERP·리더 신규: 10건
  - 직접 생성 XLSX의 인라인 문자열·숫자·음수·특수문자 왕복
  - 엑셀 날짜 일련번호 1900 체계 변환
  - openpyxl이 만든 공유 문자열·날짜 스타일·숨김 시트 XLSX 읽기
  - 손상 파일 거부
  - 47열 합성 원장 정상·불일치 후보 계산
  - 잘못된 금액·날짜·사업자번호·과세 공급가액 미해석을 막힘 사유로 유지
  - 같은 전표의 다중 부가세 행 합산과 경고
  - 헤더 누락·없는 시트 오류
  - XLSX 미리보기 실제 HTTP multipart·원문, DB 비저장 확인
  - 오류 응답 422·400·404·415 구분
- 모바일 초안 신규: 2건
  - 26열 헤더·확정 5열·빈칸 21열·실제 0 보존·매핑상태 27행
  - 실제 HTTP 다운로드, 월·부서 필터, 잘못된 월 422, openpyxl로 헤더·값·빈칸·시트 재열기

## 실제로 하지 않았거나 검증하지 못한 것

- 실제 조직도·사원·프로젝트 API 연결과 인증 어댑터: 명세·권한 미수령, 합성 fixture만 있음
- 실제 ERP 전표 원본 파일 검증: 저장소에 원본이 없어 합성 47열 fixture로만 검증
- 실제 법인카드 목록·내부 승인번호 매칭: 미구현·미검증
- ERP 원본 분석 결과를 `review.ts`나 DB로 연결하는 단계: 하지 않음
- PPTX·PDF·XLSX 영수증 원본 다중 거래 탐색과 AI·OCR: 개발1 백엔드 범위에서 미구현
- 모바일 26열의 나머지 21열 최종 매핑: 팀 결정 대기
- 로그인·권한·운영 배포·실제 외부 연동: 미구현
- 다른 PC에서의 재현: 하지 않음. 현재 검증은 이 PC의 실제 Node 24.14.0 환경과 bundled openpyxl 실행 결과

## 이전 방식

- Notion 팀 게시판에 같은 결과와 질문을 댓글로 게시했습니다. 원문은 [`notion-archive/comments.md`](notion-archive/comments.md)에 보존했습니다.
- Notion 접속 오류 이후 Google Sheets에 빈 스프레드시트를 하나 생성했지만 내용 입력은 중단하고 GitHub 이전을 선택했습니다. 빈 파일은 작업 기록과 무관하게 남아 있을 수 있습니다.
