import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { createService } from '../integration/app.ts'
import { readXlsx } from '../server/src/xlsx-reader.ts'

const PYTHON = join(
  homedir(),
  '.cache',
  'codex-runtimes',
  'codex-primary-runtime',
  'dependencies',
  'python',
  'python.exe',
)

// 서로 다른 1×1 합성 PNG. 이미지 파일명이나 바이트가 다른 사원의 행에 섞이는지 확인한다.
const PNG_A = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==',
  'base64',
)
const PNG_B = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP4DwABAQEAsTj2FAAAAABJRU5ErkJggg==',
  'base64',
)

const EMPLOYEES = {
  '1001': { name: '합성직원 하나', department: '합성개발1팀' },
  'A-2002': { name: '합성직원 둘', department: '합성재무팀' },
}
const ACCOUNT_NAMES = {
  'SYN-EXP-01': '합성 소모품비',
  'SYN-EXP-01-01': '합성 사무용품',
  'SYN-EXP-02': '합성 업무추진비',
  'SYN-EXP-02-01': '합성 회의 다과',
}

const REGULAR_SHEETS = ['요약', '영수증']
const MOBILE_SHEETS = ['모바일입력_초안', '매핑상태', '상세']
const SUMMARY_HEADER = [
  '구분', '건수', '사번', '사원명', '부서', '총액', '비용처리 금액', '총액 미인식 건수', '비용처리 미인식 건수',
]
const REGULAR_HEADER = [
  '영수증ID', '승인일', '가맹점명', '사업자번호', '승인번호', '총액', '과세 공급가액', '면세 금액', '부가세',
  '비용처리 금액', '사번', '사원명', '부서', '프로젝트ID', '동반인원', '계정과목', '세부계정', '이미지파일',
]
const MOBILE_HEADER = [
  '승인일', '휴일여부', '요일', '승인번호', '승인취소 여부', '국내외구분', '가맹점명', '가맹점 사업자번호', '가맹점종류',
  '승인금액', '부가세', '부가세환급대상여부', '부가세여부', '면세여부', '불공제여부', '합계금액', '공급가액',
  '비용계정', '비용구분', '관리항목1', '관리항목값1', '관리항목2', '관리항목값2', '카드사용자', '카드사용부서', '코스트센터',
]
const DETAIL_HEADER = [
  '영수증ID', '승인일', '승인번호', '가맹점명', '사번', '사원명', '부서', '프로젝트ID',
  '동반인원', '내부동반자', '외부동반자', '총액', '부가세', '과세 공급가액', '면세 금액',
  '비용처리 금액', '비용계정코드', '계정세목코드',
]
const MAPPING_HEADER = ['열', '헤더', '상태', '현재 출력', '검토 후보', '결정 필요 사항']
const WIDTHS = { 요약: 9, 영수증: 18, 모바일입력_초안: 26, 매핑상태: 6, 상세: 18 }

const json = (body, method = 'POST', headers = {}) => ({
  method,
  headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(body),
})
const decision = (action, version, reason) => json({
  action,
  version,
  ...(reason === undefined ? {} : { reason }),
})

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토']
function weekdayLabel(paidOn) {
  const [year, month, day] = paidOn.split('-').map(Number)
  return WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()]
}

function columnName(index) {
  let value = index + 1
  let result = ''
  while (value > 0) {
    const remainder = (value - 1) % 26
    result = String.fromCharCode(65 + remainder) + result
    value = Math.floor((value - 1) / 26)
  }
  return result
}

function decodeXml(value) {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (whole, entity) => {
    if (entity === 'amp') return '&'
    if (entity === 'lt') return '<'
    if (entity === 'gt') return '>'
    if (entity === 'quot') return '"'
    if (entity === 'apos') return "'"
    if (entity.startsWith('#x')) return String.fromCodePoint(Number.parseInt(entity.slice(2), 16))
    if (entity.startsWith('#')) return String.fromCodePoint(Number.parseInt(entity.slice(1), 10))
    return whole
  })
}

function rowsOf(workbook, name, width) {
  const sheet = workbook.sheets.find((candidate) => candidate.name === name)
  assert.ok(sheet, `XLSX에 시트가 있어야 합니다: ${name}`)
  return sheet.rows.map((row) => Array.from({ length: width }, (_, index) => row[index]?.value ?? null))
}

function plainRows(rows, width) {
  return rows.map((row) => Array.from({ length: width }, (_, index) => {
    const value = row[index]
    return value === undefined || value === '' ? null : value
  }))
}

function sheetSnapshot(workbook) {
  return {
    sheets: workbook.sheets.map((sheet) => sheet.name),
    rows: Object.fromEntries(workbook.sheets.map((sheet) => [
      sheet.name,
      rowsOf(workbook, sheet.name, WIDTHS[sheet.name]),
    ])),
  }
}

function sortedRows(rows) {
  return rows.map((row) => JSON.stringify(row)).sort().map((text) => JSON.parse(text))
}

function expenseAmountOf(input) {
  return input.total === null || input.total === undefined || input.vat === null || input.vat === undefined
    ? null
    : input.total - input.vat
}

function companionsText(input, type) {
  const list = (input.companions ?? []).filter((companion) => companion.type === type)
  if (list.length === 0) return null
  return list.map((companion) => (
    type === 'internal'
      ? `${companion.employeeNo} ${EMPLOYEES[companion.employeeNo].name}`.trim()
      : companion.name
  )).join('; ')
}

