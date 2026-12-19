import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/app.ts'
import { MOBILE_EXPORT_MAPPING_VERSION } from '../src/mobile-export.ts'
import { readXlsx, type XlsxWorkbook } from '../src/xlsx-reader.ts'

type Receipt = Record<string, any>

type SummaryAggregate = {
  count: number
  totalAmount: number
  expenseAmount: number
  missingTotalCount: number
  missingExpenseCount: number
}

type Summary = {
  filters: { month: string | null; employeeNo: string | null; department: string | null }
  total: {
    receiptCount: number
    totalAmount: number
    expenseAmount: number
    missingTotalCount: number
    missingExpenseCount: number
  }
  byEmployee: Array<SummaryAggregate & { employeeNo: string; employeeNormalized: string; employeeName: string; department: string }>
  byDepartment: Array<SummaryAggregate & { department: string }>
}

type JsonResult<T> = { status: number; body: T }

const MERCHANT_A = '합성 가맹점 A'
const BUSINESS_A = '000-00-00000'
const MERCHANT_B = '합성 가맹점 B'
const BUSINESS_B = '111-22-33333'
const FINANCE_TEAM = '합성재무팀'

const NOVEMBER_RECEIPT = {
  employeeNo: 'A-2002',
  merchantName: MERCHANT_A,
  businessNo: BUSINESS_A,
  paidOn: '2026-11-28',
  approvalNo: '00001001',
  total: 16000,
  taxableSupply: 10000,
  exempt: 5000,
  vat: 1000,
  purposeAccount: 'SYN-EXP-01',
  purposeSubAccount: 'SYN-EXP-01-01',
  projectId: 'SYN-PRJ-001',
  companions: [
    { type: 'internal', employeeNo: '1001' },
    { type: 'external', name: '합성 외부인' },
  ],
}

const DECEMBER_PATCH = {
  paidOn: '2026-12-19',
  total: 22000,
  taxableSupply: 14000,
  exempt: 6000,
  vat: 2000,
  purposeAccount: 'SYN-EXP-02',
  purposeSubAccount: 'SYN-EXP-02-01',
  projectId: 'SYN-PRJ-002',
  companions: [
    { type: 'internal', employeeNo: '1001' },
    { type: 'external', name: '합성 외부인2' },
  ],
}

const THIRD_RECEIPT = {
  employeeNo: '2003',
  merchantName: MERCHANT_B,
  businessNo: BUSINESS_B,
  paidOn: '2026-12-21',
  approvalNo: null,
  total: 5000,
  taxableSupply: 5000,
  exempt: 0,
  vat: 0,
}

/**
 * 같은 서버의 같은 base URL에 붙는 독립 HTTP 클라이언트다.
 * 앱 내부 함수를 직접 부르지 않고 매 요청을 실제 HTTP 경계로 보내며,
 * Connection: close로 테스트 종료 시 keep-alive 소켓이 남지 않게 한다.
 */
function createClient(baseUrl: string) {
  async function send(method: string, path: string, jsonBody?: unknown): Promise<Response> {
    const headers: Record<string, string> = { connection: 'close' }
    let body: string | undefined
    if (jsonBody !== undefined) {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(jsonBody)
    }
    return fetch(`${baseUrl}${path}`, { method, headers, body })
  }

  async function json<T = any>(method: string, path: string, jsonBody?: unknown): Promise<JsonResult<T>> {
    const response = await send(method, path, jsonBody)
    const text = await response.text()
    return { status: response.status, body: text ? (JSON.parse(text) as T) : (null as T) }
  }

  async function binary(path: string) {
    const response = await send('GET', path)
    const bytes = Buffer.from(await response.arrayBuffer())
    return { status: response.status, headers: response.headers, bytes }
  }

  return {
    baseUrl,
    request: send,
    json,
    binary,
    get: <T = any>(path: string) => json<T>('GET', path),
    post: <T = any>(path: string, payload: unknown) => json<T>('POST', path, payload),
    patch: <T = any>(path: string, payload: unknown) => json<T>('PATCH', path, payload),
    delete: <T = any>(path: string) => json<T>('DELETE', path),
  }
}

async function boot(dataDir: string) {
  const app = createApp({ dataDir })
  const port = await app.listen(0, '127.0.0.1')
  const baseUrl = `http://127.0.0.1:${port}`
  return {
    app,
    baseUrl,
    pcClient: createClient(baseUrl),
    mobileClient: createClient(baseUrl),
  }
}

function zeroSummaryTotal() {
  return { receiptCount: 0, totalAmount: 0, expenseAmount: 0, missingTotalCount: 0, missingExpenseCount: 0 }
}

function zeroAggregate() {
  return { count: 0, totalAmount: 0, expenseAmount: 0, missingTotalCount: 0, missingExpenseCount: 0 }
}

function sheetRows(workbook: XlsxWorkbook, name: string, width: number): Array<Array<string | number | boolean | null>> {
  const sheet = workbook.sheets.find((candidate) => candidate.name === name)
  assert.ok(sheet, `XLSX에 시트가 있어야 한다: ${name}`)
  return sheet.rows.map((row) => Array.from({ length: width }, (_, index) => row[index]?.value ?? null))
}

function plainRows(rows: unknown[][], width: number): Array<Array<string | number | boolean | null>> {
  return rows.map((row) => Array.from({ length: width }, (_, index) => {
    const value = row[index]
    return value === undefined || value === '' ? null : (value as string | number | boolean | null)
  }))
}

