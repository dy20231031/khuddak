const DEFAULT_TIMEOUT_MS = 5000
const MAX_RESPONSE_BYTES = 3 * 1024 * 1024
const MAX_TIMER_DELAY_MS = 2_147_483_647

type CatalogTransportOptions = {
  baseUrl: string
  apiKey: string
  send: typeof fetch
  timeoutMs?: number
}

type CatalogTransport = {
  organization(): Promise<unknown>
  categories(): Promise<unknown>
  projects(query: string, limit?: number): Promise<unknown>
}

type ResponseLike = {
  status: number
  redirected?: boolean
  type?: string
  headers?: {
    get(name: string): string | null
  }
  body?: unknown
  arrayBuffer?: () => Promise<unknown>
}

type ReadableBody = {
  getReader(): {
    read(): Promise<{ done?: boolean; value?: unknown }>
    cancel(reason?: unknown): unknown
    releaseLock(): void
  }
}

class CatalogTransportError extends Error {
  readonly code: string
  readonly status?: number

  constructor(code: string, message: string, status?: number) {
    super(message)
    this.name = 'CatalogTransportError'
    this.code = code
    if (status !== undefined) this.status = status
  }
}

const messages = {
  INVALID_BASE_URL: 'ERP 주소는 경로가 없는 HTTPS 주소여야 합니다.',
  INVALID_API_KEY: 'ERP API 키 형식이 올바르지 않습니다.',
  INVALID_SEND: 'ERP 요청 전송 함수가 필요합니다.',
  INVALID_TIMEOUT: 'ERP 응답 제한 시간은 0보다 큰 유한한 숫자여야 합니다.',
  INVALID_QUERY: '프로젝트 검색어는 앞뒤 공백을 제외하고 2~50자여야 합니다.',
  INVALID_LIMIT: '프로젝트 검색 개수는 1~10 사이의 정수여야 합니다.',
  NETWORK_ERROR: 'ERP에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.',
  REDIRECT_NOT_ALLOWED: 'ERP 요청이 다른 주소로 이동해 처리하지 않았습니다.',
  AUTH_ERROR: 'ERP 인증 정보를 확인해 주세요.',
  HTTP_ERROR: 'ERP가 요청을 정상적으로 처리하지 못했습니다.',
  RESPONSE_TOO_LARGE: 'ERP 응답 크기가 허용 범위를 초과했습니다.',
  EMPTY_RESPONSE: 'ERP가 빈 응답을 반환했습니다.',
  INVALID_JSON: 'ERP 응답을 해석할 수 없습니다.',
  TIMEOUT: 'ERP 응답 시간이 초과되었습니다.',
} as const

function error(code: keyof typeof messages, status?: number): CatalogTransportError {
  return new CatalogTransportError(code, messages[code], status)
}

function normalizeBaseUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw error('INVALID_BASE_URL')
  }
  if (
    !/^https:\/\//i.test(value) ||
    /[\u0000-\u0020\u007f-\u009f]/.test(value) ||
    value.includes('?') ||
    value.includes('#') ||
    value.includes('\\')
  ) {
    throw error('INVALID_BASE_URL')
  }

  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw error('INVALID_BASE_URL')
  }

  if (
    url.protocol !== 'https:' ||
    url.username !== '' ||
    url.password !== '' ||
    value.includes('@') ||
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== ''
  ) {
    throw error('INVALID_BASE_URL')
  }
  const afterScheme = value.slice(value.indexOf('://') + 3)
  const firstSlash = afterScheme.indexOf('/')
  if (firstSlash !== -1 && firstSlash !== afterScheme.length - 1) {
    throw error('INVALID_BASE_URL')
  }
  return url.origin
}

function isReadableBody(value: unknown): value is ReadableBody {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { getReader?: unknown }).getReader === 'function'
  )
}

function normalizeApiKey(value: unknown): string {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value)) {
    throw error('INVALID_API_KEY')
  }
  const key = value.trim()
  if (key.length === 0) throw error('INVALID_API_KEY')
  return key
}

