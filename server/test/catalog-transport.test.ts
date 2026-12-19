import test from 'node:test'
import assert from 'node:assert/strict'
import { createCatalogTransport } from '../src/catalog-transport.ts'

const BASE_URL = 'https://erp.example.test'
const API_KEY = 'SYNTHETIC-KEY-catalog-transport'
const MAX_RESPONSE_BYTES = 3 * 1024 * 1024

type RecordedCall = {
  input: unknown
  url: string
  init: RequestInit
}

function fakeSend(handler: (url: URL, init: RequestInit) => unknown) {
  const calls: RecordedCall[] = []
  const send = (async (input: string | URL | Request, init?: RequestInit) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const url = new URL(rawUrl)
    const requestInit = init ?? {}
    calls.push({ input, url: url.href, init: requestInit })
    return await handler(url, requestInit)
  }) as typeof fetch
  return { calls, send }
}

function jsonResponse(value: unknown, status = 200, headers: HeadersInit = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...headers,
    },
  })
}

async function rejectionOf(promise: Promise<unknown>): Promise<any> {
  let rejected = false
  let caught: unknown
  try {
    await promise
  } catch (error) {
    rejected = true
    caught = error
  }
  assert.equal(rejected, true, 'promise가 거부되어야 합니다.')
  return caught
}

function throwOf(run: () => unknown): any {
  let threw = false
  let caught: unknown
  try {
    run()
  } catch (error) {
    threw = true
    caught = error
  }
  assert.equal(threw, true, '함수가 예외를 발생시켜야 합니다.')
  return caught
}

function expectError(error: any, code: string, status?: number) {
  assert.equal(error?.name, 'CatalogTransportError')
  assert.equal(error?.code, code)
  if (status === undefined) assert.equal(error?.status, undefined)
  else assert.equal(error?.status, status)
}

function assertSanitized(error: unknown, secrets: string[]) {
  const value = error as { message?: unknown; stack?: unknown; cause?: unknown }
  const surfaces = [
    String(error),
    typeof value.message === 'string' ? value.message : '',
    typeof value.stack === 'string' ? value.stack : '',
    JSON.stringify(error) ?? '',
  ]
  if (value.cause !== undefined) {
    surfaces.push(String(value.cause), JSON.stringify(value.cause) ?? '')
  }
  for (const surface of surfaces) {
    for (const secret of secrets) {
      assert.equal(surface.includes(secret), false, '민감한 값이 오류 출력에 포함되었습니다.')
    }
  }
}

test('정상 요청: organization과 categories가 origin 기준 경로와 보안 옵션을 사용한다', async () => {
  const { calls, send } = fakeSend((url) => jsonResponse({ path: url.pathname }))
  const transport = createCatalogTransport({
    baseUrl: `${BASE_URL}/`,
    apiKey: API_KEY,
    send,
  })

  assert.deepEqual(await transport.organization(), { path: '/org-chart' })
  assert.deepEqual(await transport.categories(), { path: '/expense-categories' })
  assert.equal(calls.length, 2)

  for (const [index, expectedPath] of ['/org-chart', '/expense-categories'].entries()) {
    const call = calls[index]
    assert.equal(call.url, `${BASE_URL}${expectedPath}`)
    assert.equal(call.init.method, 'GET')
    assert.deepEqual(call.init.headers, { 'X-API-Key': API_KEY })
    assert.equal(call.init.redirect, 'error')
    assert.equal(call.init.credentials, 'omit')
    assert.equal(call.init.body, undefined)
    assert.ok(call.init.signal instanceof AbortSignal)
    assert.equal(call.init.signal?.aborted, false)
  }
})

