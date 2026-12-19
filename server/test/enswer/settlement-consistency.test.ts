import test from 'node:test'
import assert from 'node:assert/strict'
import {
  fetchReceipts,
  groupByProject,
  UNASSIGNED_PROJECT_ID,
  UNASSIGNED_PROJECT_LABEL,
} from '../../src/enswer/analysis.ts'
import type {
  EnswerDataAccess,
  EnswerFilters,
  EnswerProject,
  EnswerReceipt,
  EnswerScope,
} from '../../src/enswer/types.ts'

const admin: EnswerScope = { role: 'admin' }
const self: EnswerScope = { role: 'employee', employeeNo: '1001' }
const projects: EnswerProject[] = [
  { id: 'SYN-PRJ-001', name: '알파 프로젝트' },
  { id: 'SYN-PRJ-002', name: '베타 프로젝트' },
]

function receipt(id: string, overrides: Partial<EnswerReceipt> = {}): EnswerReceipt {
  return {
    id,
    employeeNo: '1001',
    employeeName: '합성직원 하나',
    department: '합성재무팀',
    paidOn: '2026-12-19',
    projectId: 'SYN-PRJ-001',
    purposeAccount: 'SYN-EXP-01',
    total: 10000,
    taxableSupply: 10000,
    exempt: 0,
    vat: 0,
    expenseAmount: 10000,
    workflow: { state: 'submitted' },
    ...overrides,
  }
}

const rows: EnswerReceipt[] = [
  receipt('submitted', { workflow: { state: 'submitted' } }),
  receipt('approved', { workflow: { state: 'approved' } }),
  receipt('returned', { workflow: { state: 'returned' } }),
  receipt('suspect', {
    workflow: { state: 'approved' },
    duplicateState: 'suspect',
    duplicateResolution: null,
  }),
  receipt('confirmed', {
    workflow: { state: 'submitted' },
    duplicateState: 'none',
    duplicateResolution: 'duplicate',
  }),
  receipt('ineligible', {
    workflow: { state: 'approved' },
    duplicateState: 'none',
    duplicateResolution: null,
    settlementEligible: false,
  }),
  receipt('other-approved', {
    employeeNo: 'A-2002',
    employeeName: '합성직원 둘',
    workflow: { state: 'approved' },
  }),
  receipt('other-suspect', {
    employeeNo: 'A-2002',
    employeeName: '합성직원 둘',
    workflow: { state: 'approved' },
    duplicateState: 'suspect',
  }),
]

function mockData(): { data: EnswerDataAccess; calls: EnswerFilters[] } {
  const calls: EnswerFilters[] = []
  return {
    calls,
    data: {
      // Deliberately ignore filters and return every row so the ENSWER-side
      // scope and settlement filters are exercised independently.
      listReceipts(filters) {
        calls.push(filters)
        return rows
      },
      listProjects: () => projects,
      listEmployees: () => [],
    },
  }
}

function ids(receipts: EnswerReceipt[]): string[] {
  return receipts.map((item) => item.id)
}

test('기본 조회는 중복 의심·확정과 정산 제외 영수증을 빼고 제출·승인·반환을 포함한다', () => {
  const { data } = mockData()
  assert.deepEqual(ids(fetchReceipts(data, admin, {})), [
    'submitted',
    'approved',
    'returned',
    'other-approved',
  ])
  assert.deepEqual(ids(fetchReceipts(data, self, {})), ['submitted', 'approved', 'returned'])
})

test('settlementOnly는 승인되었고 정산 대상인 영수증만 남긴다', () => {
  const { data } = mockData()
  assert.deepEqual(ids(fetchReceipts(data, admin, { settlementOnly: true })), [
    'approved',
    'other-approved',
  ])
  assert.deepEqual(ids(fetchReceipts(data, self, { settlementOnly: true })), ['approved'])
})

test('상태 필터는 공통 정산 분류 의미를 따른다', () => {
  const { data } = mockData()
  assert.deepEqual(ids(fetchReceipts(data, admin, { status: 'approved' })), [
    'approved',
    'other-approved',
  ])
  assert.deepEqual(ids(fetchReceipts(data, admin, { status: 'settled' })), [
    'approved',
    'other-approved',
  ])
  assert.deepEqual(ids(fetchReceipts(data, admin, { status: 'unsettled' })), [
    'submitted',
    'returned',
    'suspect',
    'confirmed',
    'ineligible',
    'other-suspect',
  ])
  assert.deepEqual(ids(fetchReceipts(data, admin, { status: 'duplicate' })), [
    'suspect',
    'confirmed',
    'other-suspect',
  ])
  assert.deepEqual(ids(fetchReceipts(data, admin, { status: 'suspect' })), [
    'suspect',
    'other-suspect',
  ])
  assert.deepEqual(ids(fetchReceipts(data, admin, { status: 'confirmed' })), ['confirmed'])
  assert.deepEqual(ids(fetchReceipts(data, admin, { status: 'submitted' })), ['submitted'])
  assert.deepEqual(ids(fetchReceipts(data, admin, { status: 'pending' })), ['submitted'])
  assert.deepEqual(ids(fetchReceipts(data, admin, { status: 'returned' })), ['returned'])
})