function regularRow(entry) {
  const input = entry.input
  const employee = EMPLOYEES[input.employeeNo]
  return [
    entry.id, input.paidOn, input.merchantName, input.businessNo, input.approvalNo ?? null,
    input.total ?? null, input.taxableSupply ?? null, input.exempt ?? null, input.vat ?? null,
    expenseAmountOf(input), input.employeeNo, employee.name, employee.department, input.projectId ?? null,
    (input.companions ?? []).length, input.purposeAccount ?? null, input.purposeSubAccount ?? null,
    entry.imageName ?? null,
  ]
}

function mobileMainRow(entry) {
  const input = entry.input
  const employee = EMPLOYEES[input.employeeNo]
  return [
    input.paidOn, null, weekdayLabel(input.paidOn), input.approvalNo ?? null, null, null,
    input.merchantName, input.businessNo, null, input.total ?? null, input.vat ?? null,
    null, null, null, null, input.total ?? null, input.taxableSupply ?? null,
    input.purposeAccount ? ACCOUNT_NAMES[input.purposeAccount] : null, null, '거래처', input.merchantName,
    input.purposeSubAccount ? '계정세목' : null,
    input.purposeSubAccount ? ACCOUNT_NAMES[input.purposeSubAccount] : null,
    employee.name, employee.department, null,
  ]
}

function mobileDetailRow(entry) {
  const input = entry.input
  const employee = EMPLOYEES[input.employeeNo]
  return [
    entry.id, input.paidOn, input.approvalNo ?? null, input.merchantName, input.employeeNo,
    employee.name, employee.department, input.projectId ?? null, (input.companions ?? []).length,
    companionsText(input, 'internal'), companionsText(input, 'external'),
    input.total ?? null, input.vat ?? null, input.taxableSupply ?? null, input.exempt ?? null,
    expenseAmountOf(input), input.purposeAccount ?? null, input.purposeSubAccount ?? null,
  ]
}

function aggregate(entries) {
  let totalAmount = 0
  let expenseAmount = 0
  let missingTotalCount = 0
  let missingExpenseCount = 0
  for (const entry of entries) {
    const input = entry.input
    if (input.total === null || input.total === undefined) missingTotalCount += 1
    else totalAmount += input.total
    const expense = expenseAmountOf(input)
    if (expense === null) missingExpenseCount += 1
    else expenseAmount += expense
  }
  return { count: entries.length, totalAmount, expenseAmount, missingTotalCount, missingExpenseCount }
}

function expectedSummaryRows(entries) {
  const byEmployee = new Map()
  const byDepartment = new Map()
  for (const entry of entries) {
    const input = entry.input
    if (!byEmployee.has(input.employeeNo)) byEmployee.set(input.employeeNo, [])
    byEmployee.get(input.employeeNo).push(entry)
    if (!byDepartment.has(EMPLOYEES[input.employeeNo].department)) byDepartment.set(EMPLOYEES[input.employeeNo].department, [])
    byDepartment.get(EMPLOYEES[input.employeeNo].department).push(entry)
  }
  const total = aggregate(entries)
  return {
    total: ['전체', total.count, null, null, null, total.totalAmount, total.expenseAmount, total.missingTotalCount, total.missingExpenseCount],
    individuals: [...byEmployee.entries()].map(([employeeNo, list]) => {
      const value = aggregate(list)
      const employee = EMPLOYEES[employeeNo]
      return [
        '개인', value.count, employeeNo, employee.name, employee.department, value.totalAmount,
        value.expenseAmount, value.missingTotalCount, value.missingExpenseCount,
      ]
    }),
    departments: [...byDepartment.entries()].map(([department, list]) => {
      const value = aggregate(list)
      return [
        '부서', value.count, null, null, department, value.totalAmount, value.expenseAmount,
        value.missingTotalCount, value.missingExpenseCount,
      ]
    }),
  }
}

function markersOf(entry, { identity = true } = {}) {
  const input = entry.input
  const markers = [
    entry.id, input.merchantName, input.businessNo, input.approvalNo, entry.imageName,
    input.projectId, input.purposeAccount, input.purposeSubAccount,
    ...(input.companions ?? []).map((companion) => (companion.type === 'external' ? companion.name : null)),
  ]
  if (identity) {
    const employee = EMPLOYEES[input.employeeNo]
    markers.push(input.employeeNo, employee.name, employee.department)
  }
  return [...new Set(markers.filter((value) => typeof value === 'string' && value.length > 0))]
}

function forbiddenBetween(hiddenEntries, visibleEntries) {
  const visibleOwners = new Set(visibleEntries.map((entry) => entry.input.employeeNo))
  return hiddenEntries.flatMap((entry) => markersOf(entry, {
    identity: !visibleOwners.has(entry.input.employeeNo),
  }))
}

function assertNoMarkers(workbook, forbidden, label) {
  const text = JSON.stringify(workbook.sheets)
  for (const marker of forbidden) {
    assert.ok(!text.includes(marker), `${label}: 내보내기에 표식이 새어 나왔습니다: ${marker}`)
  }
}

