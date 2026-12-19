import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createService } from '../integration/app.ts'

// Two synthetic employees submit their own receipts under the same raw Idempotency-Key.
const employeeA = {
  employeeNo: '1001', paidOn: '2026-12-19', merchantName: '가상문구점', businessNo: '000-00-00000',
  approvalNo: '00001001', total: 16000, taxableSupply: 10000, exempt: 5000, vat: 1000,
  purposeAccount: 'SYN-EXP-01', purposeSubAccount: 'SYN-EXP-01-01', projectId: 'SYN-PRJ-001',
}
const employeeB = {
  ...employeeA, employeeNo: 'A-2002', merchantName: '가상찻집', businessNo: '111-22-33333',
  approvalNo: '00002002', total: 4400, taxableSupply: 4000, exempt: 0, vat: 400,
}

const sharedKey = () => 'shared-synthetic-key-' + randomUUID()
const postJson = (body, key) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
  body: JSON.stringify(body),
})
const remove = version => ({ method: 'DELETE', headers: { 'X-Receipt-Version': String(version) } })

async function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'khuddak-registration-key-'))
  const codes = { admin: randomUUID(), employees: { '1001': randomUUID(), 'A-2002': randomUUID() } }
  let server
  let base
  const open = async () => {
    server = createService({ dataDir, codes, env: { KHUDDAK_PROFILE: 'local' } })
    base = 'http://127.0.0.1:' + await server.listen(0) + '/api'
  }
  await open()
  t.after(async () => {
    await server?.close()
    rmSync(dataDir, { recursive: true, force: true })
  })
  // `base` is read at call time so a cookie captured before restart still targets the new server.
  async function send(path, init = {}, status = 200, cookie = '') {
    const result = await fetch(base + path, {
      ...init,
      headers: { ...init.headers, ...(cookie ? { cookie } : {}) },
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    })
    const expected = Array.isArray(status) ? status : [status]
    assert.ok(
      expected.includes(result.status),
      (init.method ?? 'GET') + ' ' + path + ' → ' + result.status + ', expected ' + expected,
    )
    return result
  }
  const session = cookie => (path, init = {}, status = 200) => send(path, init, status, cookie)
  async function login(employeeNo) {
    const identity = employeeNo
      ? { role: 'employee', employeeNo, code: codes.employees[employeeNo] }
      : { role: 'admin', code: codes.admin }
    const res = await send('/session', postJson(identity), 200)
    const { user } = await res.json()
    assert.equal(user.role, identity.role)
    assert.equal(user.employeeNo, employeeNo)
    const cookie = res.headers.get('set-cookie')?.split(';')[0]
    assert.ok(cookie)
    return session(cookie)
  }
  const restart = async () => {
    await server.close()
    await open()
  }
  return { login, restart }
}

async function receiptOf(response, status) {
  assert.equal(response.status, status)
  const { receipt } = await response.json()
  assert.ok(receipt?.id)
  return receipt
}

async function expectError(response, status, code) {
  assert.equal(response.status, status)
  const body = await response.json()
  assert.equal(body.error?.code, code)
  assert.equal(body.receipt, undefined)
  return body
}

async function listedIds(client) {
  const body = await (await client('/receipts')).json()
  assert.equal(body.count, body.items.length)
  return body.items.map(row => row.id)
}

