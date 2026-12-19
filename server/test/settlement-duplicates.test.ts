import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/app.ts'
import { ValidationError } from '../src/domain.ts'
import { judgeReceiptDuplicate, type ReceiptDuplicateCandidate } from '../src/settlement-duplicates.ts'
import { readXlsx } from '../src/xlsx-reader.ts'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const base = {
  employeeNo: '1001',
  merchantName: '합성 가맹점 A',
  businessNo: '000-00-00000',
  paidOn: '2026-12-19',
  approvalNo: '00001001',
  total: 16000,
  taxableSupply: 10000,
  exempt: 5000,
  vat: 1000,
}

const jsonPost = (body: unknown, key?: string) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(key === undefined ? {} : { 'Idempotency-Key': key }) },
  body: JSON.stringify(body),
})

async function start(t: { after(fn: () => void): void }, dataDir = mkdtempSync(join(tmpdir(), 'khuddak-dup-'))) {
  const app = createApp({ dataDir })
  const port = await app.listen(0, '127.0.0.1')
  const baseUrl = `http://127.0.0.1:${port}/api`
  const clients: Array<ReturnType<typeof createApp>> = [app]
  t.after(async () => {
    for (const client of clients.reverse()) await client.close()
    rmSync(dataDir, { recursive: true, force: true })
  })
  return { dataDir, baseUrl, app, clients }
}

async function post(baseUrl: string, payload: Record<string, unknown>, key?: string) {
  const response = await fetch(baseUrl + '/receipts', jsonPost(payload, key))
  return { status: response.status, body: await response.json() as any }
}

test('중복 판정은 강한 중복·의심·정상 별도 결제를 구분하고 타인의 id를 노출하지 않는다', () => {
  const candidate: ReceiptDuplicateCandidate = {
    id: 'existing-1', employeeNormalized: '1001', businessNoNormalized: '0000000000', paidOn: '2026-12-19', approvalNo: '00001001',
    total: 16000, vat: 1000, taxableSupply: 10000, exempt: 5000, imageHash: 'img-a',
  }
  const draft = { ...candidate, employeeNormalized: '1001' }
  assert.equal(judgeReceiptDuplicate(draft, 'img-b', []).state, 'none')
  assert.deepEqual(judgeReceiptDuplicate(draft, 'img-b', [candidate]), { state: 'strong', duplicateOf: 'existing-1', reasons: ['SAME_APPROVAL_AND_AMOUNT'] })
  // Same approval/business/total but a changed payment date is a suspect (excluded until an administrator confirms).
  assert.deepEqual(judgeReceiptDuplicate({ ...draft, paidOn: '2026-11-19' }, 'img-b', [candidate]), { state: 'suspect', duplicateOf: 'existing-1', reasons: ['SAME_APPROVAL_DIFFERENT_DATE'] })
  // Another employee is detected DB-wide, but the existing receipt id is not exposed.
  assert.deepEqual(judgeReceiptDuplicate({ ...draft, employeeNormalized: 'A2002' }, 'img-b', [candidate]), { state: 'strong', duplicateOf: null, reasons: ['SAME_APPROVAL_AND_AMOUNT'] })
  // Identical image bytes are strong even when approval/amount metadata differs.
  assert.deepEqual(judgeReceiptDuplicate({ ...draft, approvalNo: '00009999', total: 1, vat: 0, taxableSupply: 1, exempt: 0 }, 'img-a', [candidate]).reasons, ['SAME_IMAGE'])
  assert.equal(judgeReceiptDuplicate({ ...draft, approvalNo: '00001002' }, 'img-b', [candidate]).state, 'none')
  assert.equal(judgeReceiptDuplicate({ ...draft, employeeNormalized: 'A2002', approvalNo: '00001002' }, 'img-b', [candidate]).state, 'none')
  // Same actual payment date + business + approval + total is strong even when the tax split differs.
  assert.deepEqual(judgeReceiptDuplicate({ ...draft, vat: 900, taxableSupply: 10100 }, 'img-b', [candidate]), { state: 'strong', duplicateOf: 'existing-1', reasons: ['SAME_APPROVAL_AND_AMOUNT'] })
  // Same approval with a different total is a suspicion, not an automatic strong block.
  assert.deepEqual(judgeReceiptDuplicate({ ...draft, total: 17000, vat: 900, taxableSupply: 10100 }, 'img-b', [candidate]), { state: 'suspect', duplicateOf: 'existing-1', reasons: ['SAME_APPROVAL_DIFFERENT_AMOUNT'] })
  // Missing approval number with identical business/date/total/vat is a suspicion.
  const noApproval = { ...candidate, id: 'existing-2', approvalNo: null, imageHash: null }
  assert.deepEqual(judgeReceiptDuplicate({ ...draft, approvalNo: null }, null, [noApproval]), { state: 'suspect', duplicateOf: 'existing-2', reasons: ['SAME_BUSINESS_DATE_AMOUNT'] })
  assert.equal(judgeReceiptDuplicate({ ...draft, employeeNormalized: 'A2002', approvalNo: null }, null, [noApproval]).duplicateOf, null)
})