function assertWorkbook(regular, mobile, expected) {
  assert.deepEqual(regular.sheets.map((sheet) => sheet.name), REGULAR_SHEETS)
  assert.deepEqual(mobile.sheets.map((sheet) => sheet.name), MOBILE_SHEETS)
  assert.deepEqual(rowsOf(regular, '요약', 9)[0], SUMMARY_HEADER)
  assert.deepEqual(rowsOf(regular, '영수증', 18)[0], REGULAR_HEADER)
  assert.deepEqual(rowsOf(mobile, '모바일입력_초안', 26)[0], MOBILE_HEADER)
  assert.deepEqual(rowsOf(mobile, '상세', 18)[0], DETAIL_HEADER)
  assert.deepEqual(rowsOf(mobile, '매핑상태', 6)[0], MAPPING_HEADER)

  assert.deepEqual(
    sortedRows(rowsOf(regular, '영수증', 18).slice(1)),
    sortedRows(expected.map(regularRow)),
    '일반 내보내기 영수증 행이 기대한 사원의 전체 열과 일치해야 합니다',
  )
  assert.deepEqual(
    sortedRows(rowsOf(mobile, '모바일입력_초안', 26).slice(1)),
    sortedRows(expected.map(mobileMainRow)),
    '모바일 초안 26열 행이 기대한 사원의 전체 열과 일치해야 합니다',
  )
  assert.deepEqual(
    sortedRows(rowsOf(mobile, '상세', 18).slice(1)),
    sortedRows(expected.map(mobileDetailRow)),
    '모바일 상세 행이 기대한 사원의 전체 열과 일치해야 합니다',
  )

  const summary = rowsOf(regular, '요약', 9).slice(1)
  const expectedSummary = expectedSummaryRows(expected)
  assert.deepEqual(summary[0], expectedSummary.total, '요약 전체 행')
  const rest = summary.slice(1)
  const individuals = rest.filter((row) => row[0] === '개인')
  const departments = rest.filter((row) => row[0] === '부서')
  assert.equal(individuals.length + departments.length, rest.length, '요약에는 개인·부서 행만 있어야 합니다')
  assert.deepEqual(sortedRows(individuals), sortedRows(expectedSummary.individuals), '요약 개인 행')
  assert.deepEqual(sortedRows(departments), sortedRows(expectedSummary.departments), '요약 부서 행')

  const mapping = rowsOf(mobile, '매핑상태', 6)
  assert.equal(mapping.length, 27)
  assert.equal(mapping.filter((row) => row[2] === '확정').length, 16)
  assert.equal(mapping.filter((row) => row[2] === '대기').length, 10)
}

async function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'khuddak-export-privacy-'))
  const codes = {
    admin: randomUUID(),
    employees: { '1001': randomUUID(), 'A-2002': randomUUID() },
  }
  const service = createService({ dataDir, codes, env: { KHUDDAK_PROFILE: 'local' } })
  const base = 'http://127.0.0.1:' + await service.listen(0) + '/api'
  t.after(async () => {
    await service.close()
    rmSync(dataDir, { recursive: true, force: true })
  })
  const send = (path, init = {}) => fetch(base + path, {
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
    ...init,
  })
  async function login(employeeNo) {
    const identity = employeeNo
      ? { role: 'employee', employeeNo, code: codes.employees[employeeNo] }
      : { role: 'admin', code: codes.admin }
    const response = await send('/session', json(identity))
    assert.equal(response.status, 200)
    const cookie = response.headers.get('set-cookie')?.split(';')[0]
    assert.ok(cookie)
    return (path, init = {}) => send(path, {
      ...init,
      headers: { ...init.headers, cookie },
    })
  }
  return {
    dataDir,
    admin: await login(),
    clientA: await login('1001'),
    clientB: await login('A-2002'),
  }
}

async function registerJson(client, input) {
  const response = await client('/receipts', json(input))
  const body = await response.text()
  assert.equal(response.status, 201, `영수증 등록 실패: ${body}`)
  return JSON.parse(body).receipt
}

async function registerWithImage(client, input, bytes, imageName) {
  const form = new FormData()
  form.set('metadata', JSON.stringify(input))
  form.set('image', new Blob([bytes], { type: 'image/png' }), imageName)
  const response = await client('/receipts', {
    method: 'POST',
    headers: { 'Idempotency-Key': randomUUID() },
    body: form,
  })
  const body = await response.text()
  assert.equal(response.status, 201, `이미지 영수증 등록 실패: ${body}`)
  const receipt = JSON.parse(body).receipt
  assert.equal(receipt.image?.originalName, imageName)
  return receipt
}

async function verifyExports(client, query, expected, forbidden, extraForbidden = []) {
  const regularResponse = await client('/exports/receipts.xlsx' + query)
  assert.equal(regularResponse.status, 200)
  assert.match(regularResponse.headers.get('content-type') ?? '', /spreadsheetml\.sheet/i)
  const regularBytes = Buffer.from(await regularResponse.arrayBuffer())
  const regular = readXlsx(regularBytes)

  const mobileResponse = await client('/exports/receipts-mobile-draft.xlsx' + query)
  assert.equal(mobileResponse.status, 200)
  assert.match(mobileResponse.headers.get('content-type') ?? '', /spreadsheetml\.sheet/i)
  assert.equal(mobileResponse.headers.get('x-mobile-mapped-columns'), '16/26')
  assert.equal(mobileResponse.headers.get('x-mobile-pending-columns'), '10/26')
  const mobileBytes = Buffer.from(await mobileResponse.arrayBuffer())
  const mobile = readXlsx(mobileBytes)

  assertWorkbook(regular, mobile, expected)
  const allForbidden = [...forbidden, ...extraForbidden]
  assertNoMarkers(regular, allForbidden, `일반 ${query || '(전체)'}`)
  assertNoMarkers(mobile, allForbidden, `모바일 ${query || '(전체)'}`)
  return { regular, mobile, regularBytes, mobileBytes }
}

const OPENPYXL_VALUES_SCRIPT = [
  'import json, sys, openpyxl',
  'spec = json.load(open(sys.argv[1], encoding="utf-8"))',
  'out = {}',
  'for key, path in spec["files"].items():',
  '    wb = openpyxl.load_workbook(path, data_only=True)',
  '    out[key] = {"sheets": wb.sheetnames, "rows": {name: [list(row) for row in wb[name].iter_rows(values_only=True)] for name in wb.sheetnames}}',
  'print(json.dumps(out, ensure_ascii=False))',
].join('\n')

function runPython(script, args) {
  return execFileSync(PYTHON, ['-c', script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    maxBuffer: 32 * 1024 * 1024,
  })
}