test('공유 등록 키는 사원별로 격리되고 재전송·충돌·재시작·동시 등록에서도 각자의 영수증만 가리킨다', async t => {
  const { login, restart } = await fixture(t)
  const key = sharedKey()
  const a = await login('1001')
  const b = await login('A-2002')
  const admin = await login()

  // 1) 같은 원문 키 K로 A와 B가 각자 등록하면 각각 201과 서로 다른 영수증이 만들어진다.
  const a1 = await receiptOf(await a('/receipts', postJson(employeeA, key), 201), 201)
  const b1 = await receiptOf(await b('/receipts', postJson(employeeB, key), 201), 201)
  assert.equal(a1.employeeNo, '1001')
  assert.equal(b1.employeeNo, 'A-2002')
  assert.notEqual(a1.id, b1.id)

  // 2) 같은 사원이 같은 payload와 K를 다시 보내면 200과 원래 영수증을 그대로 돌려받는다.
  assert.deepEqual(await receiptOf(await a('/receipts', postJson(employeeA, key), 200), 200), a1)
  assert.deepEqual(await receiptOf(await b('/receipts', postJson(employeeB, key), 200), 200), b1)
  assert.deepEqual(await listedIds(a), [a1.id])
  assert.deepEqual(await listedIds(b), [b1.id])
  // 서로의 영수증은 직접 조회할 수 없다.
  await a('/receipts/' + b1.id, {}, 404)
  await b('/receipts/' + a1.id, {}, 404)

  // 3) B가 A의 직원번호 payload + 공유 키 K를 보내도 A의 영수증을 받지 못한다.
  const crossed = await b('/receipts', postJson(employeeA, key), [200, 201, 403])
  if (crossed.status === 403) {
    await expectError(crossed, 403, 'FORBIDDEN')
  } else {
    const { receipt } = await crossed.json()
    assert.notEqual(receipt.id, a1.id)
  }
  // 관리자도 영수증 등록은 할 수 없고, 두 사원의 결과는 그대로다.
  await expectError(await admin('/receipts', postJson(employeeA, key), 403), 403, 'FORBIDDEN')
  assert.deepEqual(await receiptOf(await a('/receipts', postJson(employeeA, key), 200), 200), a1)
  assert.deepEqual(await receiptOf(await b('/receipts', postJson(employeeB, key), 200), 200), b1)
  assert.deepEqual(await listedIds(a), [a1.id])
  if (crossed.status === 403) assert.deepEqual(await listedIds(b), [b1.id])

  // 4) A가 같은 키 K로 다른 payload를 보내면 409 충돌이며 A의 영수증은 바뀌지 않는다.
  const changedA = { ...employeeA, merchantName: '가상문구점 변경', approvalNo: '00001009' }
  await expectError(await a('/receipts', postJson(changedA, key), 409), 409, 'IDEMPOTENCY_KEY_CONFLICT')
  const changedB = { ...employeeB, merchantName: '가상찻집 변경', approvalNo: '00002009' }
  await expectError(await b('/receipts', postJson(changedB, key), 409), 409, 'IDEMPOTENCY_KEY_CONFLICT')
  assert.deepEqual(await receiptOf(await a('/receipts/' + a1.id), 200), a1)
  assert.deepEqual(await receiptOf(await b('/receipts/' + b1.id), 200), b1)
  assert.deepEqual(await listedIds(a), [a1.id])
  if (crossed.status === 403) assert.deepEqual(await listedIds(b), [b1.id])
  // B의 키는 여전히 B의 payload만 재생한다.
  assert.deepEqual(await receiptOf(await b('/receipts', postJson(employeeB, key), 200), 200), b1)

  // 5) 재시작 뒤 기존 세션은 401, 다시 로그인하면 K 재전송은 각자의 원래 id를 200으로 돌려준다.
  const beforeRestartA = await listedIds(a)
  const beforeRestartB = await listedIds(b)
  assert.deepEqual(beforeRestartA, [a1.id])
  await restart()
  for (const client of [a, b, admin]) await client('/receipts', {}, 401)
  const a2 = await login('1001')
  const b2 = await login('A-2002')
  assert.deepEqual(await listedIds(a2), beforeRestartA)
  assert.deepEqual(await listedIds(b2), beforeRestartB)
  assert.deepEqual(await receiptOf(await a2('/receipts', postJson(employeeA, key), 200), 200), a1)
  assert.deepEqual(await receiptOf(await b2('/receipts', postJson(employeeB, key), 200), 200), b1)
  await b2('/receipts/' + a1.id, {}, 404)
  await a2('/receipts/' + b1.id, {}, 404)

  // 6) 새 공유 키로 A와 B가 동시에 등록해도 둘 다 201이고 서로 다른 id를 받는다.
  const concurrentKey = sharedKey()
  const concurrentAInput = { ...employeeA, approvalNo: '00004001', merchantName: '합성 동시 A' }
  const concurrentBInput = { ...employeeB, approvalNo: '00004002', merchantName: '합성 동시 B' }
  // 두 요청을 먼저 동시에 시작해 두 Response를 받은 뒤 각각 검사한다.
  const [concurrentA, concurrentB] = await Promise.all([
    a2('/receipts', postJson(concurrentAInput, concurrentKey), 201),
    b2('/receipts', postJson(concurrentBInput, concurrentKey), 201),
  ])
  const [createdA, createdB] = await Promise.all([receiptOf(concurrentA, 201), receiptOf(concurrentB, 201)])
  assert.equal(createdA.employeeNo, '1001')
  assert.equal(createdB.employeeNo, 'A-2002')
  assert.notEqual(createdA.id, createdB.id)
  assert.ok(!isHeld(createdA.id, beforeRestartA, beforeRestartB))
  assert.ok(!isHeld(createdB.id, beforeRestartA, beforeRestartB))
  assert.deepEqual(await receiptOf(await a2('/receipts', postJson(concurrentAInput, concurrentKey), 200), 200), createdA)
  assert.deepEqual(await receiptOf(await b2('/receipts', postJson(concurrentBInput, concurrentKey), 200), 200), createdB)
  assert.deepEqual((await listedIds(a2)).sort(), [...beforeRestartA, createdA.id].sort())
  assert.deepEqual((await listedIds(b2)).sort(), [...beforeRestartB, createdB.id].sort())
})

