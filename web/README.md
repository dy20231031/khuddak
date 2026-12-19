# 후딱 웹

React, TypeScript, Vite를 사용한다. Node 24와 pnpm 환경에서 이 폴더의 `pnpm install --frozen-lockfile`, `pnpm test`, `pnpm build`로 설치, 검증, 빌드한다. 저장소 루트에서 `node --disable-warning=ExperimentalWarning integration/start.ts`로 인증·저장소·OCR이 연결된 통합 앱을 시작한다. [전체 실행 안내](../README.md)를 참고한다.

`src/app/main.tsx`에서 역할 선택과 로그인 상태를 관리한다. `EmployeeApp.tsx`는 사원 화면, `AdminApp.tsx`와 `Inbox.tsx`는 관리자 전표 대조·집계와 제출함이다. `src/core/ledger.ts`가 실제 전표의 비용과 부가세 행을 묶어 거래별 근거와 판정을 반환한다.

## 개발1과 맞출 데이터

`src/core/review.ts`의 `review({ai, erpCandidates})`에 분석 결과 한 건과 ERP 후보 배열을 전달한다. 합성 예시는 `src/app-cases.json`의 G를 참고한다. 예상 결과는 테스트에만 사용한다.

| 필드 | 형식 |
|---|---|
| businessNo, approvalNo | 문자열. 사업자번호의 공백과 하이픈은 비교할 때만 제거한다. 승인번호 앞의 0을 보존한다. |
| paidOn | YYYY-MM-DD |
| total, taxableSupply, exempt, vat | 총액, 과세 공급가액, 면세액, 부가세 순서로 원 단위 정수. 인식하지 못하면 null을 보낸다. |
| voucherId | 각 ERP 후보의 고유 문자열 ID |

사업자번호·결제일·승인번호가 모두 일치하는 후보가 한 건일 때만 직접 비교한다. 실제 매핑표 수령 후 연결 기준을 검토한다. 차이는 ERP 금액에서 영수증 금액을 뺀다. 합계 오류는 세부 합계에서 총액을 뺀다. 자동 대조는 관리자 확인 상태를 바꾸지 않는다.

## 개발2 화면과 개발1 독립 검증

카드는 거래처명, 결제일, 총액, 상태, 선택 동작을 외부에서 받는다. 개발2가 `web/src/ui/`와 업무 화면을 연결하고 선택한 기록 ID를 관리해 상세 화면을 연다. 금액은 컴포넌트에서 다시 계산하지 않는다. 개발1은 독립적인 브라우저 검사에서 PC와 모바일 폭을 확인한다.

G에서는 영수증과 전표가 모두 16,000원이다. 부가세 차이 +500원, 비용처리 금액 차이 −500원, ERP 세부 합계 차이 +500원이 보여야 한다. C는 부가세 미인식, E는 실제 0원이다. D와 F에서는 전표를 임의로 선택하지 않는다.