test('정상 요청: projects는 trim한 Unicode 검색어와 기본·지정 limit을 정확히 전송한다', async () => {
  const { calls, send } = fakeSend((url) => jsonResponse({
    path: url.pathname,
    query: url.searchParams.get('q'),
    limit: url.searchParams.get('limit'),
  }))
  const transport = createCatalogTransport({ baseUrl: BASE_URL, apiKey: API_KEY, send })

  assert.deepEqual(await transport.projects('  연구 & 개발 프로젝트  '), {
    path: '/projects/search',
    query: '연구 & 개발 프로젝트',
    limit: '10',
  })
  assert.deepEqual(await transport.projects('가나', 1), {
    path: '/projects/search',
    query: '가나',
    limit: '1',
  })
  assert.deepEqual(await transport.projects('가나다라마바사아자차', 10), {
    path: '/projects/search',
    query: '가나다라마바사아자차',
    limit: '10',
  })

  const emojiQuery = '😀'.repeat(50)
  assert.deepEqual(await transport.projects(emojiQuery), {
    path: '/projects/search',
    query: emojiQuery,
    limit: '10',
  })

  assert.equal(calls.length, 4)
  for (const call of calls) {
    const parsed = new URL(call.url)
    assert.equal(parsed.origin, BASE_URL)
    assert.equal(parsed.pathname, '/projects/search')
    assert.equal(call.init.method, 'GET')
    assert.deepEqual(call.init.headers, { 'X-API-Key': API_KEY })
  }
  assert.equal(calls[0].url.includes(' '), false)
})

test('설정 검증: 잘못된 baseUrl과 apiKey는 send를 호출하지 않고 즉시 거부한다', () => {
  const invalidBaseUrls: unknown[] = [
    '',
    '   ',
    'erp.example.test',
    'http://erp.example.test',
    'ftp://erp.example.test',
    'https:erp.example.test',
    'https:/erp.example.test',
    'https:///erp.example.test',
    '//erp.example.test',
    'https://user:pass@erp.example.test',
    'https://user@erp.example.test',
    'https://erp.example.test/api',
    'https://erp.example.test/v1',
    'https://erp.example.test//',
    'https://erp.example.test/.',
    'https://erp.example.test/..',
    'https://erp.example.test/%2e',
    'https://erp.example.test\\api',
    'https://erp.example.test/?q=1',
    'https://erp.example.test?',
    'https://erp.example.test/#section',
    'https://erp.example.test#',
    ' https://erp.example.test',
    'https://erp.example.test ',
    'https://erp.example.test\n',
    null,
    42,
  ]

  for (const baseUrl of invalidBaseUrls) {
    const { calls, send } = fakeSend(() => jsonResponse({ ok: true }))
    const error = throwOf(() => createCatalogTransport({
      baseUrl: baseUrl as string,
      apiKey: API_KEY,
      send,
    }))
    expectError(error, 'INVALID_BASE_URL')
    assert.equal(calls.length, 0)
  }

  const invalidApiKeys: unknown[] = [
    '',
    '   ',
    'secret\r\nX-Injected: yes',
    'secret\nnext',
    'secret\rnext',
    'secret\u0000next',
    'secret\tnext',
    'secret\u2028next',
    null,
    123,
  ]

  for (const apiKey of invalidApiKeys) {
    const { calls, send } = fakeSend(() => jsonResponse({ ok: true }))
    const error = throwOf(() => createCatalogTransport({
      baseUrl: BASE_URL,
      apiKey: apiKey as string,
      send,
    }))
    expectError(error, 'INVALID_API_KEY')
    assert.equal(calls.length, 0)
  }
})

test('설정 검증: send와 timeoutMs가 잘못되면 요청을 만들지 않는다', async () => {
  const invalidSends: unknown[] = [undefined, null, {}, 'fetch', 1]
  for (const send of invalidSends) {
    const error = throwOf(() => createCatalogTransport({
      baseUrl: BASE_URL,
      apiKey: API_KEY,
      send: send as typeof fetch,
    }))
    expectError(error, 'INVALID_SEND')
  }

  for (const timeoutMs of [0, -1, -0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '100', null]) {
    const { calls, send } = fakeSend(() => jsonResponse({ ok: true }))
    const error = throwOf(() => createCatalogTransport({
      baseUrl: BASE_URL,
      apiKey: API_KEY,
      send,
      timeoutMs: timeoutMs as number,
    }))
    expectError(error, 'INVALID_TIMEOUT')
    assert.equal(calls.length, 0)
  }

  const { calls, send } = fakeSend(() => jsonResponse({ ok: true }))
  const transport = createCatalogTransport({
    baseUrl: BASE_URL,
    apiKey: `  ${API_KEY}  `,
    send,
  })
  assert.deepEqual(await transport.organization(), { ok: true })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].init.headers, { 'X-API-Key': API_KEY })
})