function isHeld(id, aIds, bIds) {
  return aIds.includes(id) || bIds.includes(id)
}

test('삭제된 영수증의 등록 키는 410을 돌려주고 다른 사원의 같은 키는 계속 재생된다', async t => {
  const { login, restart } = await fixture(t)
  const key = sharedKey()
  const a = await login('1001')
  const b = await login('A-2002')

  const a1 = await receiptOf(await a('/receipts', postJson(employeeA, key), 201), 201)
  const b1 = await receiptOf(await b('/receipts', postJson(employeeB, key), 201), 201)
  assert.notEqual(a1.id, b1.id)
  assert.equal(a1.workflow.version, 1)

  // A가 버전 헤더와 함께 영수증을 삭제하면 204이고 더 이상 조회되지 않는다.
  const deleted = await a('/receipts/' + a1.id, remove(a1.workflow.version), 204)
  assert.equal(await deleted.text(), '')
  await a('/receipts/' + a1.id, {}, 404)

  // A가 같은 payload와 K를 다시 보내면 410 GONE이며 영수증을 다시 만들지 않는다.
  await expectError(await a('/receipts', postJson(employeeA, key), 410), 410, 'IDEMPOTENCY_KEY_GONE')
  const listA = await (await a('/receipts')).json()
  assert.deepEqual([listA.count, listA.items], [0, []])

  // B의 같은 키 K는 영향받지 않고 200으로 원래 영수증을 재생한다.
  assert.deepEqual(await receiptOf(await b('/receipts', postJson(employeeB, key), 200), 200), b1)
  const listB = await (await b('/receipts')).json()
  assert.deepEqual([listB.count, listB.items.map(row => row.id)], [1, [b1.id]])

  // A가 다른 새 키 K2로 같은 payload를 보내면 201로 새 영수증을 만들고, K는 여전히 GONE이다.
  const freshKey = sharedKey()
  const recreated = await receiptOf(await a('/receipts', postJson(employeeA, freshKey), 201), 201)
  assert.notEqual(recreated.id, a1.id)
  assert.equal(recreated.employeeNo, '1001')
  assert.deepEqual(await receiptOf(await a('/receipts', postJson(employeeA, freshKey), 200), 200), recreated)
  const listA2 = await (await a('/receipts')).json()
  assert.deepEqual([listA2.count, listA2.items.map(row => row.id)], [1, [recreated.id]])
  await expectError(await a('/receipts', postJson(employeeA, key), 410), 410, 'IDEMPOTENCY_KEY_GONE')

  // 재시작 뒤에도 A의 K는 410, B의 K와 A의 K2는 각자의 영수증을 200으로 재생한다.
  await restart()
  for (const client of [a, b]) await client('/receipts', {}, 401)
  const a2 = await login('1001')
  const b2 = await login('A-2002')
  await expectError(await a2('/receipts', postJson(employeeA, key), 410), 410, 'IDEMPOTENCY_KEY_GONE')
  assert.deepEqual(await receiptOf(await a2('/receipts', postJson(employeeA, freshKey), 200), 200), recreated)
  assert.deepEqual(await receiptOf(await b2('/receipts', postJson(employeeB, key), 200), 200), b1)
  const finalA = await (await a2('/receipts')).json()
  assert.deepEqual([finalA.count, finalA.items.map(row => row.id)], [1, [recreated.id]])
  const finalB = await (await b2('/receipts')).json()
  assert.deepEqual([finalB.count, finalB.items.map(row => row.id)], [1, [b1.id]])
})
