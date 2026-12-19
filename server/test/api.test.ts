import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createApp } from '../src/app.ts'

const pngBytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

function receipt(overrides: Record<string, unknown> = {}) {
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

async function startServer() {
  const dataDir = mkdtempSync(join(tmpdir(), 'khuddak-server-'))
  const app = createApp({ dataDir })
  await app.listen(0, '127.0.0.1')
  return { app, dataDir, base: `http://127.0.0.1:${app.port}` }
}

async function json(response: Response) {
  return await response.json()
}

test('합성 영수증 등록부터 조회·집계·ERP 입력·엑셀 재열기·수정·삭제까지 실제 HTTP로 동작한다', async (t) => {
  const { app, dataDir, base } = await startServer()
  t.after(async () => {
    await app.close()
    rmSync(dataDir, { recursive: true, force: true })
  })

  const health = await fetch(`${base}/api/health`)
  assert.equal(health.status, 200)
  assert.deepEqual(await json(health), {
    status: 'ok',
    persistence: 'sqlite',
    apiVersion: '1',
    dataSource: 'synthetic',
    externalIntegrations: {
      organization: 'synthetic-fixture',
      projects: 'synthetic-fixture',
      erp: 'json-import',
    },
  })

  const employees = await fetch(`${base}/api/lookups/employees?q=A-2002`)
  assert.equal(employees.status, 200)
  assert.deepEqual((await json(employees)).items, [
    { employeeNo: 'A-2002', name: '합성직원 둘', department: '합성재무팀' },
  ])

  let normalId = ''
  let mismatchId = ''
  await t.test('이미지가 포함된 정상 합성 영수증을 multipart로 등록한다', async () => {
    const form = new FormData()
    form.set('metadata', JSON.stringify(receipt()))
    form.set('image', new Blob([pngBytes], { type: 'image/png' }), 'synthetic-receipt.png')
    const created = await fetch(`${base}/api/receipts`, { method: 'POST', body: form })
    assert.equal(created.status, 201)
    const body = await json(created)
    normalId = body.receipt.id
    assert.match(normalId, /^[0-9a-f-]{36}$/)
    assert.equal(body.receipt.businessNoNormalized, '0000000000')
    assert.equal(body.receipt.approvalNo, '00001001')
    assert.equal(body.receipt.expenseAmount, 15000)
    assert.equal(body.receipt.totalCompanions, 2)
    assert.equal(body.receipt.image.mime, 'image/png')
    assert.equal(body.receipt.image.url, `/api/receipts/${normalId}/image`)
    assert.equal(body.receipt.image.originalName, 'synthetic-receipt.png')
  })

  await t.test('두 번째 JSON 영수증은 같은 총액에 부가세 1,500원을 그대로 저장한다', async () => {
    const res = await fetch(`${base}/api/receipts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(
        receipt({
          employeeNo: '2003',
          merchantName: '합성 가맹점 B & <검증>',
          approvalNo: '00001007',
          vat: 1500,
          companions: [],
        }),
      ),
    })
    assert.equal(res.status, 201)
    const body = await json(res)
    mismatchId = body.receipt.id
    assert.equal(body.receipt.total, 16000)
    assert.equal(body.receipt.vat, 1500)
    assert.equal(body.receipt.expenseAmount, 14500)
    assert.equal(body.receipt.image, null)
  })

  await t.test('등록 이미지가 원본 바이트와 MIME으로 다시 제공된다', async () => {
    const res = await fetch(`${base}/api/receipts/${normalId}/image`)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), 'image/png')
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), pngBytes)
  })

  await t.test('월·사원 필터 조회와 개인·부서 월별 집계가 저장값과 일치한다', async () => {
    const all = await fetch(`${base}/api/receipts?month=2026-12`)
    assert.equal(all.status, 200)
    const allBody = await json(all)
    assert.equal(allBody.items.length, 2)
    assert.deepEqual(new Set(allBody.items.map((item: any) => item.id)), new Set([normalId, mismatchId]))

    const own = await fetch(`${base}/api/receipts?month=2026-12&employeeNo=2003`)
    const ownBody = await json(own)
    assert.equal(ownBody.items.length, 1)
    assert.equal(ownBody.items[0].id, mismatchId)

    const summaryRes = await fetch(`${base}/api/summary?month=2026-12`)
    assert.equal(summaryRes.status, 200)
    const summary = await json(summaryRes)
    assert.deepEqual(summary.total, {
      receiptCount: 2,
      totalAmount: 32000,
      expenseAmount: 29500,
      missingTotalCount: 0,
      missingExpenseCount: 0,
    })
    assert.equal(summary.byEmployee.find((item: any) => item.employeeNo === '1001').count, 1)
    assert.equal(summary.byEmployee.find((item: any) => item.employeeNo === '1001').expenseAmount, 15000)
    assert.equal(summary.byEmployee.find((item: any) => item.employeeNo === '2003').expenseAmount, 14500)
    assert.equal(summary.byDepartment.find((item: any) => item.department === '합성개발1팀').count, 1)
    assert.equal(summary.byDepartment.find((item: any) => item.department === '합성재무팀').expenseAmount, 14500)
  })

  await t.test('ERP 후보 JSON을 원자적으로 입력하고 승인번호 앞자리 0으로 조회한다', async () => {
    const normalVoucher = {
      voucherId: 'TEST-NORMAL-1',
      businessNo: '000-00-00000',
      paidOn: '2026-12-19',
      approvalNo: '00001001',
      total: 16000,
      taxableSupply: 10000,
      exempt: 5000,
      vat: 1000,
    }
    const mismatchVoucher = {
      voucherId: 'TEST-MISMATCH-1',
      businessNo: '0000000000',
      paidOn: '2026-12-19',
      approvalNo: '00001007',
      total: 16000,
      taxableSupply: 10000,
      exempt: 5000,
      vat: 1500,
    }
    const imported = await fetch(`${base}/api/erp/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ rows: [normalVoucher, mismatchVoucher] }),
    })
    assert.equal(imported.status, 201)
    assert.deepEqual(await json(imported), { imported: 2 })

    const candidatesRes = await fetch(
      `${base}/api/erp/candidates?businessNo=000%2000%2000000&paidOn=2026-12-19&approvalNo=00001007`,
    )
    assert.equal(candidatesRes.status, 200)
    const candidates = await json(candidatesRes)
    assert.equal(candidates.items.length, 1)
    assert.deepEqual(candidates.items[0], { ...mismatchVoucher, businessNoNormalized: '0000000000' })

    const duplicate = await fetch(`${base}/api/erp/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        rows: [normalVoucher, { ...normalVoucher, voucherId: 'TEST-ROLLBACK', approvalNo: '00001999' }],
      }),
    })
    assert.equal(duplicate.status, 409)
    assert.equal((await json(duplicate)).error.code, 'DUPLICATE_VOUCHER_ID')
    const rolledBack = await fetch(
      `${base}/api/erp/candidates?businessNo=0000000000&paidOn=2026-12-19&approvalNo=00001999`,
    )
    assert.equal((await json(rolledBack)).items.length, 0)
  })

  await t.test('XLSX를 내려받아 openpyxl로 다시 열면 요약과 두 거래 값이 일치한다', async (t) => {
    const res = await fetch(`${base}/api/exports/receipts.xlsx?month=2026-12`)
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type') ?? '', /spreadsheetml\.sheet/)
    assert.match(res.headers.get('content-disposition') ?? '', /receipts-2026-12\.xlsx/)
    const bytes = Buffer.from(await res.arrayBuffer())
    assert.equal(bytes.subarray(0, 2).toString('ascii'), 'PK')
    const output = join(dataDir, 'export-test.xlsx')
    writeFileSync(output, bytes)

    const python = join(
      homedir(),
      '.cache',
      'codex-runtimes',
      'codex-primary-runtime',
      'dependencies',
      'python',
      'python.exe',
    )
    if (!existsSync(python)) {
      t.skip('bundled Python/openpyxl runtime is unavailable')
      return
    }
    const script = [
      'import json, sys, openpyxl',
      'wb=openpyxl.load_workbook(sys.argv[1], data_only=True)',
      'summary=list(wb["요약"].iter_rows(values_only=True))',
      'rows=list(wb["영수증"].iter_rows(values_only=True))',
      'print(json.dumps({"sheets": wb.sheetnames, "summary": summary, "rows": rows}, ensure_ascii=False))',
    ].join('\n')
    const inspected = JSON.parse(
      execFileSync(python, ['-c', script, output], {
        encoding: 'utf8',
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      }),
    )
    assert.deepEqual(inspected.sheets, ['요약', '영수증'])
    assert.equal(inspected.summary[0][0], '구분')
    assert.ok(inspected.summary.some((row: any[]) => row[0] === '전체' && row[1] === 2 && row[5] === 32000 && row[6] === 29500))
    assert.deepEqual(inspected.rows[0].slice(1, 11), [
      '승인일',
      '가맹점명',
      '사업자번호',
      '승인번호',
      '총액',
      '과세 공급가액',
      '면세 금액',
      '부가세',
      '비용처리 금액',
      '사번',
    ])
    assert.equal(inspected.rows.length, 3)
    assert.ok(inspected.rows.some((row: any[]) => row[4] === '00001001' && row[9] === 15000))
    assert.ok(
      inspected.rows.some(
        (row: any[]) =>
          row[2] === '합성 가맹점 B & <검증>' &&
          row[4] === '00001007' &&
          row[8] === 1500 &&
          row[9] === 14500,
      ),
    )
  })

  await t.test('미인식 null은 0원으로 바꾸지 않고 실제 0원과 구분해 저장한다', async () => {
    const missingRes = await fetch(`${base}/api/receipts/${mismatchId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ vat: null }),
    })
    assert.equal(missingRes.status, 200)
    const missing = (await json(missingRes)).receipt
    assert.equal(missing.vat, null)
    assert.equal(missing.expenseAmount, null)
    const missingSummary = await json(await fetch(`${base}/api/summary?month=2026-12`))
    assert.equal(missingSummary.total.receiptCount, 2)
    assert.equal(missingSummary.total.totalAmount, 32000)
    assert.equal(missingSummary.total.expenseAmount, 15000)
    assert.equal(missingSummary.total.missingExpenseCount, 1)

    const zeroRes = await fetch(`${base}/api/receipts/${mismatchId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ vat: 0 }),
    })
    assert.equal(zeroRes.status, 200)
    const zero = (await json(zeroRes)).receipt
    assert.equal(zero.vat, 0)
    assert.equal(zero.expenseAmount, 16000)
    const zeroSummary = await json(await fetch(`${base}/api/summary?month=2026-12`))
    assert.equal(zeroSummary.total.expenseAmount, 31000)
    assert.equal(zeroSummary.total.missingExpenseCount, 0)
  })

  await t.test('잘못된 입력과 지원하지 않는 이미지는 4xx JSON 오류를 반환한다', async () => {
    const invalidAmount = await fetch(`${base}/api/receipts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(receipt({ total: '16000' })),
    })
    assert.equal(invalidAmount.status, 422)
    assert.equal((await json(invalidAmount)).error.code, 'INVALID_AMOUNT')

    const invalidDate = await fetch(`${base}/api/receipts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(receipt({ paidOn: '2026-02-30' })),
    })
    assert.equal(invalidDate.status, 422)
    assert.equal((await json(invalidDate)).error.code, 'INVALID_DATE')

    const badImageForm = new FormData()
    badImageForm.set('metadata', JSON.stringify(receipt()))
    badImageForm.set('image', new Blob(['not-an-image'], { type: 'text/plain' }), 'bad.txt')
    const badImage = await fetch(`${base}/api/receipts`, { method: 'POST', body: badImageForm })
    assert.equal(badImage.status, 415)
    assert.equal((await json(badImage)).error.code, 'UNSUPPORTED_IMAGE')

    const fakePngForm = new FormData()
    fakePngForm.set('metadata', JSON.stringify(receipt()))
    fakePngForm.set('image', new Blob(['not-a-real-png'], { type: 'image/png' }), 'fake.png')
    const fakePng = await fetch(`${base}/api/receipts`, { method: 'POST', body: fakePngForm })
    assert.equal(fakePng.status, 422)
    assert.equal((await json(fakePng)).error.code, 'IMAGE_SIGNATURE_MISMATCH')

    const unknown = await fetch(`${base}/api/no-such-route`)
    assert.equal(unknown.status, 404)
    assert.equal((await json(unknown)).error.code, 'NOT_FOUND')
  })

  await t.test('삭제하면 목록·집계·이미지에서 제거되고 남은 건만 재집계된다', async () => {
    const deleted = await fetch(`${base}/api/receipts/${normalId}`, { method: 'DELETE' })
    assert.equal(deleted.status, 204)
    assert.equal((await fetch(`${base}/api/receipts/${normalId}`)).status, 404)
    assert.equal((await fetch(`${base}/api/receipts/${normalId}/image`)).status, 404)
    const list = await json(await fetch(`${base}/api/receipts?month=2026-12`))
    assert.equal(list.items.length, 1)
    assert.equal(list.items[0].id, mismatchId)
    const summary = await json(await fetch(`${base}/api/summary?month=2026-12`))
    assert.equal(summary.total.receiptCount, 1)
    assert.equal(summary.total.expenseAmount, 16000)

    const deletedWithoutImage = await fetch(`${base}/api/receipts/${mismatchId}`, { method: 'DELETE' })
    assert.equal(deletedWithoutImage.status, 204)
    const empty = await json(await fetch(`${base}/api/summary?month=2026-12`))
    assert.equal(empty.total.receiptCount, 0)
    assert.equal(empty.total.expenseAmount, 0)
    assert.equal((await fetch(`${base}/api/receipts/${mismatchId}`, { method: 'DELETE' })).status, 404)
  })
})
