import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/app.ts'

const pngBytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

type Cleanup = {
  after(fn: () => Promise<void> | void): void
}

type ErrorBody = {
  error: {
    code: string
    message: string
    details?: unknown
  }
}

type Receipt = Record<string, any>

function receiptInput(overrides: Record<string, unknown> = {}) {
  return {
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
    companions: [
      { type: 'internal', employeeNo: 'A-2002' },
      { type: 'external', name: '합성 외부인' },
    ],
    ...overrides,
  }
}

async function startServer(t: Cleanup) {
  const dataDir = mkdtempSync(join(tmpdir(), 'khuddak-workflow-'))
  const app = createApp({ dataDir })
  const port = await app.listen(0, '127.0.0.1')
  t.after(async () => {
    await app.close()
    rmSync(dataDir, { recursive: true, force: true })
  })
  return {
    app,
    dataDir,
    base: `http://127.0.0.1:${port}`,
  }
}

async function bodyAs<T>(response: Response): Promise<T> {
  return (await response.json()) as T
}

async function expectError(response: Response, status: number, code: string): Promise<ErrorBody> {
  assert.equal(response.status, status)
  const body = await bodyAs<ErrorBody>(response)
  assert.equal(body.error.code, code)
  assert.equal(typeof body.error.message, 'string')
  assert.ok(body.error.message.length > 0)
  return body
}

