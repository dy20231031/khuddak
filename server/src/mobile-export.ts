import type { LookupCatalog } from './lookup.ts'
import type { ReceiptRecord } from './store.ts'
import type { CellValue, SheetSpec } from './xlsx.ts'

export const MOBILE_EXPORT_MAPPING_VERSION = 'mapping-2026-12-19-v3'

export const MOBILE_TEMPLATE_HEADERS = [
  '승인일', '휴일여부', '요일', '승인번호', '승인취소 여부', '국내외구분', '가맹점명', '가맹점 사업자번호', '가맹점종류',
  '승인금액', '부가세', '부가세환급대상여부', '부가세여부', '면세여부', '불공제여부', '합계금액', '공급가액',
  '비용계정', '비용구분', '관리항목1', '관리항목값1', '관리항목2', '관리항목값2', '카드사용자', '카드사용부서', '코스트센터',
] as const

/** 상세 시트는 26열 본문에 넣지 않기로 한 사번·프로젝트·동반 인원·비용처리 금액과 미확인 코드를 보존한다. */
export const MOBILE_DETAIL_HEADERS = [
  '영수증ID', '승인일', '승인번호', '가맹점명', '사번', '사원명', '부서', '프로젝트ID',
  '동반인원', '내부동반자', '외부동반자', '총액', '부가세', '과세 공급가액', '면세 금액',
  '비용처리 금액', '비용계정코드', '계정세목코드',
] as const

/** 개발2 지시(2026-12-19)의 관리항목 이름. T=관리항목1 '거래처', V=관리항목2 '계정세목'. */
export const MOBILE_MANAGEMENT_ITEM_LABELS = { vendor: '거래처', subAccount: '계정세목' } as const

const WEEKDAY_LABELS = ['일', '월', '화', '수', '목', '금', '토'] as const

/** paidOn(YYYY-MM-DD)에서 계산한 한글 요일 한 글자. 실제 달력 날짜가 아니면 null. */
export function weekdayLabel(paidOn: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(paidOn)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  return WEEKDAY_LABELS[date.getUTCDay()]
}

export type ResolvedAccountNames = {
  accountName: string | null
  subAccountName: string | null
}

/**
 * 보관된 계정 코드(purposeAccount)와 세목 코드(purposeSubAccount)를 조회표의 명칭으로 바꾼다.
 * 조회표에 없는 코드는 명칭을 비워 두고(원래 코드는 상세 시트에 보존), 추정하지 않는다.
 */
export function resolveAccountNames(
  receipt: Pick<ReceiptRecord, 'purposeAccount' | 'purposeSubAccount'>,
  lookup?: LookupCatalog,
): ResolvedAccountNames {
  const empty: ResolvedAccountNames = { accountName: null, subAccountName: null }
  if (!lookup || !receipt.purposeAccount) return empty
  for (const account of lookup.listAccounts()) {
    if (account.account !== receipt.purposeAccount) continue
    const accountName = account.name?.trim() ? account.name : null
    let subAccountName: string | null = null
    if (receipt.purposeSubAccount) {
      const matched = account.subAccounts.find((candidate) => candidate.subAccount === receipt.purposeSubAccount)
      if (matched && matched.name?.trim()) subAccountName = matched.name
    }
    return { accountName, subAccountName }
  }
  return empty
}

export type MobileExportContext = { lookup?: LookupCatalog }

type MobileColumn = {
  letter: string
  header: (typeof MOBILE_TEMPLATE_HEADERS)[number]
  status: 'confirmed' | 'pending'
  output: string
  candidate: string
  decision: string
  value: (receipt: ReceiptRecord, context: MobileExportContext) => CellValue
}

const pending = (receipt: ReceiptRecord, context: MobileExportContext) => {
  void receipt
  void context
  return null
}