test('강한 중복은 다른 키·결제일 변경·타 사원·동시 요청·재시작에서도 원자적으로 차단되고 같은 키 재전송은 재생된다', async (t) => {
  const { dataDir, baseUrl, clients, app } = await start(t)
  const first = await post(baseUrl, base, 'key-1')
  assert.equal(first.status, 201)
  assert.equal(first.body.receipt.duplicateState, 'none')
  assert.equal(first.body.receipt.settlementEligible, true)
  const firstId = first.body.receipt.id

  const replay = await post(baseUrl, base, 'key-1')
  assert.equal(replay.status, 200)
  assert.equal(replay.body.receipt.id, firstId)

  const duplicate = await post(baseUrl, base, 'key-2')
  assert.equal(duplicate.status, 409)
  assert.equal(duplicate.body.error.code, 'DUPLICATE_RECEIPT')
  assert.equal(duplicate.body.error.details.duplicateOf, firstId)
  assert.ok(duplicate.body.error.details.reasons.includes('SAME_APPROVAL_AND_AMOUNT'))

  const movedDate = await post(baseUrl, { ...base, paidOn: '2026-11-19' }, 'key-3')
  assert.equal(movedDate.status, 201)
  assert.equal(movedDate.body.receipt.duplicateState, 'suspect')
  assert.equal(movedDate.body.receipt.duplicateOf, firstId)
  assert.equal(movedDate.body.receipt.settlementEligible, false)

  const otherEmployee = await post(baseUrl, { ...base, employeeNo: 'A-2002' }, 'key-4')
  assert.equal(otherEmployee.status, 409)
  assert.equal(otherEmployee.body.error.code, 'DUPLICATE_RECEIPT')
  assert.equal(otherEmployee.body.error.details.duplicateOf, null, 'other employee must not learn existing receipt id')

  // Same amount with a different approval number is a genuine separate payment.
  const separate = await post(baseUrl, { ...base, approvalNo: '00001002', merchantName: '합성 가맹점 B' }, 'key-5')
  assert.equal(separate.status, 201)
  assert.equal(separate.body.receipt.settlementEligible, true)
  // A split payment (different approval and amount) remains allowed.
  const split = await post(baseUrl, { ...base, approvalNo: '00001003', total: 8000, taxableSupply: 5000, exempt: 2000, vat: 1000 }, 'key-6')
  assert.equal(split.status, 201)

  // Concurrent different-key registrations of the same receipt: exactly one wins.
  const racePayload = { ...base, approvalNo: '00002000', merchantName: '합성 동시 가맹점' }
  const race = await Promise.all([post(baseUrl, racePayload, 'race-a'), post(baseUrl, racePayload, 'race-b')])
  assert.deepEqual(race.map((item) => item.status).sort(), [201, 409])
  assert.equal(race.find((item) => item.status === 409)!.body.error.code, 'DUPLICATE_RECEIPT')

  // Same image bytes with different metadata are a strong image duplicate.
  const upload = async (metadata: Record<string, unknown>, key: string) => {
    const form = new FormData()
    form.set('metadata', JSON.stringify(metadata))
    form.set('image', new Blob([PNG], { type: 'image/png' }), 'same.png')
    const response = await fetch(baseUrl + '/receipts', { method: 'POST', headers: { 'Idempotency-Key': key }, body: form })
    return { status: response.status, body: await response.json() as any }
  }
  const imageA = await upload({ ...base, approvalNo: '00003001', merchantName: '합성 이미지 A' }, 'img-key-a')
  const imageB = await upload({ ...base, approvalNo: '00003002', merchantName: '합성 이미지 B', total: 9000, taxableSupply: 8000, exempt: 0, vat: 1000 }, 'img-key-b')
  assert.equal(imageA.status, 201)
  assert.equal(imageB.status, 409)
  assert.ok(imageB.body.error.details.reasons.includes('SAME_IMAGE'))

  const summary = await (await fetch(baseUrl + '/summary?month=2026-12')).json() as any
  assert.deepEqual([summary.total.receiptCount, summary.total.totalAmount, summary.total.expenseAmount], [5, 16000 * 4 + 8000, 15000 * 4 + 7000])
  const november = await (await fetch(baseUrl + '/summary?month=2026-11')).json() as any
  assert.equal(november.total.receiptCount, 0)

  // Restart: idempotent replay stays 200, duplicate stays 409, data persists.
  await app.close()
  clients.length = 0
  const reopened = createApp({ dataDir })
  clients.push(reopened)
  const port2 = await reopened.listen(0, '127.0.0.1')
  const base2 = `http://127.0.0.1:${port2}/api`
  assert.equal((await post(base2, base, 'key-1')).body.receipt.id, firstId)
  const replay2 = await post(base2, base, 'key-1')
  assert.equal(replay2.status, 200)
  assert.equal((await post(base2, base, 'key-after-restart')).status, 409)
})

