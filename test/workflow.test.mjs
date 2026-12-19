import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { createService } from '../integration/app.ts'

const draft = {
  projectId: 'SYN-PRJ-001', purposeAccount: 'SYN-EXP-01', purposeSubAccount: 'SYN-EXP-01-01',
  employeeNo: '1001', merchantName: '합성상점', businessNo: '000-00-00000',
  paidOn: '2026-12-19', approvalNo: '00000001',
  total: 16000, taxableSupply: 10000, exempt: 5000, vat: 1000,
}
const request = (method, data, version) => ({
  method, headers: { 'Content-Type': 'application/json', ...(version == null ? {} : { 'X-Receipt-Version': String(version) }) },
  body: data == null ? undefined : JSON.stringify(data),
})
const post = data => request('POST', data)
const correction = (reason, version) => post({ action: 'return', reason, version })
const approve = version => post({ action: 'approve', version })


const payable = draft

test('중복 의심 판정은 관리자가 한 번만 기록하고 재시작 후에도 정산 여부를 유지한다', async t => {
  const {login,restart} = await fixture(t)
  const pc = await login('1001'), finance = await login(), other = await login('A-2002')
  const first = await receipt(await pc('/receipts',post(draft)),201)
  for (const [i,resolution] of ['distinct','duplicate'].entries()) {
    const saved = await receipt(await pc('/receipts',post({...draft,paidOn:'2026-11-'+(17+i)})),201)
    const path='/receipts/'+saved.id, endpoint=path+'/duplicate-resolution'
    assert.equal(saved.duplicateState,'suspect')
    assert.equal(saved.duplicateOf,first.id)
    assert.equal(saved.settlementEligible,false)
    await expectError(await finance(path+'/decision',approve(1)),422,'DUPLICATE_REVIEW_REQUIRED')
    for (const employee of [pc,other]) await expectError(await employee(endpoint,post({resolution,version:1})),403,'ADMIN')
    await expectError(await finance(endpoint,post({resolution,version:2})),409,'STALE_RECEIPT')
    await expectError(await finance(endpoint,post({resolution,version:1,employeeNo:'1001'})),422,'INVALID_RESOLUTION')
    const votes = await Promise.all([finance(endpoint,post({resolution,version:1})),finance(endpoint,post({resolution,version:1}))])
    assert.deepEqual(votes.map(r=>r.status).sort(),[200,409])
    const reviewed = await receipt(votes.find(r=>r.status===200))
    assert.equal(reviewed.duplicateResolution,resolution)
    assert.ok(reviewed.duplicateResolvedAt)
    if (resolution==='distinct') {
      const accepted=await receipt(await finance(path+'/decision',approve(reviewed.workflow.version)))
      assert.equal(accepted.workflow.state,'approved')
    } else {
      await expectError(await finance(path+'/decision',approve(reviewed.workflow.version)),422,'DUPLICATE_REVIEW_REQUIRED')
    }
  }
  await restart()
  const after=await login()
  const report=await (await after('/receipts?month=2026-11')).json()
  assert.deepEqual(report.items.map(r=>[r.duplicateResolution,r.workflow.state,r.settlementEligible]).sort(),
    [['distinct','approved',true],['duplicate','submitted',false]])
})
for (const [title, patch, detail] of [
  ['구성 과다', { taxableSupply: 16000 }, '6,000원'],
  ['구성 부족', { taxableSupply: 9999 }, '-1원'],
  ['일부만으로도 초과', { taxableSupply: 16000, exempt: null }, '1,000원'],
  ['총액 누락', { total: null }, '총 결제금액'],
  ['세액 누락', { vat: null }, '부가세'],
  ['프로젝트 누락', { projectId: null }, '프로젝트'],
  ['계정 누락', { purposeAccount: null, purposeSubAccount: null }, '계정과목'],
]) test('정산 검산 · ' + title + ' 승인 차단 후 보완·재제출', async t => {
  const { login } = await fixture(t)
  const admin = await login(), employee = await login('1001')
  const saved = await receipt(await employee('/receipts', post({ ...payable, ...patch })), 201)
  const path = '/receipts/' + saved.id, decision = path + '/decision'
  await expectError(await admin(decision, approve(2)), 409, 'STALE_RECEIPT')
  for (const amountsReviewed of [false, true]) {
    const result = await admin(decision, post({action:'approve', version:1, ...(amountsReviewed ? {amountsReviewed} : {})}))
    assert.equal(result.status, 422)
    const {error} = await result.json()
    assert.equal(error.code, 'SETTLEMENT_INVALID')
    assert.ok(error.message.includes(detail), error.message)
  }
  assert.equal((await receipt(await employee(path))).workflow.version, 1)
  await receipt(await admin(decision, correction('금액과 사용 정보를 확인해 주세요.', 1)))
  await receipt(await employee(path, request('PATCH', payable, 2)))
  const approved = await receipt(await admin(decision, approve(3)))
  assert.equal(approved.workflow.state, 'approved')
  assert.equal(approved.total, 16000)
  assert.equal(approved.expenseAmount, 15000)
})

