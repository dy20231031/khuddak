import { normalizeBusinessNo } from './normalize.ts'
import { readXlsx } from './xlsx-reader.ts'

export function readLedgerWorkbook(bytes: Buffer) {
  return readXlsx(bytes, name => !/(수정후|정답|교정후|corrected|answerkey)/i.test(name.normalize('NFKC').replace(/[\s_.()-]/g, '')))
}
import { excelSerialToIso, xlsxCellText, type XlsxCell, type XlsxSheet, type XlsxWorkbook } from './xlsx-reader.ts'

export const ERP_LEDGER_COLUMNS = [
  { letter: 'A', label: '회계일', key: 'accountingDate' },
  { letter: 'B', label: '전표번호', key: 'voucherNo' },
  { letter: 'C', label: '전표유형', key: 'voucherType' },
  { letter: 'D', label: '전표행번호', key: 'lineNo' },
  { letter: 'E', label: '기표자', key: 'enteredBy' },
  { letter: 'F', label: '기표자사번', key: 'enteredByEmployeeNo' },
  { letter: 'G', label: '기표부서', key: 'enteredByDepartment' },
  { letter: 'H', label: '최초기표일시', key: 'firstEnteredAt' },
  { letter: 'I', label: '기표일', key: 'enteredOn' },
  { letter: 'J', label: '승인자', key: 'approver' },
  { letter: 'K', label: '승인부서', key: 'approvalDepartment' },
  { letter: 'L', label: '회계전표번호', key: 'accountingVoucherNo' },
  { letter: 'M', label: '계정코드', key: 'accountCode' },
  { letter: 'N', label: '비용구분', key: 'expenseCategory' },
  { letter: 'O', label: '계정과목', key: 'accountTitle' },
  { letter: 'P', label: '관리항목값2', key: 'managementItem2' },
  { letter: 'Q', label: '차변금액', key: 'debit' },
  { letter: 'R', label: '대변금액', key: 'credit' },
  { letter: 'S', label: '출납예정일', key: 'scheduledPaymentDate' },
  { letter: 'T', label: '외화차변금액', key: 'foreignDebit' },
  { letter: 'U', label: '외화대변금액', key: 'foreignCredit' },
  { letter: 'V', label: '적요', key: 'description' },
  { letter: 'W', label: '거래처', key: 'vendorName' },
  { letter: 'X', label: '거래처사업자번호', key: 'businessNo' },
  { letter: 'Y', label: '귀속부서', key: 'attributionDepartment' },
  { letter: 'Z', label: '코스트센터', key: 'costCenter' },
  { letter: 'AA', label: '관리항목값3', key: 'paymentDate' },
  { letter: 'AB', label: '관리항목값4', key: 'managementItem4' },
  { letter: 'AC', label: '통화', key: 'currency' },
  { letter: 'AD', label: '환율', key: 'exchangeRate' },
  { letter: 'AE', label: '예산관리단위', key: 'budgetUnit' },
  { letter: 'AF', label: '증빙', key: 'evidenceType' },
  { letter: 'AG', label: '출납완료여부', key: 'paymentCompleted' },
  { letter: 'AH', label: '발생전표', key: 'accrualVoucher' },
  { letter: 'AI', label: '현금흐름과목', key: 'cashFlowAccount' },
  { letter: 'AJ', label: '원가항목', key: 'costItem' },
  { letter: 'AK', label: '원가항목값', key: 'costItemValue' },
  { letter: 'AL', label: '전표유형종류', key: 'voucherTypeKind' },
  { letter: 'AM', label: '전표수정자', key: 'modifiedBy' },
  { letter: 'AN', label: '전표수정일시', key: 'modifiedAt' },
  { letter: 'AO', label: '비고', key: 'note' },
  { letter: 'AP', label: '전자결재진행상태', key: 'electronicApprovalStatus' },
  { letter: 'AQ', label: '상위계정코드', key: 'parentAccountCode' },
  { letter: 'AR', label: '상위계정과목', key: 'parentAccountTitle' },
  { letter: 'AS', label: '관리항목1', key: 'managementItem1' },
  { letter: 'AT', label: '관리항목값1', key: 'managementValue1' },
  { letter: 'AU', label: '전자증빙', key: 'electronicEvidence' },
] as const

