import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/app.ts'
import { seedDemo } from '../scripts/seed-demo.ts'

async function startServer(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), 'khuddak-demo-seed-'))
  const app = createApp({ dataDir })
  try {
    await app.listen(0, '127.0.0.1')
  } catch (error) {
    rmSync(dataDir, { recursive: true, force: true })
    throw error
  }
  t.after(async () => {
    await app.close()
    rmSync(dataDir, { recursive: true, force: true })
  })
  return { app, dataDir, baseUrl: `http://127.0.0.1:${app.port}` }
}

async function getJson(url: string): Promise<any> {
  const response = await fetch(url)
  assert.equal(response.status, 200)
  return await response.json()
}

async function unusedBaseUrl(): Promise<string> {
  const probe = createServer()
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => resolve())
  })
  const address = probe.address()
  assert.ok(address && typeof address !== 'string')
  const port = address.port
  await new Promise<void>((resolve, reject) => {
    probe.close((error) => (error ? reject(error) : resolve()))
  })
  return `http://127.0.0.1:${port}`
}

test('seedDemo는 합성 영수증 3건을 등록하고 목록과 월별 집계가 기대값과 일치한다', async (t) => {
  const { baseUrl } = await startServer(t)

  const result = await seedDemo({ baseUrl, month: '2026-12' })
  assert.equal(result.created.length, 3)
  assert.equal(result.skipped.length, 0)

  const list = await getJson(`${baseUrl}/api/receipts?month=2026-12`)
  assert.equal(list.count, 3)
  assert.equal(list.items.length, 3)

  const receiptA = list.items.find((item: any) => item.merchantName === '합성 가맹점 A')
  assert.ok(receiptA)
  assert.equal(receiptA.approvalNo, '00001001')
  assert.equal(receiptA.expenseAmount, 15000)
  assert.equal(receiptA.totalCompanions, 2)

  const receiptB = list.items.find((item: any) => item.merchantName === '합성 가맹점 B')
  assert.ok(receiptB)
  assert.equal(receiptB.approvalNo, '00001007')
  assert.equal(receiptB.expenseAmount, 14500)

  const receiptC = list.items.find((item: any) => item.merchantName === '합성 가맹점 C')
  assert.ok(receiptC)
  assert.equal(receiptC.approvalNo, null)
  assert.equal(receiptC.vat, 0)
  assert.equal(receiptC.expenseAmount, 5000)

  const summary = await getJson(`${baseUrl}/api/summary?month=2026-12`)
  assert.deepEqual(summary.total, {
    receiptCount: 3,
    totalAmount: 37000,
    expenseAmount: 34500,
    missingTotalCount: 0,
    missingExpenseCount: 0,
  })
})

test('seedDemo는 이미 등록된 합성 영수증을 건너뛰어 재실행해도 중복을 만들지 않는다', async (t) => {
  const { baseUrl } = await startServer(t)

  const first = await seedDemo({ baseUrl, month: '2026-12' })
  assert.equal(first.created.length, 3)
  assert.equal(first.skipped.length, 0)
  const before = await getJson(`${baseUrl}/api/receipts?month=2026-12`)
  const idsBefore = before.items.map((item: any) => item.id).sort()

  const second = await seedDemo({ baseUrl, month: '2026-12' })
  assert.equal(second.created.length, 0)
  assert.equal(second.skipped.length, 3)

  const after = await getJson(`${baseUrl}/api/receipts?month=2026-12`)
  assert.equal(after.count, 3)
  assert.equal(after.items.length, 3)
  assert.deepEqual(
    after.items.map((item: any) => item.id).sort(),
    idsBefore,
  )
})

test('seedDemo는 연결할 수 없는 baseUrl이면 오류를 던진다', async () => {
  const baseUrl = await unusedBaseUrl()
  await assert.rejects(
    () => seedDemo({ baseUrl, month: '2026-12' }),
    /fetch failed|ECONNREFUSED|기존 영수증 조회 실패/,
  )
})