test('정산 검산 · 실제 0원과 면세, 과세, 분할 결제 및 구성 미표시 구분', async t => {
  const { login } = await fixture(t)
  const admin = await login(), employee = await login('1001')
  await expectError(await employee('/receipts', post({...payable, vat:16001})),422,'VAT_EXCEEDS_TOTAL')
  for (const [i,[total, taxableSupply, exempt, vat]] of [
    [0,0,0,0], [16000,0,16000,0], [11000,10000,0,1000], [8000,7000,300,700], [8000,7000,300,700],
    [16000,null,null,1000], [16000,null,16000,0],
  ].entries()) {
    const saved = await receipt(await employee('/receipts',post({...payable, approvalNo:String(82000000+i), total,taxableSupply,exempt,vat})),201)
    const path = '/receipts/'+saved.id+'/decision'
    const review = taxableSupply === null || exempt === null
    if (review) {
      await expectError(await admin(path,approve(1)),422,'AMOUNT_REVIEW_REQUIRED')
      await expectError(await admin(path,post({action:'approve',version:1,amountsReviewed:'true'})),422,'INVALID_DECISION')
    }
    const result = await receipt(await admin(path,post({action:'approve', version:1, ...(review?{amountsReviewed:true}:{})})))
    assert.deepEqual([result.total,result.taxableSupply,result.exempt,result.vat], [total,taxableSupply,exempt,vat])
  }
})

test('교차 검증 · 같은 결제일 16,000원 동시 등록은 한 번만 반영', async t => {
  const {login} = await fixture(t)
  const mobile = await login('1001'), pc = await login('1001'), other = await login('A-2002')
  const send = (user, data) => user('/receipts', {...post(data),headers:{...post(data).headers,'Idempotency-Key':randomUUID()}})
  const same = {...payable,paidOn:'2026-11-30'}
  await pc('/receipts?month=2026-12')
  const results = await Promise.all([send(pc,same),send(mobile,same)])
  const {items} = await (await pc('/receipts?month=2026-11')).json()
  assert.equal(items.reduce((sum,line)=>sum+line.total,0),16000)
  assert.deepEqual(results.map(r=>r.status).sort(),[201,409])
  const foreign = await send(other,{...same,employeeNo:'A-2002'})
  assert.equal(foreign.status,409)
  const detail = await foreign.text()
  assert.ok(!detail.includes(items[0].id) && !detail.includes(items[0].employeeName))
  assert.equal((await send(pc,{...same,approvalNo:'00000002'})).status,201)
})