test('projects 검증: 검색어 길이·Unicode 코드 포인트와 limit 경계를 지키고 실패 시 send를 호출하지 않는다', async () => {
  const { calls, send } = fakeSend(() => jsonResponse({ ok: true }))
  const transport = createCatalogTransport({ baseUrl: BASE_URL, apiKey: API_KEY, send })

  const invalidQueries: unknown[] = [
    '',
    '   ',
    'a',
    ' a ',
    '가',
    'a'.repeat(51),
    '가'.repeat(51),
    '😀'.repeat(51),
    null,
    undefined,
    10,
  ]
  for (const query of invalidQueries) {
    const error = await rejectionOf(transport.projects(query as string))
    expectError(error, 'INVALID_QUERY')
  }

  const invalidLimits: unknown[] = [0, 11, -1, 1.5, '3', Number.NaN, Number.POSITIVE_INFINITY, null]
  for (const limit of invalidLimits) {
    const error = await rejectionOf(transport.projects('검색', limit as number))
    expectError(error, 'INVALID_LIMIT')
  }
  assert.equal(calls.length, 0)

  assert.deepEqual(await transport.projects('가나', 1), { ok: true })
  assert.deepEqual(await transport.projects('😀'.repeat(50), 10), { ok: true })
  assert.equal(calls.length, 2)
  assert.equal(new URL(calls[0].url).searchParams.get('q'), '가나')
  assert.equal(new URL(calls[0].url).searchParams.get('limit'), '1')
  assert.equal(new URL(calls[1].url).searchParams.get('q'), '😀'.repeat(50))
  assert.equal(new URL(calls[1].url).searchParams.get('limit'), '10')
})

test('HTTP 오류: 401/403은 AUTH_ERROR, 그 밖의 비성공 상태는 HTTP_ERROR와 원래 status로 정제한다', async () => {
  const secrets = [
    API_KEY,
    'erp-private.example',
    'SECRET-BODY-MARKER',
    '/org-chart',
    '/expense-categories',
    '/projects/search',
  ]
  const { calls, send } = fakeSend((url) => {
    const body = 'SECRET-BODY-MARKER'
    if (url.pathname === '/org-chart') return new Response(body, { status: 401 })
    if (url.pathname === '/expense-categories') return new Response(body, { status: 403 })
    return new Response(body, { status: 500 })
  })
  const transport = createCatalogTransport({
    baseUrl: 'https://erp-private.example',
    apiKey: API_KEY,
    send,
  })

  const unauthorized = await rejectionOf(transport.organization())
  expectError(unauthorized, 'AUTH_ERROR', 401)
  assert.equal(unauthorized.cause, undefined)
  assertSanitized(unauthorized, secrets)

  const forbidden = await rejectionOf(transport.categories())
  expectError(forbidden, 'AUTH_ERROR', 403)
  assert.equal(forbidden.cause, undefined)
  assertSanitized(forbidden, secrets)

  const serverError = await rejectionOf(transport.projects('연구 프로젝트'))
  expectError(serverError, 'HTTP_ERROR', 500)
  assert.equal(serverError.cause, undefined)
  assertSanitized(serverError, secrets)
  assert.equal(calls.length, 3)

  for (const status of [400, 404, 409, 429, 503]) {
    const one = fakeSend(() => new Response('SECRET-BODY-MARKER', { status }))
    const oneTransport = createCatalogTransport({
      baseUrl: 'https://erp-private.example',
      apiKey: API_KEY,
      send: one.send,
    })
    const error = await rejectionOf(oneTransport.organization())
    expectError(error, 'HTTP_ERROR', status)
    assertSanitized(error, secrets)
    assert.equal(one.calls.length, 1)
  }
})