test('의심 중복은 저장하되 정산·엑셀에서 제외하고 수정·삭제 후 재등록 경계를 지킨다', async (t) => {
  const { dataDir, baseUrl, clients, app } = await start(t)
  const suspectInput = {
    ...base, approvalNo: null, merchantName: '합성 의심 A', businessNo: '999-99-99999', paidOn: '2026-12-23',
    total: 12000, taxableSupply: 10000, exempt: 1000, vat: 1000,
  }
  const original = await post(baseUrl, suspectInput, 'sus-a')
  assert.equal(original.status, 201)
  assert.equal(original.body.receipt.duplicateState, 'none')
  const suspect = await post(baseUrl, { ...suspectInput, merchantName: '합성 의심 B' }, 'sus-b')
  assert.equal(suspect.status, 201)
  assert.equal(suspect.body.receipt.duplicateState, 'suspect')
  assert.equal(suspect.body.receipt.duplicateOf, original.body.receipt.id)
  assert.equal(suspect.body.receipt.settlementEligible, false)

  const list = await (await fetch(baseUrl + '/receipts?month=2026-12')).json() as any
  assert.equal(list.count, 2)
  assert.equal(list.items.filter((item: any) => item.duplicateState === 'suspect').length, 1)
  const summary = await (await fetch(baseUrl + '/summary?month=2026-12')).json() as any
  assert.deepEqual([summary.total.receiptCount, summary.total.totalAmount, summary.total.expenseAmount], [1, 12000, 11000])

  const regular = readXlsx(Buffer.from(await (await fetch(baseUrl + '/exports/receipts.xlsx?month=2026-12')).arrayBuffer()))
  assert.equal(regular.sheets.find((sheet) => sheet.name === '영수증').rows.length, 2, 'regular export contains only the settled receipt')
  const mobile = readXlsx(Buffer.from(await (await fetch(baseUrl + '/exports/receipts-mobile-draft.xlsx?month=2026-12')).arrayBuffer()))
  assert.equal(mobile.sheets.find((sheet) => sheet.name === '모바일입력_초안').rows.length, 2)
  assert.equal(mobile.sheets.find((sheet) => sheet.name === '상세').rows.length, 2)

  // PATCH into an existing receipt's identity is rejected; a harmless PATCH keeps it eligible.
  const anchor = await post(baseUrl, base, 'anchor-key')
  assert.equal(anchor.status, 201)
  const cInput = { ...base, approvalNo: '00007000', merchantName: '합성 수정 대상', businessNo: '777-77-77777', total: 9000, taxableSupply: 8000, exempt: 0, vat: 1000 }
  const c = await post(baseUrl, cInput, 'c-key')
  assert.equal(c.status, 201)
  const cid = c.body.receipt.id
  const collision = await fetch(baseUrl + '/receipts/' + cid, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ approvalNo: '00001001', businessNo: '000-00-00000', paidOn: '2026-12-19', total: 16000, taxableSupply: 10000, exempt: 5000, vat: 1000 }),
  })
  assert.equal(collision.status, 409)
  assert.equal((await collision.json() as any).error.code, 'DUPLICATE_RECEIPT')
  const harmless = await fetch(baseUrl + '/receipts/' + cid, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ merchantName: '합성 수정 후' }) })
  assert.equal(harmless.status, 200)
  assert.equal((await harmless.json() as any).receipt.duplicateState, 'none')

  // Deleting the original allows the same receipt to be registered again; the remaining suspect keeps excluded.
  const del = await fetch(baseUrl + '/receipts/' + original.body.receipt.id, { method: 'DELETE' })
  assert.equal(del.status, 204)
  const afterDelete = await (await fetch(baseUrl + '/receipts?month=2026-12')).json() as any
  const orphanSuspect = afterDelete.items.find((item: any) => item.id === suspect.body.receipt.id)
  assert.equal(orphanSuspect.duplicateState, 'suspect')
  assert.equal(orphanSuspect.duplicateOf, null)
  assert.equal((await fetch(baseUrl + '/receipts/' + suspect.body.receipt.id, { method: 'DELETE' })).status, 204)
  const recreated = await post(baseUrl, suspectInput, 'sus-new')
  assert.equal(recreated.status, 201)
  assert.equal(recreated.body.receipt.duplicateState, 'none')

  // Restart preserves suspect exclusion and idempotent replay.
  await app.close()
  clients.length = 0
  const reopened = createApp({ dataDir })
  clients.push(reopened)
  const port2 = await reopened.listen(0, '127.0.0.1')
  const base2 = `http://127.0.0.1:${port2}/api`
  const summary2 = await (await fetch(base2 + '/summary?month=2026-12')).json() as any
  assert.deepEqual([summary2.total.receiptCount, summary2.total.totalAmount, summary2.total.expenseAmount], [3, 16000 + 9000 + 12000, 15000 + 8000 + 11000])
  const replaySuspect = await post(base2, { ...suspectInput, merchantName: '합성 의심 B' }, 'sus-b')
  assert.equal(replaySuspect.status, 410)
  assert.equal(replaySuspect.body.error.code, 'IDEMPOTENCY_KEY_GONE')
})

