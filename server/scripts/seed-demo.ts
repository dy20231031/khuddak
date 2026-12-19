import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const DEFAULT_BASE_URL = 'http://127.0.0.1:8787'
export const DEFAULT_MONTH = '2026-12'
export const DEFAULT_TIMEOUT_MS = 5000

type InternalCompanionInput = {
  type: 'internal'
  employeeNo: string
}

type ExternalCompanionInput = {
  type: 'external'
  name: string
}

type DemoReceiptInput = {
  employeeNo: string
  merchantName: string
  businessNo: string
  paidDay: 19 | 20 | 21
  approvalNo: string | null
  total: number
  taxableSupply: number
  exempt: number
  vat: number
  purposeAccount?: string
  purposeSubAccount?: string
  projectId?: string
  companions?: Array<InternalCompanionInput | ExternalCompanionInput>
}

type ReceiptLike = {
  businessNo?: unknown
  paidOn?: unknown
  approvalNo?: unknown
  total?: unknown
}

export type DemoReceiptRecord = Record<string, unknown>

export type SeedDemoOptions = {
  baseUrl?: string
  month?: string
  /** 요청당 타임아웃(ms). 기본값 5000ms, 0이면 비활성화한다. */
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

export type SeedDemoResult = {
  created: DemoReceiptRecord[]
  skipped: DemoReceiptRecord[]
}

const DEMO_RECEIPTS: readonly DemoReceiptInput[] = [
  {
    employeeNo: '1001',
    merchantName: '합성 가맹점 A',
    businessNo: '000-00-00000',
    paidDay: 19,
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
  },
  {
    employeeNo: '1001',
    merchantName: '합성 가맹점 B',
    businessNo: '123-45-67890',
    paidDay: 20,
    approvalNo: '00001007',
    total: 16000,
    taxableSupply: 15000,
    exempt: 0,
    vat: 1500,
    purposeAccount: 'SYN-EXP-02',
    purposeSubAccount: 'SYN-EXP-02-01',
    projectId: 'SYN-PRJ-002',
    companions: [],
  },
  {
    employeeNo: '2003',
    merchantName: '합성 가맹점 C',
    businessNo: '111-22-33333',
    paidDay: 21,
    approvalNo: null,
    total: 5000,
    taxableSupply: 5000,
    exempt: 0,
    vat: 0,
  },
]

function isValidCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(0)
  date.setUTCHours(0, 0, 0, 0)
  date.setUTCFullYear(year, month - 1, day)
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  )
}

function resolveMonth(value: string | undefined): string {
  const month = value ?? DEFAULT_MONTH
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new Error(`month는 YYYY-MM 형식의 실제 월이어야 합니다: ${month}`)
  }
  for (const day of ['19', '20', '21']) {
    const paidOn = `${month}-${day}`
    if (!isValidCalendarDate(paidOn)) {
      throw new Error(`month에서 실제 달력 날짜를 만들 수 없습니다: ${paidOn}`)
    }
  }
  return month
}

function resolveTimeoutMs(value: number | undefined): number {
  const timeoutMs = value ?? DEFAULT_TIMEOUT_MS
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs < 0) {
    throw new Error('timeoutMs는 0 이상의 유한한 숫자여야 합니다.')
  }
  return timeoutMs
}

function demoReceiptsForMonth(month: string): DemoReceiptInput[] {
  const [year, monthNumber] = month.split('-').map(Number)
  return DEMO_RECEIPTS.map(({ paidDay, ...receipt }) => ({
    ...receipt,
    paidOn: `${month}-${String(paidDay).padStart(2, '0')}`,
    // Different synthetic months must not reuse the same card approval number under duplicate-settlement rules.
    approvalNo:
      receipt.approvalNo === null || month === DEFAULT_MONTH
        ? receipt.approvalNo
        : String(Number(receipt.approvalNo) + (year - 2026) * 1200 + monthNumber * 10).padStart(8, '0'),
  }))
}

function isAbortLikeError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
}

function timeoutError(context: string, timeoutMs: number, cause: unknown): Error {
  const error = new Error(`${context}: 요청 시간 초과 (${timeoutMs}ms)`, { cause })
  error.name = 'TimeoutError'
  return error
}

