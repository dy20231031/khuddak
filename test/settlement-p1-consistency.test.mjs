import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createService } from '../integration/app.ts'
import { readXlsx } from '../server/src/xlsx-reader.ts'

const json = (body, idempotencyKey) => ({
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
  },
  body: JSON.stringify(body),
})
const won = (amount) => `${new Intl.NumberFormat('ko-KR').format(amount)}원`
const sortedIds = (items) => items.map((item) => item.id).sort()

function sheetRows(workbook, name) {
  const sheet = workbook.sheets.find((candidate) => candidate.name === name)
  assert.ok(sheet, `필수 시트가 없습니다: ${name}`)
  return sheet.rows.map((row) => row.map((cell) => cell.value))
}

test('정산 P1 합성 시나리오: 요약·필터·엑셀·회원 조회·참여자 개인정보·엔서가 같은 정산 기준을 따른다', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'khuddak-p1-consistency-'))
  const codes = {
    admin: randomUUID(),
    employees: {
      '1001': randomUUID(),
      'A-2002': randomUUID(),
      '2003': randomUUID(),
    },
  }
  const service = createService({ dataDir, codes, env: { KHUDDAK_ENSWER: '1' } })
  const base = `http://127.0.0.1:${await service.listen(0)}/api`
  t.after(async () => {
    await service.close()
    rmSync(dataDir, { recursive: true, force: true })
  })

  const call = (path, init = {}) =>
    fetch(base + path, {
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      ...init,
      headers: { ...(init.headers ?? {}) },
    })

  async function login(employeeNo) {
    const identity = employeeNo
      ? { role: 'employee', employeeNo, code: codes.employees[employeeNo] }
      : { role: 'admin', code: codes.admin }
    const response = await call('/session', json(identity))
    const body = await response.json()
    assert.equal(response.status, 200, JSON.stringify(body))
    const cookie = response.headers.get('set-cookie')
    assert.match(cookie ?? '', /HttpOnly; SameSite=Strict/)
    const view = response.headers.get('x-khuddak-view')
    assert.ok(view)
    const sessionCookie = cookie.split(';')[0]
    return (path, init = {}) =>
      call(path, {
        ...init,
        headers: {
          cookie: sessionCookie,
          'x-khuddak-view': view,
          ...(init.headers ?? {}),
        },
      })
  }

  async function expectJson(client, path, expectedStatus = 200, init = {}) {
    const response = await client(path, init)
    const body = await response.json()
    assert.equal(
      response.status,
      expectedStatus,
      `${init.method ?? 'GET'} ${path} -> ${response.status}: ${JSON.stringify(body)}`,
    )
    return body
  }

  async function expectStatus(client, path, expectedStatus, init = {}) {
    const response = await client(path, init)
    const text = await response.text()
    assert.equal(response.status, expectedStatus, `${path} -> ${response.status}: ${text}`)
    return text
  }

  async function createReceipt(client, payload, key = randomUUID()) {
    const body = await expectJson(client, '/receipts', 201, json(payload, key))
    assert.ok(body.receipt?.id)
    return body.receipt
  }

  async function workbook(client, path) {
    const response = await client(path)
    const bytes = Buffer.from(await response.arrayBuffer())
    assert.equal(response.status, 200, `${path} -> ${response.status}: ${bytes.toString('utf8').slice(0, 300)}`)
    return readXlsx(bytes)
  }

  async function askEnswer(client, question) {
    const result = await expectJson(
      client,
      '/enswer/ask',
      200,
      json({ question, conversation: randomUUID() }),
    )
    assert.ok(!('context' in result))
    assert.equal(result.kind, 'answer', JSON.stringify(result))
    assert.equal(result.intent, 'monthly_summary', JSON.stringify(result))
    return result
  }

  // 1. 관리자·세 직원은 서로 다른 실제 HTTP 세션으로 로그인한다.
  const admin = await login()
  const employee1001 = await login('1001')
  const participantA = await login('A-2002')
  const employee2003 = await login('2003')

  // 2. 2026-12의 정상 후보 영수증 5건을 직원 HTTP 경로로 등록한다.
  const r1Input = {
    employeeNo: '1001',
    merchantName: '합성 참여 가맹점',
    businessNo: '101-01-01001',
    paidOn: '2026-12-10',
    approvalNo: '90001001',
    total: 16000,
    taxableSupply: 10000,
    exempt: 5000,
    vat: 1000,
    purposeAccount: 'SYN-EXP-01',
    purposeSubAccount: 'SYN-EXP-01-01',
    projectId: 'SYN-PRJ-001',
    companions: [
      { type: 'internal', employeeNo: 'A-2002' },
      { type: 'external', name: '합성외부인비밀' },
    ],
  }
  const r2Input = {
    employeeNo: '1001',
    merchantName: '합성 반환 가맹점',
    businessNo: '101-01-01002',
    paidOn: '2026-12-11',
    approvalNo: '90001002',
    total: 21000,
    taxableSupply: 19000,
    exempt: 1000,
    vat: 1000,
    purposeAccount: 'SYN-EXP-01',
    purposeSubAccount: 'SYN-EXP-01-02',
    projectId: 'SYN-PRJ-001',
    companions: [],
  }
  const r3Input = {
    employeeNo: '1001',
    merchantName: '합성 제출 가맹점 하나',
    businessNo: '101-01-01003',
    paidOn: '2026-12-15',
    approvalNo: '90001003',
    total: 33000,
    taxableSupply: 28000,
    exempt: 4000,
    vat: 1000,
    purposeAccount: 'SYN-EXP-01',
    purposeSubAccount: 'SYN-EXP-01-01',
    projectId: 'SYN-PRJ-001',
    companions: [],
  }
  const r4Input = {
    employeeNo: 'A-2002',
    merchantName: '합성 참여자 자체 가맹점',
    businessNo: '202-02-02004',
    paidOn: '2026-12-16',
    approvalNo: '90002004',
    total: 44000,
    taxableSupply: 38000,
    exempt: 5000,
    vat: 1000,
    purposeAccount: 'SYN-EXP-01',
    purposeSubAccount: 'SYN-EXP-01-01',
    projectId: 'SYN-PRJ-001',
    companions: [],
  }
  const r5Input = {
    employeeNo: '2003',
    merchantName: '합성 제출 가맹점 셋',
    businessNo: '303-03-03005',
    paidOn: '2026-12-17',
    approvalNo: '90003005',
    total: 25000,
    taxableSupply: 20000,
    exempt: 4000,
    vat: 1000,
    purposeAccount: 'SYN-EXP-01',
    purposeSubAccount: 'SYN-EXP-01-02',
    projectId: 'SYN-PRJ-001',
    companions: [],
  }

  const r1Key = `r1-${randomUUID()}`
  const r1 = await createReceipt(employee1001, r1Input, r1Key)
  assert.equal(r1.total, 16000)
  assert.equal(r1.expenseAmount, 15000)
  assert.equal(r1.duplicateState, 'none')
  assert.equal(r1.settlementEligible, true)
  assert.equal(r1.workflow.state, 'submitted')
  const r2 = await createReceipt(employee1001, r2Input, `r2-${randomUUID()}`)
  const r3 = await createReceipt(employee1001, r3Input, `r3-${randomUUID()}`)
  const r4 = await createReceipt(participantA, r4Input, `r4-${randomUUID()}`)
  const r5 = await createReceipt(employee2003, r5Input, `r5-${randomUUID()}`)
  const eligible = [r1, r2, r3, r4, r5]
  for (const receipt of eligible) {
    assert.equal(receipt.duplicateState, 'none')
    assert.equal(receipt.settlementEligible, true)
    assert.equal(receipt.duplicateResolution, null)
    assert.equal(receipt.workflow.state, 'submitted')
  }

  const beforeDuplicate = await expectJson(admin, '/receipts?month=2026-12')
  assert.equal(beforeDuplicate.count, 5)
  assert.deepEqual(sortedIds(beforeDuplicate.items), sortedIds(eligible))

  // 다른 Idempotency-Key의 강한 중복은 409로 거절되고 새로운 행을 만들지 않는다.
  const strongDuplicateKey = `strong-duplicate-${randomUUID()}`
  assert.notEqual(strongDuplicateKey, r1Key)
  const duplicateResponse = await employee1001('/receipts', json(r1Input, strongDuplicateKey))
  const duplicateBody = await duplicateResponse.json()
  assert.equal(duplicateResponse.status, 409, JSON.stringify(duplicateBody))
  assert.equal(duplicateBody.error?.code, 'DUPLICATE_RECEIPT')
  assert.equal(duplicateBody.receipt, undefined)
  const afterDuplicate = await expectJson(admin, '/receipts?month=2026-12')
  assert.equal(afterDuplicate.count, 5)
  assert.deepEqual(sortedIds(afterDuplicate.items), sortedIds(eligible))

  // r1의 결제일만 이동한 의심 중복은 11월에 저장되지만 정산 대상에서는 제외된다.
  const movedSuspect = await createReceipt(
    employee1001,
    {
      ...r1Input,
      merchantName: '합성 11월 이동 의심 가맹점',
      paidOn: '2026-11-19',
      companions: [],
    },
    `moved-suspect-${randomUUID()}`,
  )
  assert.equal(movedSuspect.duplicateState, 'suspect')
  assert.equal(movedSuspect.settlementEligible, false)
  assert.equal(movedSuspect.duplicateResolution, null)
  assert.equal(movedSuspect.duplicateOf, r1.id)

  // r3와 사업자번호·승인번호·결제일은 같고 금액만 다른 12월 의심 중복을 하나 만든다.
  const suspectDec = await createReceipt(
    employee1001,
    {
      ...r3Input,
      merchantName: '합성 비공개 의심 중복 가맹점',
      total: 9999,
      taxableSupply: 8000,
      exempt: 1000,
      vat: 999,
      companions: [],
    },
    `december-suspect-${randomUUID()}`,
  )
  assert.equal(suspectDec.duplicateState, 'suspect')
  assert.equal(suspectDec.settlementEligible, false)
  assert.equal(suspectDec.duplicateResolution, null)
  assert.equal(suspectDec.duplicateOf, r3.id)
  assert.equal(suspectDec.paidOn, '2026-12-15')
  assert.equal(suspectDec.total, 9999)

  const expectedEligibleTotal = eligible.reduce((sum, receipt) => sum + receipt.total, 0)
  const expectedEligibleExpense = eligible.reduce((sum, receipt) => sum + receipt.expenseAmount, 0)

  // 3. 관리자가 r1을 승인하고 r2를 보완 반환한다.
  const approved = await expectJson(
    admin,
    `/receipts/${r1.id}/decision`,
    200,
    json({ action: 'approve', version: 1 }),
  )
  assert.equal(approved.receipt.workflow.state, 'approved')
  assert.equal(approved.receipt.settlementEligible, true)

  const returned = await expectJson(
    admin,
    `/receipts/${r2.id}/decision`,
    200,
    json({ action: 'return', reason: '합성 보완 사유', version: 1 }),
  )
  assert.equal(returned.receipt.workflow.state, 'returned')
  assert.equal(returned.receipt.workflow.reason, '합성 보완 사유')

  // 4. DB/API 요약은 전체 6건과 정산 가능 5건을 구분한다.
  const summary = await expectJson(admin, '/summary?month=2026-12')
  assert.deepEqual(summary.statusCounts, {
    all: 6,
    approved: 1,
    submitted: 3,
    pending: 3,
    returned: 1,
    duplicateSuspect: 1,
    duplicateConfirmed: 0,
    ineligible: 0,
    settled: 1,
    unsettled: 5,
    missingAmount: 0,
  })
  assert.deepEqual(summary.settlement, {
    receiptCount: 1,
    totalAmount: 16000,
    expenseAmount: 15000,
    missingTotalCount: 0,
    missingExpenseCount: 0,
  })
  assert.equal(summary.total.receiptCount, 5)
  assert.equal(summary.total.totalAmount, expectedEligibleTotal)
  assert.equal(summary.total.expenseAmount, expectedEligibleExpense)
  assert.equal(summary.total.missingTotalCount, 0)
  assert.equal(summary.total.missingExpenseCount, 0)
  assert.equal(summary.byStatus.settled.count, 1)
  assert.equal(summary.byStatus.returned.count, 1)
  assert.equal(summary.byStatus.submitted.count, 3)
  assert.equal(summary.byStatus.duplicate_suspect.count, 1)

  // 5. 관리자 상태·복합 필터가 요약과 같은 행 집합을 반환한다.
  const approvedList = await expectJson(admin, '/receipts?month=2026-12&status=approved')
  assert.equal(approvedList.count, 1)
  assert.deepEqual(approvedList.items.map((item) => item.id), [r1.id])

  const unsettledList = await expectJson(admin, '/receipts?month=2026-12&status=unsettled')
  assert.equal(unsettledList.count, summary.statusCounts.unsettled)
  assert.equal(unsettledList.count, 5)
  assert.deepEqual(
    sortedIds(unsettledList.items),
    sortedIds([r2, r3, r4, r5, suspectDec]),
  )
  assert.ok(unsettledList.items.some((item) => item.id === suspectDec.id))

  const duplicateList = await expectJson(admin, '/receipts?month=2026-12&status=duplicate')
  assert.equal(duplicateList.count, 1)
  assert.deepEqual(duplicateList.items.map((item) => item.id), [suspectDec.id])

  const complexQuery = new URLSearchParams({
    month: '2026-12',
    from: '2026-12-01',
    to: '2026-12-31',
    employeeNo: '1001',
    employeeName: '하나',
    department: '합성개발1팀',
    projectName: '합성 프로젝트 알파',
    member: 'A-2002',
    status: 'all',
  }).toString()
  const complexList = await expectJson(admin, `/receipts?${complexQuery}`)
  assert.equal(complexList.count, 1)
  assert.deepEqual(complexList.items.map((item) => item.id), [r1.id])

  // 6. 관리자 회원 조회는 결제자와 내부 동반자를 합치되 같은 영수증을 두 번 세지 않는다.
  const memberList = await expectJson(admin, '/receipts?month=2026-12&member=A-2002')
  assert.equal(memberList.count, 2)
  assert.deepEqual(sortedIds(memberList.items), sortedIds([r1, r4]))
  assert.equal(new Set(memberList.items.map((item) => item.id)).size, 2)

  const memberSummary = await expectJson(admin, '/summary?month=2026-12&member=A-2002')
  assert.equal(memberSummary.filters.member, 'A2002')
  assert.equal(memberSummary.total.receiptCount, 2)
  assert.equal(memberSummary.total.totalAmount, r1.total + r4.total)
  assert.equal(memberSummary.total.expenseAmount, r1.expenseAmount + r4.expenseAmount)
  assert.equal(memberSummary.settlement.receiptCount, 1)
  assert.equal(memberSummary.settlement.totalAmount, r1.total)
  assert.equal(
    memberSummary.byProject.reduce((sum, project) => sum + project.totalAmount, 0),
    memberSummary.total.totalAmount,
  )
  assert.equal(memberSummary.participations.length, 1)
  assert.equal(memberSummary.participations[0].employeeNo, 'A-2002')
  assert.equal(memberSummary.participations[0].count, 1)
  assert.equal(memberSummary.participations[0].totalAmount, r1.total)

  await expectStatus(admin, '/receipts?member=me', 422)

  // 7. 엑셀 일반·승인·모바일·기본 경로가 각각 같은 행 집합과 정산 금액을 보여준다.
  const adminDecList = await expectJson(admin, '/receipts?month=2026-12')
  assert.equal(adminDecList.count, 6)
  assert.equal(new Set(adminDecList.items.map((item) => item.id)).size, 6)
  const allDecIds = sortedIds(adminDecList.items)

  const scopedAllBook = await workbook(admin, '/exports/receipts.xlsx?month=2026-12&scope=all')
  assert.deepEqual(
    scopedAllBook.sheets.map((sheet) => sheet.name),
    ['요약', '영수증', '상세', '정산현황'],
  )
  const scopedReceiptRows = sheetRows(scopedAllBook, '영수증')
  assert.equal(scopedReceiptRows.length, 7)
  const scopedReceiptIds = scopedReceiptRows.slice(1).map((row) => row[0]).sort()
  assert.deepEqual(scopedReceiptIds, allDecIds)
  const scopedDetailRows = sheetRows(scopedAllBook, '상세')
  assert.equal(scopedDetailRows.length, 7)
  const scopedDetailIds = scopedDetailRows.slice(1).map((row) => row[0]).sort()
  assert.deepEqual(scopedDetailIds, allDecIds)
  assert.equal(new Set(scopedDetailIds).size, 6)

  const scopedSummaryRows = sheetRows(scopedAllBook, '요약')
  const scopedLegacyTotal = scopedSummaryRows.find((row) => row[0] === '전체')
  assert.ok(scopedLegacyTotal)
  assert.equal(scopedLegacyTotal[1], 5)
  assert.equal(scopedLegacyTotal[5], expectedEligibleTotal)
  assert.equal(scopedLegacyTotal[6], expectedEligibleExpense)

  const overviewRows = sheetRows(scopedAllBook, '정산현황')
  const overviewByLabel = new Map(overviewRows.slice(1).map((row) => [row[0], row]))
  assert.equal(overviewByLabel.get('전체')?.[1], 6)
  assert.deepEqual(overviewByLabel.get('정산(승인)')?.slice(0, 4), [
    '정산(승인)',
    1,
    16000,
    15000,
  ])
  assert.equal(overviewByLabel.get('대기(제출)')?.[1], 3)
  assert.equal(overviewByLabel.get('보완')?.[1], 1)
  assert.equal(overviewByLabel.get('중복 의심')?.[1], 1)

  const approvedBook = await workbook(
    admin,
    '/exports/receipts.xlsx?month=2026-12&scope=approved',
  )
  const approvedRows = sheetRows(approvedBook, '영수증')
  assert.equal(approvedRows.length, 2)
  assert.equal(approvedRows[1][0], r1.id)
  assert.equal(approvedRows[1][5], 16000)
  const approvedOverview = new Map(
    sheetRows(approvedBook, '정산현황')
      .slice(1)
      .map((row) => [row[0], row]),
  )
  assert.deepEqual(approvedOverview.get('정산(승인)')?.slice(0, 4), [
    '정산(승인)',
    1,
    16000,
    15000,
  ])

  const memberMobileBook = await workbook(
    admin,
    '/exports/receipts-mobile-draft.xlsx?month=2026-12&scope=all&member=A-2002',
  )
  const mobileMainRows = sheetRows(memberMobileBook, '모바일입력_초안')
  assert.equal(mobileMainRows[0].length, 26)
  assert.equal(mobileMainRows.length - 1, memberList.count)
  assert.equal(mobileMainRows.length - 1, 2)
  const mobileDetailRows = sheetRows(memberMobileBook, '상세').slice(1)
  const mobileDetailIds = mobileDetailRows.map((row) => row[0])
  assert.equal(mobileDetailIds.length, 2)
  assert.equal(new Set(mobileDetailIds).size, 2)
  assert.deepEqual(mobileDetailIds.sort(), sortedIds(memberList.items))

  const legacyBook = await workbook(admin, '/exports/receipts.xlsx?month=2026-12')
  assert.deepEqual(legacyBook.sheets.map((sheet) => sheet.name), ['요약', '영수증'])
  const legacyRows = sheetRows(legacyBook, '영수증').slice(1)
  assert.equal(legacyRows.length, 5)
  assert.deepEqual(legacyRows.map((row) => row[0]).sort(), sortedIds(eligible))
  assert.ok(!legacyRows.some((row) => row[0] === suspectDec.id))

  // 8. 엔서는 관리자 전체와 직원 본인의 정산 가능 금액만 같은 기준으로 답한다.
  const adminAnswer = await askEnswer(admin, '2026년 12월 전체 총 사용 금액은?')
  assert.ok(
    adminAnswer.answer.includes(won(summary.total.totalAmount)),
    `관리자 엔서 답변에 전체 사용 금액이 없습니다: ${adminAnswer.answer}`,
  )
  assert.ok(adminAnswer.answer.includes('5건'), adminAnswer.answer)
  assert.ok(!adminAnswer.answer.includes(won(summary.total.totalAmount + suspectDec.total)))
  assert.ok(!adminAnswer.answer.includes(won(suspectDec.total)))
  assert.ok(!adminAnswer.answer.includes(won(summary.total.totalAmount + movedSuspect.total)))
  assert.ok(!JSON.stringify(adminAnswer).includes(suspectDec.merchantName))
  assert.ok(!JSON.stringify(adminAnswer).includes('합성외부인비밀'))

  const ownEligible1001 = [r1, r2, r3]
  const ownTotal1001 = ownEligible1001.reduce((sum, receipt) => sum + receipt.total, 0)
  const employeeAnswer = await askEnswer(employee1001, '2026년 12월 내 총 사용 금액은?')
  assert.ok(
    employeeAnswer.answer.includes(won(ownTotal1001)),
    `직원 엔서 답변에 본인 사용 금액이 없습니다: ${employeeAnswer.answer}`,
  )
  assert.ok(employeeAnswer.answer.includes('3건'), employeeAnswer.answer)
  assert.ok(!employeeAnswer.answer.includes(won(summary.total.totalAmount)))
  assert.ok(!employeeAnswer.answer.includes(won(ownTotal1001 + r4.total)))
  assert.ok(!employeeAnswer.answer.includes(won(ownTotal1001 + suspectDec.total)))
  const employeeAnswerJson = JSON.stringify(employeeAnswer)
  for (const forbidden of [
    '합성외부인비밀',
    'A-2002',
    '합성직원 둘',
    r4.id,
    r4.merchantName,
    r4.approvalNo,
    r4.businessNo,
    won(r4.total),
  ]) {
    assert.ok(!employeeAnswerJson.includes(forbidden), `직원 엔서 응답에 타인 정보가 있습니다: ${forbidden}`)
  }

  // 9. 참여자 A-2002는 r1의 최소 참여 정보만 보고 결제자·원본·계정·외부 동반자 정보를 얻지 못한다.
  const participantList = await expectJson(
    participantA,
    '/receipts?participant=me&month=2026-12',
  )
  assert.equal(participantList.view, 'participant')
  assert.equal(participantList.count, 1)
  const participantItem = participantList.items[0]
  assert.equal(participantItem.id, r1.id)
  assert.equal(participantItem.participationLabel, '동반 참여')
  assert.equal(Object.hasOwn(participantItem, 'payer'), false)
  for (const forbiddenField of [
    'image',
    'approvalNo',
    'businessNo',
    'companions',
    'purposeAccount',
    'purposeSubAccount',
    'employeeNo',
    'reason',
    'version',
    'createdAt',
  ]) {
    assert.equal(
      Object.hasOwn(participantItem, forbiddenField),
      false,
      `참여자 항목에 ${forbiddenField} 필드가 있습니다`,
    )
  }
  assert.equal(Object.hasOwn(participantItem.workflow ?? {}, 'reason'), false)
  assert.equal(Object.hasOwn(participantItem.workflow ?? {}, 'version'), false)
  const participantListJson = JSON.stringify(participantList)
  for (const secret of [
    '합성외부인비밀',
    r1.businessNo,
    r1.approvalNo,
    'SYN-EXP-01',
    'SYN-EXP-01-01',
    '합성직원 하나',
    '합성개발1팀',
  ]) {
    assert.ok(
      !participantListJson.includes(secret),
      `참여자 목록 응답에 민감 정보가 있습니다: ${secret}`,
    )
  }

  const participantSummary = await expectJson(participantA, '/summary?participant=me')
  assert.equal(participantSummary.total.receiptCount, 1)
  assert.equal(participantSummary.total.totalAmount, r1.total)
  assert.equal(participantSummary.settlement.receiptCount, 1)
  assert.equal(participantSummary.settlement.totalAmount, r1.total)
  assert.deepEqual(participantSummary.byEmployee, [])
  assert.deepEqual(participantSummary.byDepartment, [])
  assert.equal(participantSummary.participations.length, 1)
  assert.equal(participantSummary.participations[0].employeeNo, 'A-2002')
  assert.equal(participantSummary.participations[0].count, 1)
  assert.equal(participantSummary.participations[0].totalAmount, r1.total)
  assert.equal(participantSummary.participations[0].expenseAmount, r1.expenseAmount)

  for (const forbiddenPath of [
    '/receipts?participant=me&employeeName=' + encodeURIComponent('하나'),
    '/receipts?participant=me&department=' + encodeURIComponent('합성재무팀'),
    '/receipts?participant=me&employeeNo=1001',
    '/receipts?member=1001',
    '/exports/receipts.xlsx?participant=me',
  ]) {
    await expectStatus(participantA, forbiddenPath, 403)
  }
  await expectStatus(participantA, `/receipts/${r1.id}/image?participant=me`, 404)
})