export const MOBILE_COLUMN_MAPPING: readonly MobileColumn[] = [
  { letter: 'A', header: '승인일', status: 'confirmed', output: 'paidOn 그대로', candidate: 'paidOn', decision: '확정: 결제일(승인일)을 YYYY-MM-DD 문자열로 출력', value: (r) => r.paidOn },
  { letter: 'B', header: '휴일여부', status: 'pending', output: '빈칸', candidate: '원천 없음', decision: '근거 없음: 휴일 판정 기준·공휴일 목록 미확정이므로 빈칸 유지', value: pending },
  { letter: 'C', header: '요일', status: 'confirmed', output: 'paidOn 요일 한 글자(일~토)', candidate: 'paidOn에서 계산', decision: '확정: 승인일의 요일을 일~토 한 글자로 계산(개발2 검토 승인)', value: (r) => weekdayLabel(r.paidOn) },
  { letter: 'D', header: '승인번호', status: 'confirmed', output: 'approvalNo 그대로', candidate: 'approvalNo', decision: '확정: 문자열·앞자리 0 보존, 미인식은 빈칸', value: (r) => r.approvalNo },
  { letter: 'E', header: '승인취소 여부', status: 'pending', output: '빈칸', candidate: '원천 없음', decision: '근거 없음: 승인취소 상태 원천이 없어 추정하지 않고 빈칸 유지', value: pending },
  { letter: 'F', header: '국내외구분', status: 'pending', output: '빈칸', candidate: '원천 없음', decision: '근거 없음: 국내·해외 구분 필드가 없어 빈칸 유지', value: pending },
  { letter: 'G', header: '가맹점명', status: 'confirmed', output: 'merchantName 그대로', candidate: 'merchantName', decision: '확정: 등록한 거래처·가맹점명 문자열', value: (r) => r.merchantName },
  { letter: 'H', header: '가맹점 사업자번호', status: 'confirmed', output: 'businessNo 그대로', candidate: 'businessNo', decision: '확정: 원래 표기 보존', value: (r) => r.businessNo },
  { letter: 'I', header: '가맹점종류', status: 'pending', output: '빈칸', candidate: '원천 없음', decision: '근거 없음: 가맹점 분류 코드·허용 목록 미확정이므로 빈칸 유지', value: pending },
  { letter: 'J', header: '승인금액', status: 'confirmed', output: 'total', candidate: 'total', decision: '확정: 승인 총액. 과세 공급가액·비용처리 금액과 교환하지 않음', value: (r) => r.total },
  { letter: 'K', header: '부가세', status: 'confirmed', output: 'vat 그대로', candidate: 'vat', decision: '확정: 실제 0원은 0, 미인식은 빈칸', value: (r) => r.vat },
  { letter: 'L', header: '부가세환급대상여부', status: 'pending', output: '빈칸', candidate: '원천 없음', decision: '근거 없음: 환급 대상 판정 근거가 없어 빈칸 유지', value: pending },
  { letter: 'M', header: '부가세여부', status: 'pending', output: '빈칸', candidate: '원천 없음(추정 금지)', decision: '미확정 세무 값: vat 유무로 추정하지 않고 빈칸 유지', value: pending },
  { letter: 'N', header: '면세여부', status: 'pending', output: '빈칸', candidate: '원천 없음(추정 금지)', decision: '미확정 세무 값: exempt 유무로 추정하지 않고 빈칸 유지', value: pending },
  { letter: 'O', header: '불공제여부', status: 'pending', output: '빈칸', candidate: '원천 없음', decision: '근거 없음: 불공제 판단 근거가 없어 빈칸 유지', value: pending },
  { letter: 'P', header: '합계금액', status: 'confirmed', output: 'total', candidate: 'total', decision: '확정: 승인 총액(=J). 비용처리 금액(total-vat)과 구분', value: (r) => r.total },
  { letter: 'Q', header: '공급가액', status: 'confirmed', output: 'taxableSupply', candidate: 'taxableSupply', decision: '확정: 과세 공급가액. 비용처리 금액(expenseAmount)을 쓰지 않음', value: (r) => r.taxableSupply },
  { letter: 'R', header: '비용계정', status: 'confirmed', output: '계정과목 명칭(lookup 조회)', candidate: 'purposeAccount → lookup 계정명', decision: '확정(개발2 PR #5 검토): 비용계정은 계정과목 명칭. 코드는 상세 시트 비용계정코드에 보존, 미확인 코드는 명칭 빈칸', value: (r, context) => resolveAccountNames(r, context.lookup).accountName },
  { letter: 'S', header: '비용구분', status: 'pending', output: '빈칸', candidate: '원천 없음(판관·제조 등)', decision: '대기: 비용구분(판관·제조 등)의 확인된 원천이 없어 빈칸 유지. 계정세목 명칭(W)과 다른 값', value: pending },
  { letter: 'T', header: '관리항목1', status: 'confirmed', output: "'거래처'", candidate: "'거래처'", decision: "확정: 관리항목1 이름 '거래처'. U 값이 있을 때만 출력", value: (r) => (r.merchantName ? MOBILE_MANAGEMENT_ITEM_LABELS.vendor : null) },
  { letter: 'U', header: '관리항목값1', status: 'confirmed', output: 'merchantName(가맹점)', candidate: 'merchantName', decision: '확정: 관리항목1 값으로 가맹점명을 출력', value: (r) => r.merchantName || null },
  { letter: 'V', header: '관리항목2', status: 'confirmed', output: "'계정세목'", candidate: "'계정세목'", decision: "확정: 관리항목2 이름 '계정세목'. 선택한 세목이 있을 때만 출력", value: (r) => (r.purposeSubAccount ? MOBILE_MANAGEMENT_ITEM_LABELS.subAccount : null) },
  { letter: 'W', header: '관리항목값2', status: 'confirmed', output: '계정세목 명칭(lookup 조회)', candidate: 'purposeSubAccount → lookup 세목명', decision: '확정(개발2 PR #5 검토): 계정세목 명칭. 코드는 상세 시트 계정세목코드에 보존, 미확인 코드는 명칭 빈칸', value: (r, context) => resolveAccountNames(r, context.lookup).subAccountName },
  { letter: 'X', header: '카드사용자', status: 'confirmed', output: 'employeeName', candidate: 'employeeName', decision: '확정: 조직 조회로 확인된 사용자 성명. 사번은 상세 시트에 출력', value: (r) => r.employeeName },
  { letter: 'Y', header: '카드사용부서', status: 'confirmed', output: 'department', candidate: 'department', decision: '확정: 조직 조회로 확인된 사용부서', value: (r) => r.department },
  { letter: 'Z', header: '코스트센터', status: 'pending', output: '빈칸', candidate: '원천 없음', decision: '근거 없음: 영수증 데이터에 실제 코스트센터 필드가 없어 빈칸 유지. 확인된 코스트센터가 있을 때만 출력', value: pending },
]