function normalizeTimeout(value: unknown): number {
  if (value === undefined) return DEFAULT_TIMEOUT_MS
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw error('INVALID_TIMEOUT')
  }
  return value
}

function normalizeQuery(value: unknown): string {
  if (typeof value !== 'string') throw error('INVALID_QUERY')
  const query = value.trim()
  const length = Array.from(query).length
  if (length < 2 || length > 50) throw error('INVALID_QUERY')
  return query
}

function normalizeLimit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 10) {
    throw error('INVALID_LIMIT')
  }
  return value
}

function asResponseLike(value: unknown): ResponseLike {
  if (typeof value !== 'object' || value === null) throw error('NETWORK_ERROR')
  const candidate = value as Partial<ResponseLike>
  if (
    typeof candidate.status !== 'number' ||
    !Number.isInteger(candidate.status) ||
    candidate.status < 0 ||
    candidate.status > 599 ||
    (!isReadableBody(candidate.body) && typeof candidate.arrayBuffer !== 'function')
  ) {
    throw error('NETWORK_ERROR')
  }
  return candidate as ResponseLike
}

function declaredContentLength(response: ResponseLike): number | null {
  try {
    const headers = response.headers
    if (!headers || typeof headers.get !== 'function') return null
    let raw = headers.get('content-length')
    if (raw === null || raw === undefined) raw = headers.get('Content-Length')
    if (typeof raw !== 'string' || !/^\d+$/.test(raw.trim())) return null
    const parsed = Number(raw.trim())
    return Number.isSafeInteger(parsed) ? parsed : Number.POSITIVE_INFINITY
  } catch {
    return null
  }
}

function toBuffer(value: unknown): Buffer {
  if (value instanceof ArrayBuffer) return Buffer.from(value)
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  }
  throw error('NETWORK_ERROR')
}

function cancelResponseBody(response: ResponseLike): void {
  let body: unknown
  try {
    body = response.body
  } catch {
    return
  }
  if (!isReadableBody(body)) return
  try {
    const reader = body.getReader()
    try {
      Promise.resolve(reader.cancel()).catch(() => {})
    } finally {
      try {
        reader.releaseLock()
      } catch {
        // 잠금 해제는 정리 단계이므로 실패해도 오류를 바꾸지 않는다.
      }
    }
  } catch {
    // 본문 정리 실패는 원래 오류 코드를 덮지 않는다.
  }
}

async function readStreamBody(
  stream: ReadableBody,
  status: number,
  signal: AbortSignal,
): Promise<Buffer> {
  const reader = stream.getReader()
  const chunks: Buffer[] = []
  let total = 0
  let cancelRequested = false

  const cancelReader = (): void => {
    if (cancelRequested) return
    cancelRequested = true
    try {
      Promise.resolve(reader.cancel()).catch(() => {})
    } catch {
      // 취소 실패는 원래 오류 코드를 덮지 않는다.
    }
  }
  const onAbort = (): void => cancelReader()

  signal.addEventListener('abort', onAbort, { once: true })
  try {
    if (signal.aborted) {
      cancelReader()
      throw error('NETWORK_ERROR')
    }
    for (;;) {
      const result = await reader.read()
      if (signal.aborted) {
        cancelReader()
        throw error('NETWORK_ERROR')
      }
      if (result?.done === true) break
      const chunk = toBuffer(result?.value)
      if (chunk.byteLength === 0) continue
      total += chunk.byteLength
      if (total > MAX_RESPONSE_BYTES) {
        cancelReader()
        throw error('RESPONSE_TOO_LARGE', status)
      }
      chunks.push(chunk)
    }
  } catch (caught) {
    cancelReader()
    if (caught instanceof CatalogTransportError) throw caught
    throw error('NETWORK_ERROR')
  } finally {
    signal.removeEventListener('abort', onAbort)
    try {
      reader.releaseLock()
    } catch {
      // 이미 잠금이 해제되었거나 읽기가 진행 중이면 무시한다.
    }
  }

  if (signal.aborted) throw error('NETWORK_ERROR')
  return Buffer.concat(chunks, total)
}

