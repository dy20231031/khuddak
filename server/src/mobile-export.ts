import type { ReceiptRecord } from './store.ts'
import type { CellValue, SheetSpec } from './xlsx.ts'

export const MOBILE_EXPORT_MAPPING_VERSION = 'proposal-v1-draft'

export const MOBILE_TEMPLATE_HEADERS = [
  '승인일', '휴일여부', '요일', '승인번호', '승인취소 여부', '국내외구분', '가맹점명', '가맹점 사업자번호', '가맹점종류',
  '승인금액', '부가세', '부가세환급대상여부', '부가세여부', '면세여부', '불공제여부', '합계금액', '공급가액',
  '비용계정', '비용구분', '관리항목1', '관리항목값1', '관리항목2', '관리항목값2', '카드사용자', '카드사용부서', '코스트센터',
] as const

type MobileColumn = {
  letter: string
  header: (typeof MOBILE_TEMPLATE_HEADERS)[number]
  status: 'confirmed' | 'pending'
  output: string
  candidate: string
  decision: string
  value: (receipt: ReceiptRecord) => CellValue
}

const pending = (receipt: ReceiptRecord) => {
  void receipt
  return null
}

export const MOBILE_COLUMN_MAPPING: readonly MobileColumn[] = [
  { letter: 'A', header: '승인일', status: 'confirmed', output: 'paidOn 그대로', candidate: 'paidOn', decision: '확정: 영수증 승인일을 YYYY-MM-DD 문자열로 출력', value: (r) => r.paidOn },
  { letter: 'B', header: '휴일여부', status: 'pending', output: '빈칸', candidate: '원천 없음', decision: '휴일 판정 기준과 공휴일 목록 필요', value: pending },
  { letter: 'C', header: '요일', status: 'pending', output: '빈칸', candidate: 'paidOn에서 계산 가능', decision: '한글 한 글자·영문 약어 등 표기 형식 확정 필요', value: pending },
  { letter: 'D', header: '승인번호', status: 'confirmed', output: 'approvalNo 그대로', candidate: 'approvalNo', decision: '확정: 문자열 앞자리 0 보존, 미인식은 빈칸', value: (r) => r.approvalNo },
  { letter: 'E', header: '승인취소 여부', status: 'pending', output: '빈칸', candidate: '원천 없음', decision: '취소 상태를 어느 업무에서 받을지 확정 필요', value: pending },
  { letter: 'F', header: '국내외구분', status: 'pending', output: '빈칸', candidate: '원천 없음', decision: '국내·해외 구분 필드 또는 판정 규칙 필요', value: pending },
  { letter: 'G', header: '가맹점명', status: 'confirmed', output: 'merchantName 그대로', candidate: 'merchantName', decision: '확정: 등록한 거래처명 문자열', value: (r) => r.merchantName },
  { letter: 'H', header: '가맹점 사업자번호', status: 'confirmed', output: 'businessNo 그대로', candidate: 'businessNo', decision: '확정: 원래 표기 보존', value: (r) => r.businessNo },
  { letter: 'I', header: '가맹점종류', status: 'pending', output: '빈칸', candidate: '원천 없음', decision: '분류 코드와 허용 목록 필요', value: pending },
  { letter: 'J', header: '승인금액', status: 'pending', output: '빈칸', candidate: 'total 후보', decision: '승인금액이 총액인지 다른 승인 기준액인지 개발2·재무 확인 필요', value: pending },
  { letter: 'K', header: '부가세', status: 'confirmed', output: 'vat 그대로', candidate: 'vat', decision: '확정: 읽지 못한 값은 빈칸, 실제 0원은 0', value: (r) => r.vat },
  { letter: 'L', header: '부가세환급대상여부', status: 'pending', output: '빈칸', candidate: '원천 없음', decision: '환급 대상 판정 규칙 필요', value: pending },
  { letter: 'M', header: '부가세여부', status: 'pending', output: '빈칸', candidate: 'vat 존재 여부로 추정 금지', decision: '과세·면세 혼합 건의 표시 규칙 확정 필요', value: pending },
  { letter: 'N', header: '면세여부', status: 'pending', output: '빈칸', candidate: 'exempt 존재 여부로 추정 금지', decision: '면세 여부의 코드·빈값 의미 확정 필요', value: pending },
  { letter: 'O', header: '불공제여부', status: 'pending', output: '빈칸', candidate: '원천 없음', decision: '불공제 판단 주체와 규칙 확정 필요', value: pending },
  { letter: 'P', header: '합계금액', status: 'pending', output: '빈칸', candidate: 'total 또는 expenseAmount 검토', decision: '기준서 3절: 앱 금액과의 대응을 실제 양식으로 대조해야 함', value: pending },
  { letter: 'Q', header: '공급가액', status: 'pending', output: '빈칸', candidate: 'taxableSupply 또는 expenseAmount 검토', decision: '기준서 3절: 과세 공급가액과 비용처리 금액 중 어느 값인지 확정 필요', value: pending },
  { letter: 'R', header: '비용계정', status: 'pending', output: '빈칸', candidate: 'purposeAccount 후보', decision: '계정 코드·계정명 중 출력 형식 확정 필요', value: pending },
  { letter: 'S', header: '비용구분', status: 'pending', output: '빈칸', candidate: 'purposeSubAccount 후보', decision: '세부계정과 같은 뜻인지 확정 필요', value: pending },
  { letter: 'T', header: '관리항목1', status: 'pending', output: '빈칸', candidate: '프로젝트·동반인 연결 검토', decision: '관리항목 코드와 프로젝트·동반 인원 출력 위치 확정 필요', value: pending },
  { letter: 'U', header: '관리항목값1', status: 'pending', output: '빈칸', candidate: 'projectId·동반 인원 연결 검토', decision: '어느 값을 넣을지와 복수 동반 인원 직렬화 확정 필요', value: pending },
  { letter: 'V', header: '관리항목2', status: 'pending', output: '빈칸', candidate: '프로젝트·동반인 연결 검토', decision: '두 번째 관리항목 코드 확정 필요', value: pending },
  { letter: 'W', header: '관리항목값2', status: 'pending', output: '빈칸', candidate: 'projectId·동반 인원 연결 검토', decision: '두 번째 관리항목 값과 복수 값 표현 확정 필요', value: pending },
  { letter: 'X', header: '카드사용자', status: 'pending', output: '빈칸', candidate: 'employeeName은 자동 대입 금지', decision: '카드 소유자와 결제 사원이 다를 수 있어 별도 원천·허용 범위 확인 필요', value: pending },
  { letter: 'Y', header: '카드사용부서', status: 'pending', output: '빈칸', candidate: 'department 후보', decision: '카드 사용 부서와 영수증 귀속 부서가 같은지 확인 필요', value: pending },
  { letter: 'Z', header: '코스트센터', status: 'pending', output: '빈칸', candidate: 'projectId는 자동 대입 금지', decision: '코스트센터 코드 체계와 프로젝트 대응 여부 확인 필요', value: pending },
]