test('네트워크 오류: send의 throw·reject와 잘못된 응답은 원본 메시지나 cause 없이 NETWORK_ERROR가 된다', async () => {
  const rawMessage = `request https://erp-private.example/org-chart apiKey=${API_KEY} SECRET-BODY-MARKER`
  const secrets = [API_KEY, 'erp-private.example', 'SECRET-BODY-MARKER', '/org-chart']

  let rejectedCalls = 0
  const rejectingSend = (() => {
    rejectedCalls += 1
    return Promise.reject(new Error(rawMessage))
  }) as typeof fetch
  const rejectingTransport = createCatalogTransport({
    baseUrl: 'https://erp-private.example',
    apiKey: API_KEY,
    send: rejectingSend,
  })
  const rejected = await rejectionOf(rejectingTransport.organization())
  expectError(rejected, 'NETWORK_ERROR')
  assert.equal(rejected.cause, undefined)
  assertSanitized(rejected, secrets)
  assert.equal(rejectedCalls, 1)

  let thrownCalls = 0
  const throwingSend = (() => {
    thrownCalls += 1
    throw new Error(rawMessage)
  }) as typeof fetch
  const throwingTransport = createCatalogTransport({
    baseUrl: 'https://erp-private.example',
    apiKey: API_KEY,
    send: throwingSend,
  })
  const thrown = await rejectionOf(throwingTransport.organization())
  expectError(thrown, 'NETWORK_ERROR')
  assert.equal(thrown.cause, undefined)
  assertSanitized(thrown, secrets)
  assert.equal(thrownCalls, 1)

  const invalidResponses: unknown[] = [
    undefined,
    null,
    {},
    { status: 200 },
    { status: 200, arrayBuffer: 'not-a-function' },
    { status: 700, arrayBuffer: async () => new ArrayBuffer(0) },
    Response.error(),
  ]
  for (const invalidResponse of invalidResponses) {
    const { calls, send } = fakeSend(() => invalidResponse)
    const transport = createCatalogTransport({
      baseUrl: BASE_URL,
      apiKey: API_KEY,
      send,
    })
    const error = await rejectionOf(transport.organization())
    expectError(error, 'NETWORK_ERROR')
    assert.equal(error.cause, undefined)
    assertSanitized(error, secrets)
    assert.equal(calls.length, 1)
  }

  const bodyReject = fakeSend(() => ({
    status: 200,
    redirected: false,
    type: 'basic',
    headers: new Headers(),
    arrayBuffer: async () => {
      throw new Error(rawMessage)
    },
  }))
  const bodyTransport = createCatalogTransport({
    baseUrl: 'https://erp-private.example',
    apiKey: API_KEY,
    send: bodyReject.send,
  })
  const bodyError = await rejectionOf(bodyTransport.organization())
  expectError(bodyError, 'NETWORK_ERROR')
  assert.equal(bodyError.cause, undefined)
  assertSanitized(bodyError, secrets)
})

test('리다이렉트: 3xx·redirected·opaqueredirect를 거부하고 본문을 읽지 않는다', async () => {
  const secrets = [API_KEY, 'evil.example', '/org-chart', 'SECRET-BODY-MARKER']

  for (const status of [300, 301, 302, 303, 307, 308]) {
    let bodyRead = false
    const { calls, send } = fakeSend(() => ({
      status,
      redirected: false,
      type: 'basic',
      headers: new Headers({ location: 'https://evil.example/landing' }),
      arrayBuffer: async () => {
        bodyRead = true
        return new TextEncoder().encode('SECRET-BODY-MARKER').buffer
      },
    }))
    const transport = createCatalogTransport({
      baseUrl: 'https://erp-private.example',
      apiKey: API_KEY,
      send,
    })
    const error = await rejectionOf(transport.organization())
    expectError(error, 'REDIRECT_NOT_ALLOWED', status)
    assert.equal(error.cause, undefined)
    assertSanitized(error, secrets)
    assert.equal(bodyRead, false)
    assert.equal(calls.length, 1)
  }

  const cases: Array<{ response: Record<string, unknown>; status: number }> = [
    {
      response: {
        status: 200,
        redirected: true,
        type: 'basic',
        headers: new Headers(),
        arrayBuffer: async () => new ArrayBuffer(0),
      },
      status: 200,
    },
    {
      response: {
        status: 0,
        redirected: false,
        type: 'opaqueredirect',
        headers: new Headers(),
        arrayBuffer: async () => new ArrayBuffer(0),
      },
      status: 0,
    },
  ]
  for (const item of cases) {
    const { calls, send } = fakeSend(() => item.response)
    const transport = createCatalogTransport({
      baseUrl: 'https://erp-private.example',
      apiKey: API_KEY,
      send,
    })
    const error = await rejectionOf(transport.organization())
    expectError(error, 'REDIRECT_NOT_ALLOWED', item.status)
    assertSanitized(error, secrets)
    assert.equal(calls.length, 1)
  }
})

