import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/app.ts'
import {
  MOBILE_COLUMN_MAPPING,
  MOBILE_EXPORT_MAPPING_VERSION,
  MOBILE_MAPPING_SUMMARY,
  MOBILE_TEMPLATE_HEADERS,
  mobileDraftRow,
  mobileDraftSheets,
} from '../src/mobile-export.ts'
import type { ReceiptRecord } from '../src/store.ts'

const EXPECTED_HEADERS = [
  '승인일', '휴일여부', '요일', '승인번호', '승인취소 여부', '국내외구분', '가맹점명', '가맹점 사업자번호', '가맹점종류',
  '승인금액', '부가세', '부가세환급대상여부', '부가세여부', '면세여부', '불공제여부', '합계금액', '공급가액',
  '비용계정', '비용구분', '관리항목1', '관리항목값1', '관리항목2', '관리항목값2', '카드사용자', '카드사용부서', '코스트센터',
]

function sampleReceipt(overrides: Partial<ReceiptRecord> = {}): ReceiptRecord {
  return {
    id: 'synthetic-id', employeeNo: '1001', employeeNormalized: '1001', employeeName: '합성직원 하나', department: '합성개발1팀',
    merchantName: '합성 가맹점 A', businessNo: '000-00-00000', businessNoNormalized: '0000000000', paidOn: '2026-12-19',
    approvalNo: '00001001', total: 16000, taxableSupply: 10000, exempt: 5000, vat: 1000, expenseAmount: 15000,
    purposeAccount: 'SYN-EXP-01', purposeSubAccount: 'SYN-EXP-01-01', projectId: 'SYN-PRJ-001', companions: [], totalCompanions: 0,
    image: null, createdAt: '2026-12-19T03:00:00.000Z', updatedAt: '2026-12-19T03:00:00.000Z', ...overrides,
  }
}

test('모바일 26열 초안은 A~Z 헤더를 정확히 유지하고 확정된 5개 열만 출력한다', () => {
  assert.deepEqual([...MOBILE_TEMPLATE_HEADERS], EXPECTED_HEADERS)
  assert.deepEqual(MOBILE_COLUMN_MAPPING.map((column) => column.letter), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''))
  assert.deepEqual(MOBILE_MAPPING_SUMMARY, { version: MOBILE_EXPORT_MAPPING_VERSION, totalColumns: 26, confirmedColumns: 5, pendingColumns: 21 })
  assert.deepEqual(MOBILE_COLUMN_MAPPING.filter((column) => column.status === 'confirmed').map((column) => `${column.letter}:${column.header}`), [
    'A:승인일', 'D:승인번호', 'G:가맹점명', 'H:가맹점 사업자번호', 'K:부가세',
  ])

  const normal = mobileDraftRow(sampleReceipt())
  assert.equal(normal.length, 26)
  assert.equal(normal[0], '2026-12-19')
  assert.equal(normal[3], '00001001')
  assert.equal(normal[6], '합성 가맹점 A')
  assert.equal(normal[7], '000-00-00000')
  assert.equal(normal[10], 1000)
  for (const index of [1, 2, 4, 5, 8, 9, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25]) assert.equal(normal[index], null)

  const zeroAndMissing = mobileDraftRow(sampleReceipt({ approvalNo: null, vat: 0 }))
  assert.equal(zeroAndMissing[3], null)
  assert.equal(zeroAndMissing[10], 0)

  const sheets = mobileDraftSheets([sampleReceipt()])
  assert.deepEqual(sheets.map((sheet) => sheet.name), ['모바일입력_초안', '매핑상태'])
  assert.equal(sheets[1].rows.length, 27)
  assert.equal(sheets[1].rows.filter((row) => row[2] === '확정').length, 5)
  assert.equal(sheets[1].rows.filter((row) => row[2] === '대기').length, 21)
  assert.ok(sheets[1].rows.some((row) => row[0] === 'P' && String(row[5]).includes('기준서 3절')))
  assert.ok(sheets[1].rows.some((row) => row[0] === 'Q' && String(row[5]).includes('비용처리 금액')))
})