function normalizeOpenpyxlOutput(inspected) {
  const normalized = {}
  for (const [key, value] of Object.entries(inspected)) {
    normalized[key] = {
      sheets: value.sheets,
      rows: Object.fromEntries(Object.entries(value.rows).map(([name, rows]) => [
        name,
        plainRows(rows, WIDTHS[name]),
      ])),
    }
  }
  return normalized
}

function readZipEntries(buffer) {
  let end = -1
  for (let offset = buffer.length - 22; offset >= Math.max(0, buffer.length - 65_557); offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      end = offset
      break
    }
  }
  assert.ok(end >= 0, 'XLSX ZIP 중앙 디렉터리를 찾아야 합니다')
  const count = buffer.readUInt16LE(end + 10)
  let offset = buffer.readUInt32LE(end + 16)
  const entries = new Map()
  for (let index = 0; index < count; index += 1) {
    assert.equal(buffer.readUInt32LE(offset), 0x02014b50)
    const method = buffer.readUInt16LE(offset + 10)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8')
    offset += 46 + nameLength + extraLength + commentLength
    assert.equal(buffer.readUInt32LE(localOffset), 0x04034b50)
    const localNameLength = buffer.readUInt16LE(localOffset + 26)
    const localExtraLength = buffer.readUInt16LE(localOffset + 28)
    const start = localOffset + 30 + localNameLength + localExtraLength
    const compressed = buffer.subarray(start, start + compressedSize)
    entries.set(name, method === 0 ? Buffer.from(compressed) : inflateRawSync(compressed))
  }
  return entries
}

function assertInlineStringCell(xml, ref, expected) {
  const match = new RegExp(`<c r="${ref}"([^>]*)>([\\s\\S]*?)<\\/c>`).exec(xml)
  assert.ok(match, `worksheet XML에서 셀 ${ref}를 찾아야 합니다`)
  assert.match(match[1], /\bt="inlineStr"/, `셀 ${ref}는 inlineStr로 저장되어야 합니다`)
  const text = /<is><t[^>]*>([\s\S]*?)<\/t><\/is>/.exec(match[2])
  assert.ok(text, `셀 ${ref}에 inlineStr 텍스트가 있어야 합니다`)
  assert.equal(decodeXml(text[1]), expected, `셀 ${ref}의 원문`)
}

function verifyRawRegularXlsx(bytes, workbook, expected) {
  const entries = readZipEntries(bytes)
  for (const [name, data] of entries) {
    if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) continue
    const xml = data.toString('utf8')
    assert.ok(!/<(?:\w+:)?f(?=[\s/>])/.test(xml), `${name}: 수식 태그 <f>가 없어야 합니다`)
  }
  const xml = entries.get('xl/worksheets/sheet2.xml').toString('utf8')
  const rows = workbook.sheets.find((sheet) => sheet.name === '영수증').rows
  for (const entry of expected) {
    const index = rows.findIndex((row) => row[0]?.value === entry.id)
    assert.ok(index > 0)
    const excelRow = index + 1
    assertInlineStringCell(xml, `${columnName(2)}${excelRow}`, entry.input.merchantName)
    assertInlineStringCell(xml, `${columnName(4)}${excelRow}`, entry.input.approvalNo)
    if (entry.imageName) assertInlineStringCell(xml, `${columnName(17)}${excelRow}`, entry.imageName)
  }
}

function verifyRawMobileXlsx(bytes, workbook, expected) {
  const entries = readZipEntries(bytes)
  for (const [name, data] of entries) {
    if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) continue
    const xml = data.toString('utf8')
    assert.ok(!/<(?:\w+:)?f(?=[\s/>])/.test(xml), `${name}: 수식 태그 <f>가 없어야 합니다`)
  }
  const mainXml = entries.get('xl/worksheets/sheet1.xml').toString('utf8')
  const detailXml = entries.get('xl/worksheets/sheet3.xml').toString('utf8')
  const mainRows = workbook.sheets.find((sheet) => sheet.name === '모바일입력_초안').rows
  const detailRows = workbook.sheets.find((sheet) => sheet.name === '상세').rows
  for (const entry of expected) {
    const mainIndex = mainRows.findIndex((row) => row[3]?.value === entry.input.approvalNo)
    assert.ok(mainIndex > 0)
    const mainRow = mainIndex + 1
    assertInlineStringCell(mainXml, `${columnName(3)}${mainRow}`, entry.input.approvalNo)
    assertInlineStringCell(mainXml, `${columnName(6)}${mainRow}`, entry.input.merchantName)
    assertInlineStringCell(mainXml, `${columnName(20)}${mainRow}`, entry.input.merchantName)

    const detailIndex = detailRows.findIndex((row) => row[0]?.value === entry.id)
    assert.ok(detailIndex > 0)
    const detailRowNumber = detailIndex + 1
    assertInlineStringCell(detailXml, `${columnName(2)}${detailRowNumber}`, entry.input.approvalNo)
    assertInlineStringCell(detailXml, `${columnName(3)}${detailRowNumber}`, entry.input.merchantName)
    assertInlineStringCell(detailXml, `${columnName(10)}${detailRowNumber}`, mobileDetailRow(entry)[10])
  }
}