test('응답 본문: 빈 응답·잘못된 JSON·잘못된 UTF-8을 구분하고 정상 JSON 값은 그대로 반환한다', async () => {
  const emptyCases = [
    {
      response: new Response(null, { status: 204 }),
      status: 204,
    },
    {
      response: new Response('', { status: 200 }),
      status: 200,
    },
  ]
  for (const item of emptyCases) {
    const { send } = fakeSend(() => item.response)
    const transport = createCatalogTransport({ baseUrl: BASE_URL, apiKey: API_KEY, send })
    const error = await rejectionOf(transport.organization())
    expectError(error, 'EMPTY_RESPONSE', item.status)
    assertSanitized(error, [API_KEY, BASE_URL, '/org-chart'])
  }

  const invalidBodies: Array<Response | { status: number; arrayBuffer(): Promise<ArrayBuffer> }> = [
    new Response('   \n\t', { status: 200 }),
    new Response('{', { status: 200 }),
    new Response('SECRET-BODY-MARKER', { status: 200 }),
    new Response(Uint8Array.from([0xff, 0xfe]), { status: 200 }),
    {
      status: 200,
      arrayBuffer: async () => Uint8Array.from([0xc3, 0x28]).buffer,
    },
    {
      status: 200,
      arrayBuffer: async () => 'not bytes' as unknown as ArrayBuffer,
    },
  ]
  for (const response of invalidBodies) {
    const { send } = fakeSend(() => response)
    const transport = createCatalogTransport({ baseUrl: BASE_URL, apiKey: API_KEY, send })
    const error = await rejectionOf(transport.organization())
    if (response === invalidBodies[5]) {
      expectError(error, 'NETWORK_ERROR')
    } else {
      expectError(error, 'INVALID_JSON', 200)
      assertSanitized(error, [...secretsForBody(), 'SECRET-BODY-MARKER'])
    }
  }

  const validValues: unknown[] = [
    null,
    true,
    0,
    'ERP 응답',
    ['가', '나'],
    { nested: { id: 7, label: '연구 프로젝트' } },
  ]
  for (const value of validValues) {
    const { send } = fakeSend(() => jsonResponse(value))
    const transport = createCatalogTransport({ baseUrl: BASE_URL, apiKey: API_KEY, send })
    assert.deepEqual(await transport.organization(), value)
  }
})

function secretsForBody() {
  return [API_KEY, BASE_URL, '/org-chart']
}

test('응답 크기: content-length가 초과하면 읽지 않고, 실제 UTF-8 바이트가 3MiB를 넘으면 거부한다', async () => {
  let bodyRead = false
  const declared = fakeSend(() => ({
    status: 200,
    redirected: false,
    type: 'basic',
    headers: new Headers({ 'Content-Length': String(MAX_RESPONSE_BYTES + 1) }),
    arrayBuffer: async () => {
      bodyRead = true
      return new TextEncoder().encode('{}').buffer
    },
  }))
  const declaredTransport = createCatalogTransport({
    baseUrl: BASE_URL,
    apiKey: API_KEY,
    send: declared.send,
  })
  const declaredError = await rejectionOf(declaredTransport.organization())
  expectError(declaredError, 'RESPONSE_TOO_LARGE', 200)
  assert.equal(bodyRead, false)
  assert.equal(declared.calls.length, 1)
  assertSanitized(declaredError, [API_KEY, BASE_URL, '/org-chart'])

  const spoofed = fakeSend(() => new Response(' '.repeat(MAX_RESPONSE_BYTES + 1), {
    status: 200,
    headers: { 'Content-Length': '1' },
  }))
  const spoofedTransport = createCatalogTransport({
    baseUrl: BASE_URL,
    apiKey: API_KEY,
    send: spoofed.send,
  })
  const spoofedError = await rejectionOf(spoofedTransport.organization())
  expectError(spoofedError, 'RESPONSE_TOO_LARGE', 200)
  assert.equal(spoofed.calls.length, 1)

  const invalidHeader = fakeSend(() => new Response('{"ok":true}', {
    status: 200,
    headers: { 'Content-Length': 'not-a-number' },
  }))
  const invalidHeaderTransport = createCatalogTransport({
    baseUrl: BASE_URL,
    apiKey: API_KEY,
    send: invalidHeader.send,
  })
  assert.deepEqual(await invalidHeaderTransport.organization(), { ok: true })

  const exactBody = `"${'a'.repeat(MAX_RESPONSE_BYTES - 2)}"`
  assert.equal(Buffer.byteLength(exactBody, 'utf8'), MAX_RESPONSE_BYTES)
  const exact = fakeSend(() => new Response(exactBody, { status: 200 }))
  const exactTransport = createCatalogTransport({
    baseUrl: BASE_URL,
    apiKey: API_KEY,
    send: exact.send,
  })
  const exactResult = await exactTransport.organization()
  assert.equal((exactResult as string).length, MAX_RESPONSE_BYTES - 2)
})

