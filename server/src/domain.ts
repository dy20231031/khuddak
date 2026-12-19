import type { LookupCatalog } from './lookup.ts'
import { normalizeBusinessNo, normalizeEmployeeNo } from './normalize.ts'

export { normalizeBusinessNo, normalizeEmployeeNo } from './normalize.ts'

export type InternalCompanion = {
  type: 'internal'
  employeeNo: string
  normalizedEmployeeNo: string
  name: string
  department: string
}

export type ExternalCompanion = {
  type: 'external'
  name: string
}

export type Companion = InternalCompanion | ExternalCompanion

export type ReceiptDraft = {
  employeeNo: string
  employeeNormalized: string
  employeeName: string
  department: string
  merchantName: string
  businessNo: string
  businessNoNormalized: string
  paidOn: string
  approvalNo: string | null
  total: number | null
  taxableSupply: number | null
  exempt: number | null
  vat: number | null
  expenseAmount: number | null
  purposeAccount: string | null
  purposeSubAccount: string | null
  projectId: string | null
  companions: Companion[]
  totalCompanions: number
}

export type ErpVoucherDraft = {
  voucherId: string
  businessNo: string
  businessNoNormalized: string
  paidOn: string
  approvalNo: string
  total: number | null
  taxableSupply: number | null
  exempt: number | null
  vat: number | null
}

export class ValidationError extends Error {
  status: number
  code: string
  details?: unknown

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message)
    this.name = 'ValidationError'
    this.status = status
    this.code = code
    this.details = details
  }
}

const receiptKeys = new Set([
  'employeeNo',
  'merchantName',
  'businessNo',
  'paidOn',
  'approvalNo',
  'total',
  'taxableSupply',
  'exempt',
  'vat',
  'purposeAccount',
  'purposeSubAccount',
  'projectId',
  'companions',
])

const erpKeys = new Set([
  'voucherId',
  'businessNo',
  'paidOn',
  'approvalNo',
  'total',
  'taxableSupply',
  'exempt',
  'vat',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function rejectUnknownKeys(value: Record<string, unknown>, allowed: Set<string>, code = 'UNKNOWN_FIELD') {
  const unknown = Object.keys(value).filter((key) => !allowed.has(key))
  if (unknown.length > 0) {
    throw new ValidationError(422, code, `허용되지 않은 필드가 있습니다: ${unknown.join(', ')}`, { fields: unknown })
  }
}

function requiredText(value: unknown, field: string, maxLength: number, code = 'INVALID_TEXT'): string {
  if (typeof value !== 'string') {
    throw new ValidationError(422, code, `${field}은(는) 문자열이어야 합니다.`, { field })
  }
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxLength) {
    throw new ValidationError(422, code, `${field}은(는) 1~${maxLength}자여야 합니다.`, { field })
  }
  return trimmed
}

function optionalText(value: unknown, field: string, maxLength: number): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') {
    throw new ValidationError(422, 'INVALID_TEXT', `${field}은(는) 문자열 또는 null이어야 합니다.`, { field })
  }
  const trimmed = value.trim()
  if (!trimmed) return null
  if (trimmed.length > maxLength) {
    throw new ValidationError(422, 'INVALID_TEXT', `${field}은(는) ${maxLength}자 이하여야 합니다.`, { field })
  }
  return trimmed
}

function won(value: unknown, field: string): number | null {
  if (value === null) return null
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new ValidationError(
      422,
      'INVALID_AMOUNT',
      `${field}은(는) 0 이상의 안전한 정수 또는 null이어야 합니다.`,
      { field },
    )
  }
  return value
}

export function calculateExpense(total: unknown, vat: unknown): number | null {
  let checkedTotal: number | null
  let checkedVat: number | null
  try {
    checkedTotal = won(total, 'total')
    checkedVat = won(vat, 'vat')
  } catch {
    return null
  }
  if (checkedTotal === null || checkedVat === null || checkedVat > checkedTotal) return null
  return checkedTotal - checkedVat
}

function validDate(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new ValidationError(422, 'INVALID_DATE', 'paidOn은 실제 달력의 YYYY-MM-DD 날짜여야 합니다.')
  }
  const parsed = new Date(`${value}T00:00:00Z`)
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new ValidationError(422, 'INVALID_DATE', 'paidOn은 실제 달력의 YYYY-MM-DD 날짜여야 합니다.')
  }
  return value
}

function approvalNo(value: unknown): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') {
    throw new ValidationError(422, 'INVALID_APPROVAL_NO', '승인번호는 문자열 또는 null이어야 합니다.')
  }
  const trimmed = value.trim()
  if (!trimmed) return null
  if (trimmed.length > 64) {
    throw new ValidationError(422, 'INVALID_APPROVAL_NO', '승인번호는 64자 이하여야 합니다.')
  }
  return trimmed
}

