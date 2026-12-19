import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createApp } from '../src/app.ts'

const pngBytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
const otherPngBytes = Buffer.concat([pngBytes, Buffer.from([0])])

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

function reversedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reversedKeys)
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>
    const reversed: Record<string, unknown> = {}
    for (const key of Object.keys(source).reverse()) reversed[key] = reversedKeys(source[key])
    return reversed
  }
  return value
}

async function startServer(t: Cleanup) {
  const dataDir = mkdtempSync(join(tmpdir(), 'khuddak-idempotency-'))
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

function countRows(dataDir: string, table: 'receipts' | 'receipt_idempotency'): number {
  const db = new DatabaseSync(join(dataDir, 'khuddak.sqlite'))
  try {
    const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }
    return Number(row.count)
  } finally {
    db.close()
  }
}

function idempotencyRows(dataDir: string): Array<{
  key: string
  request_hash: string
  receipt_id: string
  created_at: string
}> {
  const db = new DatabaseSync(join(dataDir, 'khuddak.sqlite'))
  try {
    return db
      .prepare('SELECT key, request_hash, receipt_id, created_at FROM receipt_idempotency ORDER BY key')
      .all() as Array<{ key: string; request_hash: string; receipt_id: string; created_at: string }>
  } finally {
    db.close()
  }
}

function uploadFiles(dataDir: string): string[] {
  return readdirSync(join(dataDir, 'uploads')).sort()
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

async function postJson(
  base: string,
  payload: unknown,
  options: { idempotencyKey?: string; headerName?: string; contentType?: string } = {},
) {
  const headers: Record<string, string> = { 'content-type': options.contentType ?? 'application/json' }
  if (options.idempotencyKey !== undefined) {
    headers[options.headerName ?? 'Idempotency-Key'] = options.idempotencyKey
  }
  return fetch(`${base}/api/receipts`, {
    method: 'POST',
    headers,
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  })
}

async function postMultipart(
  base: string,
  idempotencyKey: string | undefined,
  options: {
    metadata?: unknown
    image?: Buffer
    filename?: string
    imageFirst?: boolean
  } = {},
) {
  const form = new FormData()
  const metadataText = JSON.stringify(options.metadata ?? receiptInput())
  const addMetadata = () => form.set('metadata', metadataText)
  const addImage = () => {
    if (options.image) {
      form.set('image', new Blob([options.image], { type: 'image/png' }), options.filename ?? 'receipt.png')
    }
  }
  if (options.imageFirst) {
    addImage()
    addMetadata()
  } else {
    addMetadata()
    addImage()
  }
  const headers: Record<string, string> = {}
  if (idempotencyKey !== undefined) headers['Idempotency-Key'] = idempotencyKey
  return fetch(`${base}/api/receipts`, { method: 'POST', headers, body: form })
}

async function rawJsonPost(
  base: string,
  headers: Record<string, string>,
  payload: unknown,
): Promise<{ status: number; body: any }> {
  const url = new URL('/api/receipts', base)
  const text = JSON.stringify(payload)
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(text),
          ...headers,
        },
      },
      (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
        response.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8')
          resolve({ status: response.statusCode ?? 0, body: raw ? JSON.parse(raw) : null })
        })
      },
    )
    request.on('error', reject)
    request.end(text)
  })
}