test('모바일 26열 초안 다운로드는 같은 월·필터의 값을 재열어 확인할 수 있고 미확정 열을 빈칸으로 둔다', async (t) => {
  const python = join(homedir(), '.cache', 'codex-runtimes', 'codex-primary-runtime', 'dependencies', 'python', 'python.exe')
  const dataDir = mkdtempSync(join(tmpdir(), 'khuddak-mobile-export-'))
  const app = createApp({ dataDir })
  const port = await app.listen(0)
  t.after(async () => { await app.close(); rmSync(dataDir, { recursive: true, force: true }) })
  const base = `http://127.0.0.1:${port}`

  const baseReceipt = {
    employeeNo: '1001', businessNo: '000-00-00000', paidOn: '2026-12-19', total: 16000, taxableSupply: 10000, exempt: 5000,
    purposeAccount: 'SYN-EXP-01', purposeSubAccount: 'SYN-EXP-01-01', projectId: 'SYN-PRJ-001',
  }
  const first = await fetch(`${base}/api/receipts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...baseReceipt, merchantName: '합성 가맹점 A', approvalNo: '00001001', vat: 1000 }) })
  const second = await fetch(`${base}/api/receipts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...baseReceipt, merchantName: '합성 가맹점 B', approvalNo: '00001007', vat: 1500 }) })
  assert.equal(first.status, 201)
  assert.equal(second.status, 201)

  const response = await fetch(`${base}/api/exports/receipts-mobile-draft.xlsx?month=2026-12&department=${encodeURIComponent('합성개발1팀')}`)
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type') ?? '', /spreadsheetml\.sheet/)
  assert.match(response.headers.get('content-disposition') ?? '', /receipts-mobile-draft-2026-12\.xlsx/)
  assert.equal(response.headers.get('x-mobile-mapping-version'), MOBILE_EXPORT_MAPPING_VERSION)
  assert.equal(response.headers.get('x-mobile-mapped-columns'), '5/26')
  assert.equal(response.headers.get('x-mobile-pending-columns'), '21/26')
  const bytes = Buffer.from(await response.arrayBuffer())
  assert.equal(bytes.subarray(0, 2).toString('ascii'), 'PK')

  const emptyMonth = await fetch(`${base}/api/exports/receipts-mobile-draft.xlsx?month=2027-01`)
  assert.equal(emptyMonth.status, 200)
  const invalidMonth = await fetch(`${base}/api/exports/receipts-mobile-draft.xlsx?month=2026-13`)
  assert.equal(invalidMonth.status, 422)
  assert.equal((await invalidMonth.json() as any).error.code, 'INVALID_MONTH')

  if (!existsSync(python)) {
    t.skip('bundled Python/openpyxl runtime is unavailable')
    return
  }
  const output = join(dataDir, 'mobile-draft-export.xlsx')
  writeFileSync(output, bytes)
  const script = [
    'import json, sys, openpyxl',
    'wb=openpyxl.load_workbook(sys.argv[1], data_only=True)',
    'main=list(wb["모바일입력_초안"].iter_rows(values_only=True))',
    'mapping=list(wb["매핑상태"].iter_rows(values_only=True))',
    'print(json.dumps({"sheets":wb.sheetnames,"main":main,"mapping":mapping},ensure_ascii=False))',
  ].join('\n')
  const inspected = JSON.parse(execFileSync(python, ['-c', script, output], { encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } }))
  assert.deepEqual(inspected.sheets, ['모바일입력_초안', '매핑상태'])
  assert.deepEqual(inspected.main[0], EXPECTED_HEADERS)
  assert.equal(inspected.main.length, 3)
  const rows = inspected.main.slice(1)
  for (const row of rows) assert.equal(row.length, 26)
  const byApproval = new Map(rows.map((row: any[]) => [row[3], row]))
  const normal = byApproval.get('00001001') as any[]
  const mismatch = byApproval.get('00001007') as any[]
  assert.ok(normal && mismatch)
  assert.equal(normal[0], '2026-12-19')
  assert.equal(normal[6], '합성 가맹점 A')
  assert.equal(normal[7], '000-00-00000')
  assert.equal(normal[10], 1000)
  assert.equal(mismatch[6], '합성 가맹점 B')
  assert.equal(mismatch[10], 1500)
  for (const row of [normal, mismatch]) {
    for (const index of [1, 2, 4, 5, 8, 9, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25]) assert.equal(row[index], null)
  }
  assert.deepEqual(inspected.mapping[0], ['열', '헤더', '상태', '현재 출력', '검토 후보', '결정 필요 사항'])
  assert.equal(inspected.mapping.filter((row: any[]) => row[2] === '확정').length, 5)
  assert.equal(inspected.mapping.filter((row: any[]) => row[2] === '대기').length, 21)
})
