import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SqliteStore, type ReceiptWorkflow } from '../src/store.ts'
import { validateReceiptInput, type ReceiptDraft } from '../src/domain.ts'
import { createSyntheticLookup } from '../src/lookup.ts'

const lookup = createSyntheticLookup()

function makeDraft(overrides: Record<string, unknown> = {}): ReceiptDraft {
  const defaults = {
    employeeNo: '1001',
    merchantName: '합성 가맹점 A',
    businessNo: '000-00-00000',
    paidOn: '2026-12-19',
    approvalNo: '00001001',
    total: 16000,
    taxableSupply: 10000,
    exempt: 5000,
    vat: 1000,
    purposeAccount: 'SYN-EXP-01',
    purposeSubAccount: 'SYN-EXP-01-01',
    projectId: 'SYN-PRJ-001',
    companions: [{ type: 'external', name: '합성 외부인' }],
  }
  const merged = { ...defaults, ...overrides }
  // Distinct employee receipts keep distinct approval numbers so they are not duplicate-settlement candidates.
  if (merged.employeeNo === 'A-2002' && !('approvalNo' in overrides)) merged.approvalNo = '00002002'
  return validateReceiptInput(
    merged,
    lookup,
  )
}

function openStore(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), 'khuddak-workflow-history-'))
  const store = new SqliteStore(dataDir)
  t.after(() => {
    try {
      store.close()
    } finally {
      rmSync(dataDir, { recursive: true, force: true })
    }
  })
  return { store, dataDir }
}

test('제출·보완 요청·재제출·재보완 요청·재제출·승인 이력을 버전 순서와 네 필드로 보존한다', (t) => {
  const { store } = openStore(t)
  const id = 'receipt-A'

  const submitted1 = store.createReceipt(id, makeDraft(), null)
  assert.deepEqual(store.listReceiptWorkflow(id), [
    { state: 'submitted', reason: null, version: 1, updatedAt: submitted1.createdAt },
  ])

  const returned1 = store.decideReceipt(id, { action: 'return', reason: '보완 요청 사유 A-1', version: 1 })!
  assert.equal(returned1.workflow.state, 'returned')
  assert.equal(returned1.workflow.reason, '보완 요청 사유 A-1')
  assert.equal(returned1.workflow.version, 2)
  assert.equal(new Date(returned1.workflow.updatedAt!).toISOString(), returned1.workflow.updatedAt)
  assert.deepEqual(store.listReceiptWorkflow(id), [submitted1.workflow, returned1.workflow])

  const submitted2 = store.updateReceipt(
    id,
    makeDraft({ merchantName: '합성 가맹점 A-2', vat: 900, taxableSupply: 10100 }),
    2,
  )!
  assert.equal(submitted2.workflow.state, 'submitted')
  assert.equal(submitted2.workflow.reason, null)
  assert.equal(submitted2.workflow.version, 3)
  assert.deepEqual(store.listReceiptWorkflow(id), [submitted1.workflow, returned1.workflow, submitted2.workflow])

  const returned2 = store.decideReceipt(id, { action: 'return', reason: '보완 요청 사유 A-2', version: 3 })!
  assert.equal(returned2.workflow.state, 'returned')
  assert.equal(returned2.workflow.reason, '보완 요청 사유 A-2')
  assert.equal(returned2.workflow.version, 4)
  assert.deepEqual(store.listReceiptWorkflow(id), [
    submitted1.workflow,
    returned1.workflow,
    submitted2.workflow,
    returned2.workflow,
  ])

  const submitted3 = store.updateReceipt(
    id,
    makeDraft({ merchantName: '합성 가맹점 A-3', vat: 900, taxableSupply: 10100 }),
    4,
  )!
  assert.equal(submitted3.workflow.state, 'submitted')
  assert.equal(submitted3.workflow.reason, null)
  assert.equal(submitted3.workflow.version, 5)
  assert.deepEqual(store.listReceiptWorkflow(id), [
    submitted1.workflow,
    returned1.workflow,
    submitted2.workflow,
    returned2.workflow,
    submitted3.workflow,
  ])

  const approved = store.decideReceipt(id, { action: 'approve', version: 5 })!
  assert.equal(approved.workflow.state, 'approved')
  assert.equal(approved.workflow.reason, null)
  assert.equal(approved.workflow.version, 6)

  const history = store.listReceiptWorkflow(id)
  assert.deepEqual(history, [
    submitted1.workflow,
    returned1.workflow,
    submitted2.workflow,
    returned2.workflow,
    submitted3.workflow,
    approved.workflow,
  ])
  assert.deepEqual(history.map((entry) => entry.version), [1, 2, 3, 4, 5, 6])
  assert.deepEqual(history.map((entry) => entry.state), [
    'submitted',
    'returned',
    'submitted',
    'returned',
    'submitted',
    'approved',
  ])
  assert.deepEqual(history.map((entry) => entry.reason), [
    null,
    '보완 요청 사유 A-1',
    null,
    '보완 요청 사유 A-2',
    null,
    null,
  ])

  for (const entry of history) {
    assert.deepEqual(Object.keys(entry).sort(), ['reason', 'state', 'updatedAt', 'version'])
    assert.ok(['submitted', 'returned', 'approved'].includes(entry.state))
    assert.ok(Number.isInteger(entry.version))
    assert.equal(typeof entry.updatedAt, 'string')
    assert.equal(new Date(entry.updatedAt!).toISOString(), entry.updatedAt)
  }
  for (let index = 1; index < history.length; index += 1) {
    assert.ok(history[index].updatedAt! >= history[index - 1].updatedAt!)
  }
  assert.deepEqual(history.at(-1), store.getReceipt(id)!.workflow)
})