test('1. JSON 등록은 201, 같은 키 재전송은 200과 같은 receipt.id이며 DB·요약은 1건만 유지한다', async (t) => {
  const { base, dataDir } = await startServer(t)
  const payload = receiptInput()

  const createdResponse = await postJson(base, payload, { idempotencyKey: 'json-key-1' })
  assert.equal(createdResponse.status, 201)
  const created = (await bodyAs<{ receipt: Receipt }>(createdResponse)).receipt
  assert.equal(typeof created.id, 'string')

  assert.equal(countRows(dataDir, 'receipts'), 1)
  assert.equal(countRows(dataDir, 'receipt_idempotency'), 1)
  const rows = idempotencyRows(dataDir)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].key, 'json-key-1')
  assert.equal(rows[0].receipt_id, created.id)
  assert.match(rows[0].request_hash, /^[0-9a-f]{64}$/)
  assert.ok(rows[0].created_at.length > 0)

  const summary = await bodyAs<any>(await fetch(`${base}/api/summary?month=2026-12`))
  assert.equal(summary.total.receiptCount, 1)

  // 키 순서·공백·중첩 객체 키 순서만 다른 같은 의미의 요청은 재생한다.
  const replayResponse = await postJson(base, JSON.stringify(reversedKeys(payload), null, 2), {
    idempotencyKey: 'json-key-1',
  })
  assert.equal(replayResponse.status, 200)
  const replayed = (await bodyAs<{ receipt: Receipt }>(replayResponse)).receipt
  assert.equal(replayed.id, created.id)
  assert.deepEqual(replayed, created)

  assert.equal(countRows(dataDir, 'receipts'), 1)
  assert.equal(countRows(dataDir, 'receipt_idempotency'), 1)
  const summaryAfterReplay = await bodyAs<any>(await fetch(`${base}/api/summary?month=2026-12`))
  assert.equal(summaryAfterReplay.total.receiptCount, 1)
  const list = await bodyAs<{ items: Receipt[]; count: number }>(await fetch(`${base}/api/receipts`))
  assert.equal(list.count, 1)
  assert.equal(list.items[0].id, created.id)

  // 다른 키로 같은 내용을 보내면 중복 정산으로 차단되고, 다른 승인번호의 별도 결제는 새 영수증이 된다.
  await expectError(await postJson(base, payload, { idempotencyKey: 'json-key-2' }), 409, 'DUPLICATE_RECEIPT')
  assert.equal(countRows(dataDir, 'receipts'), 1)
  const secondResponse = await postJson(base, receiptInput({ approvalNo: '00001002' }), { idempotencyKey: 'json-key-2' })
  assert.equal(secondResponse.status, 201)
  const second = (await bodyAs<{ receipt: Receipt }>(secondResponse)).receipt
  assert.notEqual(second.id, created.id)
  assert.equal(countRows(dataDir, 'receipts'), 2)
  assert.equal(countRows(dataDir, 'receipt_idempotency'), 2)
})

test('2. 같은 키에 다른 내용·배열 순서 변경은 409 IDEMPOTENCY_KEY_CONFLICT이고 기존 상태를 바꾸지 않는다', async (t) => {
  const { base, dataDir } = await startServer(t)
  const payload = receiptInput()

  const createdResponse = await postJson(base, payload, { idempotencyKey: 'conflict-key' })
  assert.equal(createdResponse.status, 201)
  const created = (await bodyAs<{ receipt: Receipt }>(createdResponse)).receipt
  const beforeRows = idempotencyRows(dataDir)

  const changedResponse = await postJson(
    base,
    receiptInput({ merchantName: '합성 가맹점 변경' }),
    { idempotencyKey: 'conflict-key' },
  )
  await expectError(changedResponse, 409, 'IDEMPOTENCY_KEY_CONFLICT')

  // canonical JSON은 배열 순서를 유지하므로 동반인 순서 변경도 다른 요청이다.
  const reorderedCompanions = receiptInput({
    companions: [
      { type: 'external', name: '합성 외부인' },
      { type: 'internal', employeeNo: 'A-2002' },
    ],
  })
  await expectError(
    await postJson(base, reorderedCompanions, { idempotencyKey: 'conflict-key' }),
    409,
    'IDEMPOTENCY_KEY_CONFLICT',
  )

  assert.equal(countRows(dataDir, 'receipts'), 1)
  assert.equal(countRows(dataDir, 'receipt_idempotency'), 1)
  assert.deepEqual(idempotencyRows(dataDir), beforeRows)
  const listAfterConflict = await bodyAs<{ items: Receipt[]; count: number }>(
    await fetch(`${base}/api/receipts`),
  )
  assert.equal(listAfterConflict.count, 1)
  assert.deepEqual(listAfterConflict.items[0], created)
  const summary = await bodyAs<any>(await fetch(`${base}/api/summary?month=2026-12`))
  assert.equal(summary.total.receiptCount, 1)

  // 충돌 뒤에도 원래 내용으로 재전송하면 최초 receipt를 재생한다.
  const replayResponse = await postJson(base, payload, { idempotencyKey: 'conflict-key' })
  assert.equal(replayResponse.status, 200)
  assert.equal((await bodyAs<{ receipt: Receipt }>(replayResponse)).receipt.id, created.id)

  // 키 없이 다른 내용을 보내면 기존 키와 무관하게 새로 등록된다.
  const withoutKeyResponse = await postJson(base, receiptInput({ merchantName: '합성 가맹점 키 없음', approvalNo: '00001003' }))
  assert.equal(withoutKeyResponse.status, 201)
  const withoutKey = (await bodyAs<{ receipt: Receipt }>(withoutKeyResponse)).receipt
  assert.notEqual(withoutKey.id, created.id)
  assert.equal(countRows(dataDir, 'receipts'), 2)
  assert.equal(countRows(dataDir, 'receipt_idempotency'), 1)
})

