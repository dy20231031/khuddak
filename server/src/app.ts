import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  DuplicateVoucherError,
  IMPOSSIBLE_PROJECT_FILTER,
  SqliteStore,
  UNASSIGNED_PROJECT_FILTER,
  type ImageMeta,
  type ReceiptFilters,
  type ReceiptRecord,
} from './store.ts'
import {
  ValidationError,
  normalizeBusinessNo,
  normalizeEmployeeNo,
  parseMonth,
  validateErpRow,
  validateReceiptInput,
  validateReceiptPatch,
  type ErpVoucherDraft,
} from './domain.ts'
import { createSyntheticLookup, type LookupCatalog } from './lookup.ts'
import { parseMultipart, readBody, type MultipartFile } from './multipart.ts'
import { buildXlsx, type CellValue, type SheetSpec } from './xlsx.ts'
import { ErpLedgerError, parseErpLedger, readLedgerWorkbook } from './erp-ledger.ts'
import { XlsxReadError } from './xlsx-reader.ts'
import { exportSummary, MOBILE_DETAIL_HEADERS, mobileDraftSheets } from './mobile-export.ts'
import {
  isKnownSettlementStatusToken,
  isSettlementEligibleReceipt,
  isSettledReceipt,
  matchesSettlementStatus,
  parseSettlementStatuses,
} from './settlement-scope.ts'
import {
  buildSummaryExtensions,
  participantReceiptView,
  SCOPED_MOBILE_DETAIL_HEADERS,
  scopedDetailRows,
  scopedMobileDetailRows,
  statusOverviewRows,
} from './settlement-views.ts'

export type AppOptions = {
  dataDir: string
  lookup?: LookupCatalog
  extension?: (request: IncomingMessage, response: ServerResponse, url: URL, store: SqliteStore) => Promise<boolean>
  scope?: (request: IncomingMessage) => {role:'admin'} | {role:'employee';employeeNo:string}
}

type Aggregate = {
  count: number
  totalAmount: number
  expenseAmount: number
  missingTotalCount: number
  missingExpenseCount: number
}

type EmployeeAggregate = Aggregate & {
  employeeNo: string
  employeeNormalized: string
  employeeName: string
  department: string
}

type DepartmentAggregate = Aggregate & {
  department: string
}

type Summary = {
  filters: ReceiptFilters
  total: Omit<Aggregate, 'count'> & { receiptCount: number }
  byEmployee: EmployeeAggregate[]
  byDepartment: DepartmentAggregate[]
}

const JSON_LIMIT = 1024 * 1024
const MULTIPART_LIMIT = 6 * 1024 * 1024
const IMAGE_LIMIT = 5 * 1024 * 1024
const XLSX_LIMIT = 16 * 1024 * 1024

const allowedImages: Record<string, { extension: string; matches: (data: Buffer) => boolean }> = {
  'image/png': {
    extension: 'png',
    matches: (data) => data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  },
  'image/jpeg': {
    extension: 'jpg',
    matches: (data) => data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff,
  },
  'image/webp': {
    extension: 'webp',
    matches: (data) =>
      data.length >= 12 &&
      data.subarray(0, 4).toString('ascii') === 'RIFF' &&
      data.subarray(8, 12).toString('ascii') === 'WEBP',
  },
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function baseHeaders(): Record<string, string> {
  return {
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  }
}

function sendJson(
  response: ServerResponse,
  status: number,
  payload: unknown,
  extraHeaders: Record<string, string> = {},
) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  response.writeHead(status, {
    ...baseHeaders(),
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    ...extraHeaders,
  })
  response.end(body)
}

function sendError(response: ServerResponse, error: unknown) {
  if (error instanceof ValidationError) {
    sendJson(response, error.status, {
      error: { code: error.code, message: error.message, ...(error.details === undefined ? {} : { details: error.details }) },
    })
    return
  }
  if (error instanceof DuplicateVoucherError) {
    sendJson(response, 409, {
      error: { code: 'DUPLICATE_VOUCHER_ID', message: error.message, details: { voucherId: error.voucherId } },
    })
    return
  }
  console.error('Internal server error', error instanceof Error ? error.name : 'unknown')
  sendJson(response, 500, { error: { code: 'INTERNAL_ERROR', message: '서버 내부 오류가 발생했습니다.' } })
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const contentType = String(request.headers['content-type'] ?? '').toLowerCase()
  if (!contentType.startsWith('application/json')) {
    throw new ValidationError(415, 'UNSUPPORTED_CONTENT_TYPE', 'application/json 요청이 필요합니다.')
  }
  const body = await readBody(request, JSON_LIMIT)
  try {
    return JSON.parse(body.toString('utf8'))
  } catch {
    throw new ValidationError(400, 'INVALID_JSON', 'JSON 본문을 해석할 수 없습니다.')
  }
}