async function readResponseBody(
  response: ResponseLike,
  status: number,
  signal: AbortSignal,
): Promise<Buffer> {
  let body: unknown
  try {
    body = response.body
  } catch {
    body = null
  }
  if (isReadableBody(body)) return readStreamBody(body, status, signal)

  if (typeof response.arrayBuffer === 'function') {
    let rawBody: unknown
    try {
      rawBody = await response.arrayBuffer()
    } catch {
      throw error('NETWORK_ERROR')
    }
    return toBuffer(rawBody)
  }
  throw error('NETWORK_ERROR')
}

async function readJsonResponse(value: unknown, signal: AbortSignal): Promise<unknown> {
  const response = asResponseLike(value)
  const status = response.status

  if (
    response.redirected === true ||
    response.type === 'opaqueredirect' ||
    (status >= 300 && status <= 399)
  ) {
    cancelResponseBody(response)
    throw error('REDIRECT_NOT_ALLOWED', status)
  }
  if (response.type === 'error' || status < 100 || status > 599) {
    cancelResponseBody(response)
    throw error('NETWORK_ERROR')
  }
  if (status === 401 || status === 403) {
    cancelResponseBody(response)
    throw error('AUTH_ERROR', status)
  }
  if (status < 200 || status > 299) {
    cancelResponseBody(response)
    throw error('HTTP_ERROR', status)
  }

  const contentLength = declaredContentLength(response)
  if (contentLength !== null && contentLength > MAX_RESPONSE_BYTES) {
    cancelResponseBody(response)
    throw error('RESPONSE_TOO_LARGE', status)
  }
  if (signal.aborted) {
    cancelResponseBody(response)
    throw error('NETWORK_ERROR')
  }

  const body = await readResponseBody(response, status, signal)
  if (body.byteLength > MAX_RESPONSE_BYTES) throw error('RESPONSE_TOO_LARGE', status)
  if (body.byteLength === 0) throw error('EMPTY_RESPONSE', status)

  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(body)
    return JSON.parse(text) as unknown
  } catch {
    throw error('INVALID_JSON', status)
  }
}

export function createCatalogTransport(options: CatalogTransportOptions): CatalogTransport {
  if (typeof options !== 'object' || options === null) {
    throw error('INVALID_BASE_URL')
  }

  const origin = normalizeBaseUrl(options.baseUrl)
  const apiKey = normalizeApiKey(options.apiKey)
  if (typeof options.send !== 'function') throw error('INVALID_SEND')
  const send = options.send
  const timeoutMs = normalizeTimeout(options.timeoutMs)

  async function request(url: URL): Promise<unknown> {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let timeoutError: CatalogTransportError | undefined

    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timeoutError = error('TIMEOUT')
        reject(timeoutError)
        controller.abort()
      }, Math.min(timeoutMs, MAX_TIMER_DELAY_MS))
    })

    const operation = (async () => {
      let response: unknown
      try {
        response = await send(url.toString(), {
          method: 'GET',
          headers: {
            'X-API-Key': apiKey,
          },
          redirect: 'error',
          credentials: 'omit',
          signal: controller.signal,
        })
      } catch {
        if (timeoutError) throw timeoutError
        throw error('NETWORK_ERROR')
      }
      return readJsonResponse(response, controller.signal)
    })()

    try {
      return await Promise.race([operation, timeoutPromise])
    } catch (caught) {
      if (timeoutError) throw timeoutError
      if (caught instanceof CatalogTransportError) throw caught
      throw error('NETWORK_ERROR')
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  return {
    async organization(): Promise<unknown> {
      return request(new URL('/org-chart', origin))
    },
    async categories(): Promise<unknown> {
      return request(new URL('/expense-categories', origin))
    },
    async projects(query: string, limit: number = 10): Promise<unknown> {
      const normalizedQuery = normalizeQuery(query)
      const normalizedLimit = normalizeLimit(limit)
      const url = new URL('/projects/search', origin)
      url.searchParams.set('q', normalizedQuery)
      url.searchParams.set('limit', String(normalizedLimit))
      return request(url)
    },
  }
}