async function requestWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  context: string,
  timeoutMs: number,
): Promise<Response> {
  const requestInit: RequestInit =
    timeoutMs > 0 ? { ...init, signal: AbortSignal.timeout(timeoutMs) } : init
  try {
    return await fetchImpl(url, requestInit)
  } catch (error) {
    if (timeoutMs > 0 && isAbortLikeError(error)) throw timeoutError(context, timeoutMs, error)
    throw error
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizedBusinessNo(value: unknown): string {
  return typeof value === 'string' ? value.trim().replace(/[\s-]+/g, '') : ''
}

function receiptIdentity(receipt: ReceiptLike): string {
  const businessNo = normalizedBusinessNo(receipt.businessNo)
  const paidOn = typeof receipt.paidOn === 'string' ? receipt.paidOn.trim() : ''
  const total = receipt.total ?? null
  const approvalNo =
    typeof receipt.approvalNo === 'string' && receipt.approvalNo.trim() ? receipt.approvalNo.trim() : null

  return JSON.stringify(
    approvalNo === null ? [businessNo, paidOn, total] : [businessNo, paidOn, approvalNo, total],
  )
}

function responseIsOk(response: Response): boolean {
  if (typeof response.ok === 'boolean') return response.ok
  return typeof response.status === 'number' && response.status >= 200 && response.status < 300
}

async function readErrorBody(response: Response): Promise<string> {
  try {
    if (typeof response.text === 'function') {
      const text = await response.text()
      if (text.trim()) return text.trim()
    }
  } catch {
    // Preserve the HTTP status error even when the error response body cannot be read.
  }
  return '(응답 본문 없음)'
}

async function readJson(response: Response, context: string, timeoutMs: number): Promise<unknown> {
  if (!responseIsOk(response)) {
    throw new Error(`${context}: HTTP ${response.status} ${await readErrorBody(response)}`)
  }
  try {
    if (typeof response.text === 'function') {
      const text = await response.text()
      if (!text.trim()) throw new Error('응답 본문이 비어 있습니다.')
      return JSON.parse(text)
    }
    if (typeof response.json === 'function') return await response.json()
    throw new Error('응답 본문을 읽을 수 없습니다.')
  } catch (error) {
    if (timeoutMs > 0 && isAbortLikeError(error)) throw timeoutError(context, timeoutMs, error)
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`${context}: 성공 응답의 JSON을 해석할 수 없습니다 (${detail})`, { cause: error })
  }
}

async function readOptionalJson(
  response: Response,
  context: string,
  timeoutMs: number,
): Promise<unknown | undefined> {
  if (!responseIsOk(response)) {
    throw new Error(`${context}: HTTP ${response.status} ${await readErrorBody(response)}`)
  }
  try {
    if (typeof response.text === 'function') {
      const text = await response.text()
      return text.trim() ? JSON.parse(text) : undefined
    }
    if (typeof response.json === 'function') return await response.json()
  } catch (error) {
    if (timeoutMs > 0 && isAbortLikeError(error)) throw timeoutError(context, timeoutMs, error)
    // A 2xx registration already succeeded; the fixture still identifies what was created.
  }
  return undefined
}

/**
 * 합성 영수증 3건을 실제 HTTP API로 등록한다.
 * 같은 월에 이미 같은 식별키의 영수증이 있으면 수정하지 않고 skipped에 담는다.
 */
export async function seedDemo(options: SeedDemoOptions = {}): Promise<SeedDemoResult> {
  const rawBaseUrl = options.baseUrl ?? process.env.KHUDDAK_BASE_URL ?? DEFAULT_BASE_URL
  const baseUrl = rawBaseUrl.trim().replace(/\/+$/, '')
  if (!baseUrl) throw new Error('baseUrl이 비어 있습니다.')

  const month = resolveMonth(options.month)
  const timeoutMs = resolveTimeoutMs(options.timeoutMs)

  const fetchImpl = options.fetchImpl ?? fetch
  const listUrl = `${baseUrl}/api/receipts?${new URLSearchParams({ month }).toString()}`
  const listResponse = await requestWithTimeout(
    fetchImpl,
    listUrl,
    { method: 'GET' },
    '기존 영수증 조회 실패',
    timeoutMs,
  )
  const listPayload = await readJson(listResponse, '기존 영수증 조회 실패', timeoutMs)
  if (!isRecord(listPayload) || !Array.isArray(listPayload.items)) {
    throw new Error('기존 영수증 조회 실패: 응답에 items 배열이 없습니다.')
  }

  const known = new Map<string, DemoReceiptRecord>()
  for (const item of listPayload.items) {
    if (isRecord(item)) known.set(receiptIdentity(item), item)
  }

  const created: DemoReceiptRecord[] = []
  const skipped: DemoReceiptRecord[] = []
  const receipts = demoReceiptsForMonth(month)

  for (const receipt of receipts) {
    const identity = receiptIdentity(receipt)
    const existing = known.get(identity)
    if (existing) {
      skipped.push(existing)
      continue
    }

    const context = `${receipt.merchantName} 등록 실패`
    const response = await requestWithTimeout(
      fetchImpl,
      `${baseUrl}/api/receipts`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(receipt),
      },
      context,
      timeoutMs,
    )
    const payload = await readOptionalJson(response, context, timeoutMs)
    const storedReceipt =
      isRecord(payload) && isRecord(payload.receipt)
        ? payload.receipt
        : (receipt as unknown as DemoReceiptRecord)
    created.push(storedReceipt)
    known.set(identity, storedReceipt)
  }

  return { created, skipped }
}

