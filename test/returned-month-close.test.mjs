import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createService } from '../integration/app.ts'
import { readXlsx } from '../server/src/xlsx-reader.ts'

const A_NO = 'A-2002'
const B_NO = '2003'
const A_NORMALIZED = 'A2002'
const A_NAME = '합성직원 둘'
const B_NAME = '합성직원 셋'
const DEPARTMENT = '합성재무팀'
const A_MERCHANT = '가상문구점 A'
const B_MERCHANT = '가상찻집 B'
const EXTERNAL_COMPANION = '가상 외부 동반자 A1'
const RETURN_REASON = '증빙 금액을 확인해 주세요: 12월 사용 내역으로 정정해 다시 제출해 주세요.'
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==',
  'base64',
)

const bInput = {
  employeeNo: B_NO,
  merchantName: B_MERCHANT,
  businessNo: '111-22-33333',
  paidOn: '2026-11-30',
  approvalNo: '00002003',
  total: 4400,
  taxableSupply: 4000,
  exempt: 0,
  vat: 400,
  purposeAccount: 'SYN-EXP-01',
  purposeSubAccount: 'SYN-EXP-01-02',
  projectId: 'SYN-PRJ-001',
  companions: [],
}

const aInput = {
  employeeNo: A_NO,
  merchantName: A_MERCHANT,
  businessNo: '000-00-00000',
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
    { type: 'internal', employeeNo: B_NO },
    { type: 'external', name: EXTERNAL_COMPANION },
  ],
}

const aCorrection = {
  paidOn: '2026-12-19',
  total: 22000,
  taxableSupply: 14000,
  exempt: 6000,
  vat: 2000,
  purposeAccount: 'SYN-EXP-02',
  purposeSubAccount: 'SYN-EXP-02-01',
  projectId: 'SYN-PRJ-002',
  companions: [{ type: 'external', name: EXTERNAL_COMPANION }],
}

const json = (body, method = 'POST', headers = {}) => ({
  method,
  headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(body),
})
const post = (body) => json(body)
const decision = (body) => post(body)
const patch = (body, version) => json(body, 'PATCH', { 'X-Receipt-Version': String(version) })
const remove = (version) => ({ method: 'DELETE', headers: { 'X-Receipt-Version': String(version) } })
const multipartReceipt = (metadata, image, fileName) => {
  const body = new FormData()
  body.set('metadata', JSON.stringify(metadata))
  body.set('image', new Blob([image], { type: 'image/png' }), fileName)
  return { method: 'POST', body }
}

async function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'khuddak-returned-month-close-'))
  const codes = {
    admin: randomUUID(),
    employees: { [A_NO]: randomUUID(), [B_NO]: randomUUID() },
  }
  let service = null
  let base = ''

  async function start() {
    service = createService({ dataDir, codes, env: { KHUDDAK_PROFILE: 'local' } })
    base = 'http://127.0.0.1:' + (await service.listen(0)) + '/api'
  }

  await start()
  t.after(async () => {
    await service?.close()
    rmSync(dataDir, { recursive: true, force: true })
  })

  const anonymous = (path, init = {}) =>
    fetch(base + path, { ...init, redirect: 'error', signal: AbortSignal.timeout(5000) })

  const session = (cookie) => async (path, init = {}, expected = 200) => {
    const response = await fetch(base + path, {
      ...init,
      headers: { ...init.headers, cookie },
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    })
    const allowed = Array.isArray(expected) ? expected : [expected]
    if (!allowed.includes(response.status)) {
      const text = await response.text()
      assert.fail(
        `${init.method ?? 'GET'} ${path} → ${response.status}, expected ${allowed.join('/')}: ${text}`,
      )
    }
    return response
  }

  async function login(employeeNo) {
    const identity = employeeNo
      ? { role: 'employee', employeeNo, code: codes.employees[employeeNo] }
      : { role: 'admin', code: codes.admin }
    const response = await anonymous('/session', json(identity))
    assert.equal(response.status, 200)
    const { user } = await response.json()
    assert.equal(user.role, identity.role)
    if (employeeNo) assert.equal(user.employeeNo, employeeNo)
    const cookie = response.headers.get('set-cookie')?.split(';')[0]
    assert.ok(cookie)
    return session(cookie)
  }

  async function restart() {
    await service.close()
    service = null
    await start()
  }

  return { login, restart, current: () => service }
}

