import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/app.ts'
import { readXlsx } from '../src/xlsx-reader.ts'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

async function start(t: { after(fn: () => void): void }) {
  const dataDir = mkdtempSync(join(tmpdir(), 'khuddak-views-'))
  const app = createApp({
    dataDir,
    scope: (request) => {
      const employeeNo = request.headers['x-test-employee']
      if (typeof employeeNo === 'string' && employeeNo.trim()) {
        return { role: 'employee', employeeNo: employeeNo.trim() }
      }
      return { role: 'admin' }
    },
  })
  const port = await app.listen(0, '127.0.0.1')
  const baseUrl = `http://127.0.0.1:${port}/api`
  t.after(async () => {
    await app.close()
    rmSync(dataDir, { recursive: true, force: true })
  })
  return { dataDir, baseUrl, app }
}

async function create(
  baseUrl: string,
  payload: Record<string, unknown>,
  employee: string | null = null,
  idempotencyKey?: string,
) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (employee) headers['x-test-employee'] = employee
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey
  const response = await fetch(baseUrl + '/receipts', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  })
  return { status: response.status, body: (await response.json()) as any }
}

async function get(baseUrl: string, path: string, employee: string | null = null) {
  const response = await fetch(baseUrl + path, {
    headers: employee ? { 'x-test-employee': employee } : {},
  })
  return { status: response.status, response }
}

async function getJson(baseUrl: string, path: string, employee: string | null = null) {
  const { status, response } = await get(baseUrl, path, employee)
  return { status, body: (await response.json()) as any }
}

function sample(index: number, overrides: Record<string, unknown> = {}) {
  return {
    employeeNo: '1001',
    merchantName: `합성 가맹점 ${index}`,
    businessNo: `000-00-0000${index}`,
    paidOn: `2026-12-${String(10 + index).padStart(2, '0')}`,
    approvalNo: String(91000000 + index),
    total: 10000 + index * 1000,
    taxableSupply: 6000 + index * 500,
    exempt: 2000,
    vat: 1000,
    purposeAccount: 'SYN-EXP-01',
    purposeSubAccount: 'SYN-EXP-01-01',
    projectId: 'SYN-PRJ-001',
    ...overrides,
  }
}

function rows(book: ReturnType<typeof readXlsx>, sheetName: string) {
  const sheet = book.sheets.find((candidate) => candidate.name === sheetName)
  assert.ok(sheet, `시트가 필요합니다: ${sheetName}`)
  return sheet.rows.map((row) => row.map((cell) => cell.value))
}