test('타임아웃: signal을 따르는 send와 무시하는 send 모두 같은 제한 시간 뒤 TIMEOUT으로 거부한다', async () => {
  let listenedCalls = 0
  let aborted = false
  let receivedSignal: AbortSignal | undefined
  const listeningSend = ((_input: string | URL | Request, init?: RequestInit) => {
    listenedCalls += 1
    receivedSignal = init?.signal ?? undefined
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        aborted = true
        reject(new Error(`aborted ${API_KEY} https://erp-private.example/org-chart`))
      }, { once: true })
    })
  }) as typeof fetch
  const listening = createCatalogTransport({
    baseUrl: 'https://erp-private.example',
    apiKey: API_KEY,
    send: listeningSend,
    timeoutMs: 60,
  })
  const started = performance.now()
  const listeningError = await rejectionOf(listening.organization())
  const elapsed = performance.now() - started
  expectError(listeningError, 'TIMEOUT')
  assert.equal(listeningError.cause, undefined)
  assertSanitized(listeningError, [API_KEY, 'erp-private.example', '/org-chart'])
  assert.equal(listenedCalls, 1)
  assert.ok(receivedSignal instanceof AbortSignal)
  assert.equal(receivedSignal?.aborted, true)
  assert.equal(aborted, true)
  assert.ok(elapsed >= 35, `timeout이 너무 일찍 발생했습니다: ${elapsed}ms`)
  assert.ok(elapsed < 2000, `지정 timeout이 적용되지 않았습니다: ${elapsed}ms`)

  let pendingCalls = 0
  const pendingSend = ((_input: string | URL | Request, _init?: RequestInit) => {
    pendingCalls += 1
    return new Promise<Response>(() => {})
  }) as typeof fetch
  const pendingTransport = createCatalogTransport({
    baseUrl: BASE_URL,
    apiKey: API_KEY,
    send: pendingSend,
    timeoutMs: 50,
  })
  const pendingError = await rejectionOf(pendingTransport.organization())
  expectError(pendingError, 'TIMEOUT')
  assert.equal(pendingCalls, 1)
})

test('타임아웃: send가 나중에 reject하거나 본문 읽기가 멈춰도 TIMEOUT이며 unhandled rejection을 만들지 않는다', async () => {
  let calls = 0
  let rejectLate: ((reason: unknown) => void) | undefined
  const lateSend = (() => {
    calls += 1
    return new Promise<Response>((_resolve, reject) => {
      rejectLate = reject
    })
  }) as typeof fetch
  const lateTransport = createCatalogTransport({
    baseUrl: BASE_URL,
    apiKey: API_KEY,
    send: lateSend,
    timeoutMs: 50,
  })
  const lateError = await rejectionOf(lateTransport.organization())
  expectError(lateError, 'TIMEOUT')
  assert.equal(calls, 1)

  rejectLate?.(new Error(`late ${API_KEY} ${BASE_URL}/org-chart`))
  await new Promise<void>((resolve) => setImmediate(resolve))
  await new Promise<void>((resolve) => setTimeout(resolve, 10))

  let bodyCalls = 0
  const stalledBodySend = (() => {
    bodyCalls += 1
    return Promise.resolve({
      status: 200,
      redirected: false,
      type: 'basic',
      headers: new Headers(),
      arrayBuffer: () => new Promise<ArrayBuffer>(() => {}),
    })
  }) as typeof fetch
  const bodyTransport = createCatalogTransport({
    baseUrl: BASE_URL,
    apiKey: API_KEY,
    send: stalledBodySend,
    timeoutMs: 50,
  })
  const bodyError = await rejectionOf(bodyTransport.organization())
  expectError(bodyError, 'TIMEOUT')
  assert.equal(bodyCalls, 1)
})

