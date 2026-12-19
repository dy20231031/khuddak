import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SqliteStore } from '../../src/store.ts'
import { createSyntheticLookup, type LookupCatalog } from '../../src/lookup.ts'
import { validateReceiptInput } from '../../src/domain.ts'
import {
  askEnswer,
  createEnswer,
  ENSWER_SUGGESTIONS,
  enswerSuggestions,
  type EnswerDataAccess,
  type EnswerScope,
} from '../../src/enswer/index.ts'

type ReceiptOverrides = Record<string, unknown>

function seed(
  store: SqliteStore,
  lookup: LookupCatalog,
  id: string,
  overrides: ReceiptOverrides = {},
): void {
  const draft = validateReceiptInput(
    {
      employeeNo: '1001',
      merchantName: `합성 가맹점 ${id}`,
      businessNo: '000-00-00000',
      paidOn: '2026-12-19',
      approvalNo: `AP-${id}`,
      total: 11000,
      taxableSupply: 10000,
      exempt: 0,
      vat: 1000,
      purposeAccount: 'SYN-EXP-01',
      purposeSubAccount: 'SYN-EXP-01-01',
      projectId: 'SYN-PRJ-001',
      companions: [],
      ...overrides,
    },
    lookup,
  )
  store.createReceipt(id, draft, null)
}

function workflow(store: SqliteStore, id: string, state: 'submitted' | 'returned' | 'approved'): void {
  const current = store.getReceipt(id)
  assert.ok(current, `receipt ${id} exists`)
  if (current.workflow.state !== 'submitted') return
  if (state === 'approved') store.decideReceipt(id, { action: 'approve', version: current.workflow.version })
  if (state === 'returned') store.decideReceipt(id, { action: 'return', reason: '금액 확인이 필요합니다.', version: current.workflow.version })
}

function accessFor(store: SqliteStore, lookup: LookupCatalog): EnswerDataAccess {
  return {
    listReceipts: (filters) =>
      store.listReceipts({
        month: filters.month ?? null,
        employeeNo: filters.employeeNo ?? null,
        department: filters.department ?? null,
      }),
    listProjects: () => lookup.listProjects().map(({ id, name }) => ({ id, name })),
    listEmployees: () => lookup.listEmployees().map(({ employeeNo, name, department }) => ({ employeeNo, name, department })),
    // Present on purpose: pending answers must not mix ERP "unreviewed" counts.
    erpSummary: () => ({ total: 9, matched: 6, mismatch: 2, needsReview: 1, confirmed: 4, unreviewed: 3 }),
  }
}

const EMPLOYEE_1001: EnswerScope = { role: 'employee', employeeNo: '1001' }
const ADMIN: EnswerScope = { role: 'admin' }
const NOW_DEC_2026 = () => new Date('2026-12-19T03:00:00Z')

function hasOtherEmployeeData(text: string): boolean {
  return /합성직원 둘|합성직원 셋|A-2002|(?<![\d,])2003(?![\d,])|33,000원|30,000원|55,000원/.test(text)
}

function createFixture(t: { after(fn: () => void): void }) {
  const dataDir = mkdtempSync(join(tmpdir(), 'khuddak-enswer-engine-'))
  const store = new SqliteStore(dataDir)
  const lookup = createSyntheticLookup()
  t.after(() => {
    store.close()
    rmSync(dataDir, { recursive: true, force: true })
  })
  const ask = (question: string, scope: EnswerScope, extra: Partial<Parameters<typeof askEnswer>[0]> = {}) =>
    askEnswer({ question, scope, data: accessFor(store, lookup), now: NOW_DEC_2026, ...extra })
  return { store, lookup, data: accessFor(store, lookup), ask }
}