async function fixture(t, profile = 'local') {
  const dataDir = mkdtempSync(join(tmpdir(), 'khuddak-decision-'))
  const codes = { admin: randomUUID(), employees: { '1001': randomUUID(), 'A-2002': randomUUID() } }
  let service, address
  function database(fn) {
    const db = new DatabaseSync(join(dataDir, 'khuddak.sqlite'))
    try { return fn(db) } finally { db.close() }
  }
  async function restart(whenStopped) {
    if (service) await service.close()
    if (whenStopped) database(whenStopped)
    service = createService({ dataDir, codes, env: { KHUDDAK_PROFILE: profile } })
    address = 'http://127.0.0.1:' + await service.listen(0) + '/api'
  }
  await restart()
  t.after(async () => {
    await service.close()
    rmSync(dataDir, { recursive: true, force: true })
  })
  const send = (path, opts) => fetch(address + path, opts)
  async function login(employeeNo) {
    const response = await send('/session', post(employeeNo
      ? { role: 'employee', employeeNo, code: codes.employees[employeeNo] }
      : { role: 'admin', code: codes.admin }))
    assert.equal(response.status, 200)
    const cookie = response.headers.get('set-cookie').split(';')[0]
    return (path, options = {}) => send(path, { ...options, headers: { ...options.headers, cookie } })
  }
  return { login, send, restart, database }
}
async function receipt(response, status = 200) {
  const { receipt: record, error } = await response.json()
  assert.equal(response.status, status, error?.message)
  return record
}
async function expectError(response, status, code) {
  assert.equal(response.status, status)
  const body = await response.json()
  assert.equal(body.error.code, code)
  assert.equal(body.receipt, undefined)
}

test('검수 이력은 관리자와 제출자만 조회하며 삭제와 재시작 뒤에도 경계를 지킨다', async t => {
  const { login, send, restart } = await fixture(t)
  const admin = await login(), a = await login('1001'), b = await login('A-2002')
  const { id } = await receipt(await a('/receipts', post(draft)), 201)
  const path = '/receipts/' + id, events = path + '/workflow'
  await receipt(await admin(path + '/decision', correction('합성 사유', 1)))
  await receipt(await a(path, request('PATCH', {vat: 900, taxableSupply: 10100}, 2)))
  await receipt(await admin(path + '/decision', approve(3)))
  await expectError(await send(events), 401, 'AUTH')
  await expectError(await b(events + '?employeeNo=1001'), 404, 'NOT_FOUND')
  await expectError(await admin(events, post({})), 405, 'METHOD')
  const {items} = await (await a(events)).json()
  assert.deepEqual(items.map(({state,reason,version})=>[state,reason,version]), [
    ['submitted',null,1], ['returned','합성 사유',2], ['submitted',null,3], ['approved',null,4],
  ])
  for (const row of items) assert.deepEqual(Object.keys(row).sort(), ['reason','state','updatedAt','version'])
  await restart()
  const manager = await login(), owner = await login('1001')
  assert.deepEqual(await (await manager(events)).json(), {items})
  assert.deepEqual(await (await owner(events)).json(), {items})
  await expectError(await (await login('A-2002'))(events), 404, 'NOT_FOUND')
  await receipt(await manager(path + '/decision', correction('삭제 확인', 4)))
  assert.equal((await owner(path, request('DELETE', null, 5))).status, 204)
  await expectError(await manager(events), 404, 'NOT_FOUND')
  await expectError(await owner(events), 404, 'NOT_FOUND')
})