test('PC 등록 → 모바일 12월 이동 → 양쪽 조회·집계 일치 → 재시작 유지 → 삭제 후 일관성', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'khuddak-cross-device-'))
  let running = await boot(dataDir)
  t.after(async () => {
    await running.app.close()
    rmSync(dataDir, { recursive: true, force: true })
  })

  // 1. PC가 11월 영수증을 등록한다. approvalNo는 앞자리 0이 있는 문자열이어야 한다.
  const createdResult = await running.pcClient.post<{ receipt: Receipt }>('/api/receipts', NOVEMBER_RECEIPT)
  assert.equal(createdResult.status, 201)
  const created = createdResult.body.receipt
  assert.equal(typeof created.id, 'string')
  assert.ok(created.id.length > 0)
  assert.equal(created.employeeNo, 'A-2002')
  assert.equal(created.employeeName, '합성직원 둘')
  assert.equal(created.department, FINANCE_TEAM)
  assert.equal(created.paidOn, '2026-11-28')
  assert.equal(created.approvalNo, '00001001')
  assert.equal(typeof created.approvalNo, 'string')
  assert.equal(created.total, 16000)
  assert.equal(created.taxableSupply, 10000)
  assert.equal(created.exempt, 5000)
  assert.equal(created.vat, 1000)
  assert.equal(created.expenseAmount, 15000)
  assert.equal(created.totalCompanions, 2)
  const receiptId = created.id

  // 2. 모바일 클라이언트가 단건과 11월 목록에서 같은 영수증을 본다.
  const mobileSingle = await running.mobileClient.get<{ receipt: Receipt }>(`/api/receipts/${receiptId}`)
  assert.equal(mobileSingle.status, 200)
  assert.deepEqual(mobileSingle.body.receipt, created)

  const novemberByEmployee = await running.mobileClient.get<{ items: Receipt[]; count: number }>(
    '/api/receipts?month=2026-11&employeeNo=A-2002',
  )
  assert.equal(novemberByEmployee.status, 200)
  assert.equal(novemberByEmployee.body.count, 1)
  assert.deepEqual(novemberByEmployee.body.items.map((item) => item.id), [receiptId])
  const novemberAll = await running.mobileClient.get<{ items: Receipt[]; count: number }>('/api/receipts?month=2026-11')
  assert.equal(novemberAll.status, 200)
  assert.equal(novemberAll.body.count, 1)
  assert.deepEqual(novemberAll.body.items.map((item) => item.id), [receiptId])

  // 3. 모바일이 같은 id를 PATCH해 12월로 옮긴다. approvalNo는 보내지 않아 그대로 유지된다.
  const patchedResult = await running.mobileClient.patch<{ receipt: Receipt }>(
    `/api/receipts/${receiptId}`,
    DECEMBER_PATCH,
  )
  assert.equal(patchedResult.status, 200)
  const patched = patchedResult.body.receipt
  assert.equal(patched.id, receiptId, '월 이동은 새 영수증을 만들지 않고 같은 id를 유지한다')
  assert.equal(patched.paidOn, '2026-12-19')
  assert.equal(patched.approvalNo, '00001001')
  assert.equal(typeof patched.approvalNo, 'string')
  assert.equal(patched.employeeNo, 'A-2002')
  assert.equal(patched.employeeName, '합성직원 둘')
  assert.equal(patched.department, FINANCE_TEAM)
  assert.equal(patched.merchantName, MERCHANT_A)
  assert.equal(patched.businessNo, BUSINESS_A)
  assert.equal(patched.total, 22000)
  assert.equal(patched.taxableSupply, 14000)
  assert.equal(patched.exempt, 6000)
  assert.equal(patched.vat, 2000)
  assert.equal(patched.expenseAmount, 20000, '비용처리 금액은 total - vat = 20,000')
  assert.equal(patched.purposeAccount, 'SYN-EXP-02')
  assert.equal(patched.purposeSubAccount, 'SYN-EXP-02-01')
  assert.equal(patched.projectId, 'SYN-PRJ-002')
  assert.equal(patched.totalCompanions, 2)
  assert.deepEqual(patched.companions, [
    {
      type: 'internal',
      employeeNo: '1001',
      normalizedEmployeeNo: '1001',
      name: '합성직원 하나',
      department: '합성개발1팀',
    },
    { type: 'external', name: '합성 외부인2' },
  ])

  // 4. PC가 즉시 같은 수정본을 보고, 11월 필터는 0건·0원, 12월 필터는 1건이다.
  const pcAfterPatch = await running.pcClient.get<{ receipt: Receipt }>(`/api/receipts/${receiptId}`)
  assert.equal(pcAfterPatch.status, 200)
  assert.deepEqual(pcAfterPatch.body.receipt, patched)

  for (const [label, client] of [['PC', running.pcClient], ['모바일', running.mobileClient]] as const) {
    const novEmployeeSummary = await client.get<Summary>('/api/summary?month=2026-11&employeeNo=A-2002')
    assert.equal(novEmployeeSummary.status, 200, `${label}: 11월 사원 요약`)
    assert.deepEqual(novEmployeeSummary.body.filters, { month: '2026-11', employeeNo: 'A2002', department: null })
    assert.deepEqual(novEmployeeSummary.body.total, zeroSummaryTotal())
    assert.deepEqual(novEmployeeSummary.body.byEmployee, [])
    assert.deepEqual(novEmployeeSummary.body.byDepartment, [])

    const novDepartmentSummary = await client.get<Summary>(
      `/api/summary?month=2026-11&department=${encodeURIComponent(FINANCE_TEAM)}`,
    )
    assert.equal(novDepartmentSummary.status, 200, `${label}: 11월 부서 요약`)
    assert.deepEqual(novDepartmentSummary.body.total, zeroSummaryTotal())
    assert.deepEqual(novDepartmentSummary.body.byEmployee, [])
    assert.deepEqual(novDepartmentSummary.body.byDepartment, [])

    const novList = await client.get<{ items: Receipt[]; count: number }>(
      '/api/receipts?month=2026-11&employeeNo=A-2002',
    )
    assert.equal(novList.status, 200, `${label}: 11월 목록`)
    assert.equal(novList.body.count, 0)
    assert.deepEqual(novList.body.items, [])
    const novListAll = await client.get<{ items: Receipt[]; count: number }>('/api/receipts?month=2026-11')
    assert.equal(novListAll.body.count, 0)
    assert.deepEqual(novListAll.body.items, [])

    const decEmployeeSummary = await client.get<Summary>('/api/summary?month=2026-12&employeeNo=A-2002')
    assert.equal(decEmployeeSummary.status, 200, `${label}: 12월 사원 요약`)
    assert.deepEqual(decEmployeeSummary.body.filters, { month: '2026-12', employeeNo: 'A2002', department: null })
    assert.deepEqual(decEmployeeSummary.body.total, {
      receiptCount: 1,
      totalAmount: 22000,
      expenseAmount: 20000,
      missingTotalCount: 0,
      missingExpenseCount: 0,
    })
    assert.equal(decEmployeeSummary.body.byEmployee.length, 1)
    assert.deepEqual(decEmployeeSummary.body.byEmployee[0], {
      ...zeroAggregate(),
      count: 1,
      totalAmount: 22000,
      expenseAmount: 20000,
      employeeNo: 'A-2002',
      employeeNormalized: 'A2002',
      employeeName: '합성직원 둘',
      department: FINANCE_TEAM,
    })

    const decDepartmentSummary = await client.get<Summary>(
      `/api/summary?month=2026-12&department=${encodeURIComponent(FINANCE_TEAM)}`,
    )
    assert.equal(decDepartmentSummary.status, 200, `${label}: 12월 부서 요약`)
    assert.equal(decDepartmentSummary.body.total.receiptCount, 1)
    assert.equal(decDepartmentSummary.body.total.totalAmount, 22000)
    assert.equal(decDepartmentSummary.body.total.expenseAmount, 20000)
    assert.equal(decDepartmentSummary.body.byDepartment.length, 1)
    assert.equal(decDepartmentSummary.body.byDepartment[0].department, FINANCE_TEAM)
    assert.equal(decDepartmentSummary.body.byDepartment[0].count, 1)

    const decList = await client.get<{ items: Receipt[]; count: number }>(
      '/api/receipts?month=2026-12&employeeNo=A-2002',
    )
    assert.equal(decList.status, 200, `${label}: 12월 목록`)
    assert.equal(decList.body.count, 1)
    assert.equal(decList.body.items[0].id, receiptId)
    assert.deepEqual(decList.body.items[0], patched)
  }

  // 5. 2003이 12월 영수증을 등록하면 12월은 2건이 된다. 0원 부가세는 실제 0으로 남는다.
  const thirdResult = await running.mobileClient.post<{ receipt: Receipt }>('/api/receipts', THIRD_RECEIPT)
  assert.equal(thirdResult.status, 201)
  const third = thirdResult.body.receipt
  assert.equal(typeof third.id, 'string')
  assert.notEqual(third.id, receiptId)
  assert.equal(third.employeeNo, '2003')
  assert.equal(third.employeeName, '합성직원 셋')
  assert.equal(third.department, FINANCE_TEAM)
  assert.equal(third.paidOn, '2026-12-21')
  assert.equal(third.approvalNo, null)
  assert.equal(third.total, 5000)
  assert.equal(third.taxableSupply, 5000)
  assert.equal(third.exempt, 0)
  assert.equal(third.vat, 0)
  assert.equal(third.expenseAmount, 5000)
  assert.equal(third.totalCompanions, 0)
  assert.equal(third.purposeAccount, null)
  assert.equal(third.purposeSubAccount, null)
  assert.equal(third.projectId, null)

  const decemberSummaryResult = await running.pcClient.get<Summary>('/api/summary?month=2026-12')
  assert.equal(decemberSummaryResult.status, 200)
  const decemberSummary = decemberSummaryResult.body
  assert.deepEqual(decemberSummary.filters, { month: '2026-12', employeeNo: null, department: null })
  assert.deepEqual(decemberSummary.total, {
    receiptCount: 2,
    totalAmount: 27000,
    expenseAmount: 25000,
    missingTotalCount: 0,
    missingExpenseCount: 0,
  })
  assert.equal('taxableSupply' in decemberSummary.total, false, 'summary 응답에는 taxableSupply 집계 필드가 없다')

  assert.equal(decemberSummary.byEmployee.length, 2)
  const employeeFinance = decemberSummary.byEmployee.find((item) => item.employeeNo === 'A-2002')
  const employeeThird = decemberSummary.byEmployee.find((item) => item.employeeNo === '2003')
  assert.deepEqual(employeeFinance, {
    ...zeroAggregate(),
    count: 1,
    totalAmount: 22000,
    expenseAmount: 20000,
    employeeNo: 'A-2002',
    employeeNormalized: 'A2002',
    employeeName: '합성직원 둘',
    department: FINANCE_TEAM,
  })
  assert.deepEqual(employeeThird, {
    ...zeroAggregate(),
    count: 1,
    totalAmount: 5000,
    expenseAmount: 5000,
    employeeNo: '2003',
    employeeNormalized: '2003',
    employeeName: '합성직원 셋',
    department: FINANCE_TEAM,
  })
  assert.deepEqual(decemberSummary.byDepartment, [
    { ...zeroAggregate(), count: 2, totalAmount: 27000, expenseAmount: 25000, department: FINANCE_TEAM },
  ])

  const decemberListResult = await running.pcClient.get<{ items: Receipt[]; count: number }>(
    '/api/receipts?month=2026-12',
  )
  assert.equal(decemberListResult.status, 200)
  assert.equal(decemberListResult.body.count, 2)
  assert.deepEqual(
    new Set(decemberListResult.body.items.map((item) => item.id)),
    new Set([receiptId, third.id]),
  )
  const taxableSupplySum = decemberListResult.body.items.reduce(
    (sum, item) => sum + (item.taxableSupply ?? 0),
    0,
  )
  assert.equal(taxableSupplySum, 19000, '과세 공급가액 합계 19,000은 요약이 아니라 영수증 행에서 확인한다')

  const mobileList = await running.mobileClient.get<{ items: Receipt[]; count: number }>(
    '/api/receipts?month=2026-12&employeeNo=A-2002',
  )
  assert.equal(mobileList.status, 200)
  assert.equal(mobileList.body.count, 1)
  assert.equal(mobileList.body.items[0].id, receiptId)

  // 8. 앱을 닫고 같은 dataDir로 새 앱을 띄운다. 포트가 달라도 12월 데이터는 유지되고 11월은 비어 있다.
  const firstApp = running.app
  await running.app.close()
  running = await boot(dataDir)
  assert.notEqual(running.app, firstApp, '같은 포트가 다시 배정돼도 새 인스턴스여야 한다')

  const pcAfterRestart = await running.pcClient.get<{ receipt: Receipt }>(`/api/receipts/${receiptId}`)
  assert.equal(pcAfterRestart.status, 200)
  assert.deepEqual(pcAfterRestart.body.receipt, patched)
  const thirdAfterRestart = await running.mobileClient.get<{ receipt: Receipt }>(`/api/receipts/${third.id}`)
  assert.equal(thirdAfterRestart.status, 200)
  assert.deepEqual(thirdAfterRestart.body.receipt, third)

  const decemberAfterRestart = await running.mobileClient.get<{ items: Receipt[]; count: number }>(
    '/api/receipts?month=2026-12',
  )
  assert.equal(decemberAfterRestart.status, 200)
  assert.equal(decemberAfterRestart.body.count, 2)
  assert.deepEqual(
    new Set(decemberAfterRestart.body.items.map((item) => item.id)),
    new Set([receiptId, third.id]),
  )
  const novemberAfterRestart = await running.pcClient.get<{ items: Receipt[]; count: number }>(
    '/api/receipts?month=2026-11&employeeNo=A-2002',
  )
  assert.equal(novemberAfterRestart.status, 200)
  assert.equal(novemberAfterRestart.body.count, 0)
  assert.deepEqual(novemberAfterRestart.body.items, [])

  const summaryAfterRestart = await running.pcClient.get<Summary>('/api/summary?month=2026-12')
  assert.deepEqual(summaryAfterRestart.body.total, {
    receiptCount: 2,
    totalAmount: 27000,
    expenseAmount: 25000,
    missingTotalCount: 0,
    missingExpenseCount: 0,
  })
  const novemberSummaryAfterRestart = await running.pcClient.get<Summary>(
    `/api/summary?month=2026-11&department=${encodeURIComponent(FINANCE_TEAM)}`,
  )
  assert.deepEqual(novemberSummaryAfterRestart.body.total, zeroSummaryTotal())

  // 9. A-2002 영수증을 삭제하면 204·404, 목록/요약에는 2003 한 건만 남는다.
  const deleteResult = await running.mobileClient.delete(`/api/receipts/${receiptId}`)
  assert.equal(deleteResult.status, 204)
  assert.equal(deleteResult.body, null)

  const deletedOnPc = await running.pcClient.get<{ receipt: Receipt }>(`/api/receipts/${receiptId}`)
  assert.equal(deletedOnPc.status, 404)
  assert.equal(deletedOnPc.body.error.code, 'NOT_FOUND')
  const deletedOnMobile = await running.mobileClient.get<{ receipt: Receipt }>(`/api/receipts/${receiptId}`)
  assert.equal(deletedOnMobile.status, 404)
  assert.equal(deletedOnMobile.body.error.code, 'NOT_FOUND')

  const decemberAfterDelete = await running.pcClient.get<{ items: Receipt[]; count: number }>(
    '/api/receipts?month=2026-12',
  )
  assert.equal(decemberAfterDelete.status, 200)
  assert.equal(decemberAfterDelete.body.count, 1)
  assert.equal(decemberAfterDelete.body.items[0].id, third.id)
  assert.equal(decemberAfterDelete.body.items.some((item) => item.id === receiptId), false)

  const summaryAfterDelete = await running.pcClient.get<Summary>('/api/summary?month=2026-12')
  assert.equal(summaryAfterDelete.status, 200)
  assert.deepEqual(summaryAfterDelete.body.total, {
    receiptCount: 1,
    totalAmount: 5000,
    expenseAmount: 5000,
    missingTotalCount: 0,
    missingExpenseCount: 0,
  })
  assert.equal(summaryAfterDelete.body.byEmployee.length, 1)
  assert.equal(summaryAfterDelete.body.byEmployee[0].employeeNo, '2003')
  assert.equal(summaryAfterDelete.body.byEmployee[0].count, 1)
  assert.equal(summaryAfterDelete.body.byEmployee[0].totalAmount, 5000)
  assert.equal(summaryAfterDelete.body.byEmployee[0].expenseAmount, 5000)
  assert.equal(summaryAfterDelete.body.byDepartment.length, 1)
  assert.equal(summaryAfterDelete.body.byDepartment[0].department, FINANCE_TEAM)
  assert.equal(summaryAfterDelete.body.byDepartment[0].count, 1)
  assert.equal(summaryAfterDelete.body.byDepartment[0].totalAmount, 5000)
  assert.equal(summaryAfterDelete.body.byDepartment[0].expenseAmount, 5000)

  const novemberAfterDelete = await running.pcClient.get<{ items: Receipt[]; count: number }>('/api/receipts?month=2026-11')
  assert.equal(novemberAfterDelete.status, 200)
  assert.equal(novemberAfterDelete.body.count, 0)
  assert.deepEqual(novemberAfterDelete.body.items, [])

  const secondDelete = await running.pcClient.delete(`/api/receipts/${receiptId}`)
  assert.equal(secondDelete.status, 404)
  assert.equal(secondDelete.body.error.code, 'NOT_FOUND')
})