function receiptVersion(request: IncomingMessage): number | undefined {
  const value = request.headers['x-receipt-version']
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new ValidationError(422, 'INVALID_RECEIPT_VERSION', '영수증 버전은 1 이상의 정수여야 합니다.')
  }
  return Number(value)
}

function parseDateFilter(raw: string | null, field: string): string | null {
  const value = (raw ?? '').trim()
  if (!value) return null
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) {
    throw new ValidationError(422, 'INVALID_DATE_FILTER', `${field} 날짜는 YYYY-MM-DD 형식이어야 합니다.`)
  }
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
  if (
    date.getUTCFullYear() !== Number(match[1]) ||
    date.getUTCMonth() !== Number(match[2]) - 1 ||
    date.getUTCDate() !== Number(match[3])
  ) {
    throw new ValidationError(422, 'INVALID_DATE_FILTER', `${field} 날짜가 실제 달력 날짜가 아닙니다.`)
  }
  return value
}

function parseFilters(searchParams: URLSearchParams, lookup: LookupCatalog): ReceiptFilters {
  const month = parseMonth(searchParams.get('month'))
  const employeeRaw = (searchParams.get('employeeNo') ?? '').trim()
  const departmentRaw = (searchParams.get('department') ?? '').trim()
  const filters: ReceiptFilters = {
    month,
    employeeNo: employeeRaw ? normalizeEmployeeNo(employeeRaw) : null,
    department: departmentRaw || null,
  }
  const employeeNameRaw = (searchParams.get('employeeName') ?? '').trim()
  if (employeeNameRaw) filters.employeeName = employeeNameRaw
  const from = parseDateFilter(searchParams.get('from'), 'from')
  const to = parseDateFilter(searchParams.get('to'), 'to')
  if (from && to && from > to) {
    throw new ValidationError(422, 'INVALID_DATE_RANGE', '시작일은 종료일보다 늦을 수 없습니다.')
  }
  if (from) filters.from = from
  if (to) filters.to = to

  const projectIdRaw = (searchParams.get('projectId') ?? '').trim()
  let projectId: string | null = null
  if (projectIdRaw) {
    projectId = /^(?:__unassigned__|unassigned|none)$/i.test(projectIdRaw)
      ? UNASSIGNED_PROJECT_FILTER
      : projectIdRaw
  } else {
    const projectNameRaw = (searchParams.get('projectName') ?? '').trim()
    if (projectNameRaw) {
      if (['미지정', '프로젝트 미지정', '미할당'].includes(projectNameRaw)) {
        projectId = UNASSIGNED_PROJECT_FILTER
      } else {
        const wanted = projectNameRaw.toLocaleLowerCase('ko-KR')
        const found = lookup
          .listProjects()
          .find((project) => project.name.trim().toLocaleLowerCase('ko-KR') === wanted)
        projectId = found?.id ?? IMPOSSIBLE_PROJECT_FILTER
      }
    }
  }
  if (projectId) filters.projectId = projectId

  const statusRaw = (searchParams.get('status') ?? '').trim()
  if (statusRaw) {
    const tokens = parseSettlementStatuses(statusRaw)
    const invalid = tokens.find((token) => !isKnownSettlementStatusToken(token))
    if (invalid || tokens.length === 0) {
      throw new ValidationError(422, 'INVALID_STATUS_FILTER', '지원하지 않는 상태 필터가 포함되어 있습니다.', {
        invalid: invalid ?? statusRaw,
      })
    }
    filters.status = tokens.join(',')
  }
  const participantRaw = (searchParams.get('participant') ?? '').trim()
  if (participantRaw) {
    filters.participant = participantRaw.toLowerCase() === 'me' ? 'me' : normalizeEmployeeNo(participantRaw)
  }
  const memberRaw = (searchParams.get('member') ?? '').trim()
  if (memberRaw) filters.member = normalizeEmployeeNo(memberRaw)
  return filters
}

function effectiveFilters(filters: ReceiptFilters, owner: string | null): ReceiptFilters {
  return filters.participant === 'me' && owner !== null ? { ...filters, participant: owner } : filters
}