function seedMainDataset(store: SqliteStore, lookup: LookupCatalog): void {
  // 1001, December 2026
  seed(store, lookup, 'r1', { paidOn: '2026-12-05', projectId: 'SYN-PRJ-001', total: 16000, vat: 1000 }) // submitted, expense 15000
  seed(store, lookup, 'r2', { paidOn: '2026-12-10', projectId: 'SYN-PRJ-002', total: 20000, vat: 2000 })
  workflow(store, 'r2', 'returned') // returned, expense 18000
  seed(store, lookup, 'r3', { paidOn: '2026-12-15', projectId: null, total: 10000, vat: 0 })
  workflow(store, 'r3', 'approved') // approved, expense 10000
  // other employees, December 2026
  seed(store, lookup, 'r4', { employeeNo: 'A-2002', paidOn: '2026-12-11', projectId: 'SYN-PRJ-001', total: 33000, vat: 3000 })
  workflow(store, 'r4', 'approved') // expense 30000
  seed(store, lookup, 'r5', { employeeNo: '2003', paidOn: '2026-12-12', projectId: 'SYN-PRJ-001', total: 55000, vat: 5000 }) // submitted, expense 50000
  // November 2026
  seed(store, lookup, 'r6', { paidOn: '2026-11-11', projectId: 'SYN-PRJ-001', total: 50000, vat: 5000 })
  workflow(store, 'r6', 'approved') // expense 45000
  seed(store, lookup, 'r7', { employeeNo: 'A-2002', paidOn: '2026-11-12', projectId: 'SYN-PRJ-001', total: 10000, vat: 1000 })
  workflow(store, 'r7', 'approved') // expense 9000
  // January 2027 (KST boundary fixture)
  seed(store, lookup, 'r8', { paidOn: '2027-01-02', projectId: 'SYN-PRJ-001', total: 7700, vat: 700 }) // submitted, expense 7000
}

test('1. 역할별 추천 질문은 정확한 원문·순서로 사원 4개, 관리자 5개다', async (t) => {
  assert.deepEqual(enswerSuggestions(EMPLOYEE_1001), [
    '이번 달 내 총 사용 금액은?',
    '아직 처리되지 않은 영수증은?',
    '프로젝트별로 얼마를 사용했어?',
    '지난달과 비교하면 얼마나 사용했어?',
  ])
  assert.deepEqual(enswerSuggestions(ADMIN), [
    '이번 달 전체 사용 금액은?',
    '프로젝트별 지출 합계를 보여줘.',
    '지출이 가장 많은 프로젝트는?',
    '사원별 사용 금액을 보여줘.',
    '처리가 필요한 영수증은 몇 건이야?',
  ])
  assert.equal(enswerSuggestions(EMPLOYEE_1001).length, 4)
  assert.equal(enswerSuggestions(ADMIN).length, 5)
  assert.deepEqual([...ENSWER_SUGGESTIONS.employee], enswerSuggestions(EMPLOYEE_1001))

  const { ask, store, lookup } = createFixture(t)
  const reply = await ask('이번 달 내 총 사용 금액은?', EMPLOYEE_1001)
  assert.deepEqual(reply.suggestions, enswerSuggestions(EMPLOYEE_1001))
  const adminReply = await ask('이번 달 전체 사용 금액은?', ADMIN)
  assert.deepEqual(adminReply.suggestions, enswerSuggestions(ADMIN))

  let usedNow = 0
  const client = createEnswer({
    scope: EMPLOYEE_1001,
    data: accessFor(store, lookup),
    now: () => {
      usedNow += 1
      return new Date('2026-12-19T03:00:00Z')
    },
  })
  assert.deepEqual(client.suggestions(), enswerSuggestions(EMPLOYEE_1001))
  assert.equal(usedNow, 1)
  const clientReply = await client.ask('이번 달 내 총 사용 금액은?')
  assert.equal(clientReply.kind, 'empty')
  assert.ok(usedNow >= 2)
})

test('2. 사원 추천: 이번 달 총 사용 금액은 총액과 비용처리 금액을 구분하고 타인 데이터를 노출하지 않는다', async (t) => {
  const { store, lookup, ask } = createFixture(t)
  seedMainDataset(store, lookup)
  const reply = await ask('이번 달 내 총 사용 금액은?', EMPLOYEE_1001)
  assert.equal(reply.kind, 'answer')
  assert.equal(reply.intent, 'monthly_summary')
  assert.match(reply.answer, /46,000원/)
  assert.match(reply.answer, /43,000원/)
  assert.match(reply.answer, /총 사용 금액\(결제 총액\)/)
  assert.match(reply.answer, /비용처리 금액/)
  const cards = new Map((reply.cards ?? []).map((card) => [card.label, card.value]))
  assert.equal(cards.get('총 사용 금액(결제 총액)'), '46,000원')
  assert.equal(cards.get('비용처리 금액'), '43,000원')
  assert.equal(reply.context?.month, '2026-12')
  assert.equal(reply.context?.groupBy, 'none')
  const facts = reply.facts as Record<string, unknown>
  assert.equal(facts.receiptCount, 3)
  assert.equal(facts.total, 46000)
  assert.equal(facts.expense, 43000)
  assert.equal(facts.missingTotal, 0)
  for (const surface of [reply.answer, JSON.stringify(reply.cards), JSON.stringify(reply.tables), JSON.stringify(reply.facts)]) {
    assert.equal(hasOtherEmployeeData(surface ?? ''), false, `leaked other employee data: ${surface}`)
  }
  assert.doesNotMatch(reply.answer, /134,000원|123,000원/)
})