test('상태·정산액을 구분하고 전체/승인/미정산/현재 조건 엑셀과 26열 샘플 35값을 유지한다', async (t) => {
  const { baseUrl, app } = await start(t)
  const created = []
  for (let index = 1; index <= 5; index += 1) {
    const receipt = await create(
      baseUrl,
      sample(index, index === 1 ? { total: 16000, taxableSupply: 10000, exempt: 5000, vat: 1000 } : {}),
      '1001',
    )
    assert.equal(receipt.status, 201, JSON.stringify(receipt.body))
    created.push(receipt.body.receipt)
  }
  assert.equal(app.store.decideReceipt(created[0].id, { action: 'approve', version: 1 })?.workflow.state, 'approved')
  assert.equal(
    app.store.decideReceipt(created[1].id, { action: 'return', reason: '합성 보완 사유', version: 1 })?.workflow.state,
    'returned',
  )

  const allSummary = (await getJson(baseUrl, '/summary?month=2026-12')).body
  assert.deepEqual(allSummary.statusCounts, {
    all: 5,
    approved: 1,
    submitted: 3,
    pending: 3,
    returned: 1,
    duplicateSuspect: 0,
    duplicateConfirmed: 0,
    ineligible: 0,
    settled: 1,
    unsettled: 4,
    missingAmount: 0,
  })
  assert.equal(allSummary.settlement.receiptCount, 1)
  assert.equal(allSummary.settlement.totalAmount, 16000)
  assert.equal(allSummary.settlement.expenseAmount, 15000)
  assert.equal(allSummary.total.receiptCount, 5, '기존 전체 조회 합계 계약은 유지')
  assert.equal(allSummary.byStatus.settled.count, 1)
  assert.equal(allSummary.byStatus.returned.count, 1)
  assert.equal(allSummary.byStatus.submitted.count, 3)

  assert.equal((await getJson(baseUrl, '/summary?month=2026-12&status=approved')).body.settlement.receiptCount, 1)
  const unsettled = (await getJson(baseUrl, '/summary?month=2026-12&status=unsettled')).body
  assert.deepEqual([unsettled.statusCounts.all, unsettled.statusCounts.settled], [4, 0])
  assert.equal((await getJson(baseUrl, '/summary?month=2026-12&status=submitted,returned')).body.statusCounts.all, 4)
  assert.equal((await getJson(baseUrl, '/summary?month=2026-12&status=suspect')).body.statusCounts.all, 0)
  assert.equal((await getJson(baseUrl, '/summary?month=2026-12&status=bogus')).status, 422)

  // Default legacy exports keep their sheet/column contract.
  const legacy = readXlsx(Buffer.from(await (await get(baseUrl, '/exports/receipts.xlsx?month=2026-12')).response.arrayBuffer()))
  assert.deepEqual(legacy.sheets.map((sheet) => sheet.name), ['요약', '영수증'])
  assert.equal(rows(legacy, '영수증').length, 6)
  const legacyMobile = readXlsx(
    Buffer.from(await (await get(baseUrl, '/exports/receipts-mobile-draft.xlsx?month=2026-12')).response.arrayBuffer()),
  )
  assert.deepEqual(legacyMobile.sheets.map((sheet) => sheet.name), ['모바일입력_초안', '매핑상태', '상세'])
  assert.equal(rows(legacyMobile, '모바일입력_초안')[0].length, 26)

  const scopedAll = await get(baseUrl, '/exports/receipts.xlsx?month=2026-12&scope=all')
  assert.equal(scopedAll.response.headers.get('x-export-scope'), 'all')
  const allBook = readXlsx(Buffer.from(await scopedAll.response.arrayBuffer()))
  assert.deepEqual(allBook.sheets.map((sheet) => sheet.name), ['요약', '영수증', '상세', '정산현황'])
  assert.equal(rows(allBook, '영수증').length, 6)
  const overview = rows(allBook, '정산현황')
  assert.deepEqual(overview[0], ['구분', '건수', '총액', '비용처리 금액', '총액 미인식 건수', '비용처리 미인식 건수'])
  assert.deepEqual(overview.find((row) => row[0] === '전체'), ['전체', 5, 16000 + 12000 + 13000 + 14000 + 15000, 15000 + 11000 + 12000 + 13000 + 14000, 0, 0])
  assert.deepEqual(overview.find((row) => row[0] === '정산(승인)')?.slice(0, 4), ['정산(승인)', 1, 16000, 15000])
  assert.deepEqual(overview.find((row) => row[0] === '대기(제출)')?.slice(0, 2), ['대기(제출)', 3])
  assert.deepEqual(overview.find((row) => row[0] === '보완')?.slice(0, 2), ['보완', 1])
  const detailHeader = rows(allBook, '상세')[0]
  assert.ok(detailHeader.includes('정산구분'))
  assert.ok(detailHeader.includes('상태'))
  const detail = rows(allBook, '상세').slice(1)
  const approvedDetail = detail.find((row) => row[0] === created[0].id)
  assert.deepEqual(approvedDetail.slice(detailHeader.indexOf('정산구분'), detailHeader.indexOf('정산구분') + 2), ['정산', '승인 · 정산'])

  const approvedBook = readXlsx(
    Buffer.from(await (await get(baseUrl, '/exports/receipts.xlsx?month=2026-12&scope=approved')).response.arrayBuffer()),
  )
  assert.equal(rows(approvedBook, '영수증').length, 2)
  assert.equal(rows(approvedBook, '상세').length, 2)
  assert.equal(rows(approvedBook, '상세')[1][rows(approvedBook, '상세')[0].indexOf('영수증ID')], created[0].id)

  const unsettledBook = readXlsx(
    Buffer.from(await (await get(baseUrl, '/exports/receipts.xlsx?month=2026-12&scope=unsettled')).response.arrayBuffer()),
  )
  assert.equal(rows(unsettledBook, '영수증').length, 5)
  assert.equal(rows(unsettledBook, '상세').length, 5)

  // current keeps status=returned; all ignores the status selection and shows all rows in base conditions.
  const currentBook = readXlsx(
    Buffer.from(
      await (
        await get(baseUrl, '/exports/receipts.xlsx?month=2026-12&scope=current&status=returned')
      ).response.arrayBuffer(),
    ),
  )
  assert.equal(rows(currentBook, '영수증').length, 2)
  const allIgnoresStatus = readXlsx(
    Buffer.from(
      await (
        await get(baseUrl, '/exports/receipts.xlsx?month=2026-12&scope=all&status=returned')
      ).response.arrayBuffer(),
    ),
  )
  assert.equal(rows(allIgnoresStatus, '영수증').length, 6)
  const approvedIgnoresStatus = readXlsx(
    Buffer.from(
      await (
        await get(baseUrl, '/exports/receipts.xlsx?month=2026-12&scope=approved&status=returned')
      ).response.arrayBuffer(),
    ),
  )
  assert.equal(rows(approvedIgnoresStatus, '영수증').length, 2)
  const unsettledIgnoresStatus = readXlsx(
    Buffer.from(
      await (
        await get(baseUrl, '/exports/receipts.xlsx?month=2026-12&scope=unsettled&status=approved')
      ).response.arrayBuffer(),
    ),
  )
  assert.equal(rows(unsettledIgnoresStatus, '영수증').length, 5)

  // Mobile main sheet keeps 26 columns and the J/K/P/Q/R/S/W values for all five samples.
  const mobileBook = readXlsx(
    Buffer.from(
      await (
        await get(baseUrl, '/exports/receipts-mobile-draft.xlsx?month=2026-12&scope=all')
      ).response.arrayBuffer(),
    ),
  )
  assert.deepEqual(mobileBook.sheets.map((sheet) => sheet.name), ['모바일입력_초안', '매핑상태', '상세', '정산현황'])
  const mobileMain = rows(mobileBook, '모바일입력_초안')
  assert.equal(mobileMain[0].length, 26)
  assert.equal(mobileMain.length, 6)
  const byApproval = new Map(created.map((receipt) => [receipt.approvalNo, receipt]))
  for (const row of mobileMain.slice(1)) {
    const receipt = byApproval.get(row[3])!
    assert.deepEqual(
      [row[9], row[10], row[15], row[16], row[17], row[18], row[22]],
      [receipt.total, receipt.vat, receipt.total, receipt.taxableSupply, '합성 소모품비', null, '합성 사무용품'],
    )
  }
  const mobileDetail = rows(mobileBook, '상세')
  assert.equal(mobileDetail[0].length, 25)
  assert.deepEqual(mobileDetail[0].slice(18), [
    '프로젝트명',
    '정산구분',
    '상태',
    '워크플로 상태',
    '중복 상태',
    '중복 결정',
    '중복 확인시각',
  ])
  assert.ok(mobileDetail.slice(1).some((row) => row[18] === '프로젝트 알파' || row[18] === '합성 프로젝트 알파'))

  for (const bad of ['scope=wat', 'scope=all&from=2026-13-01', 'scope=all&from=2026-12-20&to=2026-12-10']) {
    assert.ok((await get(baseUrl, '/exports/receipts.xlsx?' + bad)).status >= 400)
  }
})