export type ErpLedgerField = (typeof ERP_LEDGER_COLUMNS)[number]['key']
export type ErpLedgerRowKind = 'expense' | 'vat' | 'payable' | 'other'
export type ErpIssueSeverity = 'warning' | 'error'

export type ErpLedgerIssue = {
  code: string
  severity: ErpIssueSeverity
  sourceRow?: number
  field?: string
  message: string
}

export type ErpLedgerRow = {
  sourceRow: number
  kind: ErpLedgerRowKind
  voucherNo: string | null
  lineNo: string | null
  accountingDate: string | null
  accountCode: string | null
  accountTitle: string | null
  managementItem2: string | null
  managementAmount2: number | null
  debit: number | null
  credit: number | null
  description: string | null
  vendorName: string | null
  businessNo: string | null
  businessNoNormalized: string | null
  paymentDate: string | null
}

export type ErpCandidatePreview = {
  voucherId: string | null
  businessNo: string | null
  businessNoNormalized: string | null
  paidOn: string | null
  approvalNo: null
  total: number | null
  taxableSupply: number | null
  exempt: null
  vat: number | null
}

export type ErpVoucherGroup = {
  voucherNo: string
  matchable: boolean
  rowCount: number
  sourceRows: number[]
  rowCounts: Record<ErpLedgerRowKind, number>
  totals: {
    expenseDebit: number | null
    vatDebit: number | null
    totalFromExpenseAndVat: number | null
    payableCredit: number | null
  }
  evidence: {
    businessNos: string[]
    paymentDates: string[]
    taxableSupplies: number[]
    vatDebits: number[]
    approvalNos: []
  }
  candidate: ErpCandidatePreview
  derived: { exemptResidual: number | null }
  blockers: string[]
  warnings: string[]
}

export type ErpLedgerPreview = {
  sheetName: string
  headerRow: number
  columnsMapped: number
  rowsParsed: number
  summary: {
    voucherCount: number
    expenseRowCount: number
    vatRowCount: number
    payableRowCount: number
    otherRowCount: number
  }
  rows: ErpLedgerRow[]
  vouchers: ErpVoucherGroup[]
  issues: ErpLedgerIssue[]
}

export class ErpLedgerError extends Error {
  code: string
  details?: unknown
  constructor(code: string, message: string, details?: unknown) {
    super(message)
    this.name = 'ErpLedgerError'
    this.code = code
    this.details = details
  }
}

const normalizedLabels = new Map(
  ERP_LEDGER_COLUMNS.map((column) => [column.label.normalize('NFKC').replace(/\s+/g, ''), column.key] as const),
)
const allFields = ERP_LEDGER_COLUMNS.map((column) => column.key)

function normalizeHeader(value: string): string {
  return value.normalize('NFKC').replace(/^\uFEFF/, '').replace(/\s+/g, '')
}