test('3. 사원 추천: 미처리 영수증은 submitted/returned만 구분하고 approved를 제외한다', async (t) => {
  const { store, lookup, ask } = createFixture(t)
  seedMainDataset(store, lookup)
  const reply = await ask('아직 처리되지 않은 영수증은?', EMPLOYEE_1001)
  assert.equal(reply.kind, 'answer')
  assert.equal(reply.intent, 'pending_receipts')
  // All-time for the employee: r1 (Dec submitted), r2 (Dec returned), r8 (Jan 2027 submitted).
  assert.match(reply.answer, /총 3건/)
  assert.match(reply.answer, /관리자 확인 대기\(재제출 포함\) 2건/)
  assert.match(reply.answer, /사원 보완 대기 1건/)
  assert.match(reply.answer, /40,000원/)
  assert.match(reply.answer, /43,700원/)
  const facts = reply.facts as Record<string, unknown>
  assert.equal(facts.pendingCount, 3)
  assert.equal(facts.submittedCount, 2)
  assert.equal(facts.returnedCount, 1)
  assert.equal(facts.approvedCount, 2)
  const table = reply.tables?.[0]
  assert.ok(table)
  assert.deepEqual(table.rows[0].slice(0, 3), ['관리자 확인 대기', '관리자가 확인해야 함(재제출 포함)', 2])
  assert.deepEqual(table.rows[1].slice(0, 3), ['사원 보완 대기', '사원이 보완 후 재제출해야 함', 1])
  const detail = JSON.stringify(reply.tables?.[1] ?? {})
  assert.match(detail, /2026-12-05/)
  assert.match(detail, /2026-12-10/)
  assert.match(detail, /2027-01-02/)
  assert.doesNotMatch(detail, /2026-12-15/) // approved receipt r3 is excluded
  assert.equal(reply.context?.groupBy, 'workflow')
  assert.equal(reply.context?.month, undefined)
  for (const surface of [reply.answer, JSON.stringify(reply.cards), JSON.stringify(reply.tables), JSON.stringify(reply.facts)]) {
    assert.equal(hasOtherEmployeeData(surface ?? ''), false)
  }
})

test('4. 사원 추천: 프로젝트별 사용 내역은 프로젝트명 매핑·미지정·지출 기준 정렬·표/카드를 제공한다', async (t) => {
  const { store, lookup, ask } = createFixture(t)
  seedMainDataset(store, lookup)
  const reply = await ask('프로젝트별로 얼마를 사용했어?', EMPLOYEE_1001)
  assert.equal(reply.kind, 'answer')
  assert.equal(reply.intent, 'project_breakdown')
  assert.equal(reply.context?.groupBy, 'project')
  assert.equal(reply.context?.metric, 'expense')
  assert.equal(reply.context?.month, '2026-12')
  const table = reply.tables?.[0]
  assert.ok(table)
  assert.deepEqual(
    table.rows.map((row) => [row[0], row[2]]),
    [
      ['합성 프로젝트 베타', '18,000원'],
      ['합성 프로젝트 알파', '15,000원'],
      ['프로젝트 미지정', '10,000원'],
    ],
  )
  assert.match(reply.answer, /합성 프로젝트 베타 18,000원\(1건\)/)
  assert.match(reply.answer, /프로젝트 미지정 10,000원\(1건\)/)
  assert.ok((reply.cards ?? []).length >= 2)
  const cards = new Map((reply.cards ?? []).map((card) => [card.label, card.value]))
  assert.equal(cards.get('지출이 가장 많은 프로젝트'), '18,000원')
  for (const surface of [reply.answer, JSON.stringify(reply.cards), JSON.stringify(reply.tables), JSON.stringify(reply.facts)]) {
    assert.equal(hasOtherEmployeeData(surface ?? ''), false)
    assert.doesNotMatch(surface ?? '', /합성 프로젝트 알파 95,000원|95,000원/)
  }
})

