import test from 'node:test'
import assert from 'node:assert/strict'
import { ERP_LEDGER_COLUMNS, ErpLedgerError, parseErpLedger, type ErpLedgerField } from '../src/erp-ledger.ts'
import { buildXlsx, type CellValue } from '../src/xlsx.ts'
import { excelSerialToIso, readXlsx } from '../src/xlsx-reader.ts'

const header: CellValue[] = ERP_LEDGER_COLUMNS.map((column) => column.label)

function sourceRow(values: Partial<Record<ErpLedgerField, CellValue>>): CellValue[] {
  return ERP_LEDGER_COLUMNS.map((column) => values[column.key] ?? null)
}

function workbookFromRows(rows: CellValue[][], name = '전표') {
  return readXlsx(buildXlsx([{ name, rows: [['합성 ERP 전표'], [], header, ...rows] }]))
}

const serial20261219 = Math.floor((Date.UTC(2026, 11, 19) - Date.UTC(1899, 11, 30)) / 86_400_000)

test('47열 합성 전표를 묶어 정상·불일치 후보의 금액과 원본 근거를 계산한다', () => {
  const workbook = workbookFromRows([
    sourceRow({ lineNo: 1, accountingDate: '2026-12-19', voucherNo: 'ERP-0001', accountTitle: '복리후생비', managementItem2: 'SYN-EXP-01-01', debit: 15000, description: '합성 소모품', vendorName: '합성 가맹점 A', businessNo: '000-00-00000' }),
    sourceRow({ lineNo: 2, accountingDate: '2026-12-19', voucherNo: 'ERP-0001', accountTitle: '부가세대급금', managementItem2: '10,000', debit: 1000, vendorName: '합성 가맹점 A', businessNo: '000-00-00000', paymentDate: serial20261219 }),
    sourceRow({ lineNo: 3, accountingDate: '2026-12-19', voucherNo: 'ERP-0001', accountTitle: '미지급금원화-법인카드', credit: 16000, vendorName: '합성 가맹점 A' }),
    sourceRow({ lineNo: 1, accountingDate: '2026-12-19', voucherNo: 'ERP-0002', accountTitle: '복리후생비', managementItem2: 'SYN-EXP-01-02', debit: 14500, vendorName: '합성 가맹점 B', businessNo: '123-45-67890' }),
    sourceRow({ lineNo: 2, accountingDate: '2026-12-19', voucherNo: 'ERP-0002', accountTitle: '부가세대급금', managementItem2: '15,000', debit: 1500, vendorName: '합성 가맹점 B', businessNo: '123-45-67890', paymentDate: '2026/12/19' }),
    sourceRow({ lineNo: 3, accountingDate: '2026-12-19', voucherNo: 'ERP-0002', accountTitle: '미지급금원화-법인카드', credit: 16000 }),
  ])
  const parsed = parseErpLedger(workbook)
  assert.equal(parsed.sheetName, '전표')
  assert.equal(parsed.headerRow, 3)
  assert.equal(parsed.columnsMapped, 47)
  assert.equal(parsed.rowsParsed, 6)
  assert.deepEqual(parsed.summary, { voucherCount: 2, expenseRowCount: 2, vatRowCount: 2, payableRowCount: 2, otherRowCount: 0 })
  assert.equal(parsed.issues.length, 0)
  assert.deepEqual(parsed.rows[0], {
    sourceRow: 4,
    kind: 'expense',
    voucherNo: 'ERP-0001',
    lineNo: '1',
    accountingDate: '2026-12-19',
    accountCode: null,
    accountTitle: '복리후생비',
    managementItem2: 'SYN-EXP-01-01',
    managementAmount2: null,
    debit: 15000,
    credit: null,
    description: '합성 소모품',
    vendorName: '합성 가맹점 A',
    businessNo: '000-00-00000',
    businessNoNormalized: '0000000000',
    paymentDate: null,
  })
  assert.equal(parsed.rows[1].paymentDate, '2026-12-19')
  assert.equal(parsed.rows[1].managementAmount2, 10000)

  const normal = parsed.vouchers[0]
  assert.equal(normal.voucherNo, 'ERP-0001')
  assert.equal(normal.matchable, false)
  assert.deepEqual(normal.rowCounts, { expense: 1, vat: 1, payable: 1, other: 0 })
  assert.deepEqual(normal.totals, { expenseDebit: 15000, vatDebit: 1000, totalFromExpenseAndVat: 16000, payableCredit: 16000 })
  assert.deepEqual(normal.evidence, { businessNos: ['0000000000'], paymentDates: ['2026-12-19'], taxableSupplies: [10000], vatDebits: [1000], approvalNos: [] })
  assert.deepEqual(normal.candidate, {
    voucherId: 'ERP-0001', businessNo: '000-00-00000', businessNoNormalized: '0000000000', paidOn: '2026-12-19', approvalNo: null,
    total: 16000, taxableSupply: 10000, exempt: null, vat: 1000,
  })
  assert.deepEqual(normal.derived, { exemptResidual: 5000 })
  assert.deepEqual(normal.blockers, ['APPROVAL_NO_NOT_MAPPED'])
  assert.deepEqual(normal.warnings, [])

  const mismatch = parsed.vouchers[1]
  assert.equal(mismatch.candidate.total, 16000)
  assert.equal(mismatch.candidate.taxableSupply, 15000)
  assert.equal(mismatch.candidate.vat, 1500)
  assert.deepEqual(mismatch.derived, { exemptResidual: null })
  assert.equal(mismatch.candidate.businessNoNormalized, '1234567890')
  assert.deepEqual(mismatch.blockers, ['APPROVAL_NO_NOT_MAPPED'])
  assert.ok(mismatch.warnings.includes('TAX_SPLIT_EXCEEDS_TOTAL'))
})