test('기존 DB의 중복 데이터도 재시작 시 의심으로 편입되고 관리자 별도 거래 확인으로 정산 복귀한다', async (t) => {
  const { dataDir, baseUrl, clients, app } = await start(t)
  const first = await post(baseUrl, base, 'legacy-1')
  assert.equal(first.status, 201)
  const second = await post(baseUrl, { ...base, approvalNo: '00008000', merchantName: '합성 기존 중복', businessNo: '888-88-88888', total: 10000, taxableSupply: 8000, exempt: 1000, vat: 1000 }, 'legacy-2')
  assert.equal(second.status, 201)
  const firstId = first.body.receipt.id
  const secondId = second.body.receipt.id
  await app.close()
  clients.length = 0
  // Simulate a legacy row pair that already existed before duplicate columns were evaluated.
  const db = new DatabaseSync(join(dataDir, 'khuddak.sqlite'))
  try {
    db.prepare(`UPDATE receipts SET business_no = ?, business_no_normalized = ?, paid_on = ?, approval_no = ?,
      total = ?, taxable_supply = ?, exempt = ?, vat = ?, expense_amount = ?, duplicate_state = 'none', duplicate_of = NULL WHERE id = ?`)
      .run('000-00-00000', '0000000000', '2026-12-19', null, 16000, 10000, 5000, 1000, 15000, secondId)
  } finally {
    db.close()
  }
  const reopened = createApp({ dataDir })
  clients.push(reopened)
  const port2 = await reopened.listen(0, '127.0.0.1')
  const base2 = `http://127.0.0.1:${port2}/api`
  const list = await (await fetch(base2 + '/receipts?month=2026-12')).json() as any
  const legacyDup = list.items.find((item: any) => item.id === secondId)
  assert.equal(legacyDup.duplicateState, 'suspect')
  assert.equal(legacyDup.duplicateOf, firstId)
  const summary = await (await fetch(base2 + '/summary?month=2026-12')).json() as any
  assert.deepEqual([summary.total.receiptCount, summary.total.totalAmount], [1, 16000])
  // Administrator explicitly confirms it is a separate transaction -> settlement eligible again.
  const resolved = reopened.store.resolveDuplicateSuspect(secondId, 'distinct')
  assert.equal(resolved?.duplicateState, 'none')
  assert.equal(resolved?.duplicateResolution, 'distinct')
  assert.equal(typeof resolved?.duplicateResolvedAt, 'string')
  assert.equal(resolved?.settlementEligible, true)
  const summary2 = await (await fetch(base2 + '/summary?month=2026-12')).json() as any
  assert.deepEqual([summary2.total.receiptCount, summary2.total.totalAmount], [2, 32000])

  // Restart must not let backfill overwrite the persisted administrator decision.
  await reopened.close()
  clients.length = 0
  const reopenedAgain = createApp({ dataDir })
  clients.push(reopenedAgain)
  const port3 = await reopenedAgain.listen(0, '127.0.0.1')
  const base3 = `http://127.0.0.1:${port3}/api`
  const list3 = await (await fetch(base3 + '/receipts?month=2026-12')).json() as any
  const kept = list3.items.find((item: any) => item.id === secondId)
  assert.equal(kept.duplicateState, 'none')
  assert.equal(kept.duplicateResolution, 'distinct')
  assert.equal(kept.settlementEligible, true)
  assert.equal(kept.duplicateResolvedAt, resolved?.duplicateResolvedAt)
  const summary3 = await (await fetch(base3 + '/summary?month=2026-12')).json() as any
  assert.deepEqual([summary3.total.receiptCount, summary3.total.totalAmount], [2, 32000])
})