async function postReceipt(base: string, payload: Record<string, unknown>, status = 201): Promise<Receipt> {
  const response = await fetch(`${base}/api/receipts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
  assert.equal(response.status, status)
  return (await bodyAs<{ receipt: Receipt }>(response)).receipt
}

async function patchReceipt(
  base: string,
  id: string,
  payload: Record<string, unknown>,
  status = 200,
): Promise<Response> {
  const response = await fetch(`${base}/api/receipts/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
  assert.equal(response.status, status)
  return response
}

test('등록 시 원 표기와 조회 보강 값을 보존하고 목록 필터와 개인·부서·전체 집계가 일치한다', async (t) => {
  const { base } = await startServer(t)

  const first = await postReceipt(
    base,
    receiptInput({
      employeeNo: ' a-2002 ',
      businessNo: '000-00-00000',
      companions: [
        { type: 'internal', employeeNo: ' 2003 ' },
        { type: 'external', name: ' 합성 외부인 ' },
      ],
    }),
  )
  assert.equal(first.employeeNo, 'a-2002')
  assert.equal(first.employeeNormalized, 'A2002')
  assert.equal(first.employeeName, '합성직원 둘')
  assert.equal(first.department, '합성재무팀')
  assert.equal(first.businessNo, '000-00-00000')
  assert.equal(first.businessNoNormalized, '0000000000')
  assert.equal(first.approvalNo, '00001001')
  assert.equal(first.expenseAmount, 15000)
  assert.equal(first.totalCompanions, 2)
  assert.deepEqual(first.companions, [
    {
      type: 'internal',
      employeeNo: '2003',
      normalizedEmployeeNo: '2003',
      name: '합성직원 셋',
      department: '합성재무팀',
    },
    { type: 'external', name: '합성 외부인' },
  ])
  const fetched = await bodyAs<{ receipt: Receipt }>(await fetch(`${base}/api/receipts/${first.id}`))
  assert.equal(fetched.receipt.id, first.id)
  assert.deepEqual(fetched.receipt, first)

  const second = await postReceipt(
    base,
    receiptInput({
      employeeNo: '1001',
      merchantName: '합성 가맹점 B',
      paidOn: '2026-12-20',
      approvalNo: null,
      total: 22000,
      taxableSupply: 18000,
      exempt: 2000,
      vat: 2000,
      companions: [],
    }),
  )
  assert.equal(second.totalCompanions, 0)

  const november = await postReceipt(
    base,
    receiptInput({
      employeeNo: '1001',
      merchantName: '합성 가맹점 C',
      paidOn: '2026-11-30',
      approvalNo: '00001003',
      total: 8000,
      taxableSupply: 8000,
      exempt: 0,
      vat: 0,
      companions: [],
    }),
  )

  const december = await bodyAs<{ items: Receipt[]; count: number }>(
    await fetch(`${base}/api/receipts?month=2026-12`),
  )
  assert.equal(december.count, 2)
  assert.deepEqual(new Set(december.items.map((item) => item.id)), new Set([first.id, second.id]))

  const filtered = await bodyAs<{ items: Receipt[]; count: number }>(
    await fetch(
      `${base}/api/receipts?month=2026-12&employeeNo=${encodeURIComponent('a 2002')}&department=${encodeURIComponent('합성재무팀')}`,
    ),
  )
  assert.equal(filtered.count, 1)
  assert.equal(filtered.items[0].id, first.id)

  const summaryResponse = await fetch(`${base}/api/summary?month=2026-12`)
  assert.equal(summaryResponse.status, 200)
  const summary = await bodyAs<any>(summaryResponse)
  assert.deepEqual(summary.total, {
    receiptCount: 2,
    totalAmount: 38000,
    expenseAmount: 35000,
    missingTotalCount: 0,
    missingExpenseCount: 0,
  })
  const employeeFinance = summary.byEmployee.find((item: Receipt) => item.employeeNo === 'a-2002')
  assert.equal(employeeFinance.employeeNormalized, 'A2002')
  assert.equal(employeeFinance.count, 1)
  assert.equal(employeeFinance.expenseAmount, 15000)
  const employeeDev = summary.byEmployee.find((item: Receipt) => item.employeeNo === '1001')
  assert.equal(employeeDev.count, 1)
  assert.equal(employeeDev.expenseAmount, 20000)
  const departmentFinance = summary.byDepartment.find((item: Receipt) => item.department === '합성재무팀')
  assert.equal(departmentFinance.count, 1)
  assert.equal(departmentFinance.totalAmount, 16000)
  const departmentDev = summary.byDepartment.find((item: Receipt) => item.department === '합성개발1팀')
  assert.equal(departmentDev.count, 1)
  assert.equal(departmentDev.expenseAmount, 20000)

  const novemberSummary = await bodyAs<any>(
    await fetch(
      `${base}/api/summary?month=2026-11&employeeNo=1001&department=${encodeURIComponent('합성개발1팀')}`,
    ),
  )
  assert.equal(novemberSummary.total.receiptCount, 1)
  assert.equal(novemberSummary.total.totalAmount, 8000)
  assert.equal(novemberSummary.total.expenseAmount, 8000)
  assert.equal(novemberSummary.byEmployee[0].employeeNo, '1001')
  assert.equal(november.vat, 0)
  assert.equal(november.expenseAmount, 8000)
  assert.equal(november.approvalNo, '00001003')
})

test('부가세 1,500원 불일치는 보존하고 미인식 null과 실제 0원을 합계·누락 건수에서 구분한다', async (t) => {
  const { base } = await startServer(t)

  const normal = await postReceipt(base, receiptInput())
  const mismatch = await postReceipt(
    base,
    receiptInput({
      employeeNo: 'A-2002',
      merchantName: '합성 가맹점 B',
      approvalNo: '00001007',
      vat: 1500,
      companions: [],
    }),
  )
  assert.equal(mismatch.total, 16000)
  assert.equal(mismatch.vat, 1500)
  assert.equal(mismatch.expenseAmount, 14500)

  const initial = await bodyAs<any>(await fetch(`${base}/api/summary?month=2026-12`))
  assert.deepEqual(initial.total, {
    receiptCount: 2,
    totalAmount: 32000,
    expenseAmount: normal.expenseAmount + mismatch.expenseAmount,
    missingTotalCount: 0,
    missingExpenseCount: 0,
  })
  assert.equal(initial.total.expenseAmount, 29500)

  const missing = await bodyAs<{ receipt: Receipt }>(await patchReceipt(base, mismatch.id, { vat: null }))
  assert.equal(missing.receipt.vat, null)
  assert.equal(missing.receipt.expenseAmount, null)
  assert.equal(missing.receipt.total, 16000)
  const withMissing = await bodyAs<any>(await fetch(`${base}/api/summary?month=2026-12`))
  assert.deepEqual(withMissing.total, {
    receiptCount: 2,
    totalAmount: 32000,
    expenseAmount: 15000,
    missingTotalCount: 0,
    missingExpenseCount: 1,
  })
  const missingEmployee = withMissing.byEmployee.find((item: Receipt) => item.employeeNo === 'A-2002')
  assert.equal(missingEmployee.expenseAmount, 0)
  assert.equal(missingEmployee.missingExpenseCount, 1)
  const missingDepartment = withMissing.byDepartment.find((item: Receipt) => item.department === '합성재무팀')
  assert.equal(missingDepartment.expenseAmount, 0)
  assert.equal(missingDepartment.missingExpenseCount, 1)

  const zeroVat = await bodyAs<{ receipt: Receipt }>(await patchReceipt(base, mismatch.id, { vat: 0 }))
  assert.equal(zeroVat.receipt.vat, 0)
  assert.equal(zeroVat.receipt.expenseAmount, 16000)
  const withZero = await bodyAs<any>(await fetch(`${base}/api/summary?month=2026-12`))
  assert.equal(withZero.total.expenseAmount, 31000)
  assert.equal(withZero.total.missingExpenseCount, 0)

  const missingTotal = await bodyAs<{ receipt: Receipt }>(
    await patchReceipt(base, mismatch.id, { total: null }),
  )
  assert.equal(missingTotal.receipt.total, null)
  assert.equal(missingTotal.receipt.vat, 0)
  assert.equal(missingTotal.receipt.expenseAmount, null)
  const totals = await bodyAs<any>(await fetch(`${base}/api/summary?month=2026-12`))
  assert.deepEqual(totals.total, {
    receiptCount: 2,
    totalAmount: 16000,
    expenseAmount: 15000,
    missingTotalCount: 1,
    missingExpenseCount: 1,
  })
})

test('없는 영수증·이미지·경로와 삭제 후 재요청은 모두 404 NOT_FOUND를 반환한다', async (t) => {
  const { base } = await startServer(t)
  const receipt = await postReceipt(base, receiptInput())
  const missingId = 'no-such-receipt'

  await expectError(await fetch(`${base}/api/receipts/${missingId}`), 404, 'NOT_FOUND')
  await expectError(await fetch(`${base}/api/receipts/${missingId}/image`), 404, 'NOT_FOUND')
  await expectError(await patchReceipt(base, missingId, { merchantName: '합성 가맹점 수정' }, 404), 404, 'NOT_FOUND')
  await expectError(await fetch(`${base}/api/receipts/${missingId}`, { method: 'DELETE' }), 404, 'NOT_FOUND')
  await expectError(await fetch(`${base}/api/receipts/${receipt.id}/image`), 404, 'NOT_FOUND')
  await expectError(await fetch(`${base}/api/no-such-route`), 404, 'NOT_FOUND')

  const deleted = await fetch(`${base}/api/receipts/${receipt.id}`, { method: 'DELETE' })
  assert.equal(deleted.status, 204)
  await expectError(await fetch(`${base}/api/receipts/${receipt.id}`), 404, 'NOT_FOUND')
  await expectError(await fetch(`${base}/api/receipts/${receipt.id}/image`), 404, 'NOT_FOUND')
  await expectError(await fetch(`${base}/api/receipts/${receipt.id}`, { method: 'DELETE' }), 404, 'NOT_FOUND')
})

test('빈 PATCH·수정 금지 필드·잘못된 계정/동반인/금액 수정은 422이며 원본을 바꾸지 않는다', async (t) => {
  const { base } = await startServer(t)
  const created = await postReceipt(base, receiptInput())

  await expectError(await patchReceipt(base, created.id, {}, 422), 422, 'EMPTY_PATCH')
  await expectError(await patchReceipt(base, created.id, { id: 'changed' }, 422), 422, 'UNKNOWN_FIELD')
  for (const field of ['expenseAmount', 'employeeName', 'department', 'totalCompanions']) {
    await expectError(
      await patchReceipt(base, created.id, { [field]: '변조 시도' }, 422),
      422,
      'UNKNOWN_FIELD',
    )
  }
  await expectError(await patchReceipt(base, created.id, { vat: 16001 }, 422), 422, 'VAT_EXCEEDS_TOTAL')
  await expectError(await patchReceipt(base, created.id, { vat: 0.5 }, 422), 422, 'INVALID_AMOUNT')
  await expectError(await patchReceipt(base, created.id, { total: '16000' }, 422), 422, 'INVALID_AMOUNT')
  await expectError(await patchReceipt(base, created.id, { paidOn: '2026-02-30' }, 422), 422, 'INVALID_DATE')
  await expectError(await patchReceipt(base, created.id, { approvalNo: 1001 }, 422), 422, 'INVALID_APPROVAL_NO')
  await expectError(
    await patchReceipt(base, created.id, { purposeSubAccount: null }, 422),
    422,
    'ACCOUNT_PAIR_REQUIRED',
  )
  await expectError(
    await patchReceipt(base, created.id, { purposeAccount: 'NO-ACCOUNT', purposeSubAccount: 'NO-SUB' }, 422),
    422,
    'UNKNOWN_ACCOUNT',
  )
  await expectError(
    await patchReceipt(
      base,
      created.id,
      { companions: [{ type: 'internal', employeeNo: 'NO-SUCH-EMPLOYEE' }] },
      422,
    ),
    422,
    'UNKNOWN_COMPANION',
  )
  await expectError(
    await patchReceipt(base, created.id, { companions: [{ type: 'external', name: '   ' }] }, 422),
    422,
    'INVALID_COMPANION',
  )
  const tooManyCompanions = Array.from({ length: 51 }, (_, index) => ({
    type: 'external',
    name: `합성 동반인 ${index + 1}`,
  }))
  await expectError(
    await patchReceipt(base, created.id, { companions: tooManyCompanions }, 422),
    422,
    'INVALID_COMPANION',
  )

  const unchanged = await bodyAs<{ receipt: Receipt }>(await fetch(`${base}/api/receipts/${created.id}`))
  assert.deepEqual(unchanged.receipt, created)
})

test('신규 등록의 미등록 사원·프로젝트·계정과 잘못된 날짜·금액·승인번호는 422로 거부한다', async (t) => {
  const { base } = await startServer(t)
  const invalidCases: Array<[Record<string, unknown>, string]> = [
    [{ employeeNo: 'NO-SUCH' }, 'UNKNOWN_EMPLOYEE'],
    [{ projectId: 'NO-SUCH' }, 'UNKNOWN_PROJECT'],
    [{ purposeAccount: 'NO-ACCOUNT', purposeSubAccount: 'NO-SUB' }, 'UNKNOWN_ACCOUNT'],
    [{ businessNo: '123-45-6789' }, 'INVALID_BUSINESS_NO'],
    [{ paidOn: '2026-02-30' }, 'INVALID_DATE'],
    [{ total: '16000' }, 'INVALID_AMOUNT'],
    [{ vat: -1 }, 'INVALID_AMOUNT'],
    [{ vat: 16001 }, 'VAT_EXCEEDS_TOTAL'],
    [{ approvalNo: 1001 }, 'INVALID_APPROVAL_NO'],
    [{ companions: [{ type: 'internal', employeeNo: 'NO-SUCH' }] }, 'UNKNOWN_COMPANION'],
    [{ unknownField: true }, 'UNKNOWN_FIELD'],
  ]

  for (const [override, code] of invalidCases) {
    const response = await fetch(`${base}/api/receipts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(receiptInput(override)),
    })
    await expectError(response, 422, code)
  }

  const list = await bodyAs<{ items: Receipt[]; count: number }>(await fetch(`${base}/api/receipts`))
  assert.equal(list.count, 0)
  assert.deepEqual(list.items, [])
})

test('ERP JSON 입력은 처리 중 voucherId 중복 시 409로 전체 롤백하고 승인번호 앞자리 0을 보존한다', async (t) => {
  const { base } = await startServer(t)
  const existing = {
    voucherId: 'TEST-NORMAL-1',
    businessNo: '000-00-00000',
    paidOn: '2026-12-19',
    approvalNo: '00001001',
    total: 16000,
    taxableSupply: 10000,
    exempt: 5000,
    vat: 1000,
  }

  const firstImport = await fetch(`${base}/api/erp/import`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ rows: [existing] }),
  })
  assert.equal(firstImport.status, 201)
  assert.deepEqual(await bodyAs(firstImport), { imported: 1 })

  const rollbackCandidate = {
    ...existing,
    voucherId: 'TEST-NEW-BEFORE-DUPLICATE',
    approvalNo: '00001999',
  }
  const duplicateResponse = await fetch(`${base}/api/erp/import`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ rows: [rollbackCandidate, existing] }),
  })
  const duplicate = await expectError(duplicateResponse, 409, 'DUPLICATE_VOUCHER_ID')
  assert.deepEqual(duplicate.error.details, { voucherId: 'TEST-NORMAL-1' })

  const rolledBack = await bodyAs<{ items: Receipt[]; count: number }>(
    await fetch(`${base}/api/erp/candidates?businessNo=0000000000&paidOn=2026-12-19&approvalNo=00001999`),
  )
  assert.equal(rolledBack.count, 0)
  assert.deepEqual(rolledBack.items, [])

  const sameBatchDuplicate = await fetch(`${base}/api/erp/import`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      rows: [
        { ...existing, voucherId: 'TEST-SAME-BATCH', approvalNo: '00001888' },
        { ...existing, voucherId: 'TEST-SAME-BATCH', approvalNo: '00001777' },
      ],
    }),
  })
  const batchError = await expectError(sameBatchDuplicate, 409, 'DUPLICATE_VOUCHER_ID')
  assert.deepEqual(batchError.error.details, { voucherId: 'TEST-SAME-BATCH' })
  const sameBatchRolledBack = await bodyAs<{ items: Receipt[]; count: number }>(
    await fetch(`${base}/api/erp/candidates?businessNo=0000000000&paidOn=2026-12-19&approvalNo=00001888`),
  )
  assert.equal(sameBatchRolledBack.count, 0)

  const candidatesResponse = await fetch(
    `${base}/api/erp/candidates?businessNo=${encodeURIComponent('000 00 00000')}&paidOn=2026-12-19&approvalNo=00001001`,
  )
  assert.equal(candidatesResponse.status, 200)
  const candidates = await bodyAs<{ items: Receipt[]; count: number }>(candidatesResponse)
  assert.equal(candidates.count, 1)
  assert.deepEqual(candidates.items[0], {
    ...existing,
    businessNoNormalized: '0000000000',
  })
})

test('PNG를 multipart로 등록하면 원본 파일 바이트와 image/png MIME을 그대로 제공한다', async (t) => {
  const { base, dataDir } = await startServer(t)
  const form = new FormData()
  form.set('metadata', JSON.stringify(receiptInput()))
  form.set('image', new Blob([pngBytes], { type: 'image/png' }), 'synthetic-receipt.png')

  const createdResponse = await fetch(`${base}/api/receipts`, { method: 'POST', body: form })
  assert.equal(createdResponse.status, 201)
  const created = (await bodyAs<{ receipt: Receipt }>(createdResponse)).receipt
  assert.deepEqual(created.image, {
    originalName: 'synthetic-receipt.png',
    mime: 'image/png',
    size: pngBytes.length,
    url: `/api/receipts/${created.id}/image`,
  })

  const uploadFiles = readdirSync(join(dataDir, 'uploads'))
  assert.equal(uploadFiles.length, 1)
  assert.ok(existsSync(join(dataDir, 'uploads', uploadFiles[0])))

  const imageResponse = await fetch(`${base}${created.image.url}`)
  assert.equal(imageResponse.status, 200)
  assert.equal(imageResponse.headers.get('content-type'), 'image/png')
  assert.equal(Number(imageResponse.headers.get('content-length')), pngBytes.length)
  assert.deepEqual(Buffer.from(await imageResponse.arrayBuffer()), pngBytes)
})

test('PATCH 후 조회·집계가 다시 계산되고 DELETE는 저장 이미지 파일과 집계에서 함께 제거한다', async (t) => {
  const { base, dataDir } = await startServer(t)
  const form = new FormData()
  form.set('metadata', JSON.stringify(receiptInput()))
  form.set('image', new Blob([pngBytes], { type: 'image/png' }), 'delete-me.png')
  const createdResponse = await fetch(`${base}/api/receipts`, { method: 'POST', body: form })
  assert.equal(createdResponse.status, 201)
  const first = (await bodyAs<{ receipt: Receipt }>(createdResponse)).receipt
  const second = await postReceipt(
    base,
    receiptInput({
      employeeNo: '2003',
      merchantName: '합성 가맹점 B',
      approvalNo: '00001007',
      total: 12000,
      taxableSupply: 12000,
      exempt: 0,
      vat: 0,
      companions: [],
    }),
  )

  const updatedResponse = await patchReceipt(base, first.id, {
    employeeNo: ' a-2002 ',
    merchantName: '합성 가맹점 수정',
    businessNo: '123-45-67890',
    paidOn: '2026-12-22',
    approvalNo: null,
    total: 20000,
    taxableSupply: 12000,
    exempt: 6000,
    vat: 2000,
    projectId: 'SYN-PRJ-002',
    companions: [
      { type: 'internal', employeeNo: '2003' },
      { type: 'external', name: '새 외부인' },
    ],
  })
  const updated = (await bodyAs<{ receipt: Receipt }>(updatedResponse)).receipt
  assert.equal(updated.employeeNo, 'a-2002')
  assert.equal(updated.employeeNormalized, 'A2002')
  assert.equal(updated.employeeName, '합성직원 둘')
  assert.equal(updated.department, '합성재무팀')
  assert.equal(updated.merchantName, '합성 가맹점 수정')
  assert.equal(updated.businessNo, '123-45-67890')
  assert.equal(updated.businessNoNormalized, '1234567890')
  assert.equal(updated.paidOn, '2026-12-22')
  assert.equal(updated.approvalNo, null)
  assert.equal(updated.total, 20000)
  assert.equal(updated.expenseAmount, 18000)
  assert.equal(updated.purposeAccount, 'SYN-EXP-01')
  assert.equal(updated.purposeSubAccount, 'SYN-EXP-01-01')
  assert.equal(updated.projectId, 'SYN-PRJ-002')
  assert.equal(updated.totalCompanions, 2)
  assert.equal(updated.image.originalName, 'delete-me.png')
  const fetchedUpdated = await bodyAs<{ receipt: Receipt }>(
    await fetch(`${base}/api/receipts/${first.id}`),
  )
  assert.deepEqual(fetchedUpdated.receipt, updated)

  const updatedImage = await fetch(`${base}${updated.image.url}`)
  assert.equal(updatedImage.status, 200)
  assert.deepEqual(Buffer.from(await updatedImage.arrayBuffer()), pngBytes)

  const afterPatch = await bodyAs<any>(await fetch(`${base}/api/summary?month=2026-12`))
  assert.deepEqual(afterPatch.total, {
    receiptCount: 2,
    totalAmount: 32000,
    expenseAmount: 30000,
    missingTotalCount: 0,
    missingExpenseCount: 0,
  })
  const patchedFinance = afterPatch.byEmployee.find((item: Receipt) => item.employeeNo === 'a-2002')
  assert.equal(patchedFinance.employeeName, '합성직원 둘')
  assert.equal(patchedFinance.department, '합성재무팀')
  assert.equal(patchedFinance.expenseAmount, 18000)
  assert.equal(
    afterPatch.byEmployee.some((item: Receipt) => item.employeeNo === '1001'),
    false,
  )

  const uploadsDir = join(dataDir, 'uploads')
  const imageFiles = readdirSync(uploadsDir)
  assert.equal(imageFiles.length, 1)
  const imagePath = join(uploadsDir, imageFiles[0])
  assert.ok(existsSync(imagePath))

  const deleted = await fetch(`${base}/api/receipts/${first.id}`, { method: 'DELETE' })
  assert.equal(deleted.status, 204)
  assert.equal(existsSync(imagePath), false)
  assert.deepEqual(readdirSync(uploadsDir), [])
  await expectError(await fetch(`${base}/api/receipts/${first.id}`), 404, 'NOT_FOUND')
  await expectError(await fetch(`${base}/api/receipts/${first.id}/image`), 404, 'NOT_FOUND')

  const remaining = await bodyAs<{ items: Receipt[]; count: number }>(
    await fetch(`${base}/api/receipts?month=2026-12`),
  )
  assert.equal(remaining.count, 1)
  assert.equal(remaining.items[0].id, second.id)
  const afterDelete = await bodyAs<any>(await fetch(`${base}/api/summary?month=2026-12`))
  assert.deepEqual(afterDelete.total, {
    receiptCount: 1,
    totalAmount: 12000,
    expenseAmount: 12000,
    missingTotalCount: 0,
    missingExpenseCount: 0,
  })

  assert.equal((await fetch(`${base}/api/receipts/${second.id}`, { method: 'DELETE' })).status, 204)
  const empty = await bodyAs<any>(await fetch(`${base}/api/summary?month=2026-12`))
  assert.deepEqual(empty.total, {
    receiptCount: 0,
    totalAmount: 0,
    expenseAmount: 0,
    missingTotalCount: 0,
    missingExpenseCount: 0,
  })
  assert.deepEqual(empty.byEmployee, [])
  assert.deepEqual(empty.byDepartment, [])
})

test('사원 검색은 정규화된 사번을 찾고 프로젝트·계정 조회 및 잘못된 월 필터 경계를 지킨다', async (t) => {
  const { base } = await startServer(t)

  const employeeResponse = await fetch(`${base}/api/lookups/employees?q=${encodeURIComponent('A 2002')}`)
  assert.equal(employeeResponse.status, 200)
  assert.deepEqual((await bodyAs<{ items: Receipt[] }>(employeeResponse)).items, [
    { employeeNo: 'A-2002', name: '합성직원 둘', department: '합성재무팀' },
  ])

  const departmentEmployees = await bodyAs<{ items: Receipt[] }>(
    await fetch(`${base}/api/lookups/employees?q=${encodeURIComponent('합성재무팀')}`),
  )
  assert.deepEqual(
    departmentEmployees.items.map((employee) => employee.employeeNo),
    ['A-2002', '2003'],
  )

  const projects = await bodyAs<{ items: Receipt[] }>(
    await fetch(`${base}/api/lookups/projects?q=${encodeURIComponent('베타')}`),
  )
  assert.deepEqual(projects.items, [
    { id: 'SYN-PRJ-002', name: '합성 프로젝트 베타', active: true },
  ])

  const accounts = await bodyAs<{ items: Receipt[] }>(
    await fetch(`${base}/api/lookups/accounts`),
  )
  const supplyAccount = accounts.items.find((account) => account.account === 'SYN-EXP-01')
  assert.ok(supplyAccount)
  assert.ok(
    supplyAccount.subAccounts.some(
      (subAccount: Receipt) =>
        subAccount.subAccount === 'SYN-EXP-01-01' && subAccount.name === '합성 사무용품',
    ),
  )

  await expectError(await fetch(`${base}/api/receipts?month=2026-13`), 422, 'INVALID_MONTH')
  await expectError(await fetch(`${base}/api/summary?month=2026-00`), 422, 'INVALID_MONTH')
})

test('ERP 후보 조회는 정규화 사업자번호·정확한 날짜·문자열 승인번호가 모두 맞는 후보만 보존한다', async (t) => {
  const { base } = await startServer(t)
  const rows = [
    {
      voucherId: 'ERP-CANDIDATE-2',
      businessNo: '000-00-00000',
      paidOn: '2026-12-19',
      approvalNo: '00001001',
      total: 16000,
      taxableSupply: 10000,
      exempt: 5000,
      vat: 1000,
    },
    {
      voucherId: 'ERP-CANDIDATE-1',
      businessNo: '000 00 00000',
      paidOn: '2026-12-19',
      approvalNo: '00001001',
      total: 16000,
      taxableSupply: 10000,
      exempt: 5000,
      vat: 1000,
    },
    {
      voucherId: 'ERP-OTHER-APPROVAL',
      businessNo: '000-00-00000',
      paidOn: '2026-12-19',
      approvalNo: '00001002',
      total: 16000,
      taxableSupply: 10000,
      exempt: 5000,
      vat: 1000,
    },
    {
      voucherId: 'ERP-OTHER-DATE',
      businessNo: '000-00-00000',
      paidOn: '2026-12-20',
      approvalNo: '00001001',
      total: 16000,
      taxableSupply: 10000,
      exempt: 5000,
      vat: 1000,
    },
  ]
  const imported = await fetch(`${base}/api/erp/import`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ rows }),
  })
  assert.equal(imported.status, 201)
  assert.deepEqual(await bodyAs(imported), { imported: 4 })

  const candidatesResponse = await fetch(
    `${base}/api/erp/candidates?businessNo=${encodeURIComponent('000 00 00000')}&paidOn=2026-12-19&approvalNo=00001001`,
  )
  assert.equal(candidatesResponse.status, 200)
  const candidates = await bodyAs<{ items: Receipt[]; count: number }>(candidatesResponse)
  assert.equal(candidates.count, 2)
  assert.deepEqual(
    candidates.items.map((candidate) => candidate.voucherId),
    ['ERP-CANDIDATE-1', 'ERP-CANDIDATE-2'],
  )
  for (const candidate of candidates.items) {
    assert.equal(candidate.businessNoNormalized, '0000000000')
    assert.equal(candidate.approvalNo, '00001001')
    assert.equal(candidate.paidOn, '2026-12-19')
  }

  const withoutLeadingZeros = await bodyAs<{ items: Receipt[]; count: number }>(
    await fetch(`${base}/api/erp/candidates?businessNo=0000000000&paidOn=2026-12-19&approvalNo=1001`),
  )
  assert.equal(withoutLeadingZeros.count, 0)
  assert.deepEqual(withoutLeadingZeros.items, [])

  await expectError(
    await fetch(`${base}/api/erp/candidates?businessNo=0000000000&paidOn=2026-02-30&approvalNo=00001001`),
    422,
    'INVALID_DATE',
  )
  await expectError(
    await fetch(`${base}/api/erp/candidates?businessNo=0000000000&paidOn=2026-12-19`),
    422,
    'INVALID_APPROVAL_NO',
  )
  await expectError(
    await fetch(`${base}/api/erp/candidates?businessNo=123&paidOn=2026-12-19&approvalNo=00001001`),
    422,
    'INVALID_BUSINESS_NO',
  )
})