function locateHeader(sheets: XlsxSheet[], requestedSheet?: string): { sheet: XlsxSheet; headerIndex: number; columns: Map<ErpLedgerField, number> } {
  const candidates = requestedSheet ? sheets.filter((sheet) => sheet.name === requestedSheet) : sheets.filter((sheet) => !sheet.hidden)
  if (requestedSheet && candidates.length === 0) {
    throw new ErpLedgerError('LEDGER_SHEET_NOT_FOUND', `요청한 시트를 찾을 수 없습니다: ${requestedSheet}`)
  }
  let best: { sheet: XlsxSheet; headerIndex: number; columns: Map<ErpLedgerField, number> } | null = null
  for (const sheet of candidates) {
    for (let rowIndex = 0; rowIndex < Math.min(sheet.rows.length, 50); rowIndex += 1) {
      const columns = new Map<ErpLedgerField, number>()
      const row = sheet.rows[rowIndex] ?? []
      for (let cellIndex = 0; cellIndex < row.length; cellIndex += 1) {
        const key = normalizedLabels.get(normalizeHeader(xlsxCellText(row[cellIndex])))
        if (key && !columns.has(key)) columns.set(key, cellIndex)
      }
      if (!best || columns.size > best.columns.size) best = { sheet, headerIndex: rowIndex, columns }
      if (columns.size === ERP_LEDGER_COLUMNS.length) return { sheet, headerIndex: rowIndex, columns }
    }
  }
  if (!best || best.columns.size < 20) {
    throw new ErpLedgerError('LEDGER_HEADER_NOT_FOUND', 'ERP 전표 47열 헤더를 찾지 못했습니다. 첫 50행의 열 이름을 확인해 주세요.')
  }
  const missing = allFields.filter((field) => !best!.columns.has(field))
  throw new ErpLedgerError('LEDGER_HEADER_INCOMPLETE', 'ERP 전표 헤더에 필요한 열이 일부 없습니다.', { sheetName: best.sheet.name, headerRow: best.headerIndex + 1, missing, mapped: best.columns.size })
}

function parseDateCell(cell: XlsxCell | undefined, field: ErpLedgerField, sourceRow: number, issues: ErpLedgerIssue[]): string | null {
  if (!cell || cell.value === null) return null
  const value = cell.value
  if (cell.type === 'date' && typeof value === 'string') return normalizeDateText(value, field, sourceRow, issues)
  if (cell.type === 'number' && typeof value === 'number') {
    if (!Number.isFinite(value) || value < 1 || value > 2_958_465) {
      issues.push({ code: 'INVALID_DATE', severity: 'error', sourceRow, field, message: `${field} 날짜 일련번호가 허용 범위를 벗어났습니다.` })
      return null
    }
    return excelSerialToIso(Math.trunc(value)).slice(0, 10)
  }
  if (cell.type === 'boolean') {
    issues.push({ code: 'INVALID_DATE', severity: 'error', sourceRow, field, message: `${field} 값을 날짜로 해석할 수 없습니다.` })
    return null
  }
  return normalizeDateText(String(value), field, sourceRow, issues)
}

function normalizeDateText(input: string, field: ErpLedgerField, sourceRow: number, issues: ErpLedgerIssue[]): string | null {
  const value = input.trim()
  if (!value) return null
  if (/^\d{5}(?:\.\d+)?$/.test(value)) {
    const serial = Number(value)
    if (serial >= 1 && serial <= 2_958_465) return excelSerialToIso(Math.trunc(serial)).slice(0, 10)
  }
  let year = 0
  let month = 0
  let day = 0
  let match = value.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:[T\s].*)?$/)
  if (!match) match = value.match(/^(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일(?:\s.*)?$/)
  if (match) {
    year = Number(match[1]); month = Number(match[2]); day = Number(match[3])
  } else if ((match = value.match(/^(\d{4})(\d{2})(\d{2})$/))) {
    year = Number(match[1]); month = Number(match[2]); day = Number(match[3])
  } else {
    issues.push({ code: 'INVALID_DATE', severity: 'error', sourceRow, field, message: `${field} 값을 날짜로 해석할 수 없습니다.` })
    return null
  }
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    issues.push({ code: 'INVALID_DATE', severity: 'error', sourceRow, field, message: `${field} 날짜가 실제 달력과 일치하지 않습니다.` })
    return null
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function parseAmount(cell: XlsxCell | undefined, field: ErpLedgerField, sourceRow: number, issues: ErpLedgerIssue[], optional = true): number | null {
  if (!cell || cell.value === null) return null
  if (cell.type === 'number' && typeof cell.value === 'number') {
    if (!Number.isSafeInteger(cell.value)) {
      issues.push({ code: 'INVALID_AMOUNT', severity: 'error', sourceRow, field, message: `${field} 금액이 원 단위 정수가 아닙니다.` })
      return null
    }
    return cell.value
  }
  if (cell.type !== 'string' || typeof cell.value !== 'string') {
    if (!optional) issues.push({ code: 'INVALID_AMOUNT', severity: 'error', sourceRow, field, message: `${field} 금액을 해석할 수 없습니다.` })
    return null
  }
  let text = cell.value.normalize('NFKC').trim()
  if (!text) return null
  let negative = false
  if (/^\(.*\)$/.test(text)) {
    negative = true
    text = text.slice(1, -1)
  }
  text = text.replace(/[₩원\s,]/g, '')
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(text)) {
    issues.push({ code: 'INVALID_AMOUNT', severity: 'error', sourceRow, field, message: `${field} 금액 형식을 해석할 수 없습니다.` })
    return null
  }
  const amount = Number(text)
  if (!Number.isFinite(amount) || !Number.isSafeInteger(amount)) {
    issues.push({ code: 'INVALID_AMOUNT', severity: 'error', sourceRow, field, message: `${field} 금액이 원 단위 안전한 정수가 아닙니다.` })
    return null
  }
  return negative ? -amount : amount
}