test('관리자 중복 결정은 distinct/duplicate를 구분하고 버전·상태 검사와 재시작 영속성을 지킨다', async (t) => {
  const { dataDir, baseUrl, clients, app } = await start(t)
  const suspectInput = {
    ...base, approvalNo: null, merchantName: '합성 결정 A', businessNo: '999-99-99999', paidOn: '2026-12-23',
    total: 12000, taxableSupply: 10000, exempt: 1000, vat: 1000,
  }
  const original = await post(baseUrl, suspectInput, 'res-a')
  const suspect = await post(baseUrl, { ...suspectInput, merchantName: '합성 결정 B' }, 'res-b')
  assert.equal(suspect.body.receipt.duplicateState, 'suspect')
  assert.equal(suspect.body.receipt.duplicateResolution, null)
  assert.equal(suspect.body.receipt.duplicateResolvedAt, null)
  const originalId = original.body.receipt.id
  const suspectId = suspect.body.receipt.id

  assert.throws(() => app.store.resolveDuplicateSuspect(originalId, 'distinct', 1), (error: any) =>
    error instanceof ValidationError && error.status === 409 && error.code === 'NOT_DUPLICATE_SUSPECT')
  assert.throws(() => app.store.resolveDuplicateSuspect(suspectId, 'distinct', 99), (error: any) =>
    error instanceof ValidationError && error.status === 409 && error.code === 'STALE_RECEIPT')
  assert.throws(() => app.store.resolveDuplicateSuspect(suspectId, 'other' as any, 1), (error: any) =>
    error instanceof ValidationError && error.status === 422 && error.code === 'INVALID_DUPLICATE_RESOLUTION')
  assert.throws(() => app.store.resolveDuplicateSuspect(suspectId, 'distinct', 0), (error: any) =>
    error instanceof ValidationError && error.status === 422 && error.code === 'INVALID_RECEIPT_VERSION')
  assert.equal(app.store.getReceipt(suspectId)?.duplicateResolution, null, 'failed checks must not change the row')

  // distinct: released once with the matching workflow version.
  const distinct = app.store.resolveDuplicateSuspect(suspectId, 'distinct', 1)
  assert.equal(distinct?.duplicateState, 'none')
  assert.equal(distinct?.duplicateResolution, 'distinct')
  assert.equal(distinct?.duplicateOf, null)
  assert.equal(distinct?.settlementEligible, true)
  assert.equal(typeof distinct?.duplicateResolvedAt, 'string')
  assert.throws(() => app.store.resolveDuplicateSuspect(suspectId, 'duplicate', 1), (error: any) =>
    error instanceof ValidationError && error.status === 409 && error.code === 'NOT_DUPLICATE_SUSPECT')
  const summary = await (await fetch(baseUrl + '/summary?month=2026-12')).json() as any
  assert.deepEqual([summary.total.receiptCount, summary.total.totalAmount], [2, 24000])

  // Editing re-judges and clears the stale decision; restoring the matching amount becomes suspect again.
  const edited = app.store.updateReceipt(
    suspectId,
    { ...app.store.getReceipt(suspectId)!, paidOn: '2026-10-23', total: 13000, vat: 1300, approvalNo: null },
    1,
    '1001',
  )
  assert.equal(edited?.duplicateState, 'none')
  assert.equal(edited?.duplicateResolution, null)
  assert.equal(edited?.duplicateResolvedAt, null)
  const restored = app.store.updateReceipt(
    suspectId,
    { ...app.store.getReceipt(suspectId)!, paidOn: '2026-12-23', total: 12000, vat: 1000, approvalNo: null },
    2,
    '1001',
  )
  assert.equal(restored?.duplicateState, 'suspect')
  assert.equal(restored?.duplicateResolution, null)
  assert.equal(restored?.settlementEligible, false)

  // duplicate: confirmed exclusion persists across restart and cannot be silently re-decided.
  const confirmed = app.store.resolveDuplicateSuspect(suspectId, 'duplicate', 3)
  assert.equal(confirmed?.duplicateState, 'suspect')
  assert.equal(confirmed?.duplicateResolution, 'duplicate')
  assert.equal(confirmed?.settlementEligible, false)
  assert.equal(typeof confirmed?.duplicateResolvedAt, 'string')
  assert.throws(() => app.store.resolveDuplicateSuspect(suspectId, 'distinct', 3), (error: any) =>
    error instanceof ValidationError && error.status === 409 && error.code === 'DUPLICATE_ALREADY_RESOLVED')
  const summaryExcluded = await (await fetch(baseUrl + '/summary?month=2026-12')).json() as any
  assert.deepEqual([summaryExcluded.total.receiptCount, summaryExcluded.total.totalAmount], [1, 12000])
  assert.equal((await fetch(baseUrl + '/receipts/' + suspectId)).status, 200)
  assert.equal((await (await fetch(baseUrl + '/receipts/' + suspectId)).json() as any).receipt.duplicateResolution, 'duplicate')

  await app.close()
  clients.length = 0
  const reopened = createApp({ dataDir })
  clients.push(reopened)
  const port2 = await reopened.listen(0, '127.0.0.1')
  const base2 = `http://127.0.0.1:${port2}/api`
  const afterRestart = await (await fetch(base2 + '/receipts/' + suspectId)).json() as any
  assert.equal(afterRestart.receipt.duplicateState, 'suspect')
  assert.equal(afterRestart.receipt.duplicateResolution, 'duplicate')
  assert.equal(afterRestart.receipt.settlementEligible, false)
  assert.equal(afterRestart.receipt.duplicateResolvedAt, confirmed?.duplicateResolvedAt)
  const summaryAfterRestart = await (await fetch(base2 + '/summary?month=2026-12')).json() as any
  assert.deepEqual([summaryAfterRestart.total.receiptCount, summaryAfterRestart.total.totalAmount], [1, 12000])
})