test('검수 1 · 사원 제출, 보완 요청, 본인 재제출, 승인, 승인 후 재보완과 재시작', async t => {
  const { login, restart, database } = await fixture(t, 'submission')
  const admin = await login(), phone = await login('1001'), pc = await login('1001')
  assert.equal((await (await admin('/settings')).json()).profile, 'submission')
  const input = post(draft)
  input.headers['Idempotency-Key'] = randomUUID()
  const submitted = await receipt(await phone('/receipts', input), 201)
  const path = '/receipts/' + submitted.id, decide = path + '/decision'
  assert.deepEqual(submitted.workflow, { state: 'submitted', version: 1, reason: null, updatedAt: submitted.createdAt })
  const returned = await receipt(await admin(decide, correction('  부가세를 확인하세요.  ', 1)))
  assert.equal(returned.workflow.reason, '부가세를 확인하세요.')
  assert.equal(returned.workflow.version, 2)
  assert.equal(returned.workflow.state, 'returned')
  assert.deepEqual(await receipt(await phone('/receipts', input)), returned)
  assert.deepEqual((await (await pc('/receipts')).json()).items, [returned])
  await expectError(await admin(decide, approve(2)), 409, 'DECISION_CONFLICT')
  const changed = await receipt(await pc(path, request('PATCH', { vat: 900, taxableSupply: 10100 }, 2)))
  assert.equal(changed.workflow.state, 'submitted')
  assert.equal(changed.workflow.version, 3)
  assert.equal(changed.workflow.reason, null)
  assert.equal(changed.expenseAmount, 15100)
  assert.deepEqual(await receipt(await phone(path)), changed)
  const accepted = await receipt(await admin(decide, approve(3)))
  assert.equal(accepted.workflow.state, 'approved')
  assert.equal(accepted.workflow.version, 4)
  await expectError(await phone(path, request('PATCH', { total: 1_000 })), 409, 'RECEIPT_APPROVED')
  await expectError(await pc(path, request('DELETE', null, 4)), 409, 'RECEIPT_APPROVED')
  await expectError(await admin(decide, approve(4)), 409, 'DECISION_CONFLICT')
  await restart()
  await expectError(await admin(path), 401, 'AUTH')
  const newAdmin = await login(), newEmployee = await login('1001')
  assert.deepEqual(await receipt(await newEmployee(path)), accepted)
  assert.deepEqual(await receipt(await newAdmin(path)), accepted)
  const recheck = await receipt(await newAdmin(decide, correction('다시 확인하세요.', 4)))
  assert.equal(recheck.workflow.state, 'returned')
  assert.equal(recheck.workflow.version, 5)
  assert.equal((await receipt(await newEmployee(path))).workflow.reason, '다시 확인하세요.')
  const stateLog = database(db => db.prepare('SELECT state FROM receipt_workflow WHERE receipt_id=? ORDER BY version')
    .all(submitted.id).map(x => x.state))
  assert.deepEqual(stateLog, ['submitted', 'returned', 'submitted', 'approved', 'returned'])
  assert.equal((await newEmployee(path, request('DELETE', null, 5))).status, 204)
  assert.equal(database(db => db.prepare('SELECT COUNT(*) AS n FROM receipt_workflow').get().n), 0)
})

test('검수 2 · 로그인과 권한, 사유·버전·허용 필드 검사, 같은 사원과 다른 사원 구분', async t => {
  const { send, login } = await fixture(t)
  const admin = await login(), one = await login('1001'), other = await login('A-2002')
  const saved = await receipt(await one('/receipts', post(draft)), 201)
  const path = '/receipts/' + saved.id, decide = path + '/decision'
  await expectError(await send(decide, approve(1)), 401, 'AUTH')
  await expectError(await one(decide, approve(1)), 403, 'ADMIN')
  await expectError(await other(decide, correction('check', 1)), 403, 'ADMIN')
  await expectError(await admin(decide), 405, 'METHOD')
  await expectError(await admin('/receipts/missing/decision', approve(1)), 404, 'NOT_FOUND')
  for (const reason of ['', '  ', null, undefined, {}, 1, '가'.repeat(301), 'a\0b']) {
    await expectError(await admin(decide, correction(reason, 1)), 422, 'INVALID_RETURN_REASON')
  }
  for (const v of [undefined, '1', null, -1, 0, 2.5, true, Number.MAX_SAFE_INTEGER + 1]) {
    await expectError(await admin(decide, approve(v)), 422, 'INVALID_RECEIPT_VERSION')
  }
  for (const value of ['0', '3.5', '-1', '01', '1,2', 'bad', '9007199254740992']) {
    await expectError(await one(path, request('PATCH', { total: 14000 }, value)), 422, 'INVALID_RECEIPT_VERSION')
    await expectError(await one(path, request('DELETE', null, value)), 422, 'INVALID_RECEIPT_VERSION')
  }
  await expectError(await admin(decide, post({ action: 'return', version: 1, reason: '오류', employeeNo: 'other' })), 422, 'INVALID_DECISION')
  await expectError(await admin(decide, post({ action: 'admin', version: 1 })), 422, 'INVALID_DECISION')
  await expectError(await one(path, request('PATCH', { workflow: { state: 'approved' } }, 1)), 422, 'UNKNOWN_FIELD')
  assert.deepEqual(await receipt(await admin(path)), saved)
  const reason = '가'.repeat(300)
  const returned = await receipt(await admin(decide, correction(reason, 1)))
  assert.equal(returned.workflow.reason, reason)
  for (const options of [undefined, request('DELETE', null, 2), request('PATCH', { vat: 0 }, 2)]) {
    await expectError(await other(path, options), 404, 'NOT_FOUND')
  }
  await expectError(await other('/receipts?employeeNo=1001'), 403, 'FORBIDDEN')
  assert.deepEqual((await (await other('/receipts')).json()).items, [])
  assert.deepEqual((await (await admin('/receipts?employeeNo=1001')).json()).items, [returned])
  await expectError(await one(path, request('PATCH', { employeeNo: 'A-2002' }, 2)), 403, 'FORBIDDEN')
  await expectError(await admin(path, request('PATCH', { total: 17000 }, 2)), 403, 'FORBIDDEN')
  assert.deepEqual(await receipt(await one(path)), returned)
})

