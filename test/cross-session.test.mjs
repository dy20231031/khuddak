import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { createService } from '../integration/app.ts'
import { readXlsx } from '../server/src/xlsx-reader.ts'

// Distinct 1 × 1 synthetic PNGs let us detect an image served under the wrong receipt.
const mobileImage = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==', 'base64')
const pcImage = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP4DwABAQEAsTj2FAAAAABJRU5ErkJggg==', 'base64')
const first = {
  employeeNo: '1001', paidOn: '2026-12-19', merchantName: '가상문구점', businessNo: '000-00-00000',
  approvalNo: '00000011', total: 16000, taxableSupply: 10000, exempt: 5000, vat: 1000,
  purposeAccount: 'SYN-EXP-01', purposeSubAccount: 'SYN-EXP-01-01', projectId: 'SYN-PRJ-001',
}
const second = {
  ...first, employeeNo: 'A-2002', merchantName: '가상찻집', businessNo: '111-22-33333',
  approvalNo: '00000022', total: 4400, taxableSupply: 4000, exempt: 0, vat: 400,
}
const month = '?month=2026-12'
const reason = '가상문구점 면세 금액을 다시 확인해 주세요.'
const exportNames = ['receipts', 'receipts-mobile-draft']
const json = (body, method = 'POST', headers = {}) => ({
  method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
})
const attachment = (metadata, image, key) => {
  const body = new FormData()
  body.set('metadata', JSON.stringify(metadata))
  body.set('image', new Blob([image], { type: 'image/png' }), 'synthetic.png')
  return { method: 'POST', headers: { 'Idempotency-Key': key }, body }
}
const update = (patch, version) => json(patch, 'PATCH', { 'X-Receipt-Version': String(version) })
const remove = version => ({ method: 'DELETE', headers: { 'X-Receipt-Version': String(version) } })
const decision = (action, version, message) => json({ action, version, reason: message })

// Hold one cookie per logical device. Recreate the server on the same directory for durability checks.
async function fixture(t) {
  const dataDir = mkdtempSync(join(import.meta.dirname, '.cross-session-'))
  const codes = { admin: randomUUID(), employees: { '1001': randomUUID(), 'A-2002': randomUUID() } }
  let server, base
  const open = async () => {
    server = createService({ dataDir, codes, env: {} })
    base = 'http://127.0.0.1:' + await server.listen(0) + '/api'
  }
  t.after(async () => {
    await server?.close()
    rmSync(dataDir, { recursive: true, force: true })
  })
  await open()

  const session = (cookie = '') => async (path, init = {}, status = 200) => {
    const result = await fetch(base + path, {
      ...init, headers: { ...init.headers, cookie }, redirect: 'error', signal: AbortSignal.timeout(5000),
    })
    const expected = Array.isArray(status) ? status : [status]
    assert.ok(expected.includes(result.status), (init.method ?? 'GET') + ' ' + path + ' → ' + result.status + ', expected ' + expected)
    return result
  }
  const anonymous = session()
  async function login(employeeNo) {
    const identity = employeeNo
      ? { role: 'employee', employeeNo, code: codes.employees[employeeNo] }
      : { role: 'admin', code: codes.admin }
    const res = await anonymous('/session', json(identity))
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
  const key = randomUUID()
  const mobile = await login(first.employeeNo)
  const a = (await (await mobile('/receipts', attachment(first, mobileImage, key), 201)).json()).receipt
  const pc = await login(first.employeeNo)
  assert.deepEqual(await detail(pc, a.id), a)
  const other = await login(second.employeeNo)
  const b = (await (await other('/receipts', attachment(second, pcImage, key), 201)).json()).receipt
  assert.notEqual(a.id, b.id)
  return { a, b, key, anonymous, mobile, pc, other, admin: await login(), login, restart }
}

async function detail(client, id) {
  return (await (await client('/receipts/' + id)).json()).receipt
}

async function rowsAndTotals(client, query, expected) {
  const data = await (await client('/receipts' + query)).json()
  assert.equal(data.count, expected.length)
  assert.deepEqual(data.items.map(r => r.id).sort(), expected.map(r => r.id).sort())
  const summary = await (await client('/summary' + query)).json()
  const sum = key => expected.reduce((total, row) => total + row[key], 0)
  assert.equal(summary.total.receiptCount, expected.length)
  assert.equal(summary.total.totalAmount, sum('total'))
  assert.equal(summary.total.expenseAmount, sum('expenseAmount'))
  assert.deepEqual(summary.byEmployee.map(e => e.employeeNo).sort(), [...new Set(expected.map(r => r.employeeNo))].sort())
  assert.deepEqual(summary.byDepartment.map(d => d.department).sort(), [...new Set(expected.map(r => r.department))].sort())
  return data.items
}

async function verifyImage(client, receipt, bytes) {
  const image = await client('/receipts/' + receipt.id + '/image')
  assert.equal(image.headers.get('content-type'), 'image/png')
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), bytes)
}