test('5. 사원 추천: 지난달 비교는 이번 달·지난달을 명시하고 카드·표에 증감과 증감률을 표시한다', async (t) => {
  const { store, lookup, ask } = createFixture(t)
  seedMainDataset(store, lookup)
  const reply = await ask('지난달과 비교하면 얼마나 사용했어?', EMPLOYEE_1001)
  assert.equal(reply.kind, 'answer')
  assert.equal(reply.intent, 'month_compare')
  assert.match(reply.answer, /2026년 12월\(이번 달\)/)
  assert.match(reply.answer, /2026년 11월\(지난달\)/)
  assert.match(reply.answer, /-4,000원/)
  assert.match(reply.answer, /-2,000원/)
  assert.match(reply.answer, /-8%/)
  const cards = new Map((reply.cards ?? []).map((card) => [card.label, card.value]))
  assert.equal(cards.get('총 사용 금액 증감'), '-4,000원')
  assert.equal(cards.get('비용처리 금액 증감'), '-2,000원')
  assert.equal(cards.get('2026년 12월(이번 달) 총 사용 금액(결제 총액)'), '46,000원')
  assert.equal(cards.get('2026년 11월(지난달) 총 사용 금액(결제 총액)'), '50,000원')
  assert.ok((reply.tables ?? []).length >= 2)
  const facts = reply.facts as Record<string, unknown>
  assert.equal(facts.month, '2026-12')
  assert.equal(facts.compareMonth, '2026-11')
  assert.equal(facts.totalDelta, -4000)
  assert.equal(facts.expenseDelta, -2000)
  assert.equal(reply.context?.month, '2026-12')
  assert.equal(reply.context?.compareMonth, '2026-11')
  for (const surface of [reply.answer, JSON.stringify(reply.cards), JSON.stringify(reply.tables), JSON.stringify(reply.facts)]) {
    assert.equal(hasOtherEmployeeData(surface ?? ''), false)
    assert.doesNotMatch(surface ?? '', /60,000원|54,000원/)
  }
})

test('6. 관리자 추천 5개: 전체·프로젝트별·최다 프로젝트·사원별·처리 필요 건수', async (t) => {
  const { store, lookup, ask } = createFixture(t)
  seedMainDataset(store, lookup)

  const overall = await ask('이번 달 전체 사용 금액은?', ADMIN)
  assert.equal(overall.kind, 'answer')
  assert.match(overall.answer, /134,000원/)
  assert.match(overall.answer, /123,000원/)
  assert.equal((overall.facts as Record<string, unknown>).receiptCount, 5)
  assert.equal((overall.facts as Record<string, unknown>).total, 134000)
  assert.equal((overall.facts as Record<string, unknown>).expense, 123000)
  const overallCards = new Map((overall.cards ?? []).map((card) => [card.label, card.value]))
  assert.equal(overallCards.get('총 사용 금액(결제 총액)'), '134,000원')
  assert.equal(overallCards.get('비용처리 금액'), '123,000원')

  const projects = await ask('프로젝트별 지출 합계를 보여줘.', ADMIN)
  assert.equal(projects.kind, 'answer')
  assert.equal(projects.intent, 'project_breakdown')
  const projectTable = projects.tables?.[0]
  assert.ok(projectTable)
  assert.deepEqual(
    projectTable.rows.map((row) => [row[0], row[1], row[2]]),
    [
      ['합성 프로젝트 알파', 3, '95,000원'],
      ['합성 프로젝트 베타', 1, '18,000원'],
      ['프로젝트 미지정', 1, '10,000원'],
    ],
  )
  assert.match(projects.answer, /합성 프로젝트 알파 95,000원\(3건\)/)
  assert.ok((projects.cards ?? []).length >= 2)

  const top = await ask('지출이 가장 많은 프로젝트는?', ADMIN)
  assert.equal(top.kind, 'answer')
  assert.equal(top.intent, 'top_project')
  assert.match(top.answer, /합성 프로젝트 알파/)
  assert.match(top.answer, /95,000원/)
  assert.match(top.answer, /3건/)
  assert.equal(top.tables?.[0]?.rows[0]?.[0], 1)
  assert.equal(top.tables?.[0]?.rows[0]?.[1], '합성 프로젝트 알파')
  const topFacts = top.facts as Record<string, unknown>
  assert.equal(topFacts.topExpense, 95000)
  assert.equal((topFacts.winners as Array<Record<string, unknown>>).length, 1)

  const employees = await ask('사원별 사용 금액을 보여줘.', ADMIN)
  assert.equal(employees.kind, 'answer')
  assert.equal(employees.intent, 'employee_breakdown')
  const employeeTable = employees.tables?.[0]
  assert.ok(employeeTable)
  assert.deepEqual(
    employeeTable.rows.map((row) => [row[0], row[1], row[3], row[4]]),
    [
      ['합성직원 셋', '2003', 1, '50,000원'],
      ['합성직원 하나', '1001', 3, '43,000원'],
      ['합성직원 둘', 'A-2002', 1, '30,000원'],
    ],
  )
  assert.match(employees.answer, /합성직원 하나\(1001, 합성개발1팀\) 43,000원\(3건\)/)

  const pending = await ask('처리가 필요한 영수증은 몇 건이야?', ADMIN)
  assert.equal(pending.kind, 'answer')
  assert.equal(pending.intent, 'pending_receipts')
  assert.match(pending.answer, /총 4건/)
  assert.match(pending.answer, /관리자 확인 대기\(재제출 포함\) 3건/)
  assert.match(pending.answer, /사원 보완 대기 1건/)
  assert.doesNotMatch(pending.answer, /미검토|ERP/)
  const pendingFacts = pending.facts as Record<string, unknown>
  assert.equal(pendingFacts.pendingCount, 4)
  assert.equal(pendingFacts.submittedCount, 3)
  assert.equal(pendingFacts.returnedCount, 1)
  assert.equal(pendingFacts.approvedCount, 4)
  assert.equal(pendingFacts.erp, undefined)
  assert.equal(pending.context?.month, undefined)
  const pendingDetail = JSON.stringify(pending.tables?.[1] ?? {})
  for (const id of ['r1', 'r2', 'r5', 'r8']) assert.doesNotMatch(pendingDetail, new RegExp(id))
  // Approved receipts (r3 12-15, r4 12-11, r6 11-11, r7 11-12) are not listed as pending work.
  assert.doesNotMatch(pendingDetail, /2026-12-15|2026-12-11|2026-11-11|2026-11-12/)
})