test('검수 3 · 동시 보완·승인, 재전송, 오래된 수정·삭제는 한 버전만 반영한다', async t => {
  const { login } = await fixture(t)
  const mobile = await login('1001'), pc = await login('1001'), admin1 = await login(), admin2 = await login()
  const original = await receipt(await mobile('/receipts', post(draft)), 201)
  const path = '/receipts/' + original.id, decide = path + '/decision'
  const updates = await Promise.all([
    pc(path, request('PATCH', { total: 18000, taxableSupply: 12000 }, 1)),
    mobile(path, request('PATCH', { total: 20000, taxableSupply: 14000 }, 1)),
  ])
  assert.deepEqual(updates.map(r => r.status).sort(), [200, 409])
  const current = await receipt(await admin1(path))
  assert.equal(current.workflow.version, 2)
  assert.ok([18000, 20000].includes(current.total))
  await expectError(await admin1(decide, approve(1)), 409, 'STALE_RECEIPT')
  await expectError(await pc(path, request('DELETE', null, 1)), 409, 'STALE_RECEIPT')
  const decisions = await Promise.all([
    admin1(decide, approve(2)),
    admin2(decide, correction('교차 확인', 2)),
  ])
  assert.deepEqual(decisions.map(r => r.status).sort(), [200, 409])
  const winner = await receipt(decisions.find(r => r.status === 200))
  assert.equal(winner.workflow.version, 3)
  await expectError(await admin1(decide, approve(2)), 409, 'STALE_RECEIPT')
  await expectError(await admin2(decide, correction('교차 확인', 2)), 409, 'STALE_RECEIPT')
  await expectError(await pc(path, request('PATCH', { total: 1_000 }, 2)), 409, 'STALE_RECEIPT')
  assert.deepEqual(await receipt(await mobile(path)), winner)
})

test('검수 4 · 이전 버전 DB에 상태와 이력 표가 없으면 내역을 보존하여 제출 상태로 복구한다', async t => {
  const { login, restart, database } = await fixture(t)
  const pc = await login('1001')
  const saved = await receipt(await pc('/receipts', post(draft)), 201)
  const path = '/receipts/' + saved.id
  await restart(db => db.exec('DROP TRIGGER submit_new_receipt; DROP TABLE receipt_workflow;'))
  const employee = await login('1001')
  const migrated = await receipt(await employee(path))
  assert.deepEqual(migrated, saved)
  const changed = await receipt(await employee(path, request('PATCH', { total: 18000 })))
  assert.equal(changed.workflow.version, 2)
  await restart()
  assert.equal(database(db => db.prepare('SELECT COUNT(*) AS n FROM receipt_workflow').get().n), 2)
  assert.deepEqual(await receipt(await (await login('1001'))(path)), changed)
})
