import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/app.ts'

function receipt(approvalNo: string, companions: unknown[]) {
  return {
    employeeNo: '1001',
    merchantName: '합성 참석자 검증 가맹점',
    businessNo: '000-00-00000',
    paidOn: '2026-12-19',
    approvalNo,
    total: 11000,
    taxableSupply: 10000,
    exempt: 0,
    vat: 1000,
    companions,
  }
}

test('동반인 검증은 POST와 PATCH에서 본인·중복 등록을 거부하고 기존 영수증을 보존한다', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'khuddak-participants-'))
  const app = createApp({ dataDir })
  await app.listen(0, '127.0.0.1')
  const base = `http://127.0.0.1:${app.port}`
  t.after(async () => {
    await app.close()
    rmSync(dataDir, { recursive: true, force: true })
  })

  async function postReceipt(approvalNo: string, companions: unknown[]) {
    return await fetch(`${base}/api/receipts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(receipt(approvalNo, companions)),
    })
  }

  async function patchReceipt(id: string, patch: Record<string, unknown>) {
    return await fetch(`${base}/api/receipts/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    })
  }

  async function assertRejected(response: Response, code: string, details: Record<string, unknown>) {
    assert.equal(response.status, 422)
    const body = (await response.json()) as { error: { code: string; details: Record<string, unknown> } }
    assert.equal(body.error.code, code)
    assert.deepEqual(body.error.details, details)
  }

  await t.test('POST: 결제자 본인을 내부 동반인으로 등록하면 SELF_COMPANION을 반환한다', async () => {
    const res = await postReceipt('SELF-0001', [{ type: 'internal', employeeNo: '1001' }])
    await assertRejected(res, 'SELF_COMPANION', { index: 0 })
  })

  await t.test('POST: 서식이 다른 같은 내부 동반인은 DUPLICATE_COMPANION을 반환한다', async () => {
    const res = await postReceipt('INT-DUP-0001', [
      { type: 'internal', employeeNo: 'A-2002' },
      { type: 'internal', employeeNo: 'A2002' },
    ])
    await assertRejected(res, 'DUPLICATE_COMPANION', { index: 1, kind: 'internal' })
  })

  await t.test('POST: 앞뒤 공백과 유니코드 대소문자만 다른 외부 동반인은 중복으로 거부한다', async () => {
    const res = await postReceipt('EXT-DUP-0001', [
      { type: 'external', name: 'Élodie' },
      { type: 'external', name: '  éLODIE  ' },
    ])
    await assertRejected(res, 'DUPLICATE_COMPANION', { index: 1, kind: 'external' })
  })

  await t.test('POST: 유효한 결제자·동반인 조합은 201로 허용하고 서로 다른 외부인은 유지한다', async () => {
    const res = await postReceipt('VALID-0001', [
      { type: 'internal', employeeNo: 'A-2002' },
      { type: 'external', name: 'Synthetic Guest' },
      { type: 'external', name: 'Synthetic Partner' },
    ])
    assert.equal(res.status, 201)
  })

  await t.test('PATCH: 본인·중복 추가는 거부하고 유효한 수정은 기존 동반인을 보존한다', async () => {
    const created = await postReceipt('PATCH-BASE-0001', [
      { type: 'internal', employeeNo: 'A-2002' },
      { type: 'external', name: 'Synthetic Guest' },
      { type: 'external', name: 'Synthetic Partner' },
    ])
    assert.equal(created.status, 201)
    const createdBody = (await created.json()) as {
      receipt: {
        id: string
        merchantName: string
        approvalNo: string
        totalCompanions: number
        companions: Array<Record<string, unknown>>
      }
    }
    const original = createdBody.receipt
    assert.equal(original.totalCompanions, 3)

    const baseCompanions = [
      { type: 'internal', employeeNo: 'A-2002' },
      { type: 'external', name: 'Synthetic Guest' },
      { type: 'external', name: 'Synthetic Partner' },
    ]

    const self = await patchReceipt(original.id, {
      companions: [...baseCompanions, { type: 'internal', employeeNo: '10-01' }],
    })
    await assertRejected(self, 'SELF_COMPANION', { index: 3 })

    const duplicateInternal = await patchReceipt(original.id, {
      companions: [...baseCompanions, { type: 'internal', employeeNo: 'A2002' }],
    })
    await assertRejected(duplicateInternal, 'DUPLICATE_COMPANION', { index: 3, kind: 'internal' })

    const duplicateExternal = await patchReceipt(original.id, {
      companions: [...baseCompanions, { type: 'external', name: '  synthetic guest  ' }],
    })
    await assertRejected(duplicateExternal, 'DUPLICATE_COMPANION', { index: 3, kind: 'external' })

    const validPatch = await patchReceipt(original.id, { merchantName: '합성 참석자 수정 가맹점' })
    assert.equal(validPatch.status, 200)
    const patched = ((await validPatch.json()) as { receipt: typeof original }).receipt
    assert.equal(patched.merchantName, '합성 참석자 수정 가맹점')
    assert.equal(patched.approvalNo, original.approvalNo)
    assert.equal(patched.totalCompanions, 3)
    assert.deepEqual(patched.companions, original.companions)

    const fetched = await fetch(`${base}/api/receipts/${original.id}`)
    assert.equal(fetched.status, 200)
    const persisted = ((await fetched.json()) as { receipt: typeof original }).receipt
    assert.equal(persisted.merchantName, '합성 참석자 수정 가맹점')
    assert.equal(persisted.totalCompanions, 3)
    assert.deepEqual(persisted.companions, original.companions)
  })
})
