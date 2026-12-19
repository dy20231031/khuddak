import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/app.ts'
import { createSyntheticLookup, type LookupCatalog } from '../src/lookup.ts'
import {
  MOBILE_COLUMN_MAPPING,
  MOBILE_DETAIL_HEADERS,
  MOBILE_EXPORT_MAPPING_VERSION,
  MOBILE_MANAGEMENT_ITEM_LABELS,
  MOBILE_MAPPING_SUMMARY,
  MOBILE_TEMPLATE_HEADERS,
  mobileDetailRow,
  mobileDraftRow,
  mobileDraftSheets,
  resolveAccountNames,
  weekdayLabel,
} from '../src/mobile-export.ts'
import { buildXlsx } from '../src/xlsx.ts'
import { readXlsx } from '../src/xlsx-reader.ts'
import type { ReceiptRecord } from '../src/store.ts'

const EXPECTED_HEADERS = [
  '승인일', '휴일여부', '요일', '승인번호', '승인취소 여부', '국내외구분', '가맹점명', '가맹점 사업자번호', '가맹점종류',
  '승인금액', '부가세', '부가세환급대상여부', '부가세여부', '면세여부', '불공제여부', '합계금액', '공급가액',
  '비용계정', '비용구분', '관리항목1', '관리항목값1', '관리항목2', '관리항목값2', '카드사용자', '카드사용부서', '코스트센터',
]
const PENDING_INDEXES = [1, 4, 5, 8, 11, 12, 13, 14, 18, 25]

const lookup = createSyntheticLookup()

function sampleReceipt(overrides: Partial<ReceiptRecord> = {}): ReceiptRecord {
  return {
    id: 'synthetic-id', employeeNo: '1001', employeeNormalized: '1001', employeeName: '합성직원 하나', department: '합성개발1팀',
    merchantName: '합성 가맹점 A', businessNo: '000-00-00000', businessNoNormalized: '0000000000', paidOn: '2026-12-19',
    approvalNo: '00001001', total: 16000, taxableSupply: 10000, exempt: 5000, vat: 1000, expenseAmount: 15000,
    purposeAccount: 'SYN-EXP-01', purposeSubAccount: 'SYN-EXP-01-01', projectId: 'SYN-PRJ-001', companions: [], totalCompanions: 0,
    image: null, createdAt: '2026-12-19T03:00:00.000Z', updatedAt: '2026-12-19T03:00:00.000Z', ...overrides,
  }
}