function textOf(cell: XlsxCell | undefined): string | null {
  const text = xlsxCellText(cell).trim()
  return text ? text : null
}

function classify(accountTitle: string | null, voucherNo: string | null, debit: number | null, credit: number | null): ErpLedgerRowKind {
  const compact = (accountTitle ?? '').replace(/\s+/g, '')
  if (compact.includes('부가세대급금')) return 'vat'
  if (compact.includes('미지급금')) return 'payable'
  if (voucherNo && !/^(?:합계|총계|소계)$/.test(voucherNo) && (compact || debit !== null || credit !== null)) return 'expense'
  return 'other'
}

function uniqueValues<T>(values: T[]): T[] {
  return [...new Set(values)]
}

function sumNullable(values: Array<number | null>, empty: number | null): number | null {
  if (values.length === 0) return empty
  let sum = 0
  for (const value of values) {
    if (value === null) return null
    sum += value
  }
  return Number.isSafeInteger(sum) ? sum : null
}

function previewVoucher(voucherNo: string, rows: ErpLedgerRow[], issues: ErpLedgerIssue[]): ErpVoucherGroup {
  const counts: Record<ErpLedgerRowKind, number> = { expense: 0, vat: 0, payable: 0, other: 0 }
  for (const row of rows) counts[row.kind] += 1
  const expenseRows = rows.filter((row) => row.kind === 'expense')
  const vatRows = rows.filter((row) => row.kind === 'vat')
  const payableRows = rows.filter((row) => row.kind === 'payable')

  const expenseDebit = sumNullable(expenseRows.map((row) => row.debit), 0)
  const vatDebit = sumNullable(vatRows.map((row) => row.debit), null)
  const total = expenseDebit !== null && vatDebit !== null ? expenseDebit + vatDebit : null
  const payableCredit = sumNullable(payableRows.map((row) => row.credit), null)
  const taxableSupplies = vatRows.map((row) => row.managementAmount2).filter((value): value is number => value !== null)
  const allVatRowsHaveTaxableSupply = vatRows.length > 0 && vatRows.every((row) => row.managementAmount2 !== null)
  const taxableSupply = allVatRowsHaveTaxableSupply ? sumNullable(vatRows.map((row) => row.managementAmount2), null) : null

  const businessValues = rows.map((row) => row.businessNoNormalized).filter((value): value is string => value !== null)
  const businessNos = uniqueValues(businessValues)
  const paymentDates = uniqueValues(vatRows.map((row) => row.paymentDate).filter((value): value is string => value !== null))
  const approvalNos: [] = []
  const blockers: string[] = []
  const warnings: string[] = []

  if (vatRows.length === 0) blockers.push('NO_VAT_ROW')
  if (expenseDebit === null) blockers.push('EXPENSE_AMOUNT_UNRESOLVED')
  if (vatDebit === null) blockers.push('VAT_AMOUNT_UNRESOLVED')
  if (taxableSupply === null) blockers.push('TAXABLE_SUPPLY_UNRESOLVED')
  if (businessNos.length === 0) blockers.push('BUSINESS_NO_MISSING')
  if (businessNos.length > 1) blockers.push('BUSINESS_NO_AMBIGUOUS')
  if (paymentDates.length === 0) blockers.push('PAYMENT_DATE_MISSING')
  if (paymentDates.length > 1) blockers.push('PAYMENT_DATE_AMBIGUOUS')
  blockers.push('APPROVAL_NO_NOT_MAPPED')
  if (vatRows.length > 1) warnings.push('MULTIPLE_VAT_ROWS_AGGREGATED')
  if (payableRows.length === 0) warnings.push('PAYABLE_SUMMARY_MISSING')
  if (rows.some((row) => row.kind === 'other')) warnings.push('OTHER_ROWS_EXCLUDED_FROM_TOTALS')
  if (vatRows.some((row) => row.credit !== null && row.credit !== 0)) warnings.push('VAT_ROW_HAS_CREDIT_AMOUNT')
  if (expenseRows.some((row) => row.credit !== null && row.credit !== 0)) warnings.push('EXPENSE_ROW_HAS_CREDIT_AMOUNT')
  if (issues.some((issue) => issue.sourceRow !== undefined && rows.some((row) => row.sourceRow === issue.sourceRow) && issue.severity === 'error')) {
    warnings.push('ROW_HAS_PARSE_ERROR')
  }
  if (taxableSupplies.length > 0 && taxableSupplies.some((value) => value < 0)) warnings.push('NEGATIVE_TAXABLE_SUPPLY')

  const onlyBusiness = businessNos.length === 1 ? businessNos[0] : null
  const originalBusinessNo = onlyBusiness ? rows.find((row) => row.businessNoNormalized === onlyBusiness)?.businessNo ?? null : null
  const paidOn = paymentDates.length === 1 ? paymentDates[0] : null
  const outstandingResidual = total !== null && taxableSupply !== null && vatDebit !== null
    ? total - taxableSupply - vatDebit
    : null
  if (outstandingResidual !== null && outstandingResidual < 0) warnings.push('TAX_SPLIT_EXCEEDS_TOTAL')
  const exemptResidual = outstandingResidual !== null && outstandingResidual >= 0 ? outstandingResidual : null

  return {
    voucherNo,
    matchable: blockers.length === 0,
    rowCount: rows.length,
    sourceRows: rows.map((row) => row.sourceRow),
    rowCounts: counts,
    totals: { expenseDebit, vatDebit, totalFromExpenseAndVat: total, payableCredit },
    evidence: {
      businessNos,
      paymentDates,
      taxableSupplies,
      vatDebits: vatRows.map((row) => row.debit).filter((value): value is number => value !== null),
      approvalNos,
    },
    candidate: {
      voucherId: voucherNo,
      businessNo: originalBusinessNo,
      businessNoNormalized: onlyBusiness,
      paidOn,
      approvalNo: null,
      total,
      taxableSupply,
      exempt: null,
      vat: vatDebit,
    },
    derived: { exemptResidual },
    blockers,
    warnings,
  }
}