test('7. 후속 질문: context로 기간·그룹·필터를 이어받고, context가 없으면 되묻는다', async (t) => {
  const { store, lookup, ask } = createFixture(t)
  seedMainDataset(store, lookup)

  const first = await ask('프로젝트별로 얼마를 사용했어?', EMPLOYEE_1001)
  assert.equal(first.context?.groupBy, 'project')
  assert.equal(first.context?.month, '2026-12')
  assert.equal(first.context?.metric, 'expense')
  const serializedContext = JSON.stringify(first.context)
  assert.doesNotMatch(serializedContext, /프로젝트별|합성 가맹점|r1|r2/)
  assert.deepEqual(Object.keys(first.context ?? {}).sort(), ['groupBy', 'intent', 'metric', 'month'])

  const follow = await ask('그럼 지난달은?', EMPLOYEE_1001, { context: first.context })
  assert.equal(follow.kind, 'answer')
  assert.equal(follow.intent, 'project_breakdown')
  assert.equal(follow.context?.groupBy, 'project')
  assert.equal(follow.context?.metric, 'expense')
  assert.equal(follow.context?.month, '2026-11')
  assert.equal(follow.context?.compareMonth, undefined)
  assert.match(follow.answer, /2026년 11월/)
  assert.match(follow.answer, /합성 프로젝트 알파 45,000원\(1건\)/)
  assert.doesNotMatch(follow.answer, /베타|미지정/)

  // A new conversation (context omitted) must not inherit the earlier condition.
  const fresh = await ask('그럼 지난달은?', EMPLOYEE_1001)
  assert.equal(fresh.kind, 'clarify')
  assert.equal(fresh.context, undefined)

  // Admin: department filter and period are inherited.
  const deptFirst = await ask('합성재무팀 지출 알려줘', ADMIN)
  assert.equal(deptFirst.kind, 'answer')
  assert.equal(deptFirst.context?.department, '합성재무팀')
  assert.equal(deptFirst.context?.month, '2026-12')
  assert.match(deptFirst.answer, /88,000원/)
  assert.match(deptFirst.answer, /80,000원/)
  assert.match(deptFirst.answer, /2건/)
  const deptFollow = await ask('지난달은?', ADMIN, { context: deptFirst.context })
  assert.equal(deptFollow.kind, 'answer')
  assert.equal(deptFollow.context?.department, '합성재무팀')
  assert.equal(deptFollow.context?.month, '2026-11')
  assert.match(deptFollow.answer, /9,000원/)
  assert.match(deptFollow.answer, /1건/)
  assert.doesNotMatch(deptFollow.answer, /합성개발1팀|45,000원/)

  // Admin: "그룹만 변경" keeps period and metric.
  const adminFirst = await ask('프로젝트별 지출 합계를 보여줘.', ADMIN)
  const adminGroupFollow = await ask('그럼 부서별로는?', ADMIN, { context: adminFirst.context })
  assert.equal(adminGroupFollow.kind, 'answer')
  assert.equal(adminGroupFollow.intent, 'department_breakdown')
  assert.equal(adminGroupFollow.context?.groupBy, 'department')
  assert.equal(adminGroupFollow.context?.month, '2026-12')
  assert.match(adminGroupFollow.answer, /합성개발1팀 43,000원/)
  assert.match(adminGroupFollow.answer, /합성재무팀 80,000원/)
})

