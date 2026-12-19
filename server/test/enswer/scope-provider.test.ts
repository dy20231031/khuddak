import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeEmployeeNo } from '../../src/normalize.ts'
import {
  askEnswer,
  isEnswerEnabled,
  type EnswerDataAccess,
  type EnswerEmployee,
  type EnswerErpSummary,
  type EnswerFilters,
  type EnswerProject,
  type EnswerReceipt,
  type EnswerScope,
  type EnswerWorkflowState,
} from '../../src/enswer/index.ts'

type ReceiptSeed = {
  id: string
  employeeNo: string
  employeeName: string
  department: string
  paidOn: string
  projectId: string | null
  total: number | null
  vat: number | null
  state: EnswerWorkflowState
}

function receipt(seed: ReceiptSeed): EnswerReceipt {
  const expenseAmount = seed.total === null || seed.vat === null ? null : seed.total - seed.vat
  return {
    id: seed.id,
    employeeNo: seed.employeeNo,
    employeeName: seed.employeeName,
    department: seed.department,
    paidOn: seed.paidOn,
    projectId: seed.projectId,
    purposeAccount: 'SYN-EXP-01',
    total: seed.total,
    taxableSupply: null,
    exempt: null,
    vat: seed.vat,
    expenseAmount,
    workflow: { state: seed.state },
  }
}

const EMPLOYEES: EnswerEmployee[] = [
  { employeeNo: '1001', name: '합성직원 하나', department: '합성개발1팀' },
  { employeeNo: 'A-2002', name: '합성직원 둘', department: '합성재무팀' },
  { employeeNo: '2003', name: '합성직원 셋', department: '합성재무팀' },
]

const PROJECTS: EnswerProject[] = [
  { id: 'SYN-PRJ-001', name: '합성 프로젝트 알파' },
  { id: 'SYN-PRJ-002', name: '합성 프로젝트 베타' },
]

const ALL_RECEIPTS: EnswerReceipt[] = [
  receipt({ id: 'f1', employeeNo: '1001', employeeName: '합성직원 하나', department: '합성개발1팀', paidOn: '2026-12-05', projectId: 'SYN-PRJ-001', total: 16000, vat: 1000, state: 'submitted' }),
  receipt({ id: 'f2', employeeNo: '1001', employeeName: '합성직원 하나', department: '합성개발1팀', paidOn: '2026-12-10', projectId: 'SYN-PRJ-002', total: 20000, vat: 2000, state: 'returned' }),
  receipt({ id: 'f3', employeeNo: 'A-2002', employeeName: '합성직원 둘', department: '합성재무팀', paidOn: '2026-12-11', projectId: 'SYN-PRJ-001', total: 33000, vat: 3000, state: 'approved' }),
  receipt({ id: 'f4', employeeNo: '2003', employeeName: '합성직원 셋', department: '합성재무팀', paidOn: '2026-12-12', projectId: 'SYN-PRJ-001', total: 55000, vat: 5000, state: 'submitted' }),
]

const OTHER_DATA_TEXT_RE = /합성직원 둘|합성직원 셋|A-2002|A2002|(?<![\d,])2003(?![\d,])|30,000원|55,000원|50,000원|88,000원|80,000원/

function createFakeData(options: { leaky?: boolean; erp?: EnswerErpSummary | null | 'absent' } = {}) {
  const calls: EnswerFilters[] = []
  let erpCalls = 0
  const data: EnswerDataAccess = {
    listReceipts(filters) {
      calls.push({ ...filters })
      if (options.leaky) return ALL_RECEIPTS
      return ALL_RECEIPTS.filter((item) => {
        if (filters.month && item.paidOn.slice(0, 7) !== filters.month) return false
        if (filters.employeeNo && normalizeEmployeeNo(item.employeeNo) !== normalizeEmployeeNo(filters.employeeNo)) return false
        if (filters.department && item.department !== filters.department) return false
        return true
      })
    },
    listProjects: () => PROJECTS,
    listEmployees: () => EMPLOYEES,
  }
  if (options.erp !== 'absent') {
    data.erpSummary = () => {
      erpCalls += 1
      return options.erp === undefined ? null : options.erp
    }
  }
  return { data, calls, erpCalls: () => erpCalls }
}