test('월말 26열 매핑 v3는 확정 16개 열만 채우고 R·W에는 계정 명칭, S는 빈칸으로 둔다', () => {
  assert.deepEqual([...MOBILE_TEMPLATE_HEADERS], EXPECTED_HEADERS)
  assert.deepEqual(MOBILE_COLUMN_MAPPING.map((column) => column.letter), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''))
  assert.deepEqual(MOBILE_MAPPING_SUMMARY, { version: MOBILE_EXPORT_MAPPING_VERSION, totalColumns: 26, confirmedColumns: 16, pendingColumns: 10 })
  assert.deepEqual(MOBILE_COLUMN_MAPPING.filter((column) => column.status === 'confirmed').map((column) => `${column.letter}:${column.header}`), [
    'A:승인일', 'C:요일', 'D:승인번호', 'G:가맹점명', 'H:가맹점 사업자번호', 'J:승인금액', 'K:부가세',
    'P:합계금액', 'Q:공급가액', 'R:비용계정', 'T:관리항목1', 'U:관리항목값1', 'V:관리항목2', 'W:관리항목값2',
    'X:카드사용자', 'Y:카드사용부서',
  ])
  assert.deepEqual(MOBILE_COLUMN_MAPPING.filter((column) => column.status === 'pending').map((column) => column.letter), ['B', 'E', 'F', 'I', 'L', 'M', 'N', 'O', 'S', 'Z'])
  const costType = MOBILE_COLUMN_MAPPING.find((column) => column.letter === 'S')!
  assert.equal(costType.status, 'pending')
  assert.match(costType.decision, /비용구분/)
  assert.match(costType.decision, /판관·제조/)

  const normal = mobileDraftRow(sampleReceipt(), lookup)
  assert.deepEqual(normal, [
    '2026-12-19', null, '토', '00001001', null, null, '합성 가맹점 A', '000-00-00000', null,
    16000, 1000, null, null, null, null, 16000, 10000,
    '합성 소모품비', null, '거래처', '합성 가맹점 A', '계정세목', '합성 사무용품', '합성직원 하나', '합성개발1팀', null,
  ])
  assert.equal(normal[9], 16000, 'J 승인금액은 총액')
  assert.equal(normal[15], 16000, 'P 합계금액은 총액')
  assert.equal(normal[10], 1000, 'K 는 부가세')
  assert.equal(normal[16], 10000, 'Q 는 과세 공급가액')
  assert.notEqual(normal[16], sampleReceipt().expenseAmount, 'Q 에 비용처리 금액 15,000원을 쓰지 않는다')
  assert.equal(normal[17], '합성 소모품비', 'R 은 코드 SYN-EXP-01 이 아니라 계정과목 명칭')
  assert.notEqual(normal[17], sampleReceipt().purposeAccount)
  assert.equal(normal[18], null, 'S 비용구분은 확인된 원천이 없어 빈칸')
  assert.equal(normal[19], MOBILE_MANAGEMENT_ITEM_LABELS.vendor)
  assert.equal(normal[21], MOBILE_MANAGEMENT_ITEM_LABELS.subAccount)
  assert.equal(normal[22], '합성 사무용품', 'W 는 코드 SYN-EXP-01-01 이 아니라 계정세목 명칭')
  assert.notEqual(normal[22], sampleReceipt().purposeSubAccount)
  for (const index of PENDING_INDEXES) assert.equal(normal[index], null)

  assert.equal(weekdayLabel('2026-12-19'), '토')
  assert.equal(weekdayLabel('2026-12-20'), '일')
  assert.equal(weekdayLabel('2026-12-21'), '월')
  assert.equal(weekdayLabel('2026-12-25'), '금')
  assert.equal(weekdayLabel('2026-02-30'), null)
  assert.equal(weekdayLabel('not-a-date'), null)
})

test('코드와 명칭이 다른 조회표의 명칭을 쓰고, 미확인 코드는 명칭을 비우며 코드는 상세에만 보존한다', () => {
  const renamed: LookupCatalog = {
    ...createSyntheticLookup(),
    listAccounts: () => [{
      account: 'SYN-EXP-01', name: '코드와 다른 합성 계정명',
      subAccounts: [{ subAccount: 'SYN-EXP-01-01', name: '코드와 다른 합성 세목명' }],
    }],
  }
  assert.deepEqual(resolveAccountNames(sampleReceipt(), renamed), { accountName: '코드와 다른 합성 계정명', subAccountName: '코드와 다른 합성 세목명' })
  const renamedRow = mobileDraftRow(sampleReceipt(), renamed)
  assert.equal(renamedRow[17], '코드와 다른 합성 계정명')
  assert.equal(renamedRow[18], null)
  assert.equal(renamedRow[22], '코드와 다른 합성 세목명')
  assert.ok(!renamedRow.includes('SYN-EXP-01'), '코드 SYN-EXP-01 은 26열 본문에 나오지 않는다')
  assert.ok(!renamedRow.includes('SYN-EXP-01-01'), '세목 코드 SYN-EXP-01-01 은 26열 본문에 나오지 않는다')

  const unknown = sampleReceipt({ purposeAccount: 'SYN-UNKNOWN', purposeSubAccount: 'SYN-UNKNOWN-01' })
  const unknownRow = mobileDraftRow(unknown, lookup)
  assert.deepEqual([unknownRow[17], unknownRow[18], unknownRow[22]], [null, null, null], '조회표에 없는 코드는 명칭을 추정하지 않고 빈칸')
  assert.equal(unknownRow[19], '거래처', '관리항목 이름 T 는 그대로 출력')
  assert.equal(unknownRow[21], '계정세목', '관리항목 이름 V 는 그대로 출력')
  const unknownDetail = mobileDetailRow(unknown)
  assert.deepEqual(unknownDetail.slice(-2), ['SYN-UNKNOWN', 'SYN-UNKNOWN-01'], '미확인 코드는 상세 시트에만 보존')
  assert.deepEqual(mobileDetailRow(sampleReceipt()).slice(-2), ['SYN-EXP-01', 'SYN-EXP-01-01'])

  const withoutLookup = mobileDraftRow(sampleReceipt())
  assert.deepEqual([withoutLookup[17], withoutLookup[18], withoutLookup[22]], [null, null, null], 'lookup 이 없으면 명칭을 지어내지 않는다')
})