async function receiptOf(response) {
  const body = await response.json()
  assert.ok(body.receipt, `영수증 응답이 없습니다: ${JSON.stringify(body)}`)
  return body.receipt
}

async function expectError(response, code) {
  const body = await response.json()
  assert.equal(body.error?.code, code)
  assert.equal(body.receipt, undefined)
  return body.error
}

async function detail(client, id) {
  return receiptOf(await client('/receipts/' + id))
}

function assertWorkflow(receipt, state, version, reason = null) {
  assert.equal(receipt.workflow.state, state)
  assert.equal(receipt.workflow.version, version)
  assert.equal(receipt.workflow.reason, reason)
  assert.ok(Number.isFinite(Date.parse(receipt.workflow.updatedAt)))
}

async function summaryOf(client, query) {
  return (await client('/summary' + query)).json()
}

function expectedSummary(expected) {
  const totalAmount = expected.reduce((sum, receipt) => sum + (receipt.total ?? 0), 0)
  const expenseAmount = expected.reduce((sum, receipt) => sum + (receipt.expenseAmount ?? 0), 0)
  const total = {
    receiptCount: expected.length,
    totalAmount,
    expenseAmount,
    missingTotalCount: expected.filter((receipt) => receipt.total === null).length,
    missingExpenseCount: expected.filter((receipt) => receipt.expenseAmount === null).length,
  }

  const employees = new Map()
  for (const receipt of expected) {
    const key = receipt.employeeNormalized
    const row = employees.get(key) ?? {
      count: 0,
      totalAmount: 0,
      expenseAmount: 0,
      missingTotalCount: 0,
      missingExpenseCount: 0,
      employeeNo: receipt.employeeNo,
      employeeNormalized: receipt.employeeNormalized,
      employeeName: receipt.employeeName,
      department: receipt.department,
    }
    row.count += 1
    if (receipt.total === null) row.missingTotalCount += 1
    else row.totalAmount += receipt.total
    if (receipt.expenseAmount === null) row.missingExpenseCount += 1
    else row.expenseAmount += receipt.expenseAmount
    employees.set(key, row)
  }

  const departments = new Map()
  for (const receipt of expected) {
    const row = departments.get(receipt.department) ?? {
      count: 0,
      totalAmount: 0,
      expenseAmount: 0,
      missingTotalCount: 0,
      missingExpenseCount: 0,
      department: receipt.department,
    }
    row.count += 1
    if (receipt.total === null) row.missingTotalCount += 1
    else row.totalAmount += receipt.total
    if (receipt.expenseAmount === null) row.missingExpenseCount += 1
    else row.expenseAmount += receipt.expenseAmount
    departments.set(receipt.department, row)
  }

  return {
    total,
    byEmployee: [...employees.values()].sort((left, right) =>
      left.employeeNo.localeCompare(right.employeeNo),
    ),
    byDepartment: [...departments.values()].sort((left, right) =>
      left.department.localeCompare(right.department),
    ),
  }
}

function assertSummary(actual, expected) {
  const wanted = expectedSummary(expected)
  assert.deepEqual(actual.total, wanted.total)
  assert.deepEqual(actual.byEmployee, wanted.byEmployee)
  assert.deepEqual(actual.byDepartment, wanted.byDepartment)
}

const pad = (row, width) => Array.from({ length: width }, (_, index) => row?.[index] ?? null)

function sheetValues(workbook, name) {
  const sheet = workbook.sheets.find((candidate) => candidate.name === name)
  assert.ok(sheet, `${name} 시트가 필요합니다.`)
  return sheet.rows.map((row) => row.map((cell) => cell.value))
}