test('타임아웃 기본값은 5000ms다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let calls = 0
  let capturedSignal: AbortSignal | undefined
  const send = ((_input: string | URL | Request, init?: RequestInit) => {
    calls += 1
    capturedSignal = init?.signal ?? undefined
    return new Promise<Response>(() => {})
  }) as typeof fetch
  const transport = createCatalogTransport({ baseUrl: BASE_URL, apiKey: API_KEY, send })

  let settled = false
  let caught: unknown
  const pending = transport.organization().then(
    () => {
      settled = true
    },
    (error) => {
      settled = true
      caught = error
    },
  )

  t.mock.timers.tick(4999)
  await Promise.resolve()
  assert.equal(settled, false)
  assert.equal(capturedSignal?.aborted, false)

  t.mock.timers.tick(1)
  await pending
  assert.equal(settled, true)
  expectError(caught, 'TIMEOUT')
  assert.equal(calls, 1)
  assert.equal(capturedSignal?.aborted, true)
})

test('성공한 요청은 기본 타임아웃 타이머를 정리한다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let capturedSignal: AbortSignal | undefined
  const send = ((_input: string | URL | Request, init?: RequestInit) => {
    capturedSignal = init?.signal ?? undefined
    return Promise.resolve(jsonResponse({ ok: true }))
  }) as typeof fetch
  const transport = createCatalogTransport({ baseUrl: BASE_URL, apiKey: API_KEY, send })

  assert.deepEqual(await transport.organization(), { ok: true })
  t.mock.timers.tick(5000)
  assert.equal(capturedSignal?.aborted, false)
})

function chunkedResponse(
  chunks: Uint8Array[],
  hooks: { onPull?: () => void; onCancel?: () => void } = {},
) {
  let index = 0
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      hooks.onPull?.()
      if (index < chunks.length) controller.enqueue(chunks[index++])
      else controller.close()
    },
    cancel() {
      hooks.onCancel?.()
    },
  })
  return stream
}

function bodyOnlyResponse(stream: ReadableStream<Uint8Array>, status = 200, headers: HeadersInit = {}) {
  return {
    status,
    redirected: false,
    type: 'basic',
    headers: new Headers(headers),
    body: stream,
  }
}

async function flushAsync() {
  await new Promise<void>((resolve) => setImmediate(resolve))
  await new Promise<void>((resolve) => setTimeout(resolve, 5))
}

test('스트리밍 크기 제한: Content-Length 없이 3MiB를 넘으면 reader를 취소하고 RESPONSE_TOO_LARGE로 거부한다', async () => {
  const oneMiB = new Uint8Array(1024 * 1024).fill(0x61)
  const chunks = Array.from({ length: 6 }, () => oneMiB)
  let pulls = 0
  let cancelled = 0
  const stream = chunkedResponse(chunks, {
    onPull: () => { pulls += 1 },
    onCancel: () => { cancelled += 1 },
  })
  const { calls, send } = fakeSend(() => bodyOnlyResponse(stream))
  const transport = createCatalogTransport({
    baseUrl: 'https://erp-private.example',
    apiKey: API_KEY,
    send,
  })

  const error = await rejectionOf(transport.organization())
  expectError(error, 'RESPONSE_TOO_LARGE', 200)
  assert.equal(error.cause, undefined)
  assertSanitized(error, [API_KEY, 'erp-private.example', '/org-chart'])
  await flushAsync()
  assert.equal(cancelled, 1)
  assert.ok(pulls >= 4, `3MiB를 넘길 만큼 읽지 않았습니다: ${pulls}`)
  assert.ok(pulls < chunks.length, `초과 후에도 계속 읽었습니다: ${pulls}`)
  assert.equal(stream.locked, false)
  assert.equal(calls.length, 1)
})

test('스트리밍 본문: Content-Length가 없어도 여러 청크의 UTF-8 JSON을 합쳐 해석하고 잠금을 해제한다', async () => {
  const value = { ok: true, label: '연구 프로젝트', nested: [1, 2, 3] }
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  const stream = chunkedResponse([
    bytes.slice(0, 11),
    bytes.slice(11, 12),
    bytes.slice(12, 20),
    bytes.subarray(20),
  ])
  const { send } = fakeSend(() => bodyOnlyResponse(stream))
  const transport = createCatalogTransport({ baseUrl: BASE_URL, apiKey: API_KEY, send })

  assert.deepEqual(await transport.organization(), value)
  assert.equal(stream.locked, false)
})