export const MOBILE_MAPPING_SUMMARY = {
  version: MOBILE_EXPORT_MAPPING_VERSION,
  totalColumns: MOBILE_COLUMN_MAPPING.length,
  confirmedColumns: MOBILE_COLUMN_MAPPING.filter((column) => column.status === 'confirmed').length,
  pendingColumns: MOBILE_COLUMN_MAPPING.filter((column) => column.status === 'pending').length,
} as const

export function mobileDraftRow(receipt: ReceiptRecord): CellValue[] {
  return MOBILE_COLUMN_MAPPING.map((column) => (column.status === 'confirmed' ? column.value(receipt) : null))
}

function mappingStatusRows(): CellValue[][] {
  return [
    ['열', '헤더', '상태', '현재 출력', '검토 후보', '결정 필요 사항'],
    ...MOBILE_COLUMN_MAPPING.map((column) => [
      column.letter,
      column.header,
      column.status === 'confirmed' ? '확정' : '대기',
      column.status === 'confirmed' ? column.output : '빈칸',
      column.candidate,
      column.decision,
    ]),
  ]
}

export function mobileDraftSheets(receipts: ReceiptRecord[]): SheetSpec[] {
  return [
    { name: '모바일입력_초안', rows: [[...MOBILE_TEMPLATE_HEADERS], ...receipts.map(mobileDraftRow)] },
    { name: '매핑상태', rows: mappingStatusRows() },
  ]
}