test('실제 0원과 미인식 빈칸을 구분하고 상세 시트에 프로젝트·동반 인원·사번·비용처리 금액·코드를 둔다', () => {
  const zeroAndMissing = mobileDraftRow(sampleReceipt({
    approvalNo: null, total: 5000, taxableSupply: 0, exempt: 0, vat: 0, expenseAmount: 5000,
    purposeAccount: null, purposeSubAccount: null, projectId: null,
  }), lookup)
  assert.equal(zeroAndMissing[3], null, '미인식 승인번호는 빈칸')
  assert.equal(zeroAndMissing[10], 0, '실제 0원 부가세는 0')
  assert.equal(zeroAndMissing[16], 0, '실제 0원 과세 공급가액은 0')
  assert.deepEqual([zeroAndMissing[9], zeroAndMissing[15]], [5000, 5000])
  assert.deepEqual([zeroAndMissing[17], zeroAndMissing[18], zeroAndMissing[21], zeroAndMissing[22]], [null, null, null, null], '선택하지 않은 계정·세목은 명칭도 관리항목2도 빈칸')
  assert.equal(zeroAndMissing[19], '거래처')
  assert.equal(zeroAndMissing[20], '합성 가맹점 A', '가맹점 값은 그대로')

  const unrecognized = mobileDraftRow(sampleReceipt({ total: null, taxableSupply: null, exempt: null, vat: null, expenseAmount: null }), lookup)
  assert.deepEqual([unrecognized[9], unrecognized[10], unrecognized[15], unrecognized[16]], [null, null, null, null], '미인식 금액은 0으로 보정하지 않는다')
  assert.equal(unrecognized[0], '2026-12-19')
  assert.equal(unrecognized[3], '00001001')

  const detailed = sampleReceipt({
    companions: [
      { type: 'internal', employeeNo: 'A-2002', normalizedEmployeeNo: 'A2002', name: '합성직원 둘', department: '합성재무팀' },
      { type: 'external', name: '합성 외부인' },
    ],
    totalCompanions: 2,
  })
  assert.deepEqual(mobileDetailRow(detailed), [
    'synthetic-id', '2026-12-19', '00001001', '합성 가맹점 A', '1001', '합성직원 하나', '합성개발1팀', 'SYN-PRJ-001',
    2, 'A-2002 합성직원 둘', '합성 외부인', 16000, 1000, 10000, 5000, 15000, 'SYN-EXP-01', 'SYN-EXP-01-01',
  ])
  const plainDetail = mobileDetailRow(sampleReceipt())
  assert.deepEqual(plainDetail.slice(8, 11), [0, null, null], '동반 인원 0과 빈 목록을 구분한다')
  const unassigned = mobileDetailRow(sampleReceipt({ projectId: null, totalCompanions: 0 }))
  assert.equal(unassigned[7], null)

  const sheets = mobileDraftSheets([detailed], lookup)
  assert.deepEqual(sheets.map((sheet) => sheet.name), ['모바일입력_초안', '매핑상태', '상세'])
  assert.equal(sheets[1].rows.length, 27)
  assert.equal(sheets[1].rows.filter((row) => row[2] === '확정').length, 16)
  assert.equal(sheets[1].rows.filter((row) => row[2] === '대기').length, 10)
  assert.ok(sheets[1].rows.some((row) => row[0] === 'S' && row[2] === '대기' && String(row[5]).includes('판관·제조')))
  assert.ok(sheets[1].rows.some((row) => row[0] === 'M' && String(row[5]).includes('미확정 세무')))
  assert.ok(sheets[1].rows.some((row) => row[0] === 'N' && String(row[5]).includes('미확정 세무')))
  assert.ok(sheets[1].rows.some((row) => row[0] === 'Z' && String(row[5]).includes('코스트센터')))
  assert.ok(sheets[1].rows.some((row) => row[0] === 'Q' && String(row[5]).includes('비용처리 금액')))
  assert.ok(sheets[1].rows.some((row) => row[0] === 'R' && String(row[5]).includes('계정과목 명칭')))
  assert.ok(sheets[1].rows.some((row) => row[0] === 'W' && String(row[5]).includes('계정세목 명칭')))
  assert.deepEqual(sheets[2].rows[0], [...MOBILE_DETAIL_HEADERS])

  const parsed = readXlsx(buildXlsx(sheets))
  const mainRows = parsed.sheets.find((sheet) => sheet.name === '모바일입력_초안')!.rows
  assert.equal(mainRows[1][10].value, 1000)
  assert.equal(mainRows[1][16].value, 10000)
  assert.equal(mainRows[1][17].value, '합성 소모품비')
  assert.equal(mainRows[1][22].value, '합성 사무용품')
  const zeroRows = readXlsx(buildXlsx(mobileDraftSheets([sampleReceipt({ approvalNo: null, vat: 0, taxableSupply: 0 })], lookup)))
  const zeroRow = zeroRows.sheets.find((sheet) => sheet.name === '모바일입력_초안')!.rows[1]
  assert.equal(zeroRow[3].type, 'empty')
  assert.equal(zeroRow[10].value, 0)
  assert.equal(zeroRow[10].type, 'number')
  assert.equal(zeroRow[18].type, 'empty', 'S 비용구분은 빈칸')
})