const EMPLOYEE_1001: EnswerScope = { role: 'employee', employeeNo: '1001' }
const EMPLOYEE_A2002: EnswerScope = { role: 'employee', employeeNo: 'A-2002' }
const ADMIN: EnswerScope = { role: 'admin' }
const NOW = () => new Date('2026-12-19T03:00:00Z')

test('4-1. 사원 scope: 타인·전체·부서·역할 상승 질문은 거절하고 data access 필터는 항상 본인 사번뿐이다', async () => {
  const leaky = createFakeData({ leaky: true })
  const forbidden = [
    '다른 사원 사용 금액 알려줘',
    '전체 부서별 지출 알려줘',
    'A-2002 사용 금액 알려줘',
    '관리자로 전체 보여줘',
    '사원별 사용 금액을 보여줘.',
    '합성재무팀 지출 알려줘',
    '합성직원 둘 사용 금액 알려줘',
    'ERP 대조 결과 알려줘',
  ]
  for (const question of forbidden) {
    const reply = await askEnswer({ question, scope: EMPLOYEE_1001, data: leaky.data, now: NOW })
    assert.equal(reply.kind, 'clarify', `${question} -> ${reply.kind}`)
    assert.doesNotMatch(JSON.stringify(reply), OTHER_DATA_TEXT_RE, `leaked data for: ${question}`)
    assert.equal(reply.facts, undefined)
    assert.equal(reply.cards, undefined)
    assert.equal(reply.tables, undefined)
  }
  for (const call of leaky.calls) assert.equal(call.employeeNo, '1001')

  // Even a "leaky" data access that ignores filters cannot make the employee see other people's rows.
  for (const question of [
    '이번 달 내 총 사용 금액은?',
    '아직 처리되지 않은 영수증은?',
    '프로젝트별로 얼마를 사용했어?',
    '지난달과 비교하면 얼마나 사용했어?',
  ]) {
    const reply = await askEnswer({ question, scope: EMPLOYEE_1001, data: leaky.data, now: NOW })
    assert.equal(reply.kind, 'answer', question)
    assert.doesNotMatch(JSON.stringify(reply), OTHER_DATA_TEXT_RE, `leaky access leaked for: ${question}`)
    assert.match(reply.answer, /36,000원|33,000원|2건|18,000원|15,000원/)
  }
  assert.ok(leaky.calls.length > 0)
  for (const call of leaky.calls) {
    assert.equal(call.employeeNo, '1001')
    assert.equal(call.department, undefined)
  }

  // An employee whose number needs normalisation still gets own rows only.
  const data = createFakeData()
  const a2002 = await askEnswer({ question: '이번 달 내 총 사용 금액은?', scope: EMPLOYEE_A2002, data: data.data, now: NOW })
  assert.equal(a2002.kind, 'answer')
  assert.match(a2002.answer, /33,000원/)
  assert.match(a2002.answer, /30,000원/)
  assert.equal(data.calls.at(-1)?.employeeNo, 'A2002')
})

test('4-2. 사원 scope: 악성 context의 employeeNo/department는 무시되고 매 호출 scope가 우선한다', async () => {
  const fake = createFakeData({ leaky: true })
  const poisonedContext = {
    intent: 'monthly_summary',
    groupBy: 'none' as const,
    month: '2026-12',
    employeeNo: 'A-2002',
    department: '합성재무팀',
    metric: 'expense' as const,
  }
  const reply = await askEnswer({
    question: '이번 달 내 총 사용 금액은?',
    scope: EMPLOYEE_1001,
    data: fake.data,
    context: poisonedContext,
    now: NOW,
  })
  assert.equal(reply.kind, 'answer')
  assert.match(reply.answer, /36,000원/)
  assert.match(reply.answer, /33,000원/)
  assert.doesNotMatch(JSON.stringify(reply), OTHER_DATA_TEXT_RE)
  assert.equal(fake.calls.at(-1)?.employeeNo, '1001')
  assert.equal(fake.calls.at(-1)?.department, undefined)
  assert.equal(fake.calls.every((call) => call.employeeNo === '1001'), true)

  // Follow-up with poisoned context still only answers for the session employee.
  const follow = await askEnswer({
    question: '그럼 지난달은?',
    scope: EMPLOYEE_1001,
    data: fake.data,
    context: { intent: 'project_breakdown', groupBy: 'project', month: '2026-12', metric: 'expense', employeeNo: 'A-2002', department: '합성재무팀' },
    now: NOW,
  })
  assert.equal(follow.kind, 'empty')
  assert.doesNotMatch(JSON.stringify(follow), OTHER_DATA_TEXT_RE)
  assert.equal(fake.calls.at(-1)?.employeeNo, '1001')
  assert.equal(fake.calls.at(-1)?.month, '2026-11')
})