test('두 영수증의 이력은 서로 섞이지 않고 알 수 없는 id와 조회 문자열은 빈 배열을 돌려준다', (t) => {
  const { store } = openStore(t)
  const idA = 'history-A'
  const idB = 'history-B'

  const createdA = store.createReceipt(idA, makeDraft({ merchantName: '합성 가맹점 A' }), null)
  const createdB = store.createReceipt(
    idB,
    makeDraft({ employeeNo: 'A-2002', merchantName: '합성 가맹점 B' }),
    null,
  )

  const returnedA = store.decideReceipt(idA, { action: 'return', reason: 'A 보완 요청 1', version: 1 })!
  assert.deepEqual(store.listReceiptWorkflow(idB), [createdB.workflow])

  const returnedB = store.decideReceipt(idB, { action: 'return', reason: 'B 보완 요청 1', version: 1 })!
  assert.deepEqual(store.listReceiptWorkflow(idA), [createdA.workflow, returnedA.workflow])

  const updatedA = store.updateReceipt(
    idA,
    makeDraft({ merchantName: '합성 가맹점 A-2', vat: 900, taxableSupply: 10100 }),
    2,
  )!
  assert.deepEqual(store.listReceiptWorkflow(idB), [createdB.workflow, returnedB.workflow])

  const updatedB = store.updateReceipt(
    idB,
    makeDraft({ employeeNo: 'A-2002', merchantName: '합성 가맹점 B-2', vat: 900, taxableSupply: 10100 }),
    2,
  )!
  assert.deepEqual(store.listReceiptWorkflow(idA), [createdA.workflow, returnedA.workflow, updatedA.workflow])

  const approvedA = store.decideReceipt(idA, { action: 'approve', version: 3 })!
  assert.deepEqual(store.listReceiptWorkflow(idB), [
    createdB.workflow,
    returnedB.workflow,
    updatedB.workflow,
  ])

  const approvedB = store.decideReceipt(idB, { action: 'approve', version: 3 })!

  const historyA = store.listReceiptWorkflow(idA)
  const historyB = store.listReceiptWorkflow(idB)
  assert.deepEqual(historyA, [createdA.workflow, returnedA.workflow, updatedA.workflow, approvedA.workflow])
  assert.deepEqual(historyB, [createdB.workflow, returnedB.workflow, updatedB.workflow, approvedB.workflow])
  assert.deepEqual(historyA.map((entry) => entry.version), [1, 2, 3, 4])
  assert.deepEqual(historyB.map((entry) => entry.version), [1, 2, 3, 4])
  assert.deepEqual(historyA.map((entry) => entry.reason), [null, 'A 보완 요청 1', null, null])
  assert.deepEqual(historyB.map((entry) => entry.reason), [null, 'B 보완 요청 1', null, null])
  assert.ok(!JSON.stringify(historyA).includes('B 보완 요청'))
  assert.ok(!JSON.stringify(historyB).includes('A 보완 요청'))

  for (const unknown of [
    '없는-id',
    '',
    "x' OR '1'='1",
    `${idA}' OR '1'='1`,
    `${idA}' --`,
    'history-a',
    `${idA} `,
  ]) {
    assert.deepEqual(store.listReceiptWorkflow(unknown), [])
  }
})