test('스트리밍 오류: reader.read 실패 시 원본 오류를 숨기고 reader를 취소·잠금 해제한다', async () => {
  const rawMessage = `stream failed ${API_KEY} SECRET-BODY-MARKER`
  const secrets = [API_KEY, BASE_URL, '/org-chart', 'SECRET-BODY-MARKER']
  let cancelCalls = 0
  let releaseCalls = 0
  const reader = {
    read: async () => {
      throw new Error(rawMessage)
    },
    cancel: async () => {
      cancelCalls += 1
    },
    releaseLock: () => {
      releaseCalls += 1
    },
  }
  const { calls, send } = fakeSend(() => ({
    status: 200,
    redirected: false,
    type: 'basic',
    headers: new Headers(),
    body: { getReader: () => reader },
  }))
  const transport = createCatalogTransport({
    baseUrl: 'https://erp-private.example',
    apiKey: API_KEY,
    send,
  })

  const error = await rejectionOf(transport.organization())
  expectError(error, 'NETWORK_ERROR')
  assert.equal(error.cause, undefined)
  assertSanitized(error, secrets)
  await flushAsync()
  assert.equal(cancelCalls, 1)
  assert.equal(releaseCalls, 1)
  assert.equal(calls.length, 1)
})

test('스트리밍 타임아웃: 본문 읽기가 멈춰도 TIMEOUT이며 reader를 취소하고 send는 한 번만 호출한다', async () => {
  let pulls = 0
  let cancelled = 0
  const stream = new ReadableStream<Uint8Array>({
    pull() {
      pulls += 1
      return new Promise<void>(() => {})
    },
    cancel() {
      cancelled += 1
    },
  })
  const { calls, send } = fakeSend(() => bodyOnlyResponse(stream))
  const transport = createCatalogTransport({
    baseUrl: BASE_URL,
    apiKey: API_KEY,
    send,
    timeoutMs: 50,
  })

  const error = await rejectionOf(transport.organization())
  expectError(error, 'TIMEOUT')
  assert.equal(error.cause, undefined)
  await flushAsync()
  assert.equal(cancelled, 1)
  assert.equal(stream.locked, false)
  assert.equal(pulls, 1)
  assert.equal(calls.length, 1)
})

test('HTTP 오류 본문: 401/500 응답의 스트림은 pull하지 않고 cancel만 수행한다', async () => {
  for (const [status, code] of [[401, 'AUTH_ERROR'], [500, 'HTTP_ERROR']] as const) {
    let readCalls = 0
    let cancelled = 0
    let releaseCalls = 0
    const reader = {
      read: async () => {
        readCalls += 1
        return { done: false, value: new TextEncoder().encode('SECRET-BODY-MARKER') }
      },
      cancel: async () => {
        cancelled += 1
      },
      releaseLock: () => {
        releaseCalls += 1
      },
    }
    const { calls, send } = fakeSend(() => ({
      status,
      redirected: false,
      type: 'basic',
      headers: new Headers(),
      body: { getReader: () => reader },
    }))
    const transport = createCatalogTransport({
      baseUrl: 'https://erp-private.example',
      apiKey: API_KEY,
      send,
    })

    const error = await rejectionOf(transport.organization())
    expectError(error, code, status)
    assert.equal(error.cause, undefined)
    assertSanitized(error, [API_KEY, 'erp-private.example', 'SECRET-BODY-MARKER', '/org-chart'])
    assert.equal(readCalls, 0)
    await flushAsync()
    assert.equal(cancelled, 1)
    assert.equal(releaseCalls, 1)
    assert.equal(calls.length, 1)
  }
})

test('주입한 send만 사용하고 전역 fetch를 호출하지 않는다', async () => {
  const originalFetch = globalThis.fetch
  let globalCalls = 0
  globalThis.fetch = (() => {
    globalCalls += 1
    throw new Error('global fetch must not be called')
  }) as typeof fetch
  try {
    const { calls, send } = fakeSend(() => jsonResponse({ source: 'injected' }))
    const transport = createCatalogTransport({ baseUrl: BASE_URL, apiKey: API_KEY, send })
    assert.deepEqual(await transport.organization(), { source: 'injected' })
    assert.equal(calls.length, 1)
    assert.equal(globalCalls, 0)
  } finally {
    globalThis.fetch = originalFetch
  }
})