test('8. 실제 DB 변경 반영: 추가·워크플로 변경·금액 수정·삭제가 다음 답변에 즉시 반영된다', async (t) => {
  const { store, lookup, ask } = createFixture(t)
  seedMainDataset(store, lookup)

  const before = await ask('이번 달 전체 사용 금액은?', ADMIN)
  assert.match(before.answer, /134,000원/)
  assert.match(before.answer, /123,000원/)

  // Add
  seed(store, lookup, 'r9', { paidOn: '2026-12-18', projectId: 'SYN-PRJ-002', total: 11000, vat: 1000 })
  const afterAdd = await ask('이번 달 전체 사용 금액은?', ADMIN)
  assert.match(afterAdd.answer, /145,000원/)
  assert.match(afterAdd.answer, /133,000원/)

  // Workflow: resubmit returned r2, then approve it.
  const r2Before = store.getReceipt('r2')!
  assert.equal(r2Before.workflow.state, 'returned')
  const pendingBefore = await ask('처리가 필요한 영수증은 몇 건이야?', ADMIN)
  assert.match(pendingBefore.answer, /총 5건/)
  assert.match(pendingBefore.answer, /사원 보완 대기 1건/)
  const draftR2 = validateReceiptInput(
    {
      employeeNo: '1001',
      merchantName: '합성 가맹점 r2',
      businessNo: '000-00-00000',
      paidOn: '2026-12-10',
      approvalNo: 'AP-r2',
      total: 20000,
      taxableSupply: 18000,
      exempt: 0,
      vat: 2000,
      purposeAccount: 'SYN-EXP-01',
      purposeSubAccount: 'SYN-EXP-01-01',
      projectId: 'SYN-PRJ-002',
      companions: [],
    },
    lookup,
  )
  const resubmitted = store.updateReceipt('r2', draftR2, r2Before.workflow.version)
  assert.equal(resubmitted?.workflow.state, 'submitted')
  store.decideReceipt('r2', { action: 'approve', version: resubmitted!.workflow.version })
  const pendingAfter = await ask('처리가 필요한 영수증은 몇 건이야?', ADMIN)
  assert.match(pendingAfter.answer, /총 4건/)
  assert.match(pendingAfter.answer, /관리자 확인 대기\(재제출 포함\) 4건/)
  assert.match(pendingAfter.answer, /사원 보완 대기 0건/)

  // Update amount: r9 expense 10000 -> 25000
  const draftR9 = validateReceiptInput(
    {
      employeeNo: '1001',
      merchantName: '합성 가맹점 r9',
      businessNo: '000-00-00000',
      paidOn: '2026-12-18',
      approvalNo: 'AP-r9',
      total: 26000,
      taxableSupply: 25000,
      exempt: 0,
      vat: 1000,
      purposeAccount: 'SYN-EXP-01',
      purposeSubAccount: 'SYN-EXP-01-01',
      projectId: 'SYN-PRJ-002',
      companions: [],
    },
    lookup,
  )
  const r9 = store.getReceipt('r9')!
  store.updateReceipt('r9', draftR9, r9.workflow.version)
  const afterUpdate = await ask('이번 달 전체 사용 금액은?', ADMIN)
  assert.match(afterUpdate.answer, /160,000원/)
  assert.match(afterUpdate.answer, /148,000원/)

  // Delete
  const r9After = store.getReceipt('r9')!
  store.deleteReceipt('r9', r9After.workflow.version)
  const afterDelete = await ask('이번 달 전체 사용 금액은?', ADMIN)
  assert.match(afterDelete.answer, /134,000원/)
  assert.match(afterDelete.answer, /123,000원/)
})