test('상태 필터는 쉼표 OR, 공백·대소문자, all과 알 수 없는 토큰을 처리한다', () => {
  const { data } = mockData()
  assert.deepEqual(ids(fetchReceipts(data, admin, { status: 'returned, confirmed' })), [
    'returned',
    'confirmed',
  ])
  assert.deepEqual(ids(fetchReceipts(data, admin, { status: 'PENDING, suspect' })), [
    'submitted',
    'suspect',
    'other-suspect',
  ])
  assert.deepEqual(ids(fetchReceipts(data, admin, { status: 'submitted,duplicate' })), [
    'submitted',
    'suspect',
    'confirmed',
    'other-suspect',
  ])
  assert.deepEqual(ids(fetchReceipts(data, admin, { status: 'unknown' })), [])
  assert.deepEqual(ids(fetchReceipts(data, admin, { status: 'unknown,returned' })), ['returned'])
  assert.deepEqual(ids(fetchReceipts(data, admin, { status: 'all' })), ids(rows))
})

test('명시적 상태와 settlementOnly를 함께 쓰면 교집합만 반환한다', () => {
  const { data } = mockData()
  assert.deepEqual(
    ids(fetchReceipts(data, admin, { status: 'approved,returned', settlementOnly: true })),
    ['approved', 'other-approved'],
  )
  assert.deepEqual(ids(fetchReceipts(data, admin, { status: 'duplicate', settlementOnly: true })), [])
})

test('사원 범위는 다른 사원을 요청하는 필터보다 먼저 적용된다', () => {
  const { data, calls } = mockData()
  const defaultScoped = fetchReceipts(data, self, { employeeNo: 'A-2002' })
  assert.deepEqual(ids(defaultScoped), ['submitted', 'approved', 'returned'])
  assert.equal(calls.at(-1)?.employeeNo, '1001')

  const approvedScoped = fetchReceipts(data, self, {
    employeeNo: 'A-2002',
    status: 'approved',
  })
  assert.deepEqual(ids(approvedScoped), ['approved'])
  assert.equal(calls.at(-1)?.employeeNo, '1001')

  const duplicateScoped = fetchReceipts(data, self, { status: 'duplicate' })
  assert.deepEqual(ids(duplicateScoped), ['suspect', 'confirmed'])
  assert.ok(duplicateScoped.every((item) => item.employeeNo === '1001'))

  const allScoped = fetchReceipts(data, self, { employeeNo: 'A-2002', status: 'all' })
  assert.ok(allScoped.every((item) => item.employeeNo === '1001'))
  assert.ok(!ids(allScoped).includes('other-approved'))
  assert.ok(!ids(allScoped).includes('other-suspect'))
})

test('프로젝트별 집계는 디렉터리에 없을 때 영수증 프로젝트명을 쓰고 미지정을 보존한다', () => {
  const projectRows: EnswerReceipt[] = [
    receipt('directory-match', { projectId: 'SYN-PRJ-001', projectName: '영수증 표시명' }),
    receipt('name-fallback', { projectId: 'SYN-PRJ-999', projectName: '현장 프로젝트' }),
    receipt('id-fallback', { projectId: 'SYN-PRJ-777', projectName: '   ' }),
    receipt('no-project-with-name', { projectId: null, projectName: '무시할 이름' }),
    receipt('empty-project-with-name', { projectId: '  ', projectName: '무시할 이름' }),
    receipt('late-name-first', { projectId: 'SYN-PRJ-555', projectName: null }),
    receipt('late-name-second', { projectId: 'SYN-PRJ-555', projectName: '뒤늦은 이름' }),
  ]
  const groups = groupByProject(projectRows, projects)
  const byKey = new Map(groups.map((group) => [group.key, group]))

  assert.equal(byKey.get('SYN-PRJ-001')?.name, '알파 프로젝트')
  assert.equal(byKey.get('SYN-PRJ-999')?.name, '현장 프로젝트')
  assert.equal(byKey.get('SYN-PRJ-777')?.name, 'SYN-PRJ-777')
  assert.equal(byKey.get('SYN-PRJ-555')?.name, '뒤늦은 이름')
  assert.equal(byKey.get('SYN-PRJ-555')?.count, 2)

  const unassigned = byKey.get(UNASSIGNED_PROJECT_ID)
  assert.equal(unassigned?.name, UNASSIGNED_PROJECT_LABEL)
  assert.equal(unassigned?.projectId, null)
  assert.equal(unassigned?.count, 2)
})
