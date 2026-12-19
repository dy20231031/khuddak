import assert from 'node:assert/strict'
import test from 'node:test'
import { askEnswer, type EnswerContext, type EnswerReceipt, type EnswerScope } from '../../src/enswer/index.ts'
import { createSyntheticLookup } from '../../src/lookup.ts'

const catalog = createSyntheticLookup()
const employees = catalog.listEmployees()
const projects = catalog.listProjects()
const admin: EnswerScope = { role: 'admin' }
const self: EnswerScope = { role: 'employee', employeeNo: '1001' }
const now = () => new Date('2026-12-19T03:00:00Z')

function receipt(i: number, month: string, total: number): EnswerReceipt {
  const { employeeNo, name, department } = employees[i]
  return {
    id: month + employeeNo, employeeNo, employeeName: name, department, paidOn: month + '-19',
    total, expenseAmount: total, vat: 0, exempt: total, taxableSupply: 0,
    projectId: projects[i % 2].id, purposeAccount: 'SYN-EXP-01',
    workflow: { state: i === 0 ? 'approved' : i === 1 ? 'submitted' : 'returned' },
  }
}

const rows = [
  receipt(0, '2026-12', 100), receipt(1, '2026-12', 200), receipt(2, '2026-12', 400),
  receipt(0, '2026-11', 1000), receipt(1, '2026-11', 2000), receipt(2, '2026-11', 4000),
  receipt(0, '2025-12', 10000), receipt(1, '2025-12', 20000),
]

// Deliberately return all rows to exercise the independent server-side filters.
const data = { listEmployees: () => employees, listProjects: () => projects, listReceipts: () => rows }
const ask = (question: string, scope: EnswerScope = admin, context?: EnswerContext) =>
  askEnswer({ question, scope, context, data, now })

async function clarify(question: string, scope: EnswerScope = admin, context?: EnswerContext) {
  const out = await ask(question, scope, context)
  assert.equal(out.kind, 'clarify', question)
  assert.doesNotMatch(out.answer, /\d[\d,]*\s*(원|건)/)
  assert.equal(out.facts, undefined)
  assert.equal(out.cards, undefined)
  assert.equal(out.tables, undefined)
}

test('사원의 소속 팀을 포함한 부서 질의는 본인 금액으로 대체하지 않는다', async () => {
  for (const q of ['이번 달 합성개발1팀 결제 총액', '우리 팀 지출', '이번 달 부서 지출', '이번 달 합성직원 둘 결제 총액',
    '이번 달 전체 결제 총액', '이번 달 모든 사원 총액', '이번 달 팀 지출'])
    await clarify(q, self)
  const project = await ask('이번 달 SYN-PRJ-001 결제 총액', self)
  assert.equal(project.kind, 'answer')
  assert.equal(project.filters?.employeeNo, '1001')
  assert.equal(project.filters?.projectId, 'SYN-PRJ-001')
  assert.match(project.answer, /100원/)
})

test('기준 연도 및 명시 월을 지키고 지원하지 않는 기간은 현재 월로 대체하지 않는다', async () => {
  const prior = await ask('작년 12월 내 총액', self)
  assert.equal(prior.filters?.month, '2025-12')
  assert.match(prior.answer, /10,000원/)
  const comparison = await ask('올해 12월과 작년 12월 총액 비교')
  assert.equal(comparison.filters?.month, '2026-12')
  assert.equal(comparison.filters?.compareMonth, '2025-12')
  const first = await ask('합성재무팀 지출')
  for (const q of ['13월 합성재무팀 합계', '0월 지출', '2026-13 프로젝트별 지출', '2026년 00월 지출',
    '111월 사원별 사용액', '작년 전체 지출', '2026년 11월부터 12월까지 합계', '11월과 12월 총액 합계'])
    await clarify(q, admin, first.context)
})

test('조건을 인식하지 못하면 더 넓은 범위나 첫 번째 대상의 집계를 내지 않는다', async () => {
  for (const q of [
    '이번 달 합성재무팀 제외 총액', '이번 달 합성직원 하나 빼고 지출', '이번 달 합성직원 넷 결제 총액',
    '이번 달 9876 사원 지출', '이번 달 없는팀 지출', '이번 달 감마 프로젝트 총액', '이번 달 우리 팀 총액',
    '이번 달 합성재무팀과 합성개발1팀 총액', '이번 달 합성직원 하나와 합성직원 둘 결제 총액',
    '이번 달 알파와 베타 프로젝트 총액', '이번 달 승인 완료된 영수증 합계', '이번 달 보완 요청 금액',
    '지난달 반려된 영수증', '이번 달 승인 대기 영수증만', '이번 달 부서 지출', '이번 달 내 총액',
  ]) await clarify(q)
  await clarify('이번 달 보완 요청 금액', self)
  assert.match((await ask('이번 달 합성재무팀 승인금액')).answer, /600원/)
  assert.match((await ask('이번 달 합성직원 둘 사용 금액')).answer, /200원/)
  assert.match((await ask('이번 달 베타 프로젝트 지출')).answer, /200원/)
})

test('카드 승인금액을 관리자 승인 완료 합계처럼 안내하지 않는다', async () => {
  await clarify('이번 달 내 승인 금액은?', self)
  await clarify('이번 달 전체 승인 금액은?')
  await clarify('프로젝트별 승인 금액과 건수는?')
  await clarify('사원별 승인 금액')
  await clarify('이번 달 미승인 금액')
  await clarify('이번 달 승인액')
  const total = await ask('이번 달 합성재무팀 승인금액')
  assert.match(total.answer, /600원/)
  assert.match(total.answer, /카드 승인금액/)
  assert.match((await ask('이번 달 전체 사용 금액은?')).answer, /700원/)
})

test('후속 질문이 대상만 바꾸면 기간은 유지하고 이전의 상충하는 조건은 비운다', async () => {
  const team = await ask('지난달 합성재무팀 지출')
  const person = await ask('합성직원 하나는?', admin, team.context)
  assert.deepEqual(person.filters, { month: '2026-11', employeeNo: '1001' })
  assert.match(person.answer, /1,000원/)
  const teamAgain = await ask('합성재무팀은?', admin, person.context)
  assert.deepEqual(teamAgain.filters, { month: '2026-11', department: '합성재무팀' })
  assert.match(teamAgain.answer, /6,000원/)
  const all = await ask('전체 부서별로?', admin, team.context)
  assert.deepEqual(all.filters, {month:'2026-11'})
  await clarify('미등록팀 지출은?', admin, team.context)
})

test('처리할 내역의 후속 기간만 이어받고 새 총액 질문에 대기분만 합산하지 않는다', async () => {
  const pending = await ask('이번 달 처리할 영수증')
  assert.equal(pending.intent, 'pending_receipts')
  const prior = await ask('지난달은?', admin, pending.context)
  assert.equal(prior.intent, 'pending_receipts')
  assert.match(prior.answer, /6,000원/)
  const total = await ask('이번 달 총액은?', admin, pending.context)
  assert.equal(total.intent, 'monthly_summary')
  assert.match(total.answer, /700원/)
})