const REGULAR_HEADERS = [
  '영수증ID', '승인일', '가맹점명', '사업자번호', '승인번호', '총액',
  '과세 공급가액', '면세 금액', '부가세', '비용처리 금액', '사번', '사원명',
  '부서', '프로젝트ID', '동반인원', '계정과목', '세부계정', '이미지파일',
]
const SUMMARY_HEADERS = [
  '구분', '건수', '사번', '사원명', '부서', '총액', '비용처리 금액',
  '총액 미인식 건수', '비용처리 미인식 건수',
]
const MOBILE_HEADERS = [
  '승인일', '휴일여부', '요일', '승인번호', '승인취소 여부', '국내외구분',
  '가맹점명', '가맹점 사업자번호', '가맹점종류', '승인금액', '부가세',
  '부가세환급대상여부', '부가세여부', '면세여부', '불공제여부', '합계금액',
  '공급가액', '비용계정', '비용구분', '관리항목1', '관리항목값1',
  '관리항목2', '관리항목값2', '카드사용자', '카드사용부서', '코스트센터',
]
const MOBILE_DETAIL_HEADERS = [
  '영수증ID', '승인일', '승인번호', '가맹점명', '사번', '사원명', '부서',
  '프로젝트ID', '동반인원', '내부동반자', '외부동반자', '총액', '부가세',
  '과세 공급가액', '면세 금액', '비용처리 금액', '비용계정코드', '계정세목코드',
]

function expectedRegularSummaryRows(expected) {
  const summary = expectedSummary(expected)
  return [
    SUMMARY_HEADERS,
    [
      '전체', summary.total.receiptCount, null, null, null,
      summary.total.totalAmount, summary.total.expenseAmount,
      summary.total.missingTotalCount, summary.total.missingExpenseCount,
    ],
    ...summary.byEmployee.map((row) => [
      '개인', row.count, row.employeeNo, row.employeeName, row.department,
      row.totalAmount, row.expenseAmount, row.missingTotalCount, row.missingExpenseCount,
    ]),
    ...summary.byDepartment.map((row) => [
      '부서', row.count, null, null, row.department,
      row.totalAmount, row.expenseAmount, row.missingTotalCount, row.missingExpenseCount,
    ]),
  ]
}

function expectedRegularRow(receipt) {
  return [
    receipt.id,
    receipt.paidOn,
    receipt.merchantName,
    receipt.businessNo,
    receipt.approvalNo,
    receipt.total,
    receipt.taxableSupply,
    receipt.exempt,
    receipt.vat,
    receipt.expenseAmount,
    receipt.employeeNo,
    receipt.employeeName,
    receipt.department,
    receipt.projectId,
    receipt.totalCompanions,
    receipt.purposeAccount,
    receipt.purposeSubAccount,
    receipt.image?.originalName ?? null,
  ]
}

function weekday(paidOn) {
  const [year, month, day] = paidOn.split('-').map(Number)
  return ['일', '월', '화', '수', '목', '금', '토'][new Date(Date.UTC(year, month - 1, day)).getUTCDay()]
}

function expectedMobileRow(receipt) {
  const accountNames = receipt.purposeAccount === 'SYN-EXP-02'
    ? ['합성 업무추진비', '합성 회의 다과']
    : ['합성 소모품비', '합성 소모품']
  return [
    receipt.paidOn,
    null,
    weekday(receipt.paidOn),
    receipt.approvalNo,
    null,
    null,
    receipt.merchantName,
    receipt.businessNo,
    null,
    receipt.total,
    receipt.vat,
    null,
    null,
    null,
    null,
    receipt.total,
    receipt.taxableSupply,
    accountNames[0],
    null,
    receipt.merchantName ? '거래처' : null,
    receipt.merchantName || null,
    receipt.purposeSubAccount ? '계정세목' : null,
    accountNames[1],
    receipt.employeeName,
    receipt.department,
    null,
  ]
}