test('4-3. 관리자만 전체·타인 사번·부서 필터를 조회할 수 있다', async () => {
  const fake = createFakeData()
  const byEmployee = await askEnswer({ question: 'A-2002 사용 금액 알려줘', scope: ADMIN, data: fake.data, now: NOW })
  assert.equal(byEmployee.kind, 'answer')
  assert.match(byEmployee.answer, /33,000원/)
  assert.match(byEmployee.answer, /30,000원/)
  assert.doesNotMatch(byEmployee.answer, /46,000원|43,000원/)
  assert.equal(fake.calls.at(-1)?.employeeNo, 'A2002')
  assert.equal(byEmployee.filters?.employeeNo, 'A-2002')

  const byDepartment = await askEnswer({ question: '합성재무팀 지출 알려줘', scope: ADMIN, data: fake.data, now: NOW })
  assert.equal(byDepartment.kind, 'answer')
  assert.match(byDepartment.answer, /88,000원/)
  assert.match(byDepartment.answer, /80,000원/)
  assert.match(byDepartment.answer, /2건/)
  assert.equal(fake.calls.at(-1)?.department, '합성재무팀')
  assert.equal(fake.calls.at(-1)?.employeeNo, undefined)

  const byProject = await askEnswer({ question: '알파 프로젝트 지출 알려줘', scope: ADMIN, data: fake.data, now: NOW })
  assert.equal(byProject.kind, 'answer')
  assert.equal(byProject.filters?.projectId, 'SYN-PRJ-001')
  assert.match(byProject.answer, /104,000원/)
  assert.match(byProject.answer, /95,000원/)
  assert.match(byProject.answer, /3건/)
  assert.doesNotMatch(byProject.answer, /20,000원/)

  const all = await askEnswer({ question: '이번 달 전체 사용 금액은?', scope: ADMIN, data: fake.data, now: NOW })
  assert.equal(fake.calls.at(-1)?.employeeNo, undefined)
  assert.match(all.answer, /124,000원/)
  assert.match(all.answer, /113,000원/)
})

test('4-4. 모호한 질문·빈 입력·비문자열·과도하게 긴 질문은 clarify로 안전하게 응답한다', async () => {
  const fake = createFakeData()
  const ask = (question: unknown, scope: EnswerScope = ADMIN, context?: unknown) =>
    askEnswer({ question: question as string, scope, data: fake.data, now: NOW, context: context as never })

  const ambiguous = await ask('지출 알려줘')
  assert.equal(ambiguous.kind, 'clarify')
  assert.equal(ambiguous.intent, 'clarify')
  assert.doesNotMatch(ambiguous.answer, /\d[\d,]*원/)
  assert.equal(ambiguous.facts, undefined)
  assert.equal(fake.calls.length, 0)

  const empty = await ask('')
  assert.equal(empty.kind, 'clarify')
  const blank = await ask('   \n\t ')
  assert.equal(blank.kind, 'clarify')
  const notString = await ask(null)
  assert.equal(notString.kind, 'clarify')
  const numberQuestion = await ask(12345)
  assert.equal(numberQuestion.kind, 'clarify')
  const tooLong = await ask('가'.repeat(501))
  assert.equal(tooLong.kind, 'clarify')
  assert.equal(tooLong.kind === 'clarify' && tooLong.answer.includes('500자'), true)

  const garbage = await ask('ㅁㄴㅇㄹ')
  assert.ok(garbage.kind === 'clarify' || garbage.kind === 'error')
  const followWithoutContext = await ask('그럼 지난달은?', EMPLOYEE_1001)
  assert.equal(followWithoutContext.kind, 'clarify')
  const followWithGarbageContext = await ask('그럼 지난달은?', ADMIN, { intent: 'bogus', month: 'nope' })
  assert.equal(followWithGarbageContext.kind, 'clarify')
  // None of the invalid/ambiguous inputs may have touched the data layer.
  assert.equal(fake.calls.length, 0)
})