async function verifyExports(client, query, expected, hidden = []) {
  for (const name of exportNames) {
    const res = await client('/exports/' + name + '.xlsx' + query)
    const { sheets } = readXlsx(Buffer.from(await res.arrayBuffer()))
    const body = sheet => sheets.find(s => s.name === sheet).rows.slice(1).map(row => row.map(c => c.value))
    const regular = name === 'receipts'
    const detailRows = body(regular ? '영수증' : '상세')
    assert.deepEqual(detailRows.map(row => row[0]).sort(), expected.map(r => r.id).sort())
    for (const r of expected) {
      const item = detailRows.find(row => row[0] === r.id)
      const fields = regular ? [10, 4, 5, 9] : [4, 2, 11, 15]
      assert.deepEqual(fields.map(i => item[i]), [r.employeeNo, r.approvalNo, r.total, r.expenseAmount])
    }
    if (!regular) {
      const header = sheets.find(s => s.name === '모바일입력_초안').rows[0]
      assert.equal(header.length, 26)
      assert.deepEqual(header.slice(23).map(c => c.value), ['카드사용자', '카드사용부서', '코스트센터'])
      const main = body('모바일입력_초안')
      assert.equal(main.length, expected.length)
      for (const r of expected) {
        const row = main.find(item => item[3] === r.approvalNo)
        // The XLSX writer elides empty trailing cells, including the unresolved cost center.
        assert.ok(row.length <= header.length)
        assert.deepEqual([row[23], row[24], row[25] ?? null], [r.employeeName, r.department, null])
        assert.deepEqual([row[6], row[9], row[10], row[16]], [r.merchantName, r.total, r.vat, r.taxableSupply])
      }
    }
    const contents = JSON.stringify(sheets)
    for (const secret of hidden) assert.ok(!contents.includes(secret), '다른 사원 정보가 엑셀에 포함됐습니다.')
  }
}

test('독립 로그인 세션에서 모바일 등록·PC 재조회, 사원 간 격리 및 관리자 월·부서 필터를 검증한다', async t => {
  const { a, b, mobile, pc, other, admin, anonymous } = await fixture(t)
  await anonymous('/receipts/' + a.id + '/image', {}, 401)
  await verifyImage(pc, a, mobileImage)
  await verifyImage(other, b, pcImage)
  await verifyImage(admin, a, mobileImage)
  await verifyImage(admin, b, pcImage)
  for (const [client, mine, hidden] of [[pc, a, b], [other, b, a]]) {
    await rowsAndTotals(client, month, [mine])
    await verifyExports(client, month, [mine], [hidden.id, hidden.merchantName, hidden.approvalNo])
    const forbidden = '/receipts/' + hidden.id
    await client(forbidden, {}, 404)
    await client(forbidden + '/image', {}, 404)
    await client(forbidden, update({ total: 99999 }, 1), 404)
    await client(forbidden, remove(1), 404)
    const alias = '?employeeNo=' + encodeURIComponent(hidden.employeeNo)
    for (const route of ['/receipts', '/summary', ...exportNames.map(n => '/exports/' + n + '.xlsx')]) {
      await client(route + alias, {}, 403)
    }
    await client('/reviews/query', json({ refs: [] }), 403)
    await client('/reviews', json({ ref: 'a'.repeat(64), confirmed: true, previous: null }), 403)
  }
  const earlier = { ...second, paidOn: '2026-11-30', approvalNo: '00000033', merchantName: '가상전월상점' }
  const prior = (await (await other('/receipts', json(earlier), 201)).json()).receipt
  await rowsAndTotals(admin, '', [a, b, prior])
  await rowsAndTotals(admin, month, [a, b])
  await rowsAndTotals(admin, '?month=2026-11', [prior])
  for (const r of [a, b]) {
    const query = month + '&department=' + encodeURIComponent(r.department)
    await rowsAndTotals(admin, query, [r])
    await verifyExports(admin, query, [r])
  }
  await verifyExports(admin, month, [a, b], [prior.id, prior.merchantName])
  await mobile('/session', { method: 'DELETE' })
  await mobile('/receipts', {}, 401)
  assert.deepEqual(await detail(pc, a.id), a)
})

function verifyStage(r, state, version, note = null) {
  const flow = r.workflow
  assert.equal(flow.state, state)
  assert.equal(flow.version, version)
  assert.equal(flow.reason, note)
  if (version > 1) assert.ok(Number.isFinite(Date.parse(flow.updatedAt)))
}