test('월말 26열 다운로드는 기존 경로·필터·헤더를 유지하고 R·W 명칭과 상세 코드를 실제 XLSX에서 확인할 수 있다', async (t) => {
  const python = join(homedir(), '.cache', 'codex-runtimes', 'codex-primary-runtime', 'dependencies', 'python', 'python.exe')
  const dataDir = mkdtempSync(join(tmpdir(), 'khuddak-mobile-export-'))
  const app = createApp({ dataDir })
  const port = await app.listen(0)
  t.after(async () => { await app.close(); rmSync(dataDir, { recursive: true, force: true }) })
  const base = `http://127.0.0.1:${port}`

  async function register(payload: Record<string, unknown>) {
    const response = await fetch(`${base}/api/receipts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) })
    assert.equal(response.status, 201)
    return (await response.json() as { receipt: { id: string } }).receipt
  }

  const first = await register({
    employeeNo: '1001', merchantName: '합성 가맹점 A', businessNo: '000-00-00000', paidOn: '2026-12-19', approvalNo: '00001001',
    total: 16000, taxableSupply: 10000, exempt: 5000, vat: 1000, purposeAccount: 'SYN-EXP-01', purposeSubAccount: 'SYN-EXP-01-01',
    projectId: 'SYN-PRJ-001', companions: [{ type: 'internal', employeeNo: 'A-2002' }, { type: 'external', name: '합성 외부인' }],
  })
  const second = await register({
    employeeNo: 'A-2002', merchantName: '합성 가맹점 B', businessNo: '123-45-67890', paidOn: '2026-12-20', approvalNo: '00001007',
    total: 16000, taxableSupply: 15000, exempt: 0, vat: 1500, purposeAccount: 'SYN-EXP-02', purposeSubAccount: 'SYN-EXP-02-01',
    projectId: 'SYN-PRJ-002', companions: [],
  })
  const third = await register({
    employeeNo: '2003', merchantName: '합성 가맹점 C', businessNo: '111-22-33333', paidOn: '2026-12-21',
    total: 5000, taxableSupply: 5000, exempt: 0, vat: 0,
  })

  const response = await fetch(`${base}/api/exports/receipts-mobile-draft.xlsx?month=2026-12&department=${encodeURIComponent('합성개발1팀')}`)
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type') ?? '', /spreadsheetml\.sheet/)
  assert.match(response.headers.get('content-disposition') ?? '', /receipts-mobile-draft-2026-12\.xlsx/)
  assert.equal(response.headers.get('x-mobile-mapping-version'), MOBILE_EXPORT_MAPPING_VERSION)
  assert.equal(response.headers.get('x-mobile-mapped-columns'), '16/26')
  assert.equal(response.headers.get('x-mobile-pending-columns'), '10/26')
  const bytes = Buffer.from(await response.arrayBuffer())
  assert.equal(bytes.subarray(0, 2).toString('ascii'), 'PK')
  const filtered = readXlsx(bytes)
  assert.equal(filtered.sheets.find((sheet) => sheet.name === '모바일입력_초안')!.rows.length, 2, '부서 필터는 머리글 + 해당 부서 1건')
  assert.equal(filtered.sheets.find((sheet) => sheet.name === '상세')!.rows.length, 2)

  const all = await fetch(`${base}/api/exports/receipts-mobile-draft.xlsx?month=2026-12`)
  assert.equal(all.status, 200)
  const allBytes = Buffer.from(await all.arrayBuffer())
  const byEmployee = await fetch(`${base}/api/exports/receipts-mobile-draft.xlsx?month=2026-12&employeeNo=A-2002`)
  const byEmployeeXlsx = readXlsx(Buffer.from(await byEmployee.arrayBuffer()))
  assert.equal(byEmployeeXlsx.sheets.find((sheet) => sheet.name === '모바일입력_초안')!.rows.length, 2)

  const emptyMonth = await fetch(`${base}/api/exports/receipts-mobile-draft.xlsx?month=2027-01`)
  assert.equal(emptyMonth.status, 200)
  const emptyXlsx = readXlsx(Buffer.from(await emptyMonth.arrayBuffer()))
  assert.equal(emptyXlsx.sheets.find((sheet) => sheet.name === '모바일입력_초안')!.rows.length, 1)
  assert.equal(emptyXlsx.sheets.find((sheet) => sheet.name === '상세')!.rows.length, 1)
  assert.equal(emptyXlsx.sheets.find((sheet) => sheet.name === '매핑상태')!.rows.length, 27)
  const invalidMonth = await fetch(`${base}/api/exports/receipts-mobile-draft.xlsx?month=2026-13`)
  assert.equal(invalidMonth.status, 422)
  assert.equal((await invalidMonth.json() as any).error.code, 'INVALID_MONTH')

  const regular = await fetch(`${base}/api/exports/receipts.xlsx?month=2026-12`)
  assert.equal(regular.status, 200)
  assert.match(regular.headers.get('content-disposition') ?? '', /receipts-2026-12\.xlsx/)
  const regularXlsx = readXlsx(Buffer.from(await regular.arrayBuffer()))
  assert.deepEqual(regularXlsx.sheets.map((sheet) => sheet.name), ['요약', '영수증'])

  if (!existsSync(python)) {
    t.skip('bundled Python/openpyxl runtime is unavailable')
    return
  }
  const output = join(dataDir, 'mobile-export.xlsx')
  writeFileSync(output, allBytes)
  const script = [
    'import json, sys, openpyxl',
    'wb=openpyxl.load_workbook(sys.argv[1], data_only=True)',
    'def rows(name): return [list(row) for row in wb[name].iter_rows(values_only=True)]',
    'print(json.dumps({"sheets": wb.sheetnames, "main": rows("모바일입력_초안"), "status": rows("매핑상태"), "detail": rows("상세")}, ensure_ascii=False))',
  ].join('\n')
  const inspected = JSON.parse(execFileSync(python, ['-c', script, output], { encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } }))
  assert.deepEqual(inspected.sheets, ['모바일입력_초안', '매핑상태', '상세'])
  assert.deepEqual(inspected.main[0], EXPECTED_HEADERS)
  assert.equal(inspected.main.length, 4)
  for (const row of inspected.main) assert.equal(row.length, 26)
  const mainByMerchant = new Map<string, any[]>(inspected.main.slice(1).map((row: any[]) => [row[6], row]))
  assert.deepEqual(mainByMerchant.get('합성 가맹점 A'), [
    '2026-12-19', null, '토', '00001001', null, null, '합성 가맹점 A', '000-00-00000', null,
    16000, 1000, null, null, null, null, 16000, 10000,
    '합성 소모품비', null, '거래처', '합성 가맹점 A', '계정세목', '합성 사무용품', '합성직원 하나', '합성개발1팀', null,
  ])
  assert.deepEqual(mainByMerchant.get('합성 가맹점 B'), [
    '2026-12-20', null, '일', '00001007', null, null, '합성 가맹점 B', '123-45-67890', null,
    16000, 1500, null, null, null, null, 16000, 15000,
    '합성 업무추진비', null, '거래처', '합성 가맹점 B', '계정세목', '합성 회의 다과', '합성직원 둘', '합성재무팀', null,
  ])
  assert.deepEqual(mainByMerchant.get('합성 가맹점 C'), [
    '2026-12-21', null, '월', null, null, null, '합성 가맹점 C', '111-22-33333', null,
    5000, 0, null, null, null, null, 5000, 5000,
    null, null, '거래처', '합성 가맹점 C', null, null, '합성직원 셋', '합성재무팀', null,
  ], '미인식 승인번호는 빈칸, 실제 0원 부가세는 0, 미선택 계정·세목은 빈칸')

  assert.equal(inspected.detail.length, 4)
  assert.deepEqual(inspected.detail[0], [...MOBILE_DETAIL_HEADERS])
  for (const row of inspected.detail) assert.equal(row.length, 18)
  const detailByMerchant = new Map<string, any[]>(inspected.detail.slice(1).map((row: any[]) => [row[3], row]))
  assert.deepEqual(detailByMerchant.get('합성 가맹점 A'), [
    first.id, '2026-12-19', '00001001', '합성 가맹점 A', '1001', '합성직원 하나', '합성개발1팀', 'SYN-PRJ-001',
    2, 'A-2002 합성직원 둘', '합성 외부인', 16000, 1000, 10000, 5000, 15000, 'SYN-EXP-01', 'SYN-EXP-01-01',
  ])
  assert.deepEqual(detailByMerchant.get('합성 가맹점 B'), [
    second.id, '2026-12-20', '00001007', '합성 가맹점 B', 'A-2002', '합성직원 둘', '합성재무팀', 'SYN-PRJ-002',
    0, null, null, 16000, 1500, 15000, 0, 14500, 'SYN-EXP-02', 'SYN-EXP-02-01',
  ])
  assert.deepEqual(detailByMerchant.get('합성 가맹점 C'), [
    third.id, '2026-12-21', null, '합성 가맹점 C', '2003', '합성직원 셋', '합성재무팀', null,
    0, null, null, 5000, 0, 5000, 0, 5000, null, null,
  ])

  assert.equal(inspected.status.length, 27)
  assert.deepEqual(inspected.status[0], ['열', '헤더', '상태', '현재 출력', '검토 후보', '결정 필요 사항'])
  assert.equal(inspected.status.filter((row: any[]) => row[2] === '확정').length, 16)
  assert.equal(inspected.status.filter((row: any[]) => row[2] === '대기').length, 10)
  const costTypeRow = inspected.status.find((row: any[]) => row[0] === 'S') as any[]
  assert.deepEqual([costTypeRow[2], costTypeRow[3]], ['대기', '빈칸'])
  assert.match(String(costTypeRow[5]), /판관·제조/)
})