test('3. multipart PNG는 boundary·part 순서·metadata 키 순서·filename이 달라도 200으로 재생하고 uploads는 1개만 남긴다', async (t) => {
  const { base, dataDir } = await startServer(t)
  const payload = receiptInput()

  const createdResponse = await postMultipart(base, 'multipart-key', {
    metadata: payload,
    image: pngBytes,
    filename: 'first-receipt.png',
  })
  assert.equal(createdResponse.status, 201)
  const created = (await bodyAs<{ receipt: Receipt }>(createdResponse)).receipt
  assert.deepEqual(created.image, {
    originalName: 'first-receipt.png',
    mime: 'image/png',
    size: pngBytes.length,
    url: `/api/receipts/${created.id}/image`,
  })
  assert.deepEqual(uploadFiles(dataDir), [`${created.id}.png`])
  assert.deepEqual(readFileSync(join(dataDir, 'uploads', `${created.id}.png`)), pngBytes)

  // 새 FormData는 boundary가 다르고, part 순서·metadata 키 순서·파일명도 바뀐 동일 내용이다.
  const replayResponse = await postMultipart(base, 'multipart-key', {
    metadata: reversedKeys(payload),
    image: pngBytes,
    filename: 'renamed-receipt.png',
    imageFirst: true,
  })
  assert.equal(replayResponse.status, 200)
  const replayed = (await bodyAs<{ receipt: Receipt }>(replayResponse)).receipt
  assert.equal(replayed.id, created.id)
  assert.deepEqual(replayed, created)
  assert.deepEqual(uploadFiles(dataDir), [`${created.id}.png`])
  assert.equal(countRows(dataDir, 'receipts'), 1)
  assert.equal(countRows(dataDir, 'receipt_idempotency'), 1)

  const imageResponse = await fetch(`${base}${replayed.image.url}`)
  assert.equal(imageResponse.status, 200)
  assert.deepEqual(Buffer.from(await imageResponse.arrayBuffer()), pngBytes)

  // 같은 키라도 이미지 바이트가 달라지면 충돌이며 새 업로드 파일을 남기지 않는다.
  const conflictResponse = await postMultipart(base, 'multipart-key', {
    metadata: payload,
    image: otherPngBytes,
    filename: 'different-bytes.png',
  })
  await expectError(conflictResponse, 409, 'IDEMPOTENCY_KEY_CONFLICT')
  assert.deepEqual(uploadFiles(dataDir), [`${created.id}.png`])
  assert.deepEqual(readFileSync(join(dataDir, 'uploads', `${created.id}.png`)), pngBytes)
  assert.equal(countRows(dataDir, 'receipts'), 1)
  assert.equal(countRows(dataDir, 'receipt_idempotency'), 1)
})

test('4. 같은 키의 동시 JSON·multipart 요청은 하나만 201이고 나머지는 200이며 receipt·파일이 하나만 생긴다', async (t) => {
  const { base, dataDir } = await startServer(t)
  const payload = receiptInput()

  const jsonResponses = await Promise.all(
    Array.from({ length: 8 }, () => postJson(base, payload, { idempotencyKey: 'race-json' })),
  )
  const jsonResults = await Promise.all(
    jsonResponses.map(async (response) => ({
      status: response.status,
      body: await bodyAs<any>(response),
    })),
  )
  assert.equal(jsonResults.filter((result) => result.status === 201).length, 1)
  assert.equal(jsonResults.filter((result) => result.status === 200).length, 7)
  const jsonIds = new Set(jsonResults.map((result) => result.body.receipt.id))
  assert.equal(jsonIds.size, 1)
  const jsonReceipt = jsonResults[0].body.receipt as Receipt
  for (const result of jsonResults) assert.deepEqual(result.body.receipt, jsonReceipt)
  assert.equal(countRows(dataDir, 'receipts'), 1)
  assert.equal(countRows(dataDir, 'receipt_idempotency'), 1)

  const multipartPayload = receiptInput({ approvalNo: '00001002', merchantName: '합성 가맹점 B' })
  const multipartResponses = await Promise.all(
    Array.from({ length: 8 }, (_, index) =>
      postMultipart(base, 'race-multipart', {
        metadata: multipartPayload,
        image: pngBytes,
        filename: `race-${index}.png`,
        imageFirst: index % 2 === 0,
      }),
    ),
  )
  const multipartResults = await Promise.all(
    multipartResponses.map(async (response) => ({
      status: response.status,
      body: await bodyAs<any>(response),
    })),
  )
  assert.equal(multipartResults.filter((result) => result.status === 201).length, 1)
  assert.equal(multipartResults.filter((result) => result.status === 200).length, 7)
  const multipartIds = new Set(multipartResults.map((result) => result.body.receipt.id))
  assert.equal(multipartIds.size, 1)
  const multipartReceipt = multipartResults[0].body.receipt as Receipt
  assert.notEqual(multipartReceipt.id, jsonReceipt.id)
  for (const result of multipartResults) assert.deepEqual(result.body.receipt, multipartReceipt)

  assert.equal(countRows(dataDir, 'receipts'), 2)
  assert.equal(countRows(dataDir, 'receipt_idempotency'), 2)
  assert.deepEqual(uploadFiles(dataDir), [`${multipartReceipt.id}.png`])
  assert.deepEqual(readFileSync(join(dataDir, 'uploads', `${multipartReceipt.id}.png`)), pngBytes)
})