test('A·B·관리자 내보내기는 각자 행과 전체 열만 싣고 월·사원·부서 필터와 보완 사유를 격리한다', async (t) => {
  const { dataDir, admin, clientA, clientB } = await fixture(t)

  const aDecInput = {
    employeeNo: '1001',
    paidOn: '2026-12-19',
    merchantName: 'A가맹점-서울-4b1c',
    businessNo: '000-00-00000',
    approvalNo: '00001011',
    total: 16000,
    taxableSupply: 10000,
    exempt: 5000,
    vat: 1000,
    purposeAccount: 'SYN-EXP-01',
    purposeSubAccount: 'SYN-EXP-01-01',
    projectId: 'SYN-PRJ-001',
    companions: [{ type: 'external', name: 'A외부동반자-가상-6e2d' }],
  }
  const bDecInput = {
    employeeNo: 'A-2002',
    paidOn: '2026-12-21',
    merchantName: 'B가맹점-서울-9a3f',
    businessNo: '111-22-33333',
    approvalNo: '00002022',
    total: 22000,
    taxableSupply: 14000,
    exempt: 6000,
    vat: 2000,
    purposeAccount: 'SYN-EXP-02',
    purposeSubAccount: 'SYN-EXP-02-01',
    projectId: 'SYN-PRJ-002',
    companions: [{ type: 'external', name: 'B외부동반자-가상-7c4b' }],
  }
  const aNovInput = {
    employeeNo: '1001',
    paidOn: '2026-11-11',
    merchantName: 'A11가맹점-가상-1122',
    businessNo: '222-33-44444',
    approvalNo: '00009911',
    total: 8000,
    taxableSupply: 7000,
    exempt: 1000,
    vat: 0,
    companions: [{ type: 'external', name: '월경계외-가상-0f9e' }],
  }

  const aDecReceipt = await registerWithImage(clientA, aDecInput, PNG_A, 'A가상영수증-사진-1f2e.png')
  const bDecReceipt = await registerWithImage(clientB, bDecInput, PNG_B, 'B가상영수증-사진-2d5a.png')
  const aNovReceipt = await registerJson(clientA, aNovInput)
  assert.notEqual(aDecReceipt.id, bDecReceipt.id)
  assert.notEqual(aDecReceipt.id, aNovReceipt.id)
  assert.notEqual(bDecReceipt.id, aNovReceipt.id)
  assert.deepEqual(Buffer.from(await (await clientA(`/receipts/${aDecReceipt.id}/image`)).arrayBuffer()), PNG_A)
  assert.deepEqual(Buffer.from(await (await clientB(`/receipts/${bDecReceipt.id}/image`)).arrayBuffer()), PNG_B)

  const aDec = { id: aDecReceipt.id, input: aDecInput, imageName: 'A가상영수증-사진-1f2e.png' }
  const bDec = { id: bDecReceipt.id, input: bDecInput, imageName: 'B가상영수증-사진-2d5a.png' }
  const aNov = { id: aNovReceipt.id, input: aNovInput, imageName: null }
  const all = [aDec, bDec, aNov]

  const reasonA = 'A보완사유-가상-5c7d'
  const reasonB = 'B보완사유-가상-8e9f'
  const returnedA = await admin(`/receipts/${aDec.id}/decision`, decision('return', 1, reasonA))
  assert.equal(returnedA.status, 200)
  assert.equal((await returnedA.json()).receipt.workflow.reason, reasonA)
  const returnedB = await admin(`/receipts/${bDec.id}/decision`, decision('return', 1, reasonB))
  assert.equal(returnedB.status, 200)
  assert.equal((await returnedB.json()).receipt.workflow.reason, reasonB)

  // 보완 사유는 본인·관리자 조회에만 있고 다른 사원의 단건·목록·요약·내보내기에는 없어야 한다.
  const aList = await (await clientA('/receipts')).json()
  assert.ok(JSON.stringify(aList).includes(reasonA))
  assert.ok(!JSON.stringify(aList).includes(reasonB))
  const bList = await (await clientB('/receipts')).json()
  assert.ok(JSON.stringify(bList).includes(reasonB))
  assert.ok(!JSON.stringify(bList).includes(reasonA))
  assert.equal((await clientB(`/receipts/${aDec.id}`)).status, 404)
  assert.equal((await clientA(`/receipts/${bDec.id}`)).status, 404)
  const adminList = await (await admin('/receipts')).json()
  assert.ok(JSON.stringify(adminList).includes(reasonA))
  assert.ok(JSON.stringify(adminList).includes(reasonB))
  for (const [name, client] of [['A', clientA], ['B', clientB], ['admin', admin]]) {
    const summary = await (await client('/summary')).json()
    assert.ok(!JSON.stringify(summary).includes(reasonA), `${name} 요약에 A 보완 사유가 없어야 합니다`)
    assert.ok(!JSON.stringify(summary).includes(reasonB), `${name} 요약에 B 보완 사유가 없어야 합니다`)
  }
  const reasons = [reasonA, reasonB]

  async function check(client, query, visible) {
    const hidden = all.filter((entry) => !visible.includes(entry))
    return verifyExports(client, query, visible, forbiddenBetween(hidden, visible), reasons)
  }

  // A 세션: 12월만·전체, 11월만, 사원·부서 필터 모두 A의 행만 포함한다.
  const aDecOnly = [aDec]
  const aNovOnly = [aNov]
  await check(clientA, '', [aDec, aNov])
  await check(clientA, '?month=2026-12', aDecOnly)
  await check(clientA, '?month=2026-11', aNovOnly)
  await check(clientA, '?month=2026-12&employeeNo=1001', aDecOnly)
  await check(clientA, '?month=2026-12&department=' + encodeURIComponent('합성개발1팀'), aDecOnly)
  await check(clientA, '?month=2026-12&department=' + encodeURIComponent('합성재무팀'), [])
  assert.equal((await clientA('/exports/receipts.xlsx?employeeNo=A-2002')).status, 403)
  assert.equal((await clientA('/exports/receipts-mobile-draft.xlsx?employeeNo=A-2002')).status, 403)

  // B 세션: 12월만·전체, 11월은 빈 산출물, 사원·부서 필터 모두 B의 행만 포함한다.
  const bDecOnly = [bDec]
  await check(clientB, '', bDecOnly)
  await check(clientB, '?month=2026-12', bDecOnly)
  await check(clientB, '?month=2026-11', [])
  await check(clientB, '?month=2026-12&employeeNo=A-2002', bDecOnly)
  await check(clientB, '?month=2026-12&department=' + encodeURIComponent('합성재무팀'), bDecOnly)
  await check(clientB, '?month=2026-12&department=' + encodeURIComponent('합성개발1팀'), [])
  assert.equal((await clientB('/exports/receipts.xlsx?employeeNo=1001')).status, 403)
  assert.equal((await clientB('/exports/receipts-mobile-draft.xlsx?employeeNo=1001')).status, 403)

  // 관리자: 월 경계에 따라 11월 A 건과 12월 A·B 건이 서로 섞이지 않는다.
  await check(admin, '', [aDec, bDec, aNov])
  await check(admin, '?month=2026-12', [aDec, bDec])
  await check(admin, '?month=2026-11', [aNov])
  await check(admin, '?month=2026-12&employeeNo=1001', [aDec])
  await check(admin, '?month=2026-12&employeeNo=A-2002', [bDec])
  await check(admin, '?month=2026-12&department=' + encodeURIComponent('합성개발1팀'), [aDec])
  await check(admin, '?month=2026-12&department=' + encodeURIComponent('합성재무팀'), [bDec])
  await check(admin, '?department=' + encodeURIComponent('합성개발1팀'), [aDec, aNov])

  // openpyxl로도 A·B·관리자의 12월 두 산출물을 교차 확인한다.
  const files = {}
  const snapshots = {}
  for (const [key, client] of [['a', clientA], ['b', clientB], ['admin', admin]]) {
    const exported = await check(client, '?month=2026-12', key === 'a' ? [aDec] : key === 'b' ? [bDec] : [aDec, bDec])
    files[`${key}-regular`] = exported.regularBytes
    files[`${key}-mobile`] = exported.mobileBytes
    snapshots[`${key}-regular`] = sheetSnapshot(exported.regular)
    snapshots[`${key}-mobile`] = sheetSnapshot(exported.mobile)
  }

  await t.test('openpyxl로도 A·B·관리자 12월 산출물을 교차 확인한다', (st) => {
    if (!existsSync(PYTHON)) {
      st.skip('번들 Python/openpyxl 런타임이 없어 openpyxl 교차 확인을 건너뜁니다.')
      return
    }
    const spec = { files: {} }
    for (const [key, bytes] of Object.entries(files)) {
      const path = join(dataDir, `${key}.xlsx`)
      writeFileSync(path, bytes)
      spec.files[key] = path
    }
    const specPath = join(dataDir, 'openpyxl-privacy.json')
    writeFileSync(specPath, JSON.stringify(spec), 'utf8')
    const normalized = normalizeOpenpyxlOutput(JSON.parse(runPython(OPENPYXL_VALUES_SCRIPT, [specPath])))
    for (const [key, snapshot] of Object.entries(snapshots)) {
      assert.deepEqual(normalized[key], snapshot, `openpyxl 결과가 readXlsx와 다릅니다: ${key}`)
    }
    const ids = (key, sheet) => normalized[key].rows[sheet].slice(1).map((row) => row[0])
    assert.deepEqual(ids('a-regular', '영수증'), [aDec.id])
    assert.deepEqual(ids('a-mobile', '상세'), [aDec.id])
    assert.deepEqual(ids('b-regular', '영수증'), [bDec.id])
    assert.deepEqual(ids('b-mobile', '상세'), [bDec.id])
    assert.deepEqual(ids('admin-regular', '영수증').sort(), [aDec.id, bDec.id].sort())
    assert.deepEqual(ids('admin-mobile', '상세').sort(), [aDec.id, bDec.id].sort())
    assert.ok(!JSON.stringify(normalized['a-regular']).includes(bDec.id))
    assert.ok(!JSON.stringify(normalized['a-mobile']).includes(bDec.id))
    assert.ok(!JSON.stringify(normalized['b-regular']).includes(aDec.id))
    assert.ok(!JSON.stringify(normalized['b-mobile']).includes(aDec.id))
  })
})

