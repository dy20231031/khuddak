import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/app.ts'
import { main, seedDemo } from '../scripts/seed-demo.ts'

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

test('seedDemo는 지정한 month의 19~21일로 paidOn을 만들고 재실행 시 모두 건너뛴다', async (t) => {
  const { baseUrl } = await startServer(t)

  const first = await seedDemo({ baseUrl, month: '2026-11' })
  assert.equal(first.created.length, 3)
  assert.equal(first.skipped.length, 0)

  const second = await seedDemo({ baseUrl, month: '2026-11' })
  assert.equal(second.created.length, 0)
  assert.equal(second.skipped.length, 3)

  const list = await getJson(`${baseUrl}/api/receipts?month=2026-11`)
  assert.equal(list.count, 3)
  assert.deepEqual(
    list.items.map((item: any) => item.paidOn).sort(),
    ['2026-11-19', '2026-11-20', '2026-11-21'],
  )

  const otherMonth = await getJson(`${baseUrl}/api/receipts?month=2026-12`)
  assert.equal(otherMonth.count, 0)
})

test('seedDemo는 다른 month에 시드해도 기존 월의 영수증을 건드리지 않는다', async (t) => {
  const { baseUrl } = await startServer(t)

  const november = await seedDemo({ baseUrl, month: '2026-11' })
  assert.equal(november.created.length, 3)
  assert.equal(november.skipped.length, 0)

  const december = await seedDemo({ baseUrl, month: '2026-12' })
  assert.equal(december.created.length, 3)
  assert.equal(december.skipped.length, 0)

  const novemberList = await getJson(`${baseUrl}/api/receipts?month=2026-11`)
  const decemberList = await getJson(`${baseUrl}/api/receipts?month=2026-12`)
  assert.equal(novemberList.count, 3)
  assert.equal(decemberList.count, 3)
  assert.ok(novemberList.items.every((item: any) => item.paidOn.startsWith('2026-11-')))
  assert.deepEqual(
    decemberList.items.map((item: any) => item.paidOn).sort(),
    ['2026-12-19', '2026-12-20', '2026-12-21'],
  )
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

test('seedDemo는 POST 타임아웃을 건너뜀으로 숨기지 않고 오류로 보고한다', async () => {
  let postCalls = 0
  let aborted = false
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (init?.method === 'GET') {
      assert.match(url, /\/api\/receipts\?month=2026-11$/)
      return new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }

    postCalls += 1
    const signal = init?.signal
    assert.ok(signal instanceof AbortSignal, 'POST에는 AbortSignal이 전달되어야 합니다.')
    return await new Promise<Response>((_resolve, reject) => {
      const onAbort = () => {
        aborted = true
        reject(signal.reason ?? new DOMException('요청이 중단되었습니다.', 'AbortError'))
      }
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    })
  }) as typeof fetch

  const startedAt = Date.now()
  await assert.rejects(
    () =>
      seedDemo({
        baseUrl: 'http://127.0.0.1:8787',
        month: '2026-11',
        timeoutMs: 80,
        fetchImpl,
      }),
    /시간 초과|timeout|중단/i,
  )
  assert.equal(postCalls, 1)
  assert.equal(aborted, true)
  assert.ok(Date.now() - startedAt < 2000)
})

test('seedDemo는 timeoutMs 0이면 타임아웃 신호를 보내지 않고 요청을 끝까지 기다린다', async () => {
  const signals: Array<AbortSignal | null | undefined> = []
  const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
    signals.push(init?.signal)
    await new Promise((resolve) => setTimeout(resolve, 40))
    return new Response(JSON.stringify({ items: [] }), { status: 200 })
  }) as typeof fetch

  const result = await seedDemo({
    baseUrl: 'http://127.0.0.1:8787',
    month: '2026-11',
    timeoutMs: 0,
    fetchImpl,
  })
  assert.equal(result.created.length, 3)
  assert.equal(result.skipped.length, 0)
  assert.equal(signals.length, 4)
  assert.ok(signals.every((signal) => signal === undefined))
})