export function parseErpLedger(workbook: XlsxWorkbook, options: { sheetName?: string } = {}): ErpLedgerPreview {
  const { sheet, headerIndex, columns } = locateHeader(workbook.sheets, options.sheetName)
  const rows: ErpLedgerRow[] = []
  const issues: ErpLedgerIssue[] = []
  const read = (row: XlsxCell[], field: ErpLedgerField): XlsxCell | undefined => row[columns.get(field)!]

  for (let rowIndex = headerIndex + 1; rowIndex < sheet.rows.length; rowIndex += 1) {
    const row = sheet.rows[rowIndex] ?? []
    const sourceRow = rowIndex + 1
    const voucherNo = textOf(read(row, 'voucherNo'))
    const lineNo = textOf(read(row, 'lineNo'))
    const accountTitle = textOf(read(row, 'accountTitle'))
    const rawDebit = read(row, 'debit')
    const rawCredit = read(row, 'credit')
    const allBlank = ERP_LEDGER_COLUMNS.every((column) => !textOf(row[columns.get(column.key)!]))
    if (allBlank) continue

    const accountingDate = parseDateCell(read(row, 'accountingDate'), 'accountingDate', sourceRow, issues)
    const paymentDate = parseDateCell(read(row, 'paymentDate'), 'paymentDate', sourceRow, issues)
    const debit = parseAmount(rawDebit, 'debit', sourceRow, issues)
    const credit = parseAmount(rawCredit, 'credit', sourceRow, issues)
    const managementItem2 = textOf(read(row, 'managementItem2'))
    const amountLooksPresent = managementItem2 !== null && /^[\s\d,₩원.()+-]+$/.test(managementItem2)
    const managementAmount2 = amountLooksPresent ? parseAmount(read(row, 'managementItem2'), 'managementItem2', sourceRow, issues) : null
    const businessNo = textOf(read(row, 'businessNo'))
    let businessNoNormalized: string | null = null
    if (businessNo) {
      businessNoNormalized = normalizeBusinessNo(businessNo)
      if (!/^\d{10}$/.test(businessNoNormalized)) {
        issues.push({ code: 'INVALID_BUSINESS_NO', severity: 'warning', sourceRow, field: 'businessNo', message: '거래처사업자번호가 숫자 10자리로 정규화되지 않습니다.' })
        businessNoNormalized = null
      }
    }
    const validVoucherNo = voucherNo && !/^(?:합계|총계|소계)$/.test(voucherNo) ? voucherNo : null
    if (!validVoucherNo) {
      issues.push({ code: 'ROW_WITHOUT_VOUCHER', severity: 'warning', sourceRow, field: 'voucherNo', message: '전표번호가 없어 개별 전표 묶음에서 제외했습니다.' })
    }
    const kind = classify(accountTitle, validVoucherNo, debit, credit)
    if (kind === 'vat' && managementItem2 !== null && managementAmount2 === null) {
      issues.push({ code: 'TAXABLE_SUPPLY_UNRESOLVED', severity: 'error', sourceRow, field: 'managementItem2', message: '부가세대급금 행의 관리항목값2를 과세 공급가액으로 해석하지 못했습니다.' })
    }
    rows.push({
      sourceRow,
      kind,
      voucherNo: validVoucherNo,
      lineNo,
      accountingDate,
      accountCode: textOf(read(row, 'accountCode')),
      accountTitle,
      managementItem2,
      managementAmount2: kind === 'vat' ? managementAmount2 : null,
      debit,
      credit,
      description: textOf(read(row, 'description')),
      vendorName: textOf(read(row, 'vendorName')),
      businessNo,
      businessNoNormalized,
      paymentDate,
    })
  }

  const grouped = new Map<string, ErpLedgerRow[]>()
  for (const row of rows) {
    if (!row.voucherNo) continue
    const group = grouped.get(row.voucherNo)
    if (group) group.push(row)
    else grouped.set(row.voucherNo, [row])
  }
  const vouchers = [...grouped.entries()].map(([voucherNo, groupRows]) => previewVoucher(voucherNo, groupRows, issues))
  const count = (kind: ErpLedgerRowKind) => rows.filter((row) => row.kind === kind).length
  return {
    sheetName: sheet.name,
    headerRow: headerIndex + 1,
    columnsMapped: columns.size,
    rowsParsed: rows.length,
    summary: {
      voucherCount: vouchers.length,
      expenseRowCount: count('expense'),
      vatRowCount: count('vat'),
      payableRowCount: count('payable'),
      otherRowCount: count('other'),
    },
    rows,
    vouchers,
    issues,
  }
}