test('=, +, -, @로 시작하는 입력은 두 엑셀에서 수식이 아니라 원문 문자열로 보존된다', async (t) => {
  const { dataDir, admin, clientA, clientB } = await fixture(t)

  const dangerous = {
    merchantHyperlink: '=HYPERLINK("http://invalid.example","클릭")',
    merchantEval: '=1+1',
    merchantAt: '@함수-가맹점-가상',
    companionPlus: '+SUM(1,2)-가상',
    companionMinus: '-2+3+가상',
    companionAt: '@SUM(A1:A2)-가상',
    approvalEqual: '=승인번호-가상',
    approvalApos: "'+00001099",
    extraMinus: '-1+1',
    extraAt: '@cmd',
    imageEqual: '=영수증-사진.png',
    imageAt: '@사진-가상.png',
    bMerchant: '+B가맹점-가상-1a2b',
    bApproval: '-B승인-가상-3c4d',
    bImage: '@B사진-가상-5e6f.png',
    bCompanions: ['=B외부-가상-7a8b', '+B외부-가상-9c0d', '-B외부-가상-1e2f', '@B외부-가상-3a4b'],
  }

  const f1Input = {
    employeeNo: '1001',
    paidOn: '2026-12-22',
    merchantName: dangerous.merchantHyperlink,
    businessNo: '333-44-55555',
    approvalNo: dangerous.approvalApos,
    total: 3300,
    taxableSupply: 3000,
    exempt: 0,
    vat: 300,
    purposeAccount: 'SYN-EXP-01',
    purposeSubAccount: 'SYN-EXP-01-01',
    projectId: 'SYN-PRJ-001',
    companions: [{ type: 'external', name: dangerous.companionPlus }],
  }
  const f2Input = {
    employeeNo: '1001',
    paidOn: '2026-12-23',
    merchantName: dangerous.merchantEval,
    businessNo: '333-44-55555',
    approvalNo: dangerous.approvalEqual,
    total: 4400,
    taxableSupply: 4000,
    exempt: 0,
    vat: 400,
    purposeAccount: 'SYN-EXP-01',
    purposeSubAccount: 'SYN-EXP-01-01',
    projectId: 'SYN-PRJ-001',
    companions: [
      { type: 'external', name: dangerous.companionMinus },
      { type: 'external', name: dangerous.extraMinus },
    ],
  }
  const f3Input = {
    employeeNo: '1001',
    paidOn: '2026-12-24',
    merchantName: dangerous.merchantAt,
    businessNo: '333-44-55555',
    approvalNo: dangerous.extraMinus,
    total: 5500,
    taxableSupply: 5000,
    exempt: 0,
    vat: 500,
    purposeAccount: 'SYN-EXP-01',
    purposeSubAccount: 'SYN-EXP-01-01',
    projectId: 'SYN-PRJ-001',
    companions: [
      { type: 'external', name: dangerous.companionAt },
      { type: 'external', name: dangerous.extraAt },
    ],
  }
  const f4Input = {
    employeeNo: 'A-2002',
    paidOn: '2026-12-24',
    merchantName: dangerous.bMerchant,
    businessNo: '555-66-77777',
    approvalNo: dangerous.bApproval,
    total: 6600,
    taxableSupply: 6000,
    exempt: 0,
    vat: 600,
    purposeAccount: 'SYN-EXP-02',
    purposeSubAccount: 'SYN-EXP-02-01',
    projectId: 'SYN-PRJ-002',
    companions: dangerous.bCompanions.map((name) => ({ type: 'external', name })),
  }

  const f1Receipt = await registerWithImage(clientA, f1Input, PNG_A, dangerous.imageEqual)
  const distinctImage = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  const f2Receipt = await registerWithImage(clientA, f2Input, distinctImage, dangerous.imageAt)
  const f3Receipt = await registerJson(clientA, f3Input)
  const f4Receipt = await registerWithImage(clientB, f4Input, PNG_B, dangerous.bImage)
  const entries = [
    { receipt: f1Receipt, input: f1Input, imageName: dangerous.imageEqual },
    { receipt: f2Receipt, input: f2Input, imageName: dangerous.imageAt },
    { receipt: f3Receipt, input: f3Input, imageName: null },
    { receipt: f4Receipt, input: f4Input, imageName: dangerous.bImage },
  ].map(({ receipt, input, imageName }) => {
    assert.equal(receipt.merchantName, input.merchantName)
    assert.equal(receipt.approvalNo, input.approvalNo)
    assert.deepEqual(
      receipt.companions.map((companion) => companion.name),
      input.companions.map((companion) => companion.name),
    )
    return { id: receipt.id, input, imageName }
  })
  const [f1, f2, f3, f4] = entries
  const all = entries

  async function check(client, query, visible) {
    const hidden = all.filter((entry) => !visible.includes(entry))
    return verifyExports(client, query, visible, forbiddenBetween(hidden, visible))
  }

  const captures = {}
  captures.a = await check(clientA, '?month=2026-12', [f1, f2, f3])
  captures.b = await check(clientB, '?month=2026-12', [f4])
  captures.admin = await check(admin, '?month=2026-12', [f1, f2, f3, f4])
  captures['admin-a'] = await check(admin, '?month=2026-12&employeeNo=1001', [f1, f2, f3])
  captures['admin-b'] = await check(admin, '?month=2026-12&employeeNo=A-2002', [f4])

  const expectedByCapture = {
    a: [f1, f2, f3],
    b: [f4],
    admin: [f1, f2, f3, f4],
    'admin-a': [f1, f2, f3],
    'admin-b': [f4],
  }

  function assertDangerousCells(capture, expected) {
    const regularSheet = capture.regular.sheets.find((sheet) => sheet.name === '영수증')
    const mainSheet = capture.mobile.sheets.find((sheet) => sheet.name === '모바일입력_초안')
    const detailSheet = capture.mobile.sheets.find((sheet) => sheet.name === '상세')
    const checkCell = (sheet, rowIndex, columnIndex, expectedValue, label) => {
      const cell = sheet.rows[rowIndex][columnIndex]
      assert.equal(cell?.type, 'string', `${label}: 셀 타입은 string이어야 합니다`)
      assert.equal(cell?.value, expectedValue, `${label}: 셀 값은 원문이어야 합니다`)
    }
    for (const entry of expected) {
      const regularIndex = regularSheet.rows.findIndex((row) => row[0]?.value === entry.id)
      assert.ok(regularIndex > 0)
      checkCell(regularSheet, regularIndex, 2, entry.input.merchantName, `${entry.id} 영수증 가맹점명`)
      checkCell(regularSheet, regularIndex, 4, entry.input.approvalNo, `${entry.id} 영수증 승인번호`)
      if (entry.imageName) {
        checkCell(regularSheet, regularIndex, 17, entry.imageName, `${entry.id} 영수증 이미지파일`)
      }

      const mainIndex = mainSheet.rows.findIndex((row) => row[3]?.value === entry.input.approvalNo)
      assert.ok(mainIndex > 0)
      checkCell(mainSheet, mainIndex, 3, entry.input.approvalNo, `${entry.id} 모바일 승인번호`)
      checkCell(mainSheet, mainIndex, 6, entry.input.merchantName, `${entry.id} 모바일 가맹점명`)
      checkCell(mainSheet, mainIndex, 20, entry.input.merchantName, `${entry.id} 모바일 관리항목값1`)

      const detailIndex = detailSheet.rows.findIndex((row) => row[0]?.value === entry.id)
      assert.ok(detailIndex > 0)
      checkCell(detailSheet, detailIndex, 2, entry.input.approvalNo, `${entry.id} 상세 승인번호`)
      checkCell(detailSheet, detailIndex, 3, entry.input.merchantName, `${entry.id} 상세 가맹점명`)
      checkCell(detailSheet, detailIndex, 10, mobileDetailRow(entry)[10], `${entry.id} 상세 외부동반자`)
    }
  }

  for (const [key, capture] of Object.entries(captures)) {
    const expected = expectedByCapture[key]
    assertDangerousCells(capture, expected)
    verifyRawRegularXlsx(capture.regularBytes, capture.regular, expected)
    verifyRawMobileXlsx(capture.mobileBytes, capture.mobile, expected)
  }

  // openpyxl: data_only=False에서는 수식 셀이 없어야 하고, data_only=True에서도 원문 문자열이 남아야 한다.
  await t.test('openpyxl data_only=False/True 모두에서 수식 셀이 없고 원문 문자열이 유지된다', (st) => {
    if (!existsSync(PYTHON)) {
      st.skip('번들 Python/openpyxl 런타임이 없어 openpyxl 수식 검사를 건너뜁니다.')
      return
    }
    const spec = {}
    for (const key of ['a', 'b', 'admin']) {
      const capture = captures[key]
      const expected = expectedByCapture[key]
      for (const [kind, bytes] of [['regular', capture.regularBytes], ['mobile', capture.mobileBytes]]) {
        const path = join(dataDir, `formula-${key}-${kind}.xlsx`)
        writeFileSync(path, bytes)
        const cells = {}
        const add = (sheet, ref, value) => {
          cells[sheet] ??= {}
          cells[sheet][ref] = value
        }
        const regularRows = capture.regular.sheets.find((sheet) => sheet.name === '영수증').rows
        const mainRows = capture.mobile.sheets.find((sheet) => sheet.name === '모바일입력_초안').rows
        const detailRows = capture.mobile.sheets.find((sheet) => sheet.name === '상세').rows
        for (const entry of expected) {
          const regularIndex = regularRows.findIndex((row) => row[0]?.value === entry.id)
          assert.ok(regularIndex > 0)
          const regularRowNumber = regularIndex + 1
          const mainIndex = mainRows.findIndex((row) => row[3]?.value === entry.input.approvalNo)
          assert.ok(mainIndex > 0)
          const mainRowNumber = mainIndex + 1
          const detailIndex = detailRows.findIndex((row) => row[0]?.value === entry.id)
          assert.ok(detailIndex > 0)
          const detailRowNumber = detailIndex + 1
          if (kind === 'regular') {
            add('영수증', `${columnName(2)}${regularRowNumber}`, entry.input.merchantName)
            add('영수증', `${columnName(4)}${regularRowNumber}`, entry.input.approvalNo)
            if (entry.imageName) add('영수증', `${columnName(17)}${regularRowNumber}`, entry.imageName)
          } else {
            add('모바일입력_초안', `${columnName(3)}${mainRowNumber}`, entry.input.approvalNo)
            add('모바일입력_초안', `${columnName(6)}${mainRowNumber}`, entry.input.merchantName)
            add('모바일입력_초안', `${columnName(20)}${mainRowNumber}`, entry.input.merchantName)
            add('상세', `${columnName(2)}${detailRowNumber}`, entry.input.approvalNo)
            add('상세', `${columnName(3)}${detailRowNumber}`, entry.input.merchantName)
            add('상세', `${columnName(10)}${detailRowNumber}`, mobileDetailRow(entry)[10])
          }
        }
        spec[path] = cells
      }
    }
    const specPath = join(dataDir, 'openpyxl-formula.json')
    writeFileSync(specPath, JSON.stringify(spec), 'utf8')
    const script = [
      'import json, sys, openpyxl',
      'spec = json.load(open(sys.argv[1], encoding="utf-8"))',
      'problems = []',
      'for path, sheets in spec.items():',
      '    wb_f = openpyxl.load_workbook(path, data_only=False)',
      '    wb_v = openpyxl.load_workbook(path, data_only=True)',
      '    for label, wb in (("data_only=False", wb_f), ("data_only=True", wb_v)):',
      '        for ws in wb.worksheets:',
      '            for row in ws.iter_rows():',
      '                for cell in row:',
      '                    if cell.data_type == "f":',
      '                        problems.append(f"{path}:{label}:{ws.title}!{cell.coordinate}: formula data_type")',
      '    for sheet, cells in sheets.items():',
      '        for ref, expected in cells.items():',
      '            a = wb_f[sheet][ref]',
      '            b = wb_v[sheet][ref]',
      '            if not (isinstance(a.value, str) and a.value == expected):',
      '                problems.append(f"{path}:{sheet}!{ref}: data_only=False {a.value!r} ({a.data_type}) != {expected!r}")',
      '            if not (isinstance(b.value, str) and b.value == expected):',
      '                problems.append(f"{path}:{sheet}!{ref}: data_only=True {b.value!r} ({b.data_type}) != {expected!r}")',
      'print(json.dumps(problems, ensure_ascii=False))',
    ].join('\n')
    const problems = JSON.parse(runPython(script, [specPath]))
    assert.deepEqual(problems, [], 'openpyxl에서 수식 셀이나 원문과 다른 셀을 발견하면 안 됩니다')
  })
})