function expectedDetailRow(receipt) {
  const internal = receipt.companions
    .filter((companion) => companion.type === 'internal')
    .map((companion) => `${companion.employeeNo} ${companion.name}`.trim())
    .join('; ') || null
  const external = receipt.companions
    .filter((companion) => companion.type === 'external')
    .map((companion) => companion.name)
    .join('; ') || null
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

async function verifyExports(client, query, expected, forbidden) {
  const regularResponse = await client('/exports/receipts.xlsx' + query)
  assert.match(regularResponse.headers.get('content-type') ?? '', /spreadsheetml\.sheet/)
  const regularBook = readXlsx(Buffer.from(await regularResponse.arrayBuffer()))
  assert.deepEqual(regularBook.sheets.map((sheet) => sheet.name), ['요약', '영수증'])
  assert.deepEqual(sheetValues(regularBook, '요약'), expectedRegularSummaryRows(expected))
  const regularRows = sheetValues(regularBook, '영수증')
  assert.deepEqual(regularRows[0], REGULAR_HEADERS)
  assert.deepEqual(
    regularRows.slice(1).map((row) => pad(row, REGULAR_HEADERS.length)),
    expected.map(expectedRegularRow),
  )

  const mobileResponse = await client('/exports/receipts-mobile-draft.xlsx' + query)
  assert.match(mobileResponse.headers.get('content-type') ?? '', /spreadsheetml\.sheet/)
  assert.equal(mobileResponse.headers.get('x-mobile-mapping-version'), 'mapping-2026-12-19-v3')
  assert.equal(mobileResponse.headers.get('x-mobile-mapped-columns'), '16/26')
  assert.equal(mobileResponse.headers.get('x-mobile-pending-columns'), '10/26')
  const mobileBook = readXlsx(Buffer.from(await mobileResponse.arrayBuffer()))
  assert.deepEqual(
    mobileBook.sheets.map((sheet) => sheet.name),
    ['모바일입력_초안', '매핑상태', '상세'],
  )
  const mobileRows = sheetValues(mobileBook, '모바일입력_초안')
  assert.deepEqual(mobileRows[0], MOBILE_HEADERS)
  assert.equal(mobileRows[0].length, 26)
  assert.deepEqual(
    mobileRows.slice(1).map((row) => pad(row, MOBILE_HEADERS.length)),
    expected.map(expectedMobileRow),
  )
  const mappingRows = sheetValues(mobileBook, '매핑상태')
  assert.equal(mappingRows.length, 27)
  assert.deepEqual(mappingRows[0], ['열', '헤더', '상태', '현재 출력', '검토 후보', '결정 필요 사항'])
  assert.deepEqual(mappingRows.slice(1).map((row) => row[0]), [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'])
  assert.equal(mappingRows.slice(1).filter((row) => row[2] === '확정').length, 16)
  assert.equal(mappingRows.slice(1).filter((row) => row[2] === '대기').length, 10)
  const detailRows = sheetValues(mobileBook, '상세')
  assert.deepEqual(detailRows[0], MOBILE_DETAIL_HEADERS)
  assert.deepEqual(
    detailRows.slice(1).map((row) => pad(row, MOBILE_DETAIL_HEADERS.length)),
    expected.map(expectedDetailRow),
  )

  const contents = JSON.stringify([regularBook.sheets, mobileBook.sheets])
  for (const secret of forbidden) {
    assert.ok(!contents.includes(secret), `내보내기에 다른 사원 정보가 포함됐습니다: ${secret}`)
  }
}

test('보완된 영수증을 11월에서 12월로 정정·재제출·승인 후 월별 집계, 엑셀, 이력이 재시작에도 유지된다', async (t) => {
  const { login, restart, current } = await fixture(t)
  const startedAt = Date.now()

  // 1. 관리자·A(PC/모바일)·B는 서로 다른 로그인 세션을 사용한다.
  const admin = await login()
  const aPc = await login(A_NO)
  const aMobile = await login(A_NO)
  const bDevice = await login(B_NO)

  // 2. B는 11월 영수증을 제출하고 이후 수정하지 않는다.
  const b = await receiptOf(await bDevice('/receipts', post(bInput), 201))
  assert.equal(b.employeeNo, B_NO)
  assert.equal(b.employeeNormalized, B_NO)
  assert.equal(b.employeeName, B_NAME)
  assert.equal(b.department, DEPARTMENT)
  assert.equal(b.paidOn, '2026-11-30')
  assert.equal(b.approvalNo, '00002003')
  assert.deepEqual(
    [b.total, b.taxableSupply, b.exempt, b.vat, b.expenseAmount],
    [4400, 4000, 0, 400, 4000],
  )
  assertWorkflow(b, 'submitted', 1)

  // 3. A가 11월 영수증을 사진과 함께 등록한다.
  const a = await receiptOf(
    await aPc('/receipts', multipartReceipt(aInput, PNG, 'a-nov.png'), 201),
  )
  assert.equal(a.employeeNo, A_NO)
  assert.equal(a.employeeName, A_NAME)
  assert.equal(a.department, DEPARTMENT)
  assert.equal(a.paidOn, '2026-11-28')
  assert.equal(a.approvalNo, '00001001')
  assert.deepEqual(
    [a.total, a.taxableSupply, a.exempt, a.vat, a.expenseAmount],
    [16000, 10000, 5000, 1000, 15000],
  )
  assert.deepEqual(
    [a.purposeAccount, a.purposeSubAccount, a.projectId, a.totalCompanions],
    ['SYN-EXP-01', 'SYN-EXP-01-01', 'SYN-PRJ-001', 2],
  )
  assert.deepEqual(a.companions, [
    {
      type: 'internal',
      employeeNo: B_NO,
      normalizedEmployeeNo: B_NO,
      name: B_NAME,
      department: DEPARTMENT,
    },
    { type: 'external', name: EXTERNAL_COMPANION },
  ])
  assert.equal(a.image?.originalName, 'a-nov.png')
  assert.equal(a.image?.mime, 'image/png')
  assertWorkflow(a, 'submitted', 1)
  assert.deepEqual(await detail(aMobile, a.id), a)
  const initialImage = await aMobile('/receipts/' + a.id + '/image')
  assert.equal(initialImage.headers.get('content-type'), 'image/png')
  assert.deepEqual(Buffer.from(await initialImage.arrayBuffer()), PNG)

  // 4. 관리자가 보완 요청하면 A의 모든 기기에서 최신 상태와 사유를 확인한다.
  const aPath = '/receipts/' + a.id
  const aDecision = aPath + '/decision'
  const returned = await receiptOf(
    await admin(aDecision, decision({ action: 'return', reason: RETURN_REASON, version: 1 })),
  )
  assertWorkflow(returned, 'returned', 2, RETURN_REASON)
  assert.deepEqual(await detail(aPc, a.id), returned)
  assert.deepEqual(await detail(aMobile, a.id), returned)
  const hiddenFromB = await bDevice(aPath, {}, 404)
  const hiddenText = await hiddenFromB.text()
  assert.ok(!hiddenText.includes(RETURN_REASON))
  assert.ok(!hiddenText.includes(a.id))

  // 5. A가 모바일에서 12월 사용분으로 정정하고 외부 동반자 1명만 남긴다.
  const corrected = await receiptOf(await aMobile(aPath, patch(aCorrection, 2)))
  assert.equal(corrected.paidOn, '2026-12-19')
  assert.equal(corrected.approvalNo, '00001001')
  assert.equal(corrected.merchantName, A_MERCHANT)
  assert.equal(corrected.businessNo, '000-00-00000')
  assert.deepEqual(
    [corrected.total, corrected.taxableSupply, corrected.exempt, corrected.vat, corrected.expenseAmount],
    [22000, 14000, 6000, 2000, 20000],
  )
  assert.deepEqual(
    [corrected.purposeAccount, corrected.purposeSubAccount, corrected.projectId, corrected.totalCompanions],
    ['SYN-EXP-02', 'SYN-EXP-02-01', 'SYN-PRJ-002', 1],
  )
  assert.deepEqual(corrected.companions, [{ type: 'external', name: EXTERNAL_COMPANION }])
  assert.equal(corrected.employeeNo, A_NO)
  assert.equal(corrected.image?.originalName, 'a-nov.png')
  assertWorkflow(corrected, 'submitted', 3)
  assert.deepEqual(await detail(aPc, a.id), corrected)

  // 6. 이전 버전의 승인·보완·수정·삭제는 모두 거절되고 현재 버전은 그대로다.
  await expectError(
    await admin(aDecision, decision({ action: 'approve', version: 2 }), 409),
    'STALE_RECEIPT',
  )
  await expectError(
    await admin(
      aDecision,
      decision({ action: 'return', reason: '이미 지난 보완 요청', version: 2 }),
      409,
    ),
    'STALE_RECEIPT',
  )
  await expectError(
    await aPc(aPath, patch({ total: 21000 }, 2), 409),
    'STALE_RECEIPT',
  )
  await expectError(
    await aPc(aPath, remove(2), 409),
    'STALE_RECEIPT',
  )
  for (const client of [aPc, aMobile, admin]) {
    assert.deepEqual(await detail(client, a.id), corrected)
  }

  // 7. 승인 후에는 다시 수정·삭제하거나 중복 승인할 수 없다.
  const approved = await receiptOf(
    await admin(aDecision, decision({ action: 'approve', version: 3 })),
  )
  assertWorkflow(approved, 'approved', 4)
  assert.deepEqual(await detail(aPc, a.id), approved)
  assert.deepEqual(await detail(aMobile, a.id), approved)
  await expectError(await aPc(aPath, patch({ total: 23000 }, 4), 409), 'RECEIPT_APPROVED')
  await expectError(await aMobile(aPath, remove(4), 409), 'RECEIPT_APPROVED')
  await expectError(
    await admin(aDecision, decision({ action: 'approve', version: 4 }), 409),
    'DECISION_CONFLICT',
  )
  for (const client of [aPc, aMobile, admin]) {
    assert.deepEqual(await detail(client, a.id), approved)
  }

  const bSecrets = [b.id, B_MERCHANT, '00002003']
  const aSecrets = [a.id, A_MERCHANT, '00001001', RETURN_REASON]
  const staleASecrets = [
    ...bSecrets,
    'SYN-EXP-01',
    'SYN-PRJ-001',
    '2026-11-28',
    '합성 소모품비',
    '합성 사무용품',
    B_NAME,
  ]

  async function verifyMonthViews(adminClient, aClient, bClient) {
    // 8. 11월에는 B만, 12월에는 정정된 A만 남는다. 동일 부서라 부서 집계도 한 건이다.
    const november = await summaryOf(adminClient, '?month=2026-11')
    assertSummary(november, [b])
    assert.deepEqual(november.total, {
      receiptCount: 1,
      totalAmount: 4400,
      expenseAmount: 4000,
      missingTotalCount: 0,
      missingExpenseCount: 0,
    })
    assert.deepEqual(november.byEmployee, [{
      count: 1,
      totalAmount: 4400,
      expenseAmount: 4000,
      missingTotalCount: 0,
      missingExpenseCount: 0,
      employeeNo: B_NO,
      employeeNormalized: B_NO,
      employeeName: B_NAME,
      department: DEPARTMENT,
    }])
    assert.deepEqual(november.byDepartment, [{
      count: 1,
      totalAmount: 4400,
      expenseAmount: 4000,
      missingTotalCount: 0,
      missingExpenseCount: 0,
      department: DEPARTMENT,
    }])

    const december = await summaryOf(adminClient, '?month=2026-12')
    assertSummary(december, [approved])
    assert.deepEqual(december.total, {
      receiptCount: 1,
      totalAmount: 22000,
      expenseAmount: 20000,
      missingTotalCount: 0,
      missingExpenseCount: 0,
    })
    assert.deepEqual(december.byEmployee, [{
      count: 1,
      totalAmount: 22000,
      expenseAmount: 20000,
      missingTotalCount: 0,
      missingExpenseCount: 0,
      employeeNo: A_NO,
      employeeNormalized: A_NORMALIZED,
      employeeName: A_NAME,
      department: DEPARTMENT,
    }])
    assert.deepEqual(december.byDepartment, [{
      count: 1,
      totalAmount: 22000,
      expenseAmount: 20000,
      missingTotalCount: 0,
      missingExpenseCount: 0,
      department: DEPARTMENT,
    }])

    assertSummary(await summaryOf(aClient, '?month=2026-11'), [])
    assertSummary(await summaryOf(aClient, '?month=2026-12'), [approved])
    assertSummary(await summaryOf(bClient, '?month=2026-11'), [b])
    assertSummary(await summaryOf(bClient, '?month=2026-12'), [])

    const novemberByB = await summaryOf(adminClient, '?month=2026-11&employeeNo=2003')
    assertSummary(novemberByB, [b])
    assert.equal(novemberByB.filters.employeeNo, B_NO)
    const novemberByA = await summaryOf(adminClient, '?month=2026-11&employeeNo=A-2002')
    assertSummary(novemberByA, [])
    assert.equal(novemberByA.filters.employeeNo, A_NORMALIZED)
    assertSummary(await summaryOf(adminClient, '?month=2026-12&employeeNo=A-2002'), [approved])
    assertSummary(await summaryOf(adminClient, '?month=2026-12&employeeNo=2003'), [])
    const departmentQuery = '&department=' + encodeURIComponent(DEPARTMENT)
    assertSummary(await summaryOf(adminClient, '?month=2026-11' + departmentQuery), [b])
    assertSummary(await summaryOf(adminClient, '?month=2026-12' + departmentQuery), [approved])

    // B의 내역은 처음 제출한 그대로이고, A와 B는 서로의 내역을 볼 수 없다.
    assert.deepEqual(await detail(bClient, b.id), b)
    assert.deepEqual(await detail(adminClient, b.id), b)
    assert.deepEqual((await (await bClient('/receipts?month=2026-11')).json()).items, [b])
    assert.deepEqual((await (await bClient('/receipts?month=2026-12')).json()).items, [])
    assert.deepEqual((await (await aClient('/receipts?month=2026-11')).json()).items, [])
    assert.deepEqual((await (await aClient('/receipts?month=2026-12')).json()).items, [approved])
    await expectError(await bClient(aPath, {}, 404), 'NOT_FOUND')
    await expectError(await aClient('/receipts/' + b.id, {}, 404), 'NOT_FOUND')
    await expectError(await bClient('/receipts/' + a.id + '/image', {}, 404), 'NOT_FOUND')

    // 9. 11·12월 엑셀은 일반 통합본과 모바일 초안의 값·매핑 상태가 모두 일치해야 한다.
    await verifyExports(adminClient, '?month=2026-11', [b], aSecrets)
    await verifyExports(adminClient, '?month=2026-12', [approved], staleASecrets)
    await verifyExports(aClient, '?month=2026-11', [], [...bSecrets, ...aSecrets])
    await verifyExports(adminClient, '?month=2026-12' + departmentQuery, [approved], staleASecrets)
    await verifyExports(aClient, '?month=2026-12', [approved], [...bSecrets, ...staleASecrets])
    await verifyExports(bClient, '?month=2026-11', [b], aSecrets)
    await verifyExports(bClient, '?month=2026-12', [], aSecrets)
  }

  await verifyMonthViews(admin, aPc, bDevice)

  // 10. 서버를 재시작하면 세션은 사라지고 저장 데이터·집계·엑셀·결정 이력은 유지된다.
  await restart()
  for (const oldClient of [admin, aPc, aMobile, bDevice]) {
    await expectError(await oldClient('/receipts', {}, 401), 'AUTH')
  }

  const newAdmin = await login()
  const newA = await login(A_NO)
  const newB = await login(B_NO)
  assert.deepEqual(await detail(newA, a.id), approved)
  assert.deepEqual(await detail(newAdmin, a.id), approved)
  assert.deepEqual(await detail(newB, b.id), b)
  const restoredImage = await newA('/receipts/' + a.id + '/image')
  assert.equal(restoredImage.headers.get('content-type'), 'image/png')
  assert.deepEqual(Buffer.from(await restoredImage.arrayBuffer()), PNG)
  await verifyMonthViews(newAdmin, newA, newB)

  const history = current().store.listReceiptWorkflow(a.id)
  assert.equal(history.length, 4)
  assert.deepEqual(
    history.map(({ state, version, reason }) => ({ state, version, reason })),
    [
      { state: 'submitted', version: 1, reason: null },
      { state: 'returned', version: 2, reason: RETURN_REASON },
      { state: 'submitted', version: 3, reason: null },
      { state: 'approved', version: 4, reason: null },
    ],
  )
  for (const [index, event] of history.entries()) {
    assert.deepEqual(Object.keys(event).sort(), ['reason', 'state', 'updatedAt', 'version'])
    assert.equal(typeof event.updatedAt, 'string')
    assert.equal(new Date(event.updatedAt).toISOString(), event.updatedAt)
    const timestamp = Date.parse(event.updatedAt)
    assert.ok(timestamp >= startedAt && timestamp <= Date.now())
    if (index > 0) assert.ok(timestamp >= Date.parse(history[index - 1].updatedAt))
  }
  assert.equal(history[0].updatedAt, a.createdAt)
  assert.equal(history[1].updatedAt, returned.workflow.updatedAt)
  assert.equal(history[2].updatedAt, corrected.updatedAt)
  assert.equal(history[3].updatedAt, approved.workflow.updatedAt)
  assert.equal(history[2].reason, null)
  assert.equal(history[3].reason, null)

  const bHistory = current().store.listReceiptWorkflow(b.id)
  assert.equal(bHistory.length, 1)
  assert.deepEqual(Object.keys(bHistory[0]).sort(), ['reason', 'state', 'updatedAt', 'version'])
  assert.deepEqual(
    { state: bHistory[0].state, version: bHistory[0].version, reason: bHistory[0].reason },
    { state: 'submitted', version: 1, reason: null },
  )
  assert.equal(bHistory[0].updatedAt, b.createdAt)
})