test('5. 삭제 후 같은 키·같은 내용은 410 IDEMPOTENCY_KEY_GONE, 다른 내용은 409이며 다른 키는 새로 등록된다', async (t) => {
  const { base, dataDir } = await startServer(t)
  const payload = receiptInput()

  const createdResponse = await postMultipart(base, 'gone-key', {
    metadata: payload,
    image: pngBytes,
    filename: 'gone.png',
  })
  assert.equal(createdResponse.status, 201)
  const created = (await bodyAs<{ receipt: Receipt }>(createdResponse)).receipt
  assert.equal(uploadFiles(dataDir).length, 1)

  const deleted = await fetch(`${base}/api/receipts/${created.id}`, { method: 'DELETE' })
  assert.equal(deleted.status, 204)
  assert.equal(countRows(dataDir, 'receipts'), 0)
  assert.equal(countRows(dataDir, 'receipt_idempotency'), 1)
  assert.deepEqual(uploadFiles(dataDir), [])

  const goneResponse = await postMultipart(base, 'gone-key', {
    metadata: payload,
    image: pngBytes,
    filename: 'gone-retry.png',
  })
  await expectError(goneResponse, 410, 'IDEMPOTENCY_KEY_GONE')
  assert.equal(countRows(dataDir, 'receipts'), 0)
  assert.equal(countRows(dataDir, 'receipt_idempotency'), 1)
  assert.deepEqual(uploadFiles(dataDir), [])
  const summary = await bodyAs<any>(await fetch(`${base}/api/summary?month=2026-12`))
  assert.equal(summary.total.receiptCount, 0)

  const conflictResponse = await postJson(
    base,
    receiptInput({ merchantName: '합성 가맹점 삭제 후 다른 내용' }),
    { idempotencyKey: 'gone-key' },
  )
  await expectError(conflictResponse, 409, 'IDEMPOTENCY_KEY_CONFLICT')
  assert.equal(countRows(dataDir, 'receipts'), 0)
  assert.equal(countRows(dataDir, 'receipt_idempotency'), 1)
  assert.deepEqual(uploadFiles(dataDir), [])

  const freshResponse = await postMultipart(base, 'new-after-delete', {
    metadata: payload,
    image: pngBytes,
    filename: 'fresh.png',
  })
  assert.equal(freshResponse.status, 201)
  const fresh = (await bodyAs<{ receipt: Receipt }>(freshResponse)).receipt
  assert.notEqual(fresh.id, created.id)
  assert.equal(countRows(dataDir, 'receipts'), 1)
  assert.equal(countRows(dataDir, 'receipt_idempotency'), 2)
  assert.deepEqual(uploadFiles(dataDir), [`${fresh.id}.png`])
})