test('잘못된 금액·날짜·사업자번호와 과세 공급가액 미해석을 임의 보정하지 않고 막힘 사유로 남긴다', () => {
  const workbook = workbookFromRows([
    sourceRow({ voucherNo: 'ERP-BAD', lineNo: 1, accountTitle: '소모품비', managementItem2: '세목A', debit: '열두시', businessNo: '123' }),
    sourceRow({ voucherNo: 'ERP-BAD', lineNo: 2, accountTitle: '부가세대급금', managementItem2: '과세 아님', debit: 1000, paymentDate: '2026-02-30' }),
    sourceRow({ voucherNo: 'ERP-BAD', lineNo: 3, accountTitle: '미지급금', credit: 16000 }),
    sourceRow({ voucherNo: '합계', accountTitle: '합계', debit: 16000, credit: 16000 }),
  ])
  const parsed = parseErpLedger(workbook)
  const group = parsed.vouchers[0]
  assert.equal(parsed.summary.otherRowCount, 1)
  assert.equal(group.totals.expenseDebit, null)
  assert.equal(group.totals.vatDebit, 1000)
  assert.equal(group.totals.totalFromExpenseAndVat, null)
  assert.equal(group.candidate.taxableSupply, null)
  assert.equal(group.candidate.businessNo, null)
  assert.equal(group.candidate.paidOn, null)
  assert.equal(group.candidate.total, null)
  assert.equal(group.candidate.vat, 1000)
  assert.deepEqual(group.blockers, [
    'EXPENSE_AMOUNT_UNRESOLVED',
    'TAXABLE_SUPPLY_UNRESOLVED',
    'BUSINESS_NO_MISSING',
    'PAYMENT_DATE_MISSING',
    'APPROVAL_NO_NOT_MAPPED',
  ])
  assert.ok(group.warnings.includes('ROW_HAS_PARSE_ERROR'))
  const codes = parsed.issues.map((issue) => issue.code)
  assert.ok(codes.includes('INVALID_AMOUNT'))
  assert.ok(codes.includes('INVALID_DATE'))
  assert.ok(codes.includes('INVALID_BUSINESS_NO'))
  assert.ok(codes.includes('TAXABLE_SUPPLY_UNRESOLVED'))
  assert.ok(codes.includes('ROW_WITHOUT_VOUCHER'))
})

test('같은 전표의 여러 부가세 행은 합산하되 1대1 연결로 단정하지 않는다', () => {
  const workbook = workbookFromRows([
    sourceRow({ voucherNo: 'ERP-MULTI', lineNo: 1, accountTitle: '여비교통비', managementItem2: '세목B', debit: 10000, businessNo: '111-22-33333' }),
    sourceRow({ voucherNo: 'ERP-MULTI', lineNo: 2, accountTitle: '부가세대급금', managementItem2: '3,000', debit: 300, businessNo: '111-22-33333', paymentDate: '2026-12-19' }),
    sourceRow({ voucherNo: 'ERP-MULTI', lineNo: 3, accountTitle: '부가세대급금', managementItem2: 4000, debit: 400, businessNo: '111-22-33333', paymentDate: serial20261219 }),
    sourceRow({ voucherNo: 'ERP-MULTI', lineNo: 4, accountTitle: '미지급금원화-법인카드', credit: 10700 }),
  ])
  const group = parseErpLedger(workbook).vouchers[0]
  assert.equal(group.totals.expenseDebit, 10000)
  assert.equal(group.totals.vatDebit, 700)
  assert.equal(group.totals.totalFromExpenseAndVat, 10700)
  assert.equal(group.candidate.taxableSupply, 7000)
  assert.deepEqual(group.evidence.paymentDates, ['2026-12-19'])
  assert.ok(group.warnings.includes('MULTIPLE_VAT_ROWS_AGGREGATED'))
  assert.deepEqual(group.blockers, ['APPROVAL_NO_NOT_MAPPED'])
})

test('헤더 누락·시트 없음은 원인 코드와 부족한 열을 알려 준다', () => {
  const missingOne = header.filter((_, index) => index !== 46)
  const incomplete = readXlsx(buildXlsx([{ name: '전표', rows: [missingOne] }]))
  assert.throws(() => parseErpLedger(incomplete), (error: unknown) => error instanceof ErpLedgerError && error.code === 'LEDGER_HEADER_INCOMPLETE' && JSON.stringify(error.details).includes('electronicEvidence'))
  const noHeader = readXlsx(buildXlsx([{ name: '전표', rows: [['회계일', '전표번호']] }]))
  assert.throws(() => parseErpLedger(noHeader), (error: unknown) => error instanceof ErpLedgerError && error.code === 'LEDGER_HEADER_NOT_FOUND')
  assert.throws(() => parseErpLedger(incomplete, { sheetName: '없는시트' }), (error: unknown) => error instanceof ErpLedgerError && error.code === 'LEDGER_SHEET_NOT_FOUND')
})