function businessNoParts(value: unknown): { original: string; normalized: string } {
  if (typeof value !== 'string') {
    throw new ValidationError(422, 'INVALID_BUSINESS_NO', '사업자등록번호는 문자열이어야 합니다.')
  }
  const original = value.trim()
  const normalized = normalizeBusinessNo(value)
  if (!/^\d{10}$/.test(normalized)) {
    throw new ValidationError(422, 'INVALID_BUSINESS_NO', '사업자등록번호는 구분자를 제외하고 숫자 10자리여야 합니다.')
  }
  return { original, normalized }
}

function validateCompanions(value: unknown, lookup: LookupCatalog, rawEmployeeNo: string): Companion[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) {
    throw new ValidationError(422, 'INVALID_COMPANION', 'companions는 배열이어야 합니다.')
  }
  if (value.length > 50) {
    throw new ValidationError(422, 'INVALID_COMPANION', '동반 인원은 50명 이하여야 합니다.')
  }
  const payerNormalized = normalizeEmployeeNo(rawEmployeeNo)
  const internalCompanions = new Set<string>()
  const externalCompanions = new Set<string>()
  return value.map((candidate, index) => {
    if (!isRecord(candidate)) {
      throw new ValidationError(422, 'INVALID_COMPANION', `companions[${index}] 형식이 올바르지 않습니다.`)
    }
    if (candidate.type === 'internal') {
      if (typeof candidate.employeeNo !== 'string') {
        throw new ValidationError(422, 'INVALID_COMPANION', `companions[${index}].employeeNo가 필요합니다.`)
      }
      const original = candidate.employeeNo.trim()
      const employee = lookup.findEmployee(original)
      if (!employee || !original) {
        throw new ValidationError(422, 'UNKNOWN_COMPANION', `등록되지 않은 동반 사원입니다: ${original}`, { index })
      }
      const normalized = normalizeEmployeeNo(original)
      if (normalized === payerNormalized) {
        throw new ValidationError(422, 'SELF_COMPANION', '결제자 본인은 동반인으로 등록할 수 없습니다.', { index })
      }
      if (internalCompanions.has(normalized)) {
        throw new ValidationError(422, 'DUPLICATE_COMPANION', '같은 동반인을 중복 등록할 수 없습니다.', {
          index,
          kind: 'internal',
        })
      }
      internalCompanions.add(normalized)
      return {
        type: 'internal',
        employeeNo: original,
        normalizedEmployeeNo: normalized,
        name: employee.name,
        department: employee.department,
      }
    }
    if (candidate.type === 'external') {
      if (typeof candidate.name !== 'string' || !candidate.name.trim() || candidate.name.trim().length > 100) {
        throw new ValidationError(422, 'INVALID_COMPANION', `companions[${index}].name은 1~100자여야 합니다.`)
      }
      const name = candidate.name.trim()
      const normalizedName = name.toLowerCase()
      if (externalCompanions.has(normalizedName)) {
        throw new ValidationError(422, 'DUPLICATE_COMPANION', '같은 외부 동반인을 중복 등록할 수 없습니다.', {
          index,
          kind: 'external',
        })
      }
      externalCompanions.add(normalizedName)
      return { type: 'external', name }
    }
    throw new ValidationError(422, 'INVALID_COMPANION', `companions[${index}].type은 internal 또는 external이어야 합니다.`)
  })
}