test('보완 사유는 본인만 받고 재제출·승인은 사진과 함께 재시작 후에도 유지된다', async t => {
  const { a, b, key, mobile, pc, other, admin, login, restart, anonymous } = await fixture(t)
  const path = '/receipts/' + a.id
  const review = path + '/decision'
  verifyStage(a, 'submitted', 1)
  verifyStage(b, 'submitted', 1)
  await anonymous(review, decision('approve', 1), 401)
  await pc(review, decision('approve', 1), 403)
  await other(review, decision('return', 1, reason), 403)
  await admin(review, decision('return', 1, '  '), 422)
  assert.deepEqual(await detail(pc, a.id), a)

  const returned = (await (await admin(review, decision('return', 1, reason))).json()).receipt
  verifyStage(returned, 'returned', 2, reason)
  assert.deepEqual(await detail(mobile, a.id), returned)
  assert.deepEqual(await rowsAndTotals(pc, month, [returned]), [returned])
  const rejected = await other(path, {}, 404)
  assert.ok(!(await rejected.text()).includes(reason))
  const personal = await rowsAndTotals(other, month, [b])
  assert.ok(!JSON.stringify(personal).includes(reason))
  await verifyExports(other, month, [b], [reason, a.id, a.merchantName])
  await admin(review, decision('approve', 2), 409)
  await mobile(path, update({ exempt: 5555 }, 1), 409)
  await mobile(path, remove(1), 409)
  assert.deepEqual(await detail(admin, a.id), returned)

  const fix = { exempt: 6000, total: 17000 }
  const corrected = (await (await pc(path, update(fix, 2))).json()).receipt
  verifyStage(corrected, 'submitted', 3)
  assert.deepEqual([corrected.id, corrected.exempt, corrected.total, corrected.expenseAmount], [a.id, 6000, 17000, 16000])
  await pc(path, update(fix, 2), 409)
  await admin(review, decision('approve', 2), 409)
  assert.deepEqual(await detail(admin, a.id), corrected)
  assert.deepEqual(await detail(mobile, a.id), corrected)

  const approved = (await (await admin(review, decision('approve', 3))).json()).receipt
  verifyStage(approved, 'approved', 4)
  await mobile(path, update({ total: 20000 }, 4), 409)
  await pc(path, remove(4), 409)
  assert.deepEqual(await detail(pc, a.id), approved)
  await verifyExports(admin, month, [approved, b])
  await verifyExports(mobile, month, [approved], [b.id, b.merchantName])

  // The ERP comparison mark has a separate lifecycle from a receipt decision.
  const ref = 'f'.repeat(64)
  const confirmed = await (await admin('/reviews', json({ ref, confirmed: true, previous: null }))).json()
  assert.equal(confirmed.confirmed, true)
  await restart()
  for (const client of [mobile, pc, other, admin]) await client('/receipts', {}, 401)
  const after = await login(first.employeeNo)
  const finance = await login()
  const replay = (await (await after('/receipts', attachment(first, mobileImage, key))).json()).receipt
  assert.deepEqual(replay, approved)
  await after('/receipts', attachment(first, pcImage, key), 409)
  assert.deepEqual(await detail(after, a.id), approved)
  assert.deepEqual(await detail(finance, b.id), b)
  await verifyImage(after, approved, mobileImage)
  await verifyImage(finance, b, pcImage)
  await rowsAndTotals(finance, month, [approved, b])
  await verifyExports(finance, month, [approved, b])
  await verifyExports(await login(second.employeeNo), month, [b], [a.id, a.merchantName, reason])
  const marks = await (await finance('/reviews/query', json({ refs: [ref] }))).json()
  assert.deepEqual(marks.items, [confirmed])
  const reopened = (await (await finance(review, decision('return', 4, reason))).json()).receipt
  verifyStage(reopened, 'returned', 5, reason)
  assert.deepEqual(await detail(after, a.id), reopened)
})

test('두 사원 세션의 동시 수정과 두 관리자 세션의 동시 결정은 각각 한 번만 반영한다', async t => {
  const { a, pc, mobile, admin, login } = await fixture(t)
  const path = '/receipts/' + a.id
  async function winner(requests) {
    const results = await Promise.all(requests)
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409])
    const ok = results.find(r => r.status === 200)
    return (await ok.json()).receipt
  }
  const updated = await winner([
    mobile(path, update({ total: 18000, exempt: 7000 }, 1), [200, 409]),
    pc(path, update({ total: 19000, exempt: 8000 }, 1), [200, 409]),
  ])
  verifyStage(updated, 'submitted', 2)
  assert.ok([18000, 19000].includes(updated.total))
  assert.equal(updated.total - updated.exempt, 11000)
  assert.deepEqual(await detail(admin, a.id), updated)

  const anotherAdmin = await login()
  const reviewed = await winner([
    admin(path + '/decision', decision('approve', 2), [200, 409]),
    anotherAdmin(path + '/decision', decision('return', 2, reason), [200, 409]),
  ])
  if (reviewed.workflow.state === 'approved') verifyStage(reviewed, 'approved', 3)
  else verifyStage(reviewed, 'returned', 3, reason)
  for (const client of [mobile, pc, admin, anotherAdmin]) assert.deepEqual(await detail(client, a.id), reviewed)
})