test('프로젝트·사번·이름·부서·기간·상태 복합 필터와 결제자/참여자 분리, 최소 참여 정보만 노출한다', async (t) => {
  const { baseUrl, app } = await start(t)
  const payload = sample(31, {
    employeeNo: '1001',
    merchantName: '합성 참여 테스트 가맹점',
    businessNo: '777-77-77777',
    paidOn: '2026-12-21',
    approvalNo: '88990011',
    total: 16000,
    taxableSupply: 10000,
    exempt: 5000,
    vat: 1000,
    projectId: 'SYN-PRJ-001',
    companions: [
      { type: 'internal', employeeNo: 'A-2002' },
      { type: 'external', name: '합성외부인민감' },
    ],
  })
  const created = await create(baseUrl, payload, '1001', 'participant-1')
  assert.equal(created.status, 201, JSON.stringify(created.body))
  const id = created.body.receipt.id
  assert.equal(app.store.decideReceipt(id, { action: 'approve', version: 1 })?.workflow.state, 'approved')

  const complex =
    '/receipts?month=2026-12&from=2026-12-01&to=2026-12-31&employeeNo=1001&employeeName=%ED%95%98%EB%82%98&department=' +
    encodeURIComponent('합성개발1팀') +
    '&projectName=' +
    encodeURIComponent('합성 프로젝트 알파') +
    '&participant=A-2002&status=all'
  const filtered = await getJson(baseUrl, complex)
  assert.equal(filtered.status, 200)
  assert.equal(filtered.body.count, 1)
  assert.equal(filtered.body.items[0].id, id)

  assert.equal((await getJson(baseUrl, '/receipts?month=2026-12&projectId=__unassigned__')).body.count, 0)
  assert.equal(
    (await getJson(baseUrl, '/receipts?month=2026-12&projectName=' + encodeURIComponent('프로젝트 미지정'))).body.count,
    0,
  )
  assert.equal((await getJson(baseUrl, '/receipts?month=2026-12&projectName=' + encodeURIComponent('없는 프로젝트'))).body.count, 0)
  assert.equal((await getJson(baseUrl, '/receipts?month=2026-12&employeeName=' + encodeURIComponent('둘'))).body.count, 0)
  assert.equal((await getJson(baseUrl, '/receipts?month=2026-12&status=returned')).body.count, 0)
  assert.equal((await getJson(baseUrl, '/receipts?month=2026-11')).body.count, 0)

  const adminSummary = (await getJson(baseUrl, '/summary?month=2026-12&participant=A-2002')).body
  assert.equal(adminSummary.total.receiptCount, 1)
  assert.equal(adminSummary.total.totalAmount, 16000)
  assert.equal(adminSummary.settlement.receiptCount, 1)
  assert.equal(adminSummary.settlement.totalAmount, 16000)
  assert.deepEqual(adminSummary.byProject, [
    {
      count: 1,
      totalAmount: 16000,
      expenseAmount: 15000,
      missingTotalCount: 0,
      missingExpenseCount: 0,
      projectId: 'SYN-PRJ-001',
      projectName: '합성 프로젝트 알파',
    },
  ])
  assert.equal(adminSummary.byProject.reduce((sum: number, project: any) => sum + project.totalAmount, 0), 16000)
  assert.equal(adminSummary.participations.length, 1)
  assert.equal(adminSummary.participations[0].employeeNo, 'A-2002')
  assert.equal(adminSummary.participations[0].count, 1)
  assert.equal(adminSummary.participations[0].totalAmount, 16000)

  // Participant B gets only a minimal, redacted list/summary, never the raw receipt/image/account/review reason.
  const mine = await getJson(baseUrl, '/receipts?participant=me', 'A-2002')
  assert.equal(mine.status, 200)
  assert.equal(mine.body.view, 'participant')
  assert.equal(mine.body.count, 1)
  const minimal = mine.body.items[0]
  assert.deepEqual(
    [minimal.id, minimal.total, minimal.expenseAmount, minimal.projectName, minimal.participationRole, minimal.participationLabel, minimal.workflow.state],
    [id, 16000, 15000, '합성 프로젝트 알파', 'participant', '동반 참여', 'approved'],
  )
  assert.equal(Object.hasOwn(minimal, 'payer'), false)
  for (const forbidden of ['image', 'approvalNo', 'businessNo', 'companions', 'purposeAccount', 'purposeSubAccount', 'employeeNo', 'createdAt', 'reason', 'version']) {
    assert.equal(Object.hasOwn(minimal, forbidden), false, `참여자 응답에 ${forbidden} 필드가 없어야 합니다`)
  }
  assert.equal(Object.hasOwn(minimal.workflow, 'reason'), false)
  assert.equal(Object.hasOwn(minimal.workflow, 'version'), false)
  const minimalText = JSON.stringify(mine.body)
  for (const secret of ['합성외부인민감', '777-77-77777', '88990011', 'SYN-EXP-01-01', '합성직원 하나', '합성개발1팀']) {
    assert.ok(!minimalText.includes(secret), `참여자 응답에 민감 값이 노출되면 안 됩니다: ${secret}`)
  }
  assert.equal((await getJson(baseUrl, `/receipts/${id}?participant=me`, 'A-2002')).body.receipt.total, 16000)
  const mineWithOwnNo = await getJson(baseUrl, '/receipts?participant=me&employeeNo=A-2002', 'A-2002')
  assert.equal(mineWithOwnNo.status, 200)
  assert.equal(mineWithOwnNo.body.count, 1)
  assert.equal((await get(baseUrl, `/receipts/${id}/image?participant=me`, 'A-2002')).status, 404)
  assert.equal((await getJson(baseUrl, '/receipts?participant=1001', 'A-2002')).status, 403)
  assert.equal((await getJson(baseUrl, '/receipts?participant=me&employeeName=' + encodeURIComponent('하나'), 'A-2002')).status, 403)
  assert.equal((await getJson(baseUrl, '/receipts?participant=me&department=' + encodeURIComponent('합성개발1팀'), 'A-2002')).status, 403)
  assert.equal((await getJson(baseUrl, '/receipts?participant=me&employeeNo=1001', 'A-2002')).status, 403)
  assert.equal((await getJson(baseUrl, '/receipts?member=1001', 'A-2002')).status, 403)
  assert.equal((await getJson(baseUrl, '/exports/receipts.xlsx?month=2026-12&member=1001', 'A-2002')).status, 403)
  assert.equal((await get(baseUrl, '/exports/receipts.xlsx?month=2026-12&participant=me', 'A-2002')).status, 403)

  const mySummary = await getJson(baseUrl, '/summary?participant=me', 'A-2002')
  assert.equal(mySummary.status, 200)
  assert.deepEqual([mySummary.body.total.receiptCount, mySummary.body.total.totalAmount], [1, 16000])
  assert.deepEqual(mySummary.body.byEmployee, [])
  assert.deepEqual(mySummary.body.byDepartment, [])
  assert.equal(mySummary.body.participations.length, 1)
  assert.equal(mySummary.body.participations[0].employeeNo, 'A-2002')
  assert.equal(mySummary.body.participations[0].totalAmount, 16000)

  // Default employee behavior remains payer-only.
  assert.equal((await getJson(baseUrl, '/receipts', 'A-2002')).body.count, 0)
  assert.equal((await get(baseUrl, `/receipts/${id}`, 'A-2002')).status, 404)

  // Participant filter is admin-only by explicit employee number.
  assert.equal((await get(baseUrl, '/summary?participant=me')).status, 422)
  assert.equal((await get(baseUrl, '/summary?member=me')).status, 422)
  assert.equal((await getJson(baseUrl, '/summary?month=2026-12')).body.participations[0].employeeNo, 'A-2002')

  // Combined member lookup: administrator finds the receipt once as either payer or internal companion.
  for (const [member, expected] of [['1001', 1], ['A-2002', 1], ['a2002', 1], ['2003', 0]] as const) {
    const listed = await getJson(baseUrl, '/receipts?month=2026-12&member=' + encodeURIComponent(member))
    assert.equal(listed.status, 200)
    assert.equal(listed.body.count, expected, `member=${member}`)
    if (expected === 1) assert.equal(listed.body.items[0].id, id)
  }
  const memberSummary = await getJson(baseUrl, '/summary?month=2026-12&member=A-2002')
  assert.equal(memberSummary.body.filters.member, 'A2002')
  assert.equal(memberSummary.body.total.receiptCount, 1)
  assert.equal(memberSummary.body.total.totalAmount, 16000)
  assert.equal(memberSummary.body.settlement.receiptCount, 1)
  assert.equal(memberSummary.body.byProject.length, 1)
  assert.equal(memberSummary.body.byProject[0].totalAmount, 16000)
  assert.equal(memberSummary.body.participations.length, 1)
  assert.equal(memberSummary.body.participations[0].totalAmount, 16000)
  const memberExport = readXlsx(
    Buffer.from(
      await (
        await get(baseUrl, '/exports/receipts.xlsx?month=2026-12&scope=all&member=A-2002')
      ).response.arrayBuffer(),
    ),
  )
  assert.equal(rows(memberExport, '영수증').length, 2)
  assert.equal(rows(memberExport, '상세').length, 2)
  assert.equal(rows(memberExport, '상세')[1][0], id)
  const memberBoth = await getJson(baseUrl, '/receipts?month=2026-12&employeeNo=1001&member=A-2002')
  assert.equal(memberBoth.body.count, 1)
  assert.equal(memberBoth.body.items[0].id, id)

  // Scoped admin export includes project name/status/participant columns and counts the payer once.
  const adminBook = readXlsx(
    Buffer.from(
      await (
        await get(baseUrl, '/exports/receipts.xlsx?month=2026-12&scope=all&participant=A-2002')
      ).response.arrayBuffer(),
    ),
  )
  const detail = rows(adminBook, '상세')
  assert.equal(detail.length, 2)
  const header = detail[0]
  const row = detail[1]
  assert.equal(row[header.indexOf('프로젝트명')], '합성 프로젝트 알파')
  assert.equal(row[header.indexOf('내부 참여자')], 'A-2002 합성직원 둘')
  assert.equal(row[header.indexOf('정산구분')], '정산')
  assert.equal(row[header.indexOf('상태')], '승인 · 정산')
  assert.ok(!JSON.stringify(adminBook.sheets).includes('합성외부인민감'))
})