test('9. 데이터 없음(empty) vs 실제 0원(answer) vs 미인식(null, 합계 미계산)을 구분한다', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'khuddak-enswer-zero-'))
  const store = new SqliteStore(dataDir)
  const lookup = createSyntheticLookup()
  t.after(() => {
    store.close()
    rmSync(dataDir, { recursive: true, force: true })
  })
  const ask = (question: string, scope: EnswerScope = EMPLOYEE_1001) =>
    askEnswer({ question, scope, data: accessFor(store, lookup), now: NOW_DEC_2026 })

  // Nothing stored at all -> empty, no amounts invented.
  const noData = await ask('이번 달 내 총 사용 금액은?')
  assert.equal(noData.kind, 'empty')
  assert.match(noData.answer, /없어/)
  assert.doesNotMatch(noData.answer, /\d[\d,]*원/)
  assert.equal(noData.tables, undefined)

  // October 2026: total 500, vat 500 -> expenseAmount is a real zero.
  seed(store, lookup, 'z-zero', { paidOn: '2026-10-01', projectId: 'SYN-PRJ-001', total: 500, vat: 500 })
  const zero = await ask('2026-10 내 총 사용 금액은?')
  assert.equal(zero.kind, 'answer')
  assert.match(zero.answer, /1건/)
  assert.match(zero.answer, /500원/)
  assert.match(zero.answer, /0원/)
  const zeroCards = new Map((zero.cards ?? []).map((card) => [card.label, card.value]))
  assert.equal(zeroCards.get('비용처리 금액'), '0원')
  assert.equal((zero.facts as Record<string, unknown>).expense, 0)

  // September 2026: only an unrecognised receipt (total/vat null) -> answer without inventing 0원.
  seed(store, lookup, 'z-null', { paidOn: '2026-09-01', projectId: 'SYN-PRJ-001', total: null, vat: null })
  const onlyNull = await ask('2026-09 내 총 사용 금액은?')
  assert.equal(onlyNull.kind, 'answer')
  assert.match(onlyNull.answer, /미인식/)
  assert.match(onlyNull.answer, /1건/)
  assert.doesNotMatch(onlyNull.answer, /0원/)
  for (const card of onlyNull.cards ?? []) assert.doesNotMatch(card.value, /0원/)
  for (const row of onlyNull.tables?.[0]?.rows ?? []) {
    assert.equal(row.includes('0원'), false)
  }
  assert.equal((onlyNull.facts as Record<string, unknown>).total, null)
  assert.equal((onlyNull.facts as Record<string, unknown>).expense, null)
  assert.equal((onlyNull.facts as Record<string, unknown>).missingTotal, 1)
  assert.equal((onlyNull.facts as Record<string, unknown>).missingExpense, 1)

  // December 2026: one normal receipt + one null receipt -> sum known values, exclude and report the missing one.
  seed(store, lookup, 'z-normal', { paidOn: '2026-12-03', projectId: 'SYN-PRJ-001', total: 16000, vat: 1000 })
  seed(store, lookup, 'z-null-dec', { paidOn: '2026-12-04', projectId: 'SYN-PRJ-002', total: null, vat: null })
  const mixed = await ask('이번 달 내 총 사용 금액은?')
  assert.equal(mixed.kind, 'answer')
  assert.match(mixed.answer, /2건/)
  assert.match(mixed.answer, /16,000원/)
  assert.match(mixed.answer, /15,000원/)
  assert.match(mixed.answer, /미인식 1건/)
  const mixedFacts = mixed.facts as Record<string, unknown>
  assert.equal(mixedFacts.total, 16000)
  assert.equal(mixedFacts.expense, 15000)
  assert.equal(mixedFacts.missingTotal, 1)
  assert.equal(mixedFacts.missingExpense, 1)
})