test('현재 강한 중복인 과거 자료는 distinct로 해제할 수 없고 duplicate 확정만 허용한다', async (t) => {
  const { dataDir, baseUrl, clients, app } = await start(t)
  const first = await post(baseUrl, base, 'strong-legacy-1')
  assert.equal(first.status, 201)
  const secondInput = {
    ...base, approvalNo: '00008001', merchantName: '합성 강한 후보', businessNo: '888-88-88888',
    paidOn: '2026-12-29', total: 11000, taxableSupply: 9000, exempt: 1000, vat: 1000,
  }
  const second = await post(baseUrl, secondInput, 'strong-legacy-2')
  assert.equal(second.status, 201)
  const firstId = first.body.receipt.id
  const secondId = second.body.receipt.id
  await app.close()
  clients.length = 0

  // Simulate a historical row that is now a strong duplicate (e.g. created before strict rules).
  const db = new DatabaseSync(join(dataDir, 'khuddak.sqlite'))
  try {
    db.prepare(`UPDATE receipts SET business_no = ?, business_no_normalized = ?, paid_on = ?, approval_no = ?,
      total = ?, taxable_supply = ?, exempt = ?, vat = ?, expense_amount = ?,
      duplicate_state = 'suspect', duplicate_of = ?, duplicate_resolution = NULL, duplicate_resolved_at = NULL
      WHERE id = ?`)
      .run('000-00-00000', '0000000000', '2026-12-19', '00001001', 16000, 10000, 5000, 1000, 15000, firstId, secondId)
  } finally {
    db.close()
  }
  const reopened = createApp({ dataDir })
  clients.push(reopened)
  const port2 = await reopened.listen(0, '127.0.0.1')
  const base2 = `http://127.0.0.1:${port2}/api`
  const before = reopened.store.getReceipt(secondId)
  assert.equal(before?.duplicateState, 'suspect')
  assert.equal(before?.duplicateResolution, null)

  assert.throws(() => reopened.store.resolveDuplicateSuspect(secondId, 'distinct', 1), (error: any) =>
    error instanceof ValidationError && error.status === 409 && error.code === 'DUPLICATE_RECEIPT')
  const stillSuspect = reopened.store.getReceipt(secondId)
  assert.equal(stillSuspect?.duplicateState, 'suspect')
  assert.equal(stillSuspect?.duplicateResolution, null)
  assert.equal(stillSuspect?.settlementEligible, false)
  const summaryBlocked = await (await fetch(base2 + '/summary?month=2026-12')).json() as any
  assert.deepEqual([summaryBlocked.total.receiptCount, summaryBlocked.total.totalAmount], [1, 16000])

  // Confirming duplicate remains an explicit, persistent exclusion.
  const confirmed = reopened.store.resolveDuplicateSuspect(secondId, 'duplicate', 1)
  assert.equal(confirmed?.duplicateState, 'suspect')
  assert.equal(confirmed?.duplicateResolution, 'duplicate')
  assert.equal(confirmed?.settlementEligible, false)
  const summaryConfirmed = await (await fetch(base2 + '/summary?month=2026-12')).json() as any
  assert.deepEqual([summaryConfirmed.total.receiptCount, summaryConfirmed.total.totalAmount], [1, 16000])
})