test('seedDemo는 잘못된 month·timeoutMs와 HTTP 오류를 명시적으로 거부한다', async () => {
  let calls = 0
  const neverCalled = (async () => {
    calls += 1
    throw new Error('네트워크 요청이 호출되면 안 됩니다.')
  }) as typeof fetch

  for (const month of ['2026-13', '2026-00', '2026-1', '2026-11-19', 'abc']) {
    await assert.rejects(
      () => seedDemo({ baseUrl: 'http://127.0.0.1:8787', month, fetchImpl: neverCalled }),
      /month/,
    )
  }
  for (const timeoutMs of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    await assert.rejects(
      () => seedDemo({ baseUrl: 'http://127.0.0.1:8787', month: '2026-11', timeoutMs, fetchImpl: neverCalled }),
      /timeoutMs/,
    )
  }
  assert.equal(calls, 0)

  const listErrorFetch = (async () => new Response('서버 내부 오류', { status: 500 })) as typeof fetch
  await assert.rejects(
    () => seedDemo({ baseUrl: 'http://127.0.0.1:8787', month: '2026-11', fetchImpl: listErrorFetch }),
    /기존 영수증 조회 실패: HTTP 500/,
  )

  const postErrorFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    if (init?.method === 'GET') {
      return new Response(JSON.stringify({ items: [] }), { status: 200 })
    }
    return new Response(JSON.stringify({ error: 'INVALID_RECEIPT' }), { status: 422 })
  }) as typeof fetch
  await assert.rejects(
    () => seedDemo({ baseUrl: 'http://127.0.0.1:8787', month: '2026-11', fetchImpl: postErrorFetch }),
    /등록 실패: HTTP 422/,
  )
})

test('CLI --help는 네트워크 요청 없이 사용법을 출력하고 성공으로 끝난다', async () => {
  const originalFetch = globalThis.fetch
  const originalLog = console.log
  const logs: string[] = []
  let fetchCalls = 0

  globalThis.fetch = (async () => {
    fetchCalls += 1
    throw new Error('--help에서 네트워크를 호출하면 안 됩니다.')
  }) as typeof fetch
  console.log = (...args: unknown[]) => {
    logs.push(args.map((arg) => String(arg)).join(' '))
  }

  try {
    const result = await main(['--help'], { KHUDDAK_BASE_URL: 'http://127.0.0.1:1' })
    assert.equal(result.created.length, 0)
    assert.equal(result.skipped.length, 0)
  } finally {
    globalThis.fetch = originalFetch
    console.log = originalLog
  }

  assert.equal(fetchCalls, 0)
  const output = logs.join('\n')
  assert.match(output, /--base-url/)
  assert.match(output, /--month/)
  assert.match(output, /--timeout-ms/)
  assert.match(output, /--help/)
})

test('CLI는 --base-url·--month·--timeout-ms를 시드 요청에 반영한다', async () => {
  const originalFetch = globalThis.fetch
  const originalLog = console.log
  const logs: string[] = []
  const requests: Array<{ url: string; method: string; body?: any; signal?: AbortSignal | null }> = []

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    requests.push({ url, method, body, signal: init?.signal })
    if (method === 'GET') return new Response(JSON.stringify({ items: [] }), { status: 200 })
    return new Response(JSON.stringify({ receipt: body }), { status: 201 })
  }) as typeof fetch
  console.log = (...args: unknown[]) => {
    logs.push(args.map((arg) => String(arg)).join(' '))
  }

  try {
    const result = await main(
      ['--base-url', 'http://127.0.0.1:9999/', '--month=2026-11', '--timeout-ms', '1234'],
      {},
    )
    assert.equal(result.created.length, 3)
    assert.equal(result.skipped.length, 0)
  } finally {
    globalThis.fetch = originalFetch
    console.log = originalLog
  }

  assert.equal(requests.length, 4)
  assert.equal(requests[0].url, 'http://127.0.0.1:9999/api/receipts?month=2026-11')
  assert.deepEqual(
    requests.slice(1).map((request) => request.body.paidOn),
    ['2026-11-19', '2026-11-20', '2026-11-21'],
  )
  assert.ok(requests.every((request) => request.signal instanceof AbortSignal))
  assert.match(logs.join('\n'), /생성 3건, 건너뜀 0건 \(2026-11\)/)
})
