import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/app.ts'
import { ERP_LEDGER_COLUMNS, type ErpLedgerField } from '../src/erp-ledger.ts'
import { buildXlsx, type CellValue } from '../src/xlsx.ts'

const header: CellValue[] = ERP_LEDGER_COLUMNS.map((column) => column.label)
function row(values: Partial<Record<ErpLedgerField, CellValue>>): CellValue[] {
  return ERP_LEDGER_COLUMNS.map((column) => values[column.key] ?? null)
}
function fixture(): Buffer {
  return buildXlsx([{ name: '전표', rows: [
    ['합성 ERP 전표'], [], header,
    row({ voucherNo: 'ERP-API-1', lineNo: 1, accountTitle: '복리후생비', managementItem2: 'SYN-EXP-01-01', debit: 15000, businessNo: '000-00-00000' }),
    row({ voucherNo: 'ERP-API-1', lineNo: 2, accountTitle: '부가세대급금', managementItem2: '10,000', debit: 1000, businessNo: '000-00-00000', paymentDate: '2026-12-19' }),
    row({ voucherNo: 'ERP-API-1', lineNo: 3, accountTitle: '미지급금원화-법인카드', credit: 16000 }),
  ] }])
}

test('ERP XLSX 미리보기 API는 파일을 저장하지 않고 합성 원장의 묶음·근거·막힘 사유를 반환한다', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'khuddak-erp-preview-'))
  const app = createApp({ dataDir })
  const port = await app.listen(0)
  t.after(async () => { await app.close(); rmSync(dataDir, { recursive: true, force: true }) })
  const base = `http://127.0.0.1:${port}`
  const bytes = fixture()
  const multipart = new FormData()
  multipart.append('file', new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), '합성전표.xlsx')
  const response = await fetch(`${base}/api/erp/xlsx/preview`, { method: 'POST', body: multipart })
  assert.equal(response.status, 200)
  const body = await response.json() as any
  assert.equal(body.persisted, false)
  assert.equal(body.fileName, '합성전표.xlsx')
  assert.equal(body.size, bytes.length)
  assert.deepEqual(body.workbook.sheets, [{ name: '전표', hidden: false }])
  assert.equal(body.ledger.headerRow, 3)
  assert.equal(body.ledger.columnsMapped, 47)
  assert.equal(body.ledger.summary.voucherCount, 1)
  assert.deepEqual(body.ledger.vouchers[0].totals, { expenseDebit: 15000, vatDebit: 1000, totalFromExpenseAndVat: 16000, payableCredit: 16000 })
  assert.equal(body.ledger.vouchers[0].candidate.total, 16000)
  assert.equal(body.ledger.vouchers[0].candidate.taxableSupply, 10000)
  assert.equal(body.ledger.vouchers[0].candidate.exempt, null)
  assert.equal(body.ledger.vouchers[0].candidate.approvalNo, null)
  assert.deepEqual(body.ledger.vouchers[0].blockers, ['APPROVAL_NO_NOT_MAPPED'])

  const raw = await fetch(`${base}/api/erp/xlsx/preview`, { method: 'POST', headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }, body: bytes })
  assert.equal(raw.status, 200)
  assert.equal((await raw.json() as any).ledger.rowsParsed, 3)

  const receipts = await fetch(`${base}/api/receipts`)
  assert.equal((await receipts.json() as any).count, 0)
  const candidates = await fetch(`${base}/api/erp/candidates?businessNo=000-00-00000&paidOn=2026-12-19&approvalNo=x`)
  assert.equal((await candidates.json() as any).count, 0)
})

test('ERP XLSX 미리보기 API는 잘못된 형식·파일 누락·없는 시트를 4xx로 구분한다', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'khuddak-erp-errors-'))
  const app = createApp({ dataDir })
  const port = await app.listen(0)
  t.after(async () => { await app.close(); rmSync(dataDir, { recursive: true, force: true }) })
  const base = `http://127.0.0.1:${port}`
  const bad = await fetch(`${base}/api/erp/xlsx/preview`, { method: 'POST', headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }, body: 'not xlsx' })
  assert.equal(bad.status, 422)
  assert.equal((await bad.json() as any).error.code, 'INVALID_XLSX')

  const missing = new FormData()
  missing.append('note', '파일 없음')
  const missingResponse = await fetch(`${base}/api/erp/xlsx/preview`, { method: 'POST', body: missing })
  assert.equal(missingResponse.status, 400)
  assert.equal((await missingResponse.json() as any).error.code, 'MISSING_XLSX_FILE')

  const wrongSheet = new FormData()
  wrongSheet.append('file', new Blob([fixture()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), '합성전표.xlsx')
  const noSheet = await fetch(`${base}/api/erp/xlsx/preview?sheet=없는시트`, { method: 'POST', body: wrongSheet })
  assert.equal(noSheet.status, 404)
  assert.equal((await noSheet.json() as any).error.code, 'LEDGER_SHEET_NOT_FOUND')

  const unsupported = await fetch(`${base}/api/erp/xlsx/preview`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'x' })
  assert.equal(unsupported.status, 415)
  assert.equal((await unsupported.json() as any).error.code, 'UNSUPPORTED_CONTENT_TYPE')
})