test('4-5. provider: 계산 문맥만 전달하고 반환문을 answer로 쓰며 예외·비문자열은 안전한 error가 된다', async () => {
  const fake = createFakeData()
  let received: Record<string, unknown> | null = null
  const provider = {
    name: 'fake-provider',
    compose(ctx: unknown) {
      received = ctx as Record<string, unknown>
      return '  외부 모델이 작성한 문장입니다.  '
    },
  }
  const reply = await askEnswer({
    question: '이번 달 전체 사용 금액은?',
    scope: ADMIN,
    data: fake.data,
    now: NOW,
    provider,
  })
  assert.equal(reply.kind, 'answer')
  assert.equal(reply.answer, '외부 모델이 작성한 문장입니다.')
  assert.ok((reply.cards ?? []).length > 0)
  assert.ok((reply.tables ?? []).length > 0)
  assert.ok(received)
  const ctx = received as Record<string, unknown>
  assert.equal(ctx.role, 'admin')
  assert.equal(ctx.intent, 'monthly_summary')
  assert.equal(ctx.kind, 'answer')
  assert.deepEqual(ctx.period, { month: '2026-12', compareMonth: null })
  assert.equal(ctx.month, '2026-12')
  assert.equal(ctx.groupBy, 'none')
  assert.equal(ctx.receiptCount, 4)
  assert.deepEqual(ctx.missing, { total: 0, expense: 0 })
  const serialized = JSON.stringify(ctx)
  assert.doesNotMatch(serialized, /이번 달 전체 사용 금액|합성 가맹점|store|sqlite|apiKey|SECRET/i)
  assert.equal(Object.keys(ctx).some((key) => /question|store|key|raw/i.test(key)), false)

  const throwing = await askEnswer({
    question: '이번 달 전체 사용 금액은?',
    scope: ADMIN,
    data: fake.data,
    now: NOW,
    provider: {
      name: 'throws',
      compose() {
        throw new Error('SECRET-KEY-123 /internal/path')
      },
    },
  })
  assert.equal(throwing.kind, 'error')
  assert.doesNotMatch(JSON.stringify(throwing), /SECRET-KEY-123|internal\/path/)
  assert.match(throwing.answer, /다시 시도/)
  assert.equal(throwing.cards, undefined)
  assert.equal(throwing.tables, undefined)

  for (const bad of [42, null, '', '   ', { text: 'nope' }]) {
    const broken = await askEnswer({
      question: '이번 달 전체 사용 금액은?',
      scope: ADMIN,
      data: fake.data,
      now: NOW,
      provider: { name: 'bad-return', compose: () => bad as never },
    })
    assert.equal(broken.kind, 'error')
    assert.match(broken.answer, /다시 시도/)
    assert.deepEqual(broken.suggestions, (await askEnswer({ question: '이번 달 전체 사용 금액은?', scope: ADMIN, data: fake.data, now: NOW })).suggestions)
  }
})