test('저장소를 닫고 같은 데이터디렉터리로 다시 열어도 모든 이력이 유지되고 다음 버전으로 이어진다', (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'khuddak-workflow-history-'))
  let store = new SqliteStore(dataDir)
  t.after(() => {
    try {
      store.close()
    } catch {
      // already closed
    } finally {
      rmSync(dataDir, { recursive: true, force: true })
    }
  })

  const createdA = store.createReceipt('persist-A', makeDraft(), null)
  const createdB = store.createReceipt(
    'persist-B',
    makeDraft({ employeeNo: 'A-2002', merchantName: '합성 가맹점 B' }),
    null,
  )
  store.decideReceipt('persist-A', { action: 'return', reason: '첫 번째 보완 요청', version: 1 })
  store.updateReceipt(
    'persist-A',
    makeDraft({ merchantName: '합성 가맹점 A-2', vat: 900, taxableSupply: 10100 }),
    2,
  )
  store.decideReceipt('persist-A', { action: 'return', reason: '두 번째 보완 요청', version: 3 })
  store.decideReceipt('persist-B', { action: 'return', reason: 'B 보완 요청', version: 1 })

  const beforeA = store.listReceiptWorkflow('persist-A')
  const beforeB = store.listReceiptWorkflow('persist-B')
  assert.deepEqual(beforeA.map((entry) => entry.version), [1, 2, 3, 4])
  assert.deepEqual(beforeB.map((entry) => entry.version), [1, 2])
  assert.equal(beforeA[0].updatedAt, createdA.createdAt)
  assert.equal(beforeB[0].updatedAt, createdB.createdAt)
  assert.deepEqual(beforeA.at(-1), store.getReceipt('persist-A')!.workflow)

  store.close()
  store = new SqliteStore(dataDir)

  assert.deepEqual(store.listReceiptWorkflow('persist-A'), beforeA)
  assert.deepEqual(store.listReceiptWorkflow('persist-B'), beforeB)
  assert.deepEqual(store.getReceipt('persist-A')!.workflow, beforeA.at(-1))
  assert.deepEqual(store.getReceipt('persist-B')!.workflow, beforeB.at(-1))

  const resubmitted = store.updateReceipt(
    'persist-A',
    makeDraft({ merchantName: '합성 가맹점 A-3', vat: 900, taxableSupply: 10100 }),
    4,
  )!
  assert.equal(resubmitted.workflow.state, 'submitted')
  assert.equal(resubmitted.workflow.reason, null)
  assert.equal(resubmitted.workflow.version, 5)

  const approved = store.decideReceipt('persist-A', { action: 'approve', version: 5 })!
  assert.equal(approved.workflow.state, 'approved')
  assert.equal(approved.workflow.version, 6)
  const afterA = store.listReceiptWorkflow('persist-A')
  assert.deepEqual(afterA.slice(0, 4), beforeA)
  assert.deepEqual(afterA[4], resubmitted.workflow)
  assert.deepEqual(afterA.at(-1), approved.workflow)
  assert.deepEqual(afterA.map((entry) => entry.version), [1, 2, 3, 4, 5, 6])
  assert.deepEqual(store.listReceiptWorkflow('persist-B'), beforeB)
})