export const MOBILE_MAPPING_SUMMARY = {
  version: MOBILE_EXPORT_MAPPING_VERSION,
  totalColumns: MOBILE_COLUMN_MAPPING.length,
  confirmedColumns: MOBILE_COLUMN_MAPPING.filter((column) => column.status === 'confirmed').length,
  pendingColumns: MOBILE_COLUMN_MAPPING.filter((column) => column.status === 'pending').length,
} as const

function mappingFor(lookup?: LookupCatalog): readonly MobileColumn[] {
  if (!lookup?.confirmedExpenseCategory ||
      !lookup.listAccounts().some(a=>lookup.confirmedExpenseCategory?.(a.account))) return MOBILE_COLUMN_MAPPING
  return MOBILE_COLUMN_MAPPING.map(column=>column.letter!=='S' ? column : {
    ...column,status:'confirmed' as const,output:'원본 N열 비용구분',candidate:'원본 O열 계정과목과 매핑표 명칭 일치',
    decision:'(판) 판관·(제) 제조와 원본이 일치할 때만 출력. 원천 없음·상충·미등록은 공란',
    value:(r:ReceiptRecord)=>r.purposeAccount ? lookup.confirmedExpenseCategory?.(r.purposeAccount) ?? null : null,
  })
}

export function exportSummary(lookup?:LookupCatalog) {
  if (mappingFor(lookup)===MOBILE_COLUMN_MAPPING) return MOBILE_MAPPING_SUMMARY
  return {...MOBILE_MAPPING_SUMMARY,version:'mapping-2026-12-19-v4',
    confirmedColumns:MOBILE_MAPPING_SUMMARY.confirmedColumns+1,pendingColumns:MOBILE_MAPPING_SUMMARY.pendingColumns-1}
}

export function mobileDraftRow(receipt: ReceiptRecord, lookup?: LookupCatalog, columns=mappingFor(lookup)): CellValue[] {
  const context: MobileExportContext = { lookup }
  return columns.map((column) => (column.status === 'confirmed' ? column.value(receipt, context) : null))
}

function companionLists(receipt: ReceiptRecord): { internal: CellValue; external: CellValue } {
  const internal: string[] = []
  const external: string[] = []
  for (const companion of receipt.companions) {
    if (companion.type === 'internal') internal.push(`${companion.employeeNo} ${companion.name}`.trim())
    else external.push(companion.name)
  }
  return {
    internal: internal.length > 0 ? internal.join('; ') : null,
    external: external.length > 0 ? external.join('; ') : null,
  }
}

export function mobileDetailRow(receipt: ReceiptRecord): CellValue[] {
  const { internal, external } = companionLists(receipt)
  return [
    receipt.id,
    receipt.paidOn,
    receipt.approvalNo,
    receipt.merchantName,
    receipt.employeeNo,
    receipt.employeeName,
    receipt.department,
    receipt.projectId,
    receipt.totalCompanions,
    internal,
    external,
    receipt.total,
    receipt.vat,
    receipt.taxableSupply,
    receipt.exempt,
    receipt.expenseAmount,
    receipt.purposeAccount,
    receipt.purposeSubAccount,
  ]
}

function mappingStatusRows(columns:readonly MobileColumn[]): CellValue[][] {
  return [
    ['열', '헤더', '상태', '현재 출력', '검토 후보', '결정 필요 사항'],
    ...columns.map((column) => [
      column.letter,
      column.header,
      column.status === 'confirmed' ? '확정' : '대기',
      column.status === 'confirmed' ? column.output : '빈칸',
      column.candidate,
      column.decision,
    ]),
  ]
}

export function mobileDraftSheets(receipts: ReceiptRecord[], lookup?: LookupCatalog): SheetSpec[] {
  const columns=mappingFor(lookup)
  return [
    { name: '모바일입력_초안', rows: [[...MOBILE_TEMPLATE_HEADERS], ...receipts.map((receipt) => mobileDraftRow(receipt, lookup,columns))] },
    { name: '매핑상태', rows: mappingStatusRows(columns) },
    { name: '상세', rows: [[...MOBILE_DETAIL_HEADERS], ...receipts.map(mobileDetailRow)] },
  ]
}