export function validateReceiptInput(input: unknown, lookup: LookupCatalog): ReceiptDraft {
  if (!isRecord(input)) {
    throw new ValidationError(422, 'INVALID_INPUT', '영수증 입력은 JSON 객체여야 합니다.')
  }
  rejectUnknownKeys(input, receiptKeys)

  const rawEmployeeNo = requiredText(input.employeeNo, 'employeeNo', 64, 'INVALID_EMPLOYEE_NO')
  const employee = lookup.findEmployee(rawEmployeeNo)
  if (!employee) {
    throw new ValidationError(422, 'UNKNOWN_EMPLOYEE', '조직도에서 사원을 확인할 수 없습니다.')
  }

  const merchantName = requiredText(input.merchantName, 'merchantName', 200, 'INVALID_MERCHANT')
  const business = businessNoParts(input.businessNo)
  const paidOn = validDate(input.paidOn)
  const normalizedApprovalNo = approvalNo(input.approvalNo)

  const total = won(input.total, 'total')
  const taxableSupply = won(input.taxableSupply, 'taxableSupply')
  const exempt = won(input.exempt, 'exempt')
  const vat = won(input.vat, 'vat')
  if (total !== null && vat !== null && vat > total) {
    throw new ValidationError(422, 'VAT_EXCEEDS_TOTAL', '부가세는 총액보다 클 수 없습니다.')
  }
  const expenseAmount = total === null || vat === null ? null : total - vat

  const purposeAccount = optionalText(input.purposeAccount, 'purposeAccount', 64)
  const purposeSubAccount = optionalText(input.purposeSubAccount, 'purposeSubAccount', 64)
  if ((purposeAccount === null) !== (purposeSubAccount === null)) {
    throw new ValidationError(422, 'ACCOUNT_PAIR_REQUIRED', '계정과목과 세부계정은 함께 선택해야 합니다.')
  }
  if (purposeAccount !== null && purposeSubAccount !== null && !lookup.hasAccount(purposeAccount, purposeSubAccount)) {
    throw new ValidationError(422, 'UNKNOWN_ACCOUNT', '계정과목·세부계정 조합을 확인할 수 없습니다.')
  }

  const projectId = optionalText(input.projectId, 'projectId', 64)
  if (projectId !== null && !lookup.findProject(projectId)) {
    throw new ValidationError(422, 'UNKNOWN_PROJECT', '프로젝트 목록에서 프로젝트를 확인할 수 없습니다.')
  }

  const companions = validateCompanions(input.companions, lookup, rawEmployeeNo)

  return {
    employeeNo: rawEmployeeNo,
    employeeNormalized: normalizeEmployeeNo(rawEmployeeNo),
    employeeName: employee.name,
    department: employee.department,
    merchantName,
    businessNo: business.original,
    businessNoNormalized: business.normalized,
    paidOn,
    approvalNo: normalizedApprovalNo,
    total,
    taxableSupply,
    exempt,
    vat,
    expenseAmount,
    purposeAccount,
    purposeSubAccount,
    projectId,
    companions,
    totalCompanions: companions.length,
  }
}

export function validateReceiptPatch(
  patch: unknown,
  current: {
    employeeNo: string
    merchantName: string
    businessNo: string
    paidOn: string
    approvalNo: string | null
    total: number | null
    taxableSupply: number | null
    exempt: number | null
    vat: number | null
    purposeAccount: string | null
    purposeSubAccount: string | null
    projectId: string | null
    companions: Companion[]
  },
  lookup: LookupCatalog,
): ReceiptDraft {
  if (!isRecord(patch)) {
    throw new ValidationError(422, 'INVALID_INPUT', '수정 입력은 JSON 객체여야 합니다.')
  }
  rejectUnknownKeys(patch, receiptKeys)
  if (Object.keys(patch).length === 0) {
    throw new ValidationError(422, 'EMPTY_PATCH', '수정할 필드가 없습니다.')
  }
  const currentCompanions = current.companions.map((companion) =>
    companion.type === 'internal'
      ? { type: 'internal', employeeNo: companion.employeeNo }
      : { type: 'external', name: companion.name },
  )
  const merged = {
    employeeNo: current.employeeNo,
    merchantName: current.merchantName,
    businessNo: current.businessNo,
    paidOn: current.paidOn,
    approvalNo: current.approvalNo,
    total: current.total,
    taxableSupply: current.taxableSupply,
    exempt: current.exempt,
    vat: current.vat,
    purposeAccount: current.purposeAccount,
    purposeSubAccount: current.purposeSubAccount,
    projectId: current.projectId,
    companions: currentCompanions,
    ...patch,
  }
  return validateReceiptInput(merged, lookup)
}

export function validateErpRow(input: unknown, index = 0): ErpVoucherDraft {
  if (!isRecord(input)) {
    throw new ValidationError(422, 'INVALID_ERP_ROW', `ERP 행 ${index}은(는) 객체여야 합니다.`)
  }
  rejectUnknownKeys(input, erpKeys, 'UNKNOWN_ERP_FIELD')
  const voucherId = requiredText(input.voucherId, 'voucherId', 100, 'INVALID_VOUCHER_ID')
  const business = businessNoParts(input.businessNo)
  const paidOn = validDate(input.paidOn)
  const normalizedApprovalNo = approvalNo(input.approvalNo)
  if (normalizedApprovalNo === null) {
    throw new ValidationError(422, 'INVALID_APPROVAL_NO', 'ERP 승인번호는 비어 있을 수 없습니다.')
  }
  return {
    voucherId,
    businessNo: business.original,
    businessNoNormalized: business.normalized,
    paidOn,
    approvalNo: normalizedApprovalNo,
    total: won(input.total, 'total'),
    taxableSupply: won(input.taxableSupply, 'taxableSupply'),
    exempt: won(input.exempt, 'exempt'),
    vat: won(input.vat, 'vat'),
  }
}

export function parseMonth(value: string | null): string | null {
  if (value === null || value === '') return null
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) {
    throw new ValidationError(422, 'INVALID_MONTH', 'month는 YYYY-MM 형식이어야 합니다.')
  }
  return value
}