test('영수증을 삭제하면 그 이력만 외래키 cascade로 지워지고 다른 영수증 이력은 남는다', (t) => {
  const { store } = openStore(t)
  const idA = 'cascade-A'
  const idB = 'cascade-B'

  store.createReceipt(idA, makeDraft(), null)
  store.createReceipt(idB, makeDraft({ employeeNo: 'A-2002', merchantName: '합성 가맹점 B' }), null)
  store.decideReceipt(idA, { action: 'return', reason: 'A 보완 요청 1', version: 1 })
  store.updateReceipt(
    idA,
    makeDraft({ merchantName: '합성 가맹점 A-2', vat: 900, taxableSupply: 10100 }),
    2,
  )
  store.decideReceipt(idA, { action: 'return', reason: 'A 보완 요청 2', version: 3 })
  const returnedB = store.decideReceipt(idB, { action: 'return', reason: 'B 보완 요청 1', version: 1 })!

  assert.deepEqual(store.listReceiptWorkflow(idA).map((entry) => entry.version), [1, 2, 3, 4])
  const historyB = store.listReceiptWorkflow(idB)
  assert.deepEqual(historyB.map((entry) => entry.version), [1, 2])

  assert.equal(store.deleteReceipt(idA).found, true)
  assert.deepEqual(store.listReceiptWorkflow(idA), [])
  assert.equal(store.getReceipt(idA), null)
  assert.deepEqual(store.listReceiptWorkflow(idB), historyB)
  assert.deepEqual(store.getReceipt(idB)!.workflow, returnedB.workflow)

  assert.equal(store.deleteReceipt(idA).found, false)
  assert.deepEqual(store.listReceiptWorkflow(idA), [])
  assert.deepEqual(store.listReceiptWorkflow(idB), historyB)

  const recreated = store.createReceipt(idA, makeDraft(), null)
  assert.deepEqual(store.listReceiptWorkflow(idA), [
    { state: 'submitted', reason: null, version: 1, updatedAt: recreated.createdAt },
  ])
  assert.deepEqual(store.getReceipt(idA)!.workflow, recreated.workflow)
  assert.deepEqual(store.listReceiptWorkflow(idB), historyB)
})

test('현재 workflow는 최신 이력과 일치하고 반려 사유가 현재에서 사라진 뒤에도 과거 이력은 남는다', (t) => {
  const { store } = openStore(t)
  const id = 'current-A'

  const created = store.createReceipt(id, makeDraft(), null)
  assert.deepEqual(created.workflow, store.listReceiptWorkflow(id).at(-1))

  const returned = store.decideReceipt(id, {
    action: 'return',
    reason: '영수증 금액을 확인해 주세요.',
    version: 1,
  })!
  assert.equal(returned.workflow.state, 'returned')
  assert.equal(returned.workflow.reason, '영수증 금액을 확인해 주세요.')
  assert.deepEqual(store.getReceipt(id)!.workflow, returned.workflow)
  assert.deepEqual(store.listReceiptWorkflow(id).at(-1), returned.workflow)
  assert.equal(store.listReceiptWorkflow(id).length, 2)

  const resubmitted = store.updateReceipt(
    id,
    makeDraft({ merchantName: '합성 가맹점 A-2', vat: 900, taxableSupply: 10100 }),
    2,
  )!
  const current = store.getReceipt(id)!
  const history: ReceiptWorkflow[] = store.listReceiptWorkflow(id)

  assert.equal(current.workflow.state, 'submitted')
  assert.equal(current.workflow.reason, null)
  assert.equal(current.workflow.version, 3)
  assert.deepEqual(current.workflow, resubmitted.workflow)
  assert.deepEqual(history, [created.workflow, returned.workflow, resubmitted.workflow])
  assert.equal(history.length, 3)
  assert.equal(history[1].state, 'returned')
  assert.equal(history[1].reason, '영수증 금액을 확인해 주세요.')
  assert.deepEqual(history.at(-1), current.workflow)
  assert.equal(history.at(-1)!.updatedAt, current.updatedAt)
  assert.equal(current.updatedAt, resubmitted.workflow.updatedAt)
})