function queryReceipts(store: SqliteStore, filters: ReceiptFilters, owner: string | null): ReceiptRecord[] {
  const items = store.listReceipts(effectiveFilters(filters, owner))
  return filters.status ? items.filter((receipt) => matchesSettlementStatus(receipt, filters.status)) : items
}

type ExportScope = 'legacy' | 'all' | 'approved' | 'unsettled' | 'current'

function parseExportScope(searchParams: URLSearchParams): ExportScope {
  const raw = (searchParams.get('scope') ?? '').trim().toLowerCase()
  if (!raw) return 'legacy'
  if (raw === 'settled') return 'approved'
  if (raw === 'all' || raw === 'approved' || raw === 'unsettled' || raw === 'current') return raw
  throw new ValidationError(422, 'INVALID_EXPORT_SCOPE', 'scope는 all, approved, unsettled, current 중 하나여야 합니다.')
}

function selectExportReceipts(receipts: ReceiptRecord[], scope: ExportScope): ReceiptRecord[] {
  if (scope === 'legacy') return receipts.filter(isSettlementEligibleReceipt)
  if (scope === 'approved') return receipts.filter(isSettledReceipt)
  if (scope === 'unsettled') return receipts.filter((receipt) => !isSettledReceipt(receipt))
  return receipts
}

function emptyAggregate(): Aggregate {
  return { count: 0, totalAmount: 0, expenseAmount: 0, missingTotalCount: 0, missingExpenseCount: 0 }
}

function addReceipt(aggregate: Aggregate, receipt: ReceiptRecord) {
  aggregate.count += 1
  if (receipt.total === null) aggregate.missingTotalCount += 1
  else aggregate.totalAmount += receipt.total
  if (receipt.expenseAmount === null) aggregate.missingExpenseCount += 1
  else aggregate.expenseAmount += receipt.expenseAmount
}

function isSettlementEligible(receipt: ReceiptRecord): boolean {
  return isSettlementEligibleReceipt(receipt)
}

function summarize(receipts: ReceiptRecord[], filters: ReceiptFilters): Summary {
  const total = emptyAggregate()
  const employees = new Map<string, EmployeeAggregate>()
  const departments = new Map<string, DepartmentAggregate>()

  for (const receipt of receipts.filter(isSettlementEligible)) {
    addReceipt(total, receipt)
    let employee = employees.get(receipt.employeeNormalized)
    if (!employee) {
      employee = {
        ...emptyAggregate(),
        employeeNo: receipt.employeeNo,
        employeeNormalized: receipt.employeeNormalized,
        employeeName: receipt.employeeName,
        department: receipt.department,
      }
      employees.set(receipt.employeeNormalized, employee)
    }
    addReceipt(employee, receipt)

    let department = departments.get(receipt.department)
    if (!department) {
      department = { ...emptyAggregate(), department: receipt.department }
      departments.set(receipt.department, department)
    }
    addReceipt(department, receipt)
  }

  return {
    filters,
    total: {
      receiptCount: total.count,
      totalAmount: total.totalAmount,
      expenseAmount: total.expenseAmount,
      missingTotalCount: total.missingTotalCount,
      missingExpenseCount: total.missingExpenseCount,
    },
    byEmployee: [...employees.values()].sort((left, right) => left.employeeNo.localeCompare(right.employeeNo)),
    byDepartment: [...departments.values()].sort((left, right) => left.department.localeCompare(right.department)),
  }
}

function validateImage(file: MultipartFile): { mime: string; extension: string; originalName: string; data: Buffer } {
  const mime = file.contentType.split(';')[0].trim().toLowerCase()
  const rule = allowedImages[mime]
  if (!rule) {
    throw new ValidationError(415, 'UNSUPPORTED_IMAGE', 'PNG, JPEG, WebP 이미지만 등록할 수 있습니다.')
  }
  if (file.data.length === 0 || file.data.length > IMAGE_LIMIT) {
    throw new ValidationError(422, 'INVALID_IMAGE_SIZE', '이미지는 1바이트 이상 5MiB 이하여야 합니다.')
  }
  if (!rule.matches(file.data)) {
    throw new ValidationError(422, 'IMAGE_SIGNATURE_MISMATCH', '파일 내용이 이미지 형식과 일치하지 않습니다.')
  }
  return {
    mime,
    extension: rule.extension,
    originalName: file.filename || `receipt.${rule.extension}`,
    data: file.data,
  }
}