test('프로젝트 미지정과 금액 미확인을 상태·프로젝트 필터와 엑셀에서 구분한다', async (t) => {
  const { baseUrl } = await start(t)
  const unassigned = await create(
    baseUrl,
    sample(41, {
      employeeNo: '2003',
      merchantName: '합성 미지정 프로젝트 가맹점',
      businessNo: '666-66-66666',
      paidOn: '2026-12-05',
      approvalNo: '66770001',
      projectId: null,
      companions: [],
      purposeAccount: null,
      purposeSubAccount: null,
      total: 5000,
      taxableSupply: 5000,
      exempt: 0,
      vat: 0,
    }),
    '2003',
  )
  const missing = await create(
    baseUrl,
    sample(42, {
      employeeNo: '2003',
      merchantName: '합성 금액 미확인 가맹점',
      businessNo: '666-66-66667',
      paidOn: '2026-12-06',
      approvalNo: '66770002',
      projectId: null,
      companions: [],
      purposeAccount: null,
      purposeSubAccount: null,
      total: null,
      taxableSupply: null,
      exempt: null,
      vat: null,
    }),
    '2003',
  )
  assert.equal(unassigned.status, 201, JSON.stringify(unassigned.body))
  assert.equal(missing.status, 201, JSON.stringify(missing.body))
  const unassignedId = unassigned.body.receipt.id
  const missingId = missing.body.receipt.id

  const byUnassigned = await getJson(
    baseUrl,
    '/receipts?month=2026-12&projectName=' + encodeURIComponent('프로젝트 미지정'),
  )
  assert.equal(byUnassigned.body.count, 2)
  assert.deepEqual(new Set(byUnassigned.body.items.map((item: any) => item.id)), new Set([unassignedId, missingId]))
  assert.equal((await getJson(baseUrl, '/receipts?month=2026-12&projectId=__unassigned__')).body.count, 2)
  assert.equal((await getJson(baseUrl, '/receipts?month=2026-12&projectId=SYN-PRJ-001')).body.count, 0)

  const summary = (await getJson(baseUrl, '/summary?month=2026-12&projectName=' + encodeURIComponent('프로젝트 미지정'))).body
  assert.equal(summary.statusCounts.all, 2)
  assert.equal(summary.statusCounts.missingAmount, 1)
  assert.equal(summary.settlement.receiptCount, 0)
  assert.deepEqual(summary.byProject, [
    {
      count: 2,
      totalAmount: 5000,
      expenseAmount: 5000,
      missingTotalCount: 1,
      missingExpenseCount: 1,
      projectId: null,
      projectName: '프로젝트 미지정',
    },
  ])
  assert.equal((await getJson(baseUrl, '/summary?month=2026-12&status=missingAmount')).body.statusCounts.all, 1)
  const missingOnly = await getJson(baseUrl, '/receipts?month=2026-12&status=missingAmount')
  assert.equal(missingOnly.body.count, 1)
  assert.equal(missingOnly.body.items[0].id, missingId)
  assert.equal((await getJson(baseUrl, '/receipts?month=2026-12&status=missingAmount,settled')).body.count, 1)
  assert.equal((await getJson(baseUrl, '/receipts?month=2026-12&status=approved')).body.count, 0)

  const book = readXlsx(
    Buffer.from(
      await (
        await get(baseUrl, '/exports/receipts.xlsx?month=2026-12&scope=all&projectId=__unassigned__')
      ).response.arrayBuffer(),
    ),
  )
  const overview = rows(book, '정산현황')
  const missingRow = overview.find((row) => row[0] === '금액 미확인')
  assert.deepEqual(missingRow, ['금액 미확인', 1, 0, 0, 1, 1])
  const detail = rows(book, '상세')
  const header = detail[0]
  assert.equal(detail.length, 3)
  for (const row of detail.slice(1)) {
    assert.equal(row[header.indexOf('프로젝트ID')], null)
    assert.equal(row[header.indexOf('프로젝트명')], '프로젝트 미지정')
  }
  const missingDetail = detail.find((row) => row[0] === missingId)!
  assert.equal(missingDetail[header.indexOf('총액')], null)
  assert.equal(missingDetail[header.indexOf('정산구분')], '대기')
})