test('12월 두 XLSX는 이동된 A-2002와 신규 2003만 싣고, 11월 XLSX는 비며, 삭제 후 산출물에서도 빠진다', async (t) => {
  const python = join(
    homedir(),
    '.cache',
    'codex-runtimes',
    'codex-primary-runtime',
    'dependencies',
    'python',
    'python.exe',
  )
  const dataDir = mkdtempSync(join(tmpdir(), 'khuddak-cross-device-xlsx-'))
  const running = await boot(dataDir)
  t.after(async () => {
    await running.app.close()
    rmSync(dataDir, { recursive: true, force: true })
  })
  const { pcClient, mobileClient } = running

  const createdResult = await pcClient.post<{ receipt: Receipt }>('/api/receipts', NOVEMBER_RECEIPT)
  assert.equal(createdResult.status, 201)
  const receiptId = createdResult.body.receipt.id
  const patchedResult = await mobileClient.patch<{ receipt: Receipt }>(
    `/api/receipts/${receiptId}`,
    DECEMBER_PATCH,
  )
  assert.equal(patchedResult.status, 200)
  assert.equal(patchedResult.body.receipt.id, receiptId)
  const thirdResult = await mobileClient.post<{ receipt: Receipt }>('/api/receipts', THIRD_RECEIPT)
  assert.equal(thirdResult.status, 201)
  const thirdId = thirdResult.body.receipt.id

  const regularResponse = await pcClient.binary('/api/exports/receipts.xlsx?month=2026-12')
  assert.equal(regularResponse.status, 200)
  assert.match(regularResponse.headers.get('content-type') ?? '', /spreadsheetml\.sheet/)
  assert.match(regularResponse.headers.get('content-disposition') ?? '', /receipts-2026-12\.xlsx/)
  const regular = readXlsx(regularResponse.bytes)
  assert.deepEqual(regular.sheets.map((sheet) => sheet.name), ['요약', '영수증'])

  const regularSummary = sheetRows(regular, '요약', 9)
  assert.deepEqual(regularSummary, [
    ['구분', '건수', '사번', '사원명', '부서', '총액', '비용처리 금액', '총액 미인식 건수', '비용처리 미인식 건수'],
    ['전체', 2, null, null, null, 27000, 25000, 0, 0],
    ['개인', 1, '2003', '합성직원 셋', FINANCE_TEAM, 5000, 5000, 0, 0],
    ['개인', 1, 'A-2002', '합성직원 둘', FINANCE_TEAM, 22000, 20000, 0, 0],
    ['부서', 2, null, null, FINANCE_TEAM, 27000, 25000, 0, 0],
  ])

  const regularReceipts = sheetRows(regular, '영수증', 18)
  assert.deepEqual(regularReceipts[0], [
    '영수증ID', '승인일', '가맹점명', '사업자번호', '승인번호', '총액', '과세 공급가액', '면세 금액', '부가세',
    '비용처리 금액', '사번', '사원명', '부서', '프로젝트ID', '동반인원', '계정과목', '세부계정', '이미지파일',
  ])
  assert.equal(regularReceipts.length, 3)
  const regularA = regularReceipts.find((row) => row[0] === receiptId)
  const regularThird = regularReceipts.find((row) => row[0] === thirdId)
  assert.deepEqual(regularA, [
    receiptId, '2026-12-19', MERCHANT_A, BUSINESS_A, '00001001', 22000, 14000, 6000, 2000, 20000,
    'A-2002', '합성직원 둘', FINANCE_TEAM, 'SYN-PRJ-002', 2, 'SYN-EXP-02', 'SYN-EXP-02-01', null,
  ])
  assert.deepEqual(regularThird, [
    thirdId, '2026-12-21', MERCHANT_B, BUSINESS_B, null, 5000, 5000, 0, 0, 5000,
    '2003', '합성직원 셋', FINANCE_TEAM, null, 0, null, null, null,
  ])
  assert.equal(regularThird![4], null, '2003의 미인식 승인번호는 빈칸이지 0이 아니다')
  assert.equal(regularThird![8], 0, '2003의 실제 0원 부가세는 숫자 0으로 남는다')
  assert.equal(regularThird![9], 5000, '2003의 비용처리 금액은 total - 0 = 5,000')

  const mobileResponse = await pcClient.binary('/api/exports/receipts-mobile-draft.xlsx?month=2026-12')
  assert.equal(mobileResponse.status, 200)
  assert.match(mobileResponse.headers.get('content-type') ?? '', /spreadsheetml\.sheet/)
  assert.match(mobileResponse.headers.get('content-disposition') ?? '', /receipts-mobile-draft-2026-12\.xlsx/)
  assert.equal(mobileResponse.headers.get('x-mobile-mapping-version'), MOBILE_EXPORT_MAPPING_VERSION)
  assert.equal(mobileResponse.headers.get('x-mobile-mapped-columns'), '16/26')
  assert.equal(mobileResponse.headers.get('x-mobile-pending-columns'), '10/26')
  const mobile = readXlsx(mobileResponse.bytes)
  assert.deepEqual(mobile.sheets.map((sheet) => sheet.name), ['모바일입력_초안', '매핑상태', '상세'])

  const mobileMain = sheetRows(mobile, '모바일입력_초안', 26)
  assert.deepEqual(mobileMain[0], [
    '승인일', '휴일여부', '요일', '승인번호', '승인취소 여부', '국내외구분', '가맹점명', '가맹점 사업자번호', '가맹점종류',
    '승인금액', '부가세', '부가세환급대상여부', '부가세여부', '면세여부', '불공제여부', '합계금액', '공급가액',
    '비용계정', '비용구분', '관리항목1', '관리항목값1', '관리항목2', '관리항목값2', '카드사용자', '카드사용부서', '코스트센터',
  ])
  assert.equal(mobileMain.length, 3)
  for (const row of mobileMain) assert.equal(row.length, 26)
  const mainA = mobileMain.find((row) => row[3] === '00001001')
  const mainThird = mobileMain.find((row) => row[23] === '합성직원 셋')
  assert.deepEqual(mainA, [
    '2026-12-19', null, '토', '00001001', null, null, MERCHANT_A, BUSINESS_A, null,
    22000, 2000, null, null, null, null, 22000, 14000,
    '합성 업무추진비', null, '거래처', MERCHANT_A, '계정세목', '합성 회의 다과', '합성직원 둘', FINANCE_TEAM, null,
  ])
  assert.equal(mainA![9], 22000, 'J 승인금액은 총액')
  assert.equal(mainA![10], 2000, 'K 부가세는 2,000')
  assert.equal(mainA![15], 22000, 'P 합계금액은 총액')
  assert.equal(mainA![16], 14000, 'Q 공급가액은 과세 공급가액이지 비용처리 금액 20,000이 아니다')
  assert.notEqual(mainA![16], 20000)
  assert.equal(mainA![17], '합성 업무추진비', 'R 비용계정은 SYN-EXP-02 코드가 아니라 계정 명칭')
  assert.notEqual(mainA![17], 'SYN-EXP-02')
  assert.equal(mainA![18], null, 'S 비용구분은 대기 열이라 빈칸')
  assert.deepEqual([mainA![19], mainA![20]], ['거래처', MERCHANT_A])
  assert.deepEqual([mainA![21], mainA![22]], ['계정세목', '합성 회의 다과'], 'W 는 SYN-EXP-02-01 코드가 아니라 세목 명칭')
  assert.notEqual(mainA![22], 'SYN-EXP-02-01')
  assert.deepEqual([mainA![23], mainA![24], mainA![25]], ['합성직원 둘', FINANCE_TEAM, null])

  assert.deepEqual(mainThird, [
    '2026-12-21', null, '월', null, null, null, MERCHANT_B, BUSINESS_B, null,
    5000, 0, null, null, null, null, 5000, 5000,
    null, null, '거래처', MERCHANT_B, null, null, '합성직원 셋', FINANCE_TEAM, null,
  ])
  assert.equal(mainThird![3], null, '미인식 승인번호는 빈칸')
  assert.equal(mainThird![10], 0, '실제 0원 부가세는 숫자 0')
  assert.equal(mainThird![16], 5000)

  const mobileDetail = sheetRows(mobile, '상세', 18)
  assert.deepEqual(mobileDetail[0], [
    '영수증ID', '승인일', '승인번호', '가맹점명', '사번', '사원명', '부서', '프로젝트ID',
    '동반인원', '내부동반자', '외부동반자', '총액', '부가세', '과세 공급가액', '면세 금액',
    '비용처리 금액', '비용계정코드', '계정세목코드',
  ])
  assert.equal(mobileDetail.length, 3)
  assert.deepEqual(mobileDetail.find((row) => row[0] === receiptId), [
    receiptId, '2026-12-19', '00001001', MERCHANT_A, 'A-2002', '합성직원 둘', FINANCE_TEAM, 'SYN-PRJ-002',
    2, '1001 합성직원 하나', '합성 외부인2', 22000, 2000, 14000, 6000, 20000, 'SYN-EXP-02', 'SYN-EXP-02-01',
  ])
  assert.deepEqual(mobileDetail.find((row) => row[0] === thirdId), [
    thirdId, '2026-12-21', null, MERCHANT_B, '2003', '합성직원 셋', FINANCE_TEAM, null,
    0, null, null, 5000, 0, 5000, 0, 5000, null, null,
  ])

  const mappingStatus = sheetRows(mobile, '매핑상태', 6)
  assert.equal(mappingStatus.length, 27)
  assert.deepEqual(mappingStatus[0], ['열', '헤더', '상태', '현재 출력', '검토 후보', '결정 필요 사항'])
  assert.equal(mappingStatus.filter((row) => row[2] === '확정').length, 16)
  assert.equal(mappingStatus.filter((row) => row[2] === '대기').length, 10)
  assert.deepEqual(mappingStatus.find((row) => row[0] === 'S')!.slice(0, 4), ['S', '비용구분', '대기', '빈칸'])
  assert.equal(mobileMain.some((row) => row.includes(receiptId)), false, '26열 본문에는 영수증ID가 나오지 않는다')

  // 11월로 필터하면 이동된 영수증과 12월 신규 영수증이 모두 빠진 빈 산출물이어야 한다.
  const novemberRegular = await pcClient.binary('/api/exports/receipts.xlsx?month=2026-11')
  assert.equal(novemberRegular.status, 200)
  const novemberRegularXlsx = readXlsx(novemberRegular.bytes)
  assert.deepEqual(sheetRows(novemberRegularXlsx, '요약', 9), [
    ['구분', '건수', '사번', '사원명', '부서', '총액', '비용처리 금액', '총액 미인식 건수', '비용처리 미인식 건수'],
    ['전체', 0, null, null, null, 0, 0, 0, 0],
  ])
  assert.equal(sheetRows(novemberRegularXlsx, '영수증', 18).length, 1, '11월 영수증 시트는 머리글만 남는다')

  const novemberMobile = await pcClient.binary('/api/exports/receipts-mobile-draft.xlsx?month=2026-11')
  assert.equal(novemberMobile.status, 200)
  const novemberMobileXlsx = readXlsx(novemberMobile.bytes)
  assert.equal(sheetRows(novemberMobileXlsx, '모바일입력_초안', 26).length, 1)
  assert.equal(sheetRows(novemberMobileXlsx, '상세', 18).length, 1)
  assert.equal(sheetRows(novemberMobileXlsx, '매핑상태', 6).length, 27)

  // openpyxl로도 두 12월 파일을 교차 확인한다. 번들 런타임이 없으면 이 부분만 건너뛴다.
  if (!existsSync(python)) {
    t.skip('bundled Python/openpyxl runtime is unavailable')
    return
  }
  const regularPath = join(dataDir, 'cross-device-receipts-2026-12.xlsx')
  const mobilePath = join(dataDir, 'cross-device-mobile-2026-12.xlsx')
  writeFileSync(regularPath, regularResponse.bytes)
  writeFileSync(mobilePath, mobileResponse.bytes)
  const script = [
    'import json, sys, openpyxl',
    'def book(path):',
    '    wb = openpyxl.load_workbook(path, data_only=True)',
    '    return {"sheets": wb.sheetnames, "rows": {name: [list(row) for row in wb[name].iter_rows(values_only=True)] for name in wb.sheetnames}}',
    'print(json.dumps({"regular": book(sys.argv[1]), "mobile": book(sys.argv[2])}, ensure_ascii=False))',
  ].join('\n')
  const inspected = JSON.parse(
    execFileSync(python, ['-c', script, regularPath, mobilePath], {
      encoding: 'utf8',
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    }),
  )
  assert.deepEqual(inspected.regular.sheets, ['요약', '영수증'])
  assert.deepEqual(inspected.mobile.sheets, ['모바일입력_초안', '매핑상태', '상세'])
  assert.deepEqual(plainRows(inspected.regular.rows['요약'], 9), regularSummary)
  assert.deepEqual(plainRows(inspected.regular.rows['영수증'], 18), regularReceipts)
  assert.deepEqual(plainRows(inspected.mobile.rows['모바일입력_초안'], 26), mobileMain)
  assert.deepEqual(plainRows(inspected.mobile.rows['상세'], 18), mobileDetail)

  // 9. A-2002를 삭제하면 두 12월 XLSX에서 그 id·승인번호가 사라지고 2003만 남는다.
  const deleteResult = await mobileClient.delete(`/api/receipts/${receiptId}`)
  assert.equal(deleteResult.status, 204)

  const regularAfterDelete = readXlsx((await pcClient.binary('/api/exports/receipts.xlsx?month=2026-12')).bytes)
  const regularReceiptsAfterDelete = sheetRows(regularAfterDelete, '영수증', 18)
  assert.equal(regularReceiptsAfterDelete.length, 2)
  assert.equal(regularReceiptsAfterDelete[1][0], thirdId)
  assert.equal(regularReceiptsAfterDelete.some((row) => row.includes(receiptId)), false)
  assert.equal(regularReceiptsAfterDelete.some((row) => row.includes('00001001')), false)
  assert.equal(regularReceiptsAfterDelete.some((row) => row.includes(MERCHANT_A)), false)
  assert.deepEqual(sheetRows(regularAfterDelete, '요약', 9), [
    ['구분', '건수', '사번', '사원명', '부서', '총액', '비용처리 금액', '총액 미인식 건수', '비용처리 미인식 건수'],
    ['전체', 1, null, null, null, 5000, 5000, 0, 0],
    ['개인', 1, '2003', '합성직원 셋', FINANCE_TEAM, 5000, 5000, 0, 0],
    ['부서', 1, null, null, FINANCE_TEAM, 5000, 5000, 0, 0],
  ])

  const mobileAfterDelete = readXlsx(
    (await pcClient.binary('/api/exports/receipts-mobile-draft.xlsx?month=2026-12')).bytes,
  )
  const mobileMainAfterDelete = sheetRows(mobileAfterDelete, '모바일입력_초안', 26)
  const mobileDetailAfterDelete = sheetRows(mobileAfterDelete, '상세', 18)
  assert.equal(mobileMainAfterDelete.length, 2)
  assert.equal(mobileDetailAfterDelete.length, 2)
  assert.equal(mobileDetailAfterDelete[1][0], thirdId)
  assert.equal(mobileDetailAfterDelete[1][4], '2003')
  assert.equal(mobileMainAfterDelete.some((row) => row.includes('00001001')), false)
  assert.equal(mobileMainAfterDelete.some((row) => row.includes('A-2002')), false)
  assert.equal(mobileDetailAfterDelete.some((row) => row.includes(receiptId)), false)
  assert.equal(mobileDetailAfterDelete.some((row) => row.includes('00001001')), false)
  assert.equal(mobileDetailAfterDelete.some((row) => row.includes('SYN-PRJ-002')), false, '삭제한 영수증의 프로젝트가 남지 않는다')
  assert.equal(mobileMainAfterDelete.some((row) => row[23] === '합성직원 셋'), true)
})