function parseIdempotencyKey(request: IncomingMessage): string | null {
  const raw = request.headers['idempotency-key']
  if (raw === undefined) return null
  if (Array.isArray(raw)) {
    throw new ValidationError(422, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key 헤더는 하나의 값이어야 합니다.')
  }
  const key = raw.trim()
  if (key.length < 1 || key.length > 200) {
    throw new ValidationError(422, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key는 앞뒤 공백을 제외하고 1~200자여야 합니다.')
  }
  return key
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  }
  if (isRecord(value)) {
    const entries = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    return `{${entries.join(',')}}`
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return 'null'
  return JSON.stringify(value) ?? 'null'
}

function receiptRequestHash(metadata: unknown, imageData: Buffer | null): string {
  const metadataJson = canonicalJson(metadata)
  const hash = createHash('sha256')
  hash.update('khuddak-receipt-idempotency-v1\n')
  hash.update(`metadata:${Buffer.byteLength(metadataJson, 'utf8')}\n`)
  hash.update(metadataJson, 'utf8')
  hash.update('\n')
  if (imageData) {
    hash.update(`image:${imageData.length}\n`)
    hash.update(imageData)
  } else {
    hash.update('image:none\n')
  }
  return hash.digest('hex')
}

function summaryRows(summary: Summary): CellValue[][] {
  // No rows has a zero total. A non-empty group without readable amounts has no numeric total.
  const shown = (count: number, missing: number, amount: number) =>
    count > 0 && missing === count ? null : amount
  const header: CellValue[] = [
    '구분',
    '건수',
    '사번',
    '사원명',
    '부서',
    '총액',
    '비용처리 금액',
    '총액 미인식 건수',
    '비용처리 미인식 건수',
  ]
  const rows: CellValue[][] = [
    header,
    [
      '전체',
      summary.total.receiptCount,
      '',
      '',
      '',
      shown(summary.total.receiptCount, summary.total.missingTotalCount, summary.total.totalAmount),
      shown(summary.total.receiptCount, summary.total.missingExpenseCount, summary.total.expenseAmount),
      summary.total.missingTotalCount,
      summary.total.missingExpenseCount,
    ],
  ]
  for (const employee of summary.byEmployee) {
    rows.push([
      '개인',
      employee.count,
      employee.employeeNo,
      employee.employeeName,
      employee.department,
      shown(employee.count, employee.missingTotalCount, employee.totalAmount),
      shown(employee.count, employee.missingExpenseCount, employee.expenseAmount),
      employee.missingTotalCount,
      employee.missingExpenseCount,
    ])
  }
  for (const department of summary.byDepartment) {
    rows.push([
      '부서',
      department.count,
      '',
      '',
      department.department,
      shown(department.count, department.missingTotalCount, department.totalAmount),
      shown(department.count, department.missingExpenseCount, department.expenseAmount),
      department.missingTotalCount,
      department.missingExpenseCount,
    ])
  }
  return rows
}

function receiptRows(receipts: ReceiptRecord[]): CellValue[][] {
  const header: CellValue[] = [
    '영수증ID',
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
    '사원명',
    '부서',
    '프로젝트ID',
    '동반인원',
    '계정과목',
    '세부계정',
    '이미지파일',
  ]
  return [
    header,
    ...receipts.map((receipt): CellValue[] => [
      receipt.id,
      receipt.paidOn,
      receipt.merchantName,
      receipt.businessNo,
      receipt.approvalNo,
      receipt.total,
      receipt.taxableSupply,
      receipt.exempt,
      receipt.vat,
      receipt.expenseAmount,
      receipt.employeeNo,
      receipt.employeeName,
      receipt.department,
      receipt.projectId,
      receipt.totalCompanions,
      receipt.purposeAccount,
      receipt.purposeSubAccount,
      receipt.image?.originalName ?? null,
    ]),
  ]
}

export function createApp(options: AppOptions) {
  const lookup = options.lookup ?? createSyntheticLookup()
  const store = new SqliteStore(options.dataDir)
  let listening = false

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const method = request.method ?? 'GET'
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (options.extension && await options.extension(request, response, url, store)) return
    const path = url.pathname
    const scope = options.scope?.(request)
    const owner = scope?.role === 'employee' ? normalizeEmployeeNo(scope.employeeNo) : null
    const participantRaw = (url.searchParams.get('participant') ?? '').trim()
    const participantSelf = participantRaw.toLowerCase() === 'me'
    const memberRaw = (url.searchParams.get('member') ?? '').trim()
    const refuse = () => { throw new ValidationError(403, 'FORBIDDEN', '이 계정으로 접근할 수 없습니다.') }
    if (owner !== null) {
      if (!owner || path.startsWith('/api/erp/') || path.startsWith('/api/reviews')) refuse()
      const requested = url.searchParams.get('employeeNo')
      if (requested && normalizeEmployeeNo(requested) !== owner) refuse()
      if (participantRaw && !participantSelf) refuse()
      // member is an administrator-only combined payer/participant lookup.
      if (memberRaw) refuse()
      if (participantSelf) {
        if (method !== 'GET' || path.startsWith('/api/exports/')) refuse()
        // Prevent a participant from probing the payer's identity via personal filters.
        // An employee's own employeeNo is harmless and is removed so it is not treated as payer scope.
        if ((url.searchParams.get('employeeName') ?? '').trim() || (url.searchParams.get('department') ?? '').trim()) {
          refuse()
        }
        url.searchParams.delete('employeeNo')
      } else {
        url.searchParams.set('employeeNo', owner)
      }
      const target = /^\/api\/receipts\/([^/]+)(?:\/image)?$/.exec(path)
      if (target) {
        const receipt = store.getReceipt(target[1])
        const isImage = path.endsWith('/image')
        if (participantSelf && !isImage && ['GET'].includes(method)) {
          const isPayer = receipt?.employeeNormalized === owner
          const isParticipant = receipt?.companions.some(
            (companion) => companion.type === 'internal' && companion.normalizedEmployeeNo === owner,
          )
          if (!receipt || (!isPayer && !isParticipant)) {
            throw new ValidationError(404, 'NOT_FOUND', '영수증을 찾을 수 없습니다.')
          }
        } else if (!receipt || receipt.employeeNormalized !== owner) {
          throw new ValidationError(404, 'NOT_FOUND', '영수증을 찾을 수 없습니다.')
        }
      }
    }
    if (scope?.role === 'admin' && participantSelf) {
      throw new ValidationError(422, 'INVALID_PARTICIPANT_FILTER', '관리자는 participant에 사번을 지정해야 합니다.')
    }
    if (scope?.role === 'admin' && memberRaw.toLowerCase() === 'me') {
      throw new ValidationError(422, 'INVALID_MEMBER_FILTER', '관리자는 member에 사번을 지정해야 합니다.')
    }
    if (scope?.role === 'admin' && method !== 'GET' && path.startsWith('/api/receipts')) refuse()

    if (method === 'GET' && path === '/api/health') {
      sendJson(response, 200, {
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
      return
    }

    if (method === 'GET' && path === '/api/lookups/employees') {
      sendJson(response, 200, { items: lookup.listEmployees(url.searchParams.get('q') ?? undefined) })
      return
    }

    if (method === 'GET' && path === '/api/lookups/projects') {
      sendJson(response, 200, { items: lookup.listProjects(url.searchParams.get('q') ?? undefined) })
      return
    }

    if (method === 'GET' && path === '/api/lookups/accounts') {
      sendJson(response, 200, { items: lookup.listAccounts() })
      return
    }

    if (method === 'GET' && path === '/api/receipts') {
      const filters = parseFilters(url.searchParams, lookup)
      const items = queryReceipts(store, filters, owner)
      if (owner !== null && participantSelf) {
        sendJson(response, 200, {
          items: items.map((receipt) => participantReceiptView(receipt, lookup)),
          count: items.length,
          view: 'participant',
        })
      } else {
        sendJson(response, 200, { items, count: items.length })
      }
      return
    }

    if (method === 'POST' && path === '/api/receipts') {
      const idempotencyKey = parseIdempotencyKey(request)
      const contentType = String(request.headers['content-type'] ?? '').toLowerCase()
      let metadata: unknown
      let image: { mime: string; extension: string; originalName: string; data: Buffer } | null = null
      if (contentType.startsWith('multipart/form-data')) {
        const body = await readBody(request, MULTIPART_LIMIT)
        const multipart = parseMultipart(body, String(request.headers['content-type'] ?? ''))
        if (!multipart.fields.metadata) {
          throw new ValidationError(400, 'MISSING_METADATA', 'multipart의 metadata 필드가 필요합니다.')
        }
        try {
          metadata = JSON.parse(multipart.fields.metadata)
        } catch {
          throw new ValidationError(400, 'INVALID_JSON', 'metadata 필드의 JSON을 해석할 수 없습니다.')
        }
        const uploaded = multipart.files.image
        if (uploaded) image = validateImage(uploaded)
      } else if (contentType.startsWith('application/json')) {
        metadata = await readJson(request)
      } else {
        throw new ValidationError(415, 'UNSUPPORTED_CONTENT_TYPE', 'application/json 또는 multipart/form-data 요청이 필요합니다.')
      }

      const draft = validateReceiptInput(metadata, lookup)
      if (owner !== null && draft.employeeNormalized !== owner) refuse()
      const requestHash = idempotencyKey === null ? null : receiptRequestHash(metadata, image?.data ?? null)
      const id = randomUUID()
      let imageMeta: ImageMeta | null = null
      let imagePath: string | null = null
      let imageWritten = false
      const removeNewImage = () => {
        if (!imageWritten || imagePath === null) return
        imageWritten = false
        try {
          unlinkSync(imagePath)
        } catch {
          // Preserve the original failure or response; a stale orphan is safer than deleting another file.
        }
      }
      try {
        if (image) {
          imageMeta = {
            fileName: `${id}.${image.extension}`,
            originalName: image.originalName,
            mime: image.mime,
            size: image.data.length,
            sha256: createHash('sha256').update(image.data).digest('hex'),
          }
          imagePath = join(store.uploadsDir, imageMeta.fileName)
          writeFileSync(imagePath, image.data, { flag: 'wx' })
          imageWritten = true
        }
        if (idempotencyKey === null) {
          const receipt = store.createReceipt(id, draft, imageMeta)
          sendJson(response, 201, { receipt })
          return
        }
        const scopedKey = owner === null ? idempotencyKey : JSON.stringify([owner, idempotencyKey])
        const result = store.createReceiptIdempotent(scopedKey, requestHash!, id, draft, imageMeta)
        if (result.kind === 'created') {
          sendJson(response, 201, { receipt: result.receipt })
          return
        }
        removeNewImage()
        if (result.kind === 'replayed') {
          sendJson(response, 200, { receipt: result.receipt })
          return
        }
        if (result.kind === 'conflict') {
          sendJson(response, 409, {
            error: {
              code: 'IDEMPOTENCY_KEY_CONFLICT',
              message: '같은 Idempotency-Key로 다른 내용의 영수증을 등록할 수 없습니다.',
            },
          })
          return
        }
        sendJson(response, 410, {
          error: {
            code: 'IDEMPOTENCY_KEY_GONE',
            message: '이 Idempotency-Key로 등록한 영수증이 삭제되어 결과를 다시 제공할 수 없습니다.',
          },
        })
        return
      } catch (error) {
        removeNewImage()
        throw error
      }
    }

    const imageMatch = path.match(/^\/api\/receipts\/([^/]+)\/image$/)
    if (method === 'GET' && imageMatch) {
      const image = store.getReceiptImage(imageMatch[1])
      if (!image) {
        throw new ValidationError(404, 'NOT_FOUND', '영수증 이미지를 찾을 수 없습니다.')
      }
      let data: Buffer
      try {
        data = readFileSync(join(store.uploadsDir, image.fileName))
      } catch {
        throw new ValidationError(404, 'IMAGE_NOT_FOUND', '저장된 이미지 파일을 찾을 수 없습니다.')
      }
      response.writeHead(200, {
        ...baseHeaders(),
        'Content-Type': image.mime,
        'Content-Length': data.length,
        'Content-Disposition': `inline; filename="${image.fileName}"`,
      })
      response.end(data)
      return
    }

    const receiptMatch = path.match(/^\/api\/receipts\/([^/]+)$/)
    if (receiptMatch) {
      const id = receiptMatch[1]
      if (method === 'GET') {
        const receipt = store.getReceipt(id)
        if (!receipt) throw new ValidationError(404, 'NOT_FOUND', '영수증을 찾을 수 없습니다.')
        sendJson(response, 200, {
          receipt:
            owner !== null && participantSelf && receipt.employeeNormalized !== owner
              ? participantReceiptView(receipt, lookup)
              : receipt,
        })
        return
      }
      if (method === 'PATCH') {
        const current = store.getReceipt(id)
        if (!current) throw new ValidationError(404, 'NOT_FOUND', '영수증을 찾을 수 없습니다.')
        const version = receiptVersion(request) ?? current.workflow.version
        const patch = await readJson(request)
        const draft = validateReceiptPatch(patch, current, lookup)
        if (owner !== null && draft.employeeNormalized !== owner) refuse()
        const receipt = store.updateReceipt(id, draft, version, owner)
        if (!receipt) throw new ValidationError(404, 'NOT_FOUND', '영수증을 찾을 수 없습니다.')
        sendJson(response, 200, { receipt })
        return
      }
      if (method === 'DELETE') {
        const deleted = store.deleteReceipt(id, receiptVersion(request), owner)
        if (!deleted.found) {
          throw new ValidationError(404, 'NOT_FOUND', '영수증을 찾을 수 없습니다.')
        }
        if (deleted.imageFile) {
          try {
            unlinkSync(join(store.uploadsDir, deleted.imageFile))
          } catch {
            // The DB deletion succeeded; an already absent file does not change that result.
          }
        }
        response.writeHead(204, baseHeaders())
        response.end()
        return
      }
    }

    if (method === 'GET' && path === '/api/summary') {
      const filters = parseFilters(url.searchParams, lookup)
      const items = queryReceipts(store, filters, owner)
      const baseSummary = summarize(items, filters)
      const extensions = buildSummaryExtensions(items, lookup)
      if (owner !== null && participantSelf) {
        sendJson(response, 200, {
          ...baseSummary,
          ...extensions,
          byEmployee: [],
          byDepartment: [],
          participations: extensions.participations.filter(
            (participant) => participant.employeeNormalized === owner,
          ),
        })
        return
      }
      sendJson(response, 200, { ...baseSummary, ...extensions })
      return
    }

    if (method === 'POST' && path === '/api/erp/import') {
      const payload = await readJson(request)
      if (!isRecord(payload) || !Array.isArray(payload.rows)) {
        throw new ValidationError(422, 'INVALID_ERP_IMPORT', 'rows 배열이 필요합니다.')
      }
      const rows: ErpVoucherDraft[] = payload.rows.map((row, index) => validateErpRow(row, index))
      const imported = store.importErp(rows)
      sendJson(response, 201, { imported })
      return
    }

    if (method === 'POST' && path === '/api/erp/xlsx/preview') {
      const contentType = String(request.headers['content-type'] ?? '').toLowerCase()
      let workbookBytes: Buffer
      let fileName: string | null = null
      if (contentType.startsWith('multipart/form-data')) {
        const body = await readBody(request, XLSX_LIMIT)
        const multipart = parseMultipart(body, String(request.headers['content-type'] ?? ''))
        const uploaded = multipart.files.file ?? multipart.files.xlsx
        if (!uploaded) throw new ValidationError(400, 'MISSING_XLSX_FILE', 'multipart의 file 필드에 XLSX 파일이 필요합니다.')
        workbookBytes = uploaded.data
        fileName = uploaded.filename || null
      } else if (contentType.startsWith('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') || contentType.startsWith('application/octet-stream')) {
        workbookBytes = await readBody(request, XLSX_LIMIT)
      } else {
        throw new ValidationError(415, 'UNSUPPORTED_CONTENT_TYPE', 'XLSX 파일 또는 multipart/form-data 요청이 필요합니다.')
      }
      const maxWorkbookBytes = 15 * 1024 * 1024
      if (workbookBytes.length === 0 || workbookBytes.length > maxWorkbookBytes) {
        throw new ValidationError(422, 'INVALID_XLSX_SIZE', 'XLSX 파일은 1바이트 이상 15MiB 이하여야 합니다.')
      }
      if (workbookBytes[0] !== 0x50 || workbookBytes[1] !== 0x4b) {
        throw new ValidationError(422, 'INVALID_XLSX', '파일 내용이 XLSX ZIP 형식이 아닙니다.')
      }
      let workbook
      try {
        workbook = readLedgerWorkbook(workbookBytes)
      } catch (error) {
        if (error instanceof XlsxReadError) throw new ValidationError(422, error.code, error.message)
        throw error
      }
      const requestedSheet = (url.searchParams.get('sheet') ?? '').trim() || undefined
      let ledger
      try {
        ledger = parseErpLedger(workbook, { sheetName: requestedSheet })
      } catch (error) {
        if (error instanceof ErpLedgerError) {
          throw new ValidationError(error.code === 'LEDGER_SHEET_NOT_FOUND' ? 404 : 422, error.code, error.message, error.details)
        }
        throw error
      }
      sendJson(response, 200, {
        persisted: false,
        fileName,
        size: workbookBytes.length,
        workbook: { sheets: workbook.sheets.map((sheet) => ({ name: sheet.name, hidden: sheet.hidden })) },
        // 적요는 사원명 등 개인 정보가 섞일 수 있어 비교 화면으로 내보내지 않는다.
        ledger: { ...ledger, rows: ledger.rows.map(row => ({...row, description: null,
          managementItem2: row.kind === 'vat' ? row.managementItem2 : null })) },
      })
      return
    }
    if (method === 'GET' && path === '/api/erp/candidates') {
      const approvalNo = url.searchParams.get('approvalNo') ?? ''
      const query = validateErpRow({
        voucherId: 'query-validation-only',
        businessNo: url.searchParams.get('businessNo') ?? '',
        paidOn: url.searchParams.get('paidOn') ?? '',
        approvalNo,
        total: null,
        taxableSupply: null,
        exempt: null,
        vat: null,
      })
      const items = store.findErpCandidates(query.businessNoNormalized, query.paidOn, query.approvalNo)
      sendJson(response, 200, { items, count: items.length })
      return
    }

    if (method === 'GET' && path === '/api/exports/receipts-mobile-draft.xlsx') {
      const scope = parseExportScope(url.searchParams)
      const filters = parseFilters(url.searchParams, lookup)
      const effective = scope !== 'legacy' && scope !== 'current' ? { ...filters, status: undefined } : filters
      const source = queryReceipts(store, effective, owner)
      const receipts = selectExportReceipts(source, scope)
      const mapping = exportSummary(lookup)
      const mobileSheets = mobileDraftSheets(receipts, lookup)
      const sheets: SheetSpec[] =
        scope === 'legacy'
          ? mobileSheets
          : [
              mobileSheets[0],
              mobileSheets[1],
              {
                name: '상세',
                rows: [
                  [...MOBILE_DETAIL_HEADERS, ...SCOPED_MOBILE_DETAIL_HEADERS],
                  ...scopedMobileDetailRows(receipts, lookup),
                ],
              },
              { name: '정산현황', rows: statusOverviewRows(receipts) },
            ]
      const workbook = buildXlsx(sheets)
      const label = filters.month ?? 'all'
      response.writeHead(200, {
        ...baseHeaders(),
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Length': workbook.length,
        'Content-Disposition': `attachment; filename="receipts-mobile-draft-${label}${scope === 'legacy' ? '' : `-${scope}`}.xlsx"`,
        'X-Mobile-Mapping-Version': mapping.version,
        'X-Mobile-Mapped-Columns': `${mapping.confirmedColumns}/${mapping.totalColumns}`,
        'X-Mobile-Pending-Columns': `${mapping.pendingColumns}/${mapping.totalColumns}`,
        ...(scope === 'legacy' ? {} : { 'X-Export-Scope': scope }),
      })
      response.end(workbook)
      return
    }
    if (method === 'GET' && path === '/api/exports/receipts.xlsx') {
      const scope = parseExportScope(url.searchParams)
      const filters = parseFilters(url.searchParams, lookup)
      const effective = scope !== 'legacy' && scope !== 'current' ? { ...filters, status: undefined } : filters
      const source = queryReceipts(store, effective, owner)
      const receipts = selectExportReceipts(source, scope)
      const summary = summarize(receipts, filters)
      const sheets: SheetSpec[] =
        scope === 'legacy'
          ? [
              { name: '요약', rows: summaryRows(summary) },
              { name: '영수증', rows: receiptRows(receipts) },
            ]
          : [
              { name: '요약', rows: summaryRows(summary) },
              { name: '영수증', rows: receiptRows(receipts) },
              { name: '상세', rows: scopedDetailRows(receipts, lookup) },
              { name: '정산현황', rows: statusOverviewRows(receipts) },
            ]
      const workbook = buildXlsx(sheets)
      const label = filters.month ?? 'all'
      response.writeHead(200, {
        ...baseHeaders(),
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Length': workbook.length,
        'Content-Disposition': `attachment; filename="receipts-${label}${scope === 'legacy' ? '' : `-${scope}`}.xlsx"`,
        ...(scope === 'legacy' ? {} : { 'X-Export-Scope': scope }),
      })
      response.end(workbook)
      return
    }

    throw new ValidationError(404, 'NOT_FOUND', '요청한 경로를 찾을 수 없습니다.')
  }

  const server: Server = createServer((request, response) => {
    void handle(request, response).catch((error) => {
      if (response.headersSent) {
        response.destroy()
        return
      }
      sendError(response, error)
    })
  })
  server.keepAliveTimeout = 65_000
  server.headersTimeout = 66_000

  return {
    server,
    store,
    async listen(port = 0, host = '127.0.0.1'): Promise<number> {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => reject(error)
        server.once('error', onError)
        server.listen(port, host, () => {
          server.off('error', onError)
          listening = true
          resolve()
        })
      })
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Unexpected server address')
      return address.port
    },
    get port(): number {
      const address = server.address()
      return address && typeof address !== 'string' ? address.port : 0
    },
    async close() {
      if (listening) {
        await new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()))
        })
        listening = false
      }
      store.close()
    },
  }
}