type CliOptions = {
  baseUrl: string
  month: string
  timeoutMs: number
  help: boolean
}

const HELP_TEXT = `사용법: node --disable-warning=ExperimentalWarning --experimental-strip-types scripts/seed-demo.ts [옵션]

합성 영수증 3건(월의 19일·20일·21일)을 실제 HTTP API로 등록합니다.
같은 월에 이미 같은 식별키의 영수증이 있으면 건너뜁니다.

옵션:
  --base-url <URL>      서버 주소 (기본값: KHUDDAK_BASE_URL 또는 ${DEFAULT_BASE_URL})
  --month <YYYY-MM>     시드할 월 (기본값: ${DEFAULT_MONTH})
  --timeout-ms <ms>     요청당 타임아웃(ms), 0이면 비활성화 (기본값: ${DEFAULT_TIMEOUT_MS})
  -h, --help            이 도움말을 출력하고 네트워크 요청 없이 종료
`

function parseCliOptions(argv: string[], env: Record<string, string | undefined>): CliOptions {
  let baseUrl = env.KHUDDAK_BASE_URL?.trim() || DEFAULT_BASE_URL
  let month = DEFAULT_MONTH
  let timeoutMs = DEFAULT_TIMEOUT_MS

  if (argv.includes('--help') || argv.includes('-h')) {
    return { baseUrl, month, timeoutMs, help: true }
  }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--base-url') {
      const value = argv[index + 1]
      if (!value) throw new Error('--base-url 값이 필요합니다.')
      baseUrl = value
      index += 1
      continue
    }
    if (arg.startsWith('--base-url=')) {
      const value = arg.slice('--base-url='.length)
      if (!value) throw new Error('--base-url 값이 필요합니다.')
      baseUrl = value
      continue
    }
    if (arg === '--month') {
      const value = argv[index + 1]
      if (!value) throw new Error('--month 값이 필요합니다.')
      month = value
      index += 1
      continue
    }
    if (arg.startsWith('--month=')) {
      const value = arg.slice('--month='.length)
      if (!value) throw new Error('--month 값이 필요합니다.')
      month = value
      continue
    }
    if (arg === '--timeout-ms') {
      const value = argv[index + 1]
      if (value === undefined || value === '') throw new Error('--timeout-ms 값이 필요합니다.')
      timeoutMs = parseCliTimeoutMs(value)
      index += 1
      continue
    }
    if (arg.startsWith('--timeout-ms=')) {
      const value = arg.slice('--timeout-ms='.length)
      if (!value) throw new Error('--timeout-ms 값이 필요합니다.')
      timeoutMs = parseCliTimeoutMs(value)
      continue
    }
    throw new Error(`알 수 없는 인자입니다: ${arg}`)
  }

  return { baseUrl, month, timeoutMs, help: false }
}

function parseCliTimeoutMs(value: string): number {
  const timeoutMs = Number(value)
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
    throw new Error(`--timeout-ms는 0 이상의 숫자여야 합니다: ${value}`)
  }
  return timeoutMs
}

/**
 * CLI 진입점. 모듈을 import할 때는 자동 실행되지 않는다.
 */
export async function main(
  argv: string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env,
): Promise<SeedDemoResult> {
  const options = parseCliOptions(argv, env)
  if (options.help) {
    console.log(HELP_TEXT)
    return { created: [], skipped: [] }
  }
  const result = await seedDemo({
    baseUrl: options.baseUrl,
    month: options.month,
    timeoutMs: options.timeoutMs,
  })
  console.log(`생성 ${result.created.length}건, 건너뜀 ${result.skipped.length}건 (${options.month})`)
  return result
}

function isDirectExecution(): boolean {
  const entry = process.argv[1]
  if (!entry) return false

  const current = fileURLToPath(import.meta.url)
  const normalize = (value: string) => (process.platform === 'win32' ? value.toLowerCase() : value)

  try {
    return normalize(realpathSync.native(entry)) === normalize(realpathSync.native(current))
  } catch {
    return normalize(resolve(entry)) === normalize(resolve(current))
  }
}

if (isDirectExecution()) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`demo-seed 실패: ${message}`)
    process.exitCode = 1
  })
}