test('6. 검증·형식·크기 실패(400/413/415/422)는 멱등 기록과 업로드 파일을 남기지 않고 같은 키의 유효 요청은 201이 된다', async (t) => {
  const { base, dataDir } = await startServer(t)
  const key = 'validation-key'
  const valid = receiptInput()

  await expectError(
    await postJson(base, receiptInput({ vat: 16001 }), { idempotencyKey: key }),
    422,
    'VAT_EXCEEDS_TOTAL',
  )
  await expectError(
    await postJson(base, receiptInput({ employeeNo: 'NO-SUCH' }), { idempotencyKey: key }),
    422,
    'UNKNOWN_EMPLOYEE',
  )
  await expectError(
    await postMultipart(base, key, {
      metadata: valid,
      image: Buffer.from('not-a-png'),
      filename: 'bad.png',
    }),
    422,
    'IMAGE_SIGNATURE_MISMATCH',
  )
  await expectError(
    await postMultipart(base, key, {
      metadata: receiptInput({ projectId: 'NO-SUCH' }),
      image: pngBytes,
      filename: 'orphan.png',
    }),
    422,
    'UNKNOWN_PROJECT',
  )
  assert.deepEqual(uploadFiles(dataDir), [])
  await expectError(
    await postJson(base, valid, { idempotencyKey: key, contentType: 'text/plain' }),
    415,
    'UNSUPPORTED_CONTENT_TYPE',
  )
  await expectError(
    await postJson(base, '{', { idempotencyKey: key }),
    400,
    'INVALID_JSON',
  )
  await expectError(
    await postJson(base, receiptInput({ merchantName: '가'.repeat(1024 * 1024) }), {
      idempotencyKey: key,
    }),
    413,
    'PAYLOAD_TOO_LARGE',
  )

  assert.equal(countRows(dataDir, 'receipts'), 0)
  assert.equal(countRows(dataDir, 'receipt_idempotency'), 0)
  assert.deepEqual(uploadFiles(dataDir), [])
  const summary = await bodyAs<any>(await fetch(`${base}/api/summary?month=2026-12`))
  assert.equal(summary.total.receiptCount, 0)

  // 실패한 요청은 키를 소비하지 않으므로 같은 키로 유효 요청을 다시 보내면 새로 등록된다.
  const createdResponse = await postJson(base, valid, { idempotencyKey: key })
  assert.equal(createdResponse.status, 201)
  const created = (await bodyAs<{ receipt: Receipt }>(createdResponse)).receipt
  const replayResponse = await postJson(base, valid, { idempotencyKey: key })
  assert.equal(replayResponse.status, 200)
  assert.equal((await bodyAs<{ receipt: Receipt }>(replayResponse)).receipt.id, created.id)
  assert.equal(countRows(dataDir, 'receipts'), 1)
  assert.equal(countRows(dataDir, 'receipt_idempotency'), 1)
  assert.deepEqual(uploadFiles(dataDir), [])
})