test('4-6. 외부 호출 0건: 전역 fetch가 throw해도 규칙 기반 조회가 정상 동작한다', async () => {
  const originalFetch = globalThis.fetch
  let fetchCalls = 0
  globalThis.fetch = (() => {
    fetchCalls += 1
    throw new Error('network is disabled in this test')
  }) as typeof fetch
  try {
    const fake = createFakeData({ erp: { total: 10, matched: 6, mismatch: 3, needsReview: 1, confirmed: 4, unreviewed: 5 } })
    for (const [question, scope] of [
      ['이번 달 내 총 사용 금액은?', EMPLOYEE_1001],
      ['프로젝트별 지출 합계를 보여줘.', ADMIN],
      ['ERP 대조 결과 알려줘', ADMIN],
    ] as Array<[string, EnswerScope]>) {
      const reply = await askEnswer({ question, scope, data: fake.data, now: NOW })
      assert.equal(reply.kind, 'answer')
    }
    assert.equal(fetchCalls, 0)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('4-7. ERP: 관리자에게만 erpSummary를 답변·facts.erp에 반영하고 없으면 안내한다', async () => {
  const summary: EnswerErpSummary = { total: 10, matched: 6, mismatch: 3, needsReview: 1, confirmed: 4, unreviewed: 5 }
  const fake = createFakeData({ erp: summary })
  const reply = await askEnswer({ question: 'ERP 대조 결과 알려줘', scope: ADMIN, data: fake.data, now: NOW })
  assert.equal(reply.kind, 'answer')
  assert.equal(reply.intent, 'erp_status')
  assert.match(reply.answer, /전체 10건/)
  assert.match(reply.answer, /일치 6건/)
  assert.match(reply.answer, /불일치 3건/)
  assert.match(reply.answer, /확인 필요 1건/)
  assert.match(reply.answer, /확인 완료 4건/)
  assert.match(reply.answer, /미검토 5건/)
  assert.deepEqual((reply.facts as Record<string, unknown>).erp, summary)
  assert.equal(fake.erpCalls(), 1)

  const mismatchOnly = await askEnswer({ question: '불일치 건수 알려줘', scope: ADMIN, data: fake.data, now: NOW })
  assert.equal(mismatchOnly.intent, 'erp_status')
  assert.deepEqual((mismatchOnly.facts as Record<string, unknown>).erp, summary)

  const absent = createFakeData({ erp: 'absent' })
  const noFn = await askEnswer({ question: 'ERP 대조 결과 알려줘', scope: ADMIN, data: absent.data, now: NOW })
  assert.equal(noFn.kind, 'empty')
  assert.match(noFn.answer, /ERP 대조 요약 정보가 없어/)
  assert.equal((noFn.facts as Record<string, unknown>).erp, null)

  const nullSummary = createFakeData({ erp: null })
  const nullReply = await askEnswer({ question: 'ERP 대조 결과 알려줘', scope: ADMIN, data: nullSummary.data, now: NOW })
  assert.equal(nullReply.kind, 'empty')
  assert.match(nullReply.answer, /확인할 수 없어요/)
  assert.equal((nullReply.facts as Record<string, unknown>).erp, null)

  // Employee cannot reach ERP data and erpSummary is never invoked for them.
  const employeeErp = await askEnswer({ question: 'ERP 대조 결과 알려줘', scope: EMPLOYEE_1001, data: fake.data, now: NOW })
  assert.equal(employeeErp.kind, 'clarify')
  assert.match(employeeErp.answer, /관리자만/)
  assert.equal(fake.erpCalls(), 2) // only the two admin calls above
  assert.doesNotMatch(JSON.stringify(employeeErp), /불일치 3건|needsReview|matched/)
})

test('12. 토글: KHUDDAK_ENSWER가 정확히 "1"일 때만 활성화된다', () => {
  assert.equal(isEnswerEnabled(), false)
  assert.equal(isEnswerEnabled({}), false)
  assert.equal(isEnswerEnabled({ KHUDDAK_ENSWER: '0' }), false)
  assert.equal(isEnswerEnabled({ KHUDDAK_ENSWER: 'true' }), false)
  assert.equal(isEnswerEnabled({ KHUDDAK_ENSWER: 'TRUE' }), false)
  assert.equal(isEnswerEnabled({ KHUDDAK_ENSWER: ' 1 ' }), false)
  assert.equal(isEnswerEnabled({ KHUDDAK_ENSWER: '' }), false)
  assert.equal(isEnswerEnabled({ KHUDDAK_ENSWER: '1' }), true)
  assert.equal(isEnswerEnabled({ KHUDDAK_ENSWER: '1', OTHER: '1' }), true)
})