test('10. KST 월 경계(UTC 15:00 전후·연도 경계)와 명시 월·비교 월을 해석한다', async (t) => {
  const { store, lookup, data } = createFixture(t)
  seedMainDataset(store, lookup)

  // 2026-12-31T15:00:00Z is already 2027-01-01 00:00 KST.
  const newYearNow = () => new Date('2026-12-31T15:00:00Z')
  const jan = await askEnswer({ question: '이번 달 내 총 사용 금액은?', scope: EMPLOYEE_1001, data, now: newYearNow })
  assert.equal(jan.kind, 'answer')
  assert.equal(jan.context?.month, '2027-01')
  assert.match(jan.answer, /7,700원/)
  assert.match(jan.answer, /7,000원/)
  assert.match(jan.answer, /1건/)

  const compare = await askEnswer({ question: '지난달과 비교하면 얼마나 사용했어?', scope: EMPLOYEE_1001, data, now: newYearNow })
  assert.equal(compare.kind, 'answer')
  assert.equal(compare.context?.month, '2027-01')
  assert.equal(compare.context?.compareMonth, '2026-12')
  assert.match(compare.answer, /2027년 1월\(이번 달\)/)
  assert.match(compare.answer, /2026년 12월\(지난달\)/)

  // One second earlier is still 2026-12-31 23:59:59 KST.
  const beforeBoundary = await askEnswer({
    question: '이번 달 내 총 사용 금액은?',
    scope: EMPLOYEE_1001,
    data,
    now: () => new Date('2026-12-31T14:59:59Z'),
  })
  assert.equal(beforeBoundary.context?.month, '2026-12')
  assert.match(beforeBoundary.answer, /46,000원/)
  assert.match(beforeBoundary.answer, /43,000원/)

  // Explicit months
  const askAdmin = (question: string) => askEnswer({ question, scope: ADMIN, data, now: NOW_DEC_2026 })
  const novYmd = await askAdmin('2026년 11월 지출 알려줘')
  assert.equal(novYmd.context?.month, '2026-11')
  assert.match(novYmd.answer, /60,000원/)
  assert.match(novYmd.answer, /54,000원/)
  const novBare = await askAdmin('11월 지출 알려줘')
  assert.equal(novBare.context?.month, '2026-11')
  assert.match(novBare.answer, /60,000원/)
  const novIso = await askAdmin('2026-11 지출 알려줘')
  assert.equal(novIso.context?.month, '2026-11')
  assert.match(novIso.answer, /54,000원/)

  // “지난달과 비교한 부서별 지출은?” => base 이번 달 vs 비교 지난달, grouped by department
  const deptCompare = await askAdmin('지난달과 비교한 부서별 지출은?')
  assert.equal(deptCompare.kind, 'answer')
  assert.equal(deptCompare.context?.groupBy, 'department')
  assert.equal(deptCompare.context?.month, '2026-12')
  assert.equal(deptCompare.context?.compareMonth, '2026-11')
  assert.match(deptCompare.answer, /2026년 12월\(이번 달\)/)
  assert.match(deptCompare.answer, /2026년 11월\(지난달\)/)
  assert.match(deptCompare.answer, /합성재무팀/)
  const deptTable = deptCompare.tables?.[0]
  assert.ok(deptTable)
  const 개발Row = deptTable.rows.find((row) => row[0] === '합성개발1팀')
  const 재무Row = deptTable.rows.find((row) => row[0] === '합성재무팀')
  assert.ok(개발Row && 재무Row)
  assert.equal(개발Row[2], '43,000원')
  assert.equal(개발Row[4], '45,000원')
  assert.equal(개발Row[5], '-2,000원')
  assert.equal(재무Row[2], '80,000원')
  assert.equal(재무Row[4], '9,000원')
  assert.equal(재무Row[5], '+71,000원')

  // “지난달 부서별 지출은?” => single period last month
  const lastOnly = await askAdmin('지난달 부서별 지출은?')
  assert.equal(lastOnly.context?.month, '2026-11')
  assert.equal(lastOnly.context?.compareMonth, undefined)
  assert.match(lastOnly.answer, /2026년 11월/)
  assert.match(lastOnly.answer, /합성개발1팀 45,000원\(1건\)/)
  assert.match(lastOnly.answer, /합성재무팀 9,000원\(1건\)/)

  // Explicit two-month comparison
  const twoMonths = await askAdmin('11월과 12월 비교해줘')
  assert.equal(twoMonths.kind, 'answer')
  assert.equal(twoMonths.intent, 'month_compare')
  // A pair made of this month and last month is normalised to base=이번 달, 비교=지난달.
  assert.equal(twoMonths.context?.month, '2026-12')
  assert.equal(twoMonths.context?.compareMonth, '2026-11')
  assert.match(twoMonths.answer, /2026년 12월\(이번 달\)/)
  assert.match(twoMonths.answer, /2026년 11월\(지난달\)/)
})