test('실제 0원과 미인식 null은 금액·승인번호·요약 누락 건수·XLSX 셀에서 구분된다', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'khuddak-cross-device-zero-null-'))
  const running = await boot(dataDir)
  t.after(async () => {
    await running.app.close()
    rmSync(dataDir, { recursive: true, force: true })
  })
  const { pcClient, mobileClient } = running

  const zeroResult = await mobileClient.post<{ receipt: Receipt }>('/api/receipts', THIRD_RECEIPT)
  assert.equal(zeroResult.status, 201)
  const zeroReceipt = zeroResult.body.receipt
  assert.equal(zeroReceipt.vat, 0)
  assert.equal(typeof zeroReceipt.vat, 'number')
  assert.equal(zeroReceipt.exempt, 0)
  assert.equal(zeroReceipt.expenseAmount, 5000, 'vat 0은 미인식 null이 아니므로 expenseAmount는 total 그대로 5,000')
  assert.equal(zeroReceipt.approvalNo, null)

  const missingVatResult = await pcClient.post<{ receipt: Receipt }>('/api/receipts', {
    employeeNo: '1001',
    merchantName: '합성 가맹점 C',
    businessNo: '222-33-44444',
    paidOn: '2026-12-22',
    approvalNo: null,
    total: 9000,
    taxableSupply: null,
    exempt: null,
    vat: null,
  })
  assert.equal(missingVatResult.status, 201)
  const missingVat = missingVatResult.body.receipt
  assert.equal(missingVat.employeeNo, '1001')
  assert.equal(missingVat.employeeName, '합성직원 하나')
  assert.equal(missingVat.department, '합성개발1팀')
  assert.equal(missingVat.total, 9000)
  assert.equal(missingVat.vat, null)
  assert.equal(missingVat.expenseAmount, null, 'vat이 null이면 expenseAmount도 null이며 0으로 바꾸지 않는다')
  assert.equal(missingVat.approvalNo, null)

  const missingTotalResult = await mobileClient.post<{ receipt: Receipt }>('/api/receipts', {
    employeeNo: '1001',
    merchantName: '합성 가맹점 D',
    businessNo: '333-44-55555',
    paidOn: '2026-12-23',
    approvalNo: '00001002',
    total: null,
    taxableSupply: null,
    exempt: null,
    vat: null,
  })
  assert.equal(missingTotalResult.status, 201)
  const missingTotal = missingTotalResult.body.receipt
  assert.equal(missingTotal.total, null)
  assert.equal(missingTotal.vat, null)
  assert.equal(missingTotal.expenseAmount, null)
  assert.equal(missingTotal.approvalNo, '00001002')
  assert.equal(typeof missingTotal.approvalNo, 'string')

  const summary = await pcClient.get<Summary>('/api/summary?month=2026-12')
  assert.equal(summary.status, 200)
  assert.deepEqual(summary.body.total, {
    receiptCount: 3,
    totalAmount: 14000,
    expenseAmount: 5000,
    missingTotalCount: 1,
    missingExpenseCount: 2,
  })
  assert.equal(summary.body.byEmployee.length, 2)
  assert.deepEqual(summary.body.byEmployee.find((item) => item.employeeNo === '2003'), {
    ...zeroAggregate(),
    count: 1,
    totalAmount: 5000,
    expenseAmount: 5000,
    employeeNo: '2003',
    employeeNormalized: '2003',
    employeeName: '합성직원 셋',
    department: FINANCE_TEAM,
  })
  assert.deepEqual(summary.body.byEmployee.find((item) => item.employeeNo === '1001'), {
    ...zeroAggregate(),
    count: 2,
    totalAmount: 9000,
    expenseAmount: 0,
    missingTotalCount: 1,
    missingExpenseCount: 2,
    employeeNo: '1001',
    employeeNormalized: '1001',
    employeeName: '합성직원 하나',
    department: '합성개발1팀',
  })
  assert.equal(summary.body.byDepartment.length, 2)
  assert.deepEqual(summary.body.byDepartment.find((item) => item.department === '합성개발1팀'), {
    ...zeroAggregate(),
    count: 2,
    totalAmount: 9000,
    expenseAmount: 0,
    missingTotalCount: 1,
    missingExpenseCount: 2,
    department: '합성개발1팀',
  })
  assert.deepEqual(summary.body.byDepartment.find((item) => item.department === FINANCE_TEAM), {
    ...zeroAggregate(),
    count: 1,
    totalAmount: 5000,
    expenseAmount: 5000,
    department: FINANCE_TEAM,
  })

  const mobile = readXlsx((await pcClient.binary('/api/exports/receipts-mobile-draft.xlsx?month=2026-12')).bytes)
  const main = sheetRows(mobile, '모바일입력_초안', 26)
  assert.equal(main.length, 4)
  const zeroMain = main.find((row) => row[23] === '합성직원 셋')
  const missingVatMain = main.find((row) => row[6] === '합성 가맹점 C')
  const missingTotalMain = main.find((row) => row[6] === '합성 가맹점 D')
  assert.deepEqual([zeroMain![9], zeroMain![10], zeroMain![15], zeroMain![16]], [5000, 0, 5000, 5000])
  assert.deepEqual([missingVatMain![9], missingVatMain![10], missingVatMain![15], missingVatMain![16]], [9000, null, 9000, null])
  assert.deepEqual([missingTotalMain![9], missingTotalMain![10], missingTotalMain![15], missingTotalMain![16]], [null, null, null, null])
  assert.equal(missingTotalMain![3], '00001002', '문자열 승인번호의 앞자리 0을 보존한다')
  assert.equal(zeroMain![3], null)

  const detail = sheetRows(mobile, '상세', 18)
  assert.equal(detail.length, 4)
  const zeroDetail = detail.find((row) => row[0] === zeroReceipt.id)
  const missingVatDetail = detail.find((row) => row[0] === missingVat.id)
  const missingTotalDetail = detail.find((row) => row[0] === missingTotal.id)
  assert.deepEqual([zeroDetail![11], zeroDetail![12], zeroDetail![15]], [5000, 0, 5000])
  assert.deepEqual([missingVatDetail![11], missingVatDetail![12], missingVatDetail![13], missingVatDetail![15]], [9000, null, null, null])
  assert.deepEqual([missingTotalDetail![11], missingTotalDetail![12], missingTotalDetail![13], missingTotalDetail![15]], [null, null, null, null])

  const regular = readXlsx((await pcClient.binary('/api/exports/receipts.xlsx?month=2026-12')).bytes)
  const regularSummary = sheetRows(regular, '요약', 9)
  assert.deepEqual(regularSummary[1], ['전체', 3, null, null, null, 14000, 5000, 1, 2])
  const person = regularSummary.find(row => row[0] === '개인' && row[2] === '1001')
  const team = regularSummary.find(row => row[0] === '부서' && row[4] === '합성개발1팀')
  assert.deepEqual(person?.slice(5), [9000, null, 1, 2])
  assert.deepEqual(team?.slice(5), [9000, null, 1, 2])
  const personal = readXlsx((await pcClient.binary('/api/exports/receipts.xlsx?month=2026-12&employeeNo=1001')).bytes)
  assert.deepEqual(sheetRows(personal, '요약', 9)[1].slice(5), [9000, null, 1, 2])
  const regularReceipts = sheetRows(regular, '영수증', 18)
  const zeroRegular = regularReceipts.find((row) => row[0] === zeroReceipt.id)
  const missingVatRegular = regularReceipts.find((row) => row[0] === missingVat.id)
  const missingTotalRegular = regularReceipts.find((row) => row[0] === missingTotal.id)
  assert.deepEqual([zeroRegular![8], zeroRegular![9], zeroRegular![7]], [0, 5000, 0])
  assert.deepEqual([missingVatRegular![8], missingVatRegular![9], missingVatRegular![6]], [null, null, null])
  assert.deepEqual([missingTotalRegular![5], missingTotalRegular![8], missingTotalRegular![9]], [null, null, null])
  assert.equal(missingTotalRegular![4], '00001002')
})