test('7. Idempotency-Key는 대소문자 없는 헤더명·trim 후 1~200자이며 없으면 기존처럼 매번 201, 잘못된 값은 422다', async (t) => {
  const { base, dataDir } = await startServer(t)
  const payload = receiptInput()

  const noHeaderFirst = await postJson(base, payload)
  const noHeaderSecond = await postJson(base, receiptInput({ approvalNo: '00001002' }))
  assert.equal(noHeaderFirst.status, 201)
  assert.equal(noHeaderSecond.status, 201)
  const noHeaderFirstReceipt = (await bodyAs<{ receipt: Receipt }>(noHeaderFirst)).receipt
  const noHeaderSecondReceipt = (await bodyAs<{ receipt: Receipt }>(noHeaderSecond)).receipt
  assert.notEqual(noHeaderFirstReceipt.id, noHeaderSecondReceipt.id)
  assert.equal(countRows(dataDir, 'receipt_idempotency'), 0)

  // 헤더 이름은 소문자/대문자 어느 쪽이어도 같은 키로 취급한다.
  const casePayload = receiptInput({ approvalNo: '00001003' })
  const lowercaseHeader = await rawJsonPost(base, { 'idempotency-key': 'case-key' }, casePayload)
  assert.equal(lowercaseHeader.status, 201)
  const uppercaseHeader = await rawJsonPost(base, { 'IDEMPOTENCY-KEY': 'case-key' }, casePayload)
  assert.equal(uppercaseHeader.status, 200)
  assert.equal(uppercaseHeader.body.receipt.id, lowercaseHeader.body.receipt.id)

  // 앞뒤 공백은 제거한 값으로 저장·비교한다.
  const trimPayload = receiptInput({ approvalNo: '00001004' })
  const padded = await rawJsonPost(base, { 'Idempotency-Key': '   trim-key   ' }, trimPayload)
  assert.equal(padded.status, 201)
  const trimmed = await rawJsonPost(base, { 'Idempotency-Key': 'trim-key' }, trimPayload)
  assert.equal(trimmed.status, 200)
  assert.equal(trimmed.body.receipt.id, padded.body.receipt.id)

  const maxKey = 'a'.repeat(200)
  const maxPayload = receiptInput({ approvalNo: '00001005' })
  const maxCreated = await rawJsonPost(base, { 'Idempotency-Key': maxKey }, maxPayload)
  assert.equal(maxCreated.status, 201)
  const maxReplayed = await rawJsonPost(base, { 'Idempotency-Key': maxKey }, maxPayload)
  assert.equal(maxReplayed.status, 200)
  assert.equal(maxReplayed.body.receipt.id, maxCreated.body.receipt.id)

  const paddedMaxKey = `  ${'c'.repeat(200)}  `
  const paddedMaxPayload = receiptInput({ approvalNo: '00001006' })
  const paddedMaxCreated = await rawJsonPost(base, { 'Idempotency-Key': paddedMaxKey }, paddedMaxPayload)
  assert.equal(paddedMaxCreated.status, 201)
  const paddedMaxReplayed = await rawJsonPost(base, { 'Idempotency-Key': 'c'.repeat(200) }, paddedMaxPayload)
  assert.equal(paddedMaxReplayed.status, 200)
  assert.equal(paddedMaxReplayed.body.receipt.id, paddedMaxCreated.body.receipt.id)

  const receiptsBeforeInvalid = countRows(dataDir, 'receipts')
  const rowsBeforeInvalid = idempotencyRows(dataDir)
  for (const invalidKey of ['', '   ', 'b'.repeat(201), `  ${'d'.repeat(201)}  `]) {
    const response = await rawJsonPost(base, { 'Idempotency-Key': invalidKey }, payload)
    assert.equal(response.status, 422)
    assert.equal(response.body.error.code, 'INVALID_IDEMPOTENCY_KEY')
    assert.equal(typeof response.body.error.message, 'string')
    assert.ok(response.body.error.message.length > 0)
  }

  assert.equal(countRows(dataDir, 'receipts'), receiptsBeforeInvalid)
  assert.equal(countRows(dataDir, 'receipts'), 6)
  assert.deepEqual(idempotencyRows(dataDir), rowsBeforeInvalid)
  assert.equal(countRows(dataDir, 'receipt_idempotency'), 4)
  assert.deepEqual(uploadFiles(dataDir), [])
})

test('8. 같은 dataDir로 서버를 다시 열어도 멱등 재생(200)·충돌(409)·삭제됨(410)이 유지된다', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'khuddak-idempotency-reopen-'))
  let app: ReturnType<typeof createApp> | null = createApp({ dataDir })
  t.after(async () => {
    if (app) {
      try {
        await app.close()
      } catch {
        // The test may already have closed the app before a failed assertion.
      }
    }
    rmSync(dataDir, { recursive: true, force: true })
  })

  const payload = receiptInput()
  const firstPort = await app.listen(0, '127.0.0.1')
  const firstBase = `http://127.0.0.1:${firstPort}`
  const createdResponse = await postJson(firstBase, payload, { idempotencyKey: 'reopen-key' })
  assert.equal(createdResponse.status, 201)
  const created = (await bodyAs<{ receipt: Receipt }>(createdResponse)).receipt
  await app.close()
  app = null

  app = createApp({ dataDir })
  const secondPort = await app.listen(0, '127.0.0.1')
  const secondBase = `http://127.0.0.1:${secondPort}`

  const replayResponse = await postJson(secondBase, payload, { idempotencyKey: 'reopen-key' })
  assert.equal(replayResponse.status, 200)
  assert.equal((await bodyAs<{ receipt: Receipt }>(replayResponse)).receipt.id, created.id)

  await expectError(
    await postJson(secondBase, receiptInput({ merchantName: '합성 가맹점 재시작 후 변경' }), {
      idempotencyKey: 'reopen-key',
    }),
    409,
    'IDEMPOTENCY_KEY_CONFLICT',
  )

  const deleted = await fetch(`${secondBase}/api/receipts/${created.id}`, { method: 'DELETE' })
  assert.equal(deleted.status, 204)
  await expectError(
    await postJson(secondBase, payload, { idempotencyKey: 'reopen-key' }),
    410,
    'IDEMPOTENCY_KEY_GONE',
  )
})
