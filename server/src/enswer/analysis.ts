import { normalizeEmployeeNo } from '../normalize.ts'
import type {
  EnswerDataAccess,
  EnswerEmployee,
  EnswerFilters,
  EnswerMetric,
  EnswerProject,
  EnswerReceipt,
  EnswerScope,
  EnswerTable,
  EnswerTableCell,
} from './types.ts'

const NUMBER_FORMAT = new Intl.NumberFormat('ko-KR')

export function formatWon(value: number): string {
  return `${NUMBER_FORMAT.format(value)}원`
}

export function formatSignedWon(delta: number): string {
  if (delta > 0) return `+${formatWon(delta)}`
  if (delta < 0) return `-${formatWon(Math.abs(delta))}`
  return '0원'
}

/** Percentage change from `compare` to `base`, or null when it cannot be calculated. */
export function formatRate(base: number, compare: number): string | null {
  if (!Number.isFinite(base) || !Number.isFinite(compare) || compare === 0) return null
  const rate = Math.round(((base - compare) / compare) * 1000) / 10
  const abs = Math.abs(rate)
  const text = Number.isInteger(abs) ? String(abs) : abs.toFixed(1)
  if (rate > 0) return `+${text}%`
  if (rate < 0) return `-${text}%`
  return `${text}%`
}

export function deltaWord(delta: number): string {
  if (delta > 0) return '증가'
  if (delta < 0) return '감소'
  return '변동 없음'
}

export function koMonthLabel(month: string): string {
  const year = Number(month.slice(0, 4))
  const mon = Number(month.slice(5, 7))
  return `${year}년 ${mon}월`
}

export function monthLabelWithTag(month: string, currentMonth: string): string {
  const label = koMonthLabel(month)
  if (month === currentMonth) return `${label}(이번 달)`
  const prev = new Date(Date.UTC(Number(currentMonth.slice(0, 4)), Number(currentMonth.slice(5, 7)) - 2, 1))
  const prevMonth = `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, '0')}`
  if (month === prevMonth) return `${label}(지난달)`
  return label
}

export function metricLabel(metric: EnswerMetric): string {
  return metric === 'total' ? '총 사용 금액(결제 총액)' : '비용처리 금액(지출)'
}

export function amountValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export type Aggregate = {
  count: number
  totalSum: number
  totalKnown: number
  totalMissing: number
  expenseSum: number
  expenseKnown: number
  expenseMissing: number
}

export function aggregate(receipts: EnswerReceipt[]): Aggregate {
  const result: Aggregate = {
    count: 0,
    totalSum: 0,
    totalKnown: 0,
    totalMissing: 0,
    expenseSum: 0,
    expenseKnown: 0,
    expenseMissing: 0,
  }
  for (const receipt of receipts) {
    if (!receipt) continue
    result.count += 1
    const total = amountValue(receipt.total)
    if (total === null) result.totalMissing += 1
    else {
      result.totalKnown += 1
      result.totalSum += total
    }
    const expense = amountValue(receipt.expenseAmount)
    if (expense === null) result.expenseMissing += 1
    else {
      result.expenseKnown += 1
      result.expenseSum += expense
    }
  }
  return result
}

export function sumOrNull(known: number, sum: number): number | null {
  return known > 0 ? sum : null
}

export type QueryFilters = {
  month?: string
  projectId?: string
  employeeNo?: string
  department?: string
  status?: string | null
  settlementOnly?: boolean | null
}

type EnswerStatusGroup =
  | 'settled'
  | 'submitted'
  | 'returned'
  | 'duplicate_suspect'
  | 'duplicate_confirmed'
  | 'ineligible'

function isSettlementEligibleReceipt(receipt: EnswerReceipt): boolean {
  if (receipt.settlementEligible === false) return false
  if (receipt.duplicateState === 'suspect') return false
  if (receipt.duplicateResolution === 'duplicate') return false
  return true
}

function isSettledReceipt(receipt: EnswerReceipt): boolean {
  return isSettlementEligibleReceipt(receipt) && receipt.workflow?.state === 'approved'
}

function classifyReceiptStatus(receipt: EnswerReceipt): EnswerStatusGroup {
  if (receipt.duplicateResolution === 'duplicate') return 'duplicate_confirmed'
  if (receipt.duplicateState === 'suspect') return 'duplicate_suspect'
  if (!isSettlementEligibleReceipt(receipt)) return 'ineligible'
  if (receipt.workflow?.state === 'approved') return 'settled'
  if (receipt.workflow?.state === 'returned') return 'returned'
  return 'submitted'
}

function parseStatusTokens(raw: string | null | undefined): string[] {
  if (!raw) return []
  const tokens: string[] = []
  const seen = new Set<string>()
  for (const part of raw.split(',')) {
    const token = part.trim().toLowerCase()
    if (!token || seen.has(token)) continue
    seen.add(token)
    tokens.push(token)
  }
  return tokens
}

function matchesStatusTokens(receipt: EnswerReceipt, tokens: string[]): boolean {
  if (tokens.length === 0) return true
  const group = classifyReceiptStatus(receipt)
  for (const token of tokens) {
    switch (token) {
      case 'all':
        return true
      case 'approved':
        if (receipt.workflow?.state === 'approved' && isSettlementEligibleReceipt(receipt)) return true
        break
      case 'submitted':
      case 'pending':
        if (group === 'submitted') return true
        break
      case 'returned':
        if (group === 'returned') return true
        break
      case 'settled':
        if (group === 'settled') return true
        break
      case 'unsettled':
        if (!isSettledReceipt(receipt)) return true
        break
      case 'suspect':
        if (group === 'duplicate_suspect') return true
        break
      case 'confirmed':
        if (group === 'duplicate_confirmed') return true
        break
      case 'duplicate':
        if (group === 'duplicate_suspect' || group === 'duplicate_confirmed') return true
        break
      default:
        break
    }
  }
  return false
}

export function fetchReceipts(data: EnswerDataAccess, scope: EnswerScope, filters: QueryFilters): EnswerReceipt[] {
  const callFilters: EnswerFilters = {}
  if (filters.month) callFilters.month = filters.month
  if (typeof filters.status === 'string' && filters.status.trim()) callFilters.status = filters.status.trim()
  if (filters.settlementOnly === true) callFilters.settlementOnly = true
  if (scope.role === 'employee') {
    // Scope wins over anything else: the data layer is always asked for the session's own employee number only.
    callFilters.employeeNo = normalizeEmployeeNo(scope.employeeNo)
  } else if (filters.employeeNo) {
    callFilters.employeeNo = normalizeEmployeeNo(filters.employeeNo)
  }
  if (scope.role === 'admin' && filters.department) callFilters.department = filters.department
  const listed = data.listReceipts(callFilters)
  if (!Array.isArray(listed)) return []
  const selfNorm = scope.role === 'employee' ? normalizeEmployeeNo(scope.employeeNo) : ''
  return listed.filter((receipt) => {
    if (!receipt || typeof receipt !== 'object') return false
    if (scope.role === 'employee') {
      if (normalizeEmployeeNo(String(receipt.employeeNo ?? '')) !== selfNorm) return false
    } else {
      if (filters.employeeNo && normalizeEmployeeNo(String(receipt.employeeNo ?? '')) !== normalizeEmployeeNo(filters.employeeNo)) {
        return false
      }
      if (filters.department && String(receipt.department ?? '') !== filters.department) return false
    }
    if (filters.month && String(receipt.paidOn ?? '').slice(0, 7) !== filters.month) return false
    if (filters.projectId && (receipt.projectId ?? null) !== filters.projectId) return false
    // An explicit status filter uses the shared settlement classification, so
    // review tokens (suspect/confirmed/duplicate) can select the records that
    // default ENSWER queries exclude as ineligible.
    const statusTokens = parseStatusTokens(filters.status)
    if (statusTokens.length > 0) {
      if (!matchesStatusTokens(receipt, statusTokens)) return false
    } else if (!isSettlementEligibleReceipt(receipt)) {
      return false
    }
    if (filters.settlementOnly === true && !isSettledReceipt(receipt)) return false
    return true
  })
}

export function safeEmployees(data: EnswerDataAccess): EnswerEmployee[] {
  try {
    const listed = typeof data.listEmployees === 'function' ? data.listEmployees() : []
    return Array.isArray(listed) ? listed.filter((item) => item && typeof item.employeeNo === 'string') : []
  } catch {
    return []
  }
}

export function safeProjects(data: EnswerDataAccess): EnswerProject[] {
  try {
    const listed = typeof data.listProjects === 'function' ? data.listProjects() : []
    return Array.isArray(listed) ? listed.filter((item) => item && typeof item.id === 'string') : []
  } catch {
    return []
  }
}

export const UNASSIGNED_PROJECT_ID = '__enswer_unassigned_project__'
export const UNASSIGNED_PROJECT_LABEL = '프로젝트 미지정'

export type GroupStat = {
  key: string
  name: string
  projectId: string | null
  employeeNo: string | null
  department: string | null
  count: number
  totalSum: number
  totalKnown: number
  totalMissing: number
  expenseSum: number
  expenseKnown: number
  expenseMissing: number
}

function emptyGroup(key: string, name: string): GroupStat {
  return {
    key,
    name,
    projectId: null,
    employeeNo: null,
    department: null,
    count: 0,
    totalSum: 0,
    totalKnown: 0,
    totalMissing: 0,
    expenseSum: 0,
    expenseKnown: 0,
    expenseMissing: 0,
  }
}

function addToGroup(group: GroupStat, receipt: EnswerReceipt): void {
  group.count += 1
  const total = amountValue(receipt.total)
  if (total === null) group.totalMissing += 1
  else {
    group.totalKnown += 1
    group.totalSum += total
  }
  const expense = amountValue(receipt.expenseAmount)
  if (expense === null) group.expenseMissing += 1
  else {
    group.expenseKnown += 1
    group.expenseSum += expense
  }
}

export function groupByProject(receipts: EnswerReceipt[], projects: EnswerProject[]): GroupStat[] {
  const names = new Map<string, string>()
  for (const project of projects) {
    if (project && typeof project.id === 'string' && typeof project.name === 'string') names.set(project.id, project.name)
  }
  const groups = new Map<string, GroupStat>()
  for (const receipt of receipts) {
    if (!receipt) continue
    const rawId = typeof receipt.projectId === 'string' && receipt.projectId.trim() ? receipt.projectId.trim() : null
    const key = rawId ?? UNASSIGNED_PROJECT_ID
    const receiptProjectName =
      typeof receipt.projectName === 'string' && receipt.projectName.trim() ? receipt.projectName.trim() : null
    const knownName = rawId === null ? undefined : names.get(rawId)
    let group = groups.get(key)
    if (!group) {
      group = emptyGroup(
        key,
        rawId === null ? UNASSIGNED_PROJECT_LABEL : knownName ?? receiptProjectName ?? rawId,
      )
      group.projectId = rawId
      groups.set(key, group)
    } else if (rawId !== null && !knownName && receiptProjectName && group.name === rawId) {
      // Prefer a later receipt's project name when the first receipt for this
      // unknown project did not carry one.
      group.name = receiptProjectName
    }
    addToGroup(group, receipt)
  }
  return [...groups.values()]
}

export function groupByDepartment(receipts: EnswerReceipt[]): GroupStat[] {
  const groups = new Map<string, GroupStat>()
  for (const receipt of receipts) {
    if (!receipt) continue
    const raw = typeof receipt.department === 'string' ? receipt.department.trim() : ''
    const label = raw || '부서 미지정'
    let group = groups.get(label)
    if (!group) {
      group = emptyGroup(label, label)
      group.department = raw || null
      groups.set(label, group)
    }
    addToGroup(group, receipt)
  }
  return [...groups.values()]
}

export function groupByEmployee(receipts: EnswerReceipt[], employees: EnswerEmployee[]): GroupStat[] {
  const directory = new Map<string, EnswerEmployee>()
  for (const employee of employees) {
    if (employee && typeof employee.employeeNo === 'string') directory.set(normalizeEmployeeNo(employee.employeeNo), employee)
  }
  const groups = new Map<string, GroupStat>()
  for (const receipt of receipts) {
    if (!receipt) continue
    const rawNo = typeof receipt.employeeNo === 'string' ? receipt.employeeNo : ''
    const key = normalizeEmployeeNo(rawNo) || rawNo || '사원 미지정'
    let group = groups.get(key)
    if (!group) {
      const known = directory.get(key)
      const name = known?.name ?? (typeof receipt.employeeName === 'string' && receipt.employeeName ? receipt.employeeName : rawNo || '사원 미지정')
      group = emptyGroup(key, name)
      group.employeeNo = known?.employeeNo ?? (rawNo || null)
      group.department =
        known?.department ?? (typeof receipt.department === 'string' && receipt.department ? receipt.department : null)
      groups.set(key, group)
    }
    addToGroup(group, receipt)
  }
  return [...groups.values()]
}

export function groupKnown(group: GroupStat, metric: EnswerMetric): number {
  return metric === 'total' ? group.totalKnown : group.expenseKnown
}

export function groupSum(group: GroupStat, metric: EnswerMetric): number {
  return metric === 'total' ? group.totalSum : group.expenseSum
}

export function groupMetricText(group: GroupStat, metric: EnswerMetric): string {
  return groupKnown(group, metric) === 0 ? '미인식' : formatWon(groupSum(group, metric))
}

/** Amount-descending, then count-descending, then name ascending. Groups without known amounts go last. */
export function sortGroups(groups: GroupStat[], metric: EnswerMetric): GroupStat[] {
  return [...groups].sort((a, b) => {
    const aHas = groupKnown(a, metric) > 0 ? 1 : 0
    const bHas = groupKnown(b, metric) > 0 ? 1 : 0
    if (aHas !== bHas) return bHas - aHas
    if (aHas === 1) {
      const diff = groupSum(b, metric) - groupSum(a, metric)
      if (diff !== 0) return diff
    }
    if (a.count !== b.count) return b.count - a.count
    return a.name.localeCompare(b.name, 'ko')
  })
}

export function aggregateText(agg: Aggregate, metric: EnswerMetric): string {
  const known = metric === 'total' ? agg.totalKnown : agg.expenseKnown
  const sum = metric === 'total' ? agg.totalSum : agg.expenseSum
  return known === 0 ? '미인식' : formatWon(sum)
}

export function filterDescription(
  filters: { projectId?: string; department?: string; employeeNo?: string },
  employees: EnswerEmployee[],
  projects: EnswerProject[],
): string {
  const parts: string[] = []
  if (filters.department) parts.push(filters.department)
  if (filters.employeeNo) {
    const direct = employees.find(
      (employee) => employee && normalizeEmployeeNo(employee.employeeNo) === normalizeEmployeeNo(filters.employeeNo as string),
    )
    parts.push(direct ? `${direct.name}(${direct.employeeNo})` : filters.employeeNo)
  }
  if (filters.projectId) {
    const project = projects.find((item) => item && item.id === filters.projectId)
    parts.push(project ? project.name : filters.projectId)
  }
  return parts.length > 0 ? `${parts.join(' ')} ` : ''
}

export function tableCellText(value: EnswerTableCell): string {
  return value === null || value === undefined ? '—' : String(value)
}

export function makeTable(
  title: string,
  columns: string[],
  rows: EnswerTableCell[][],
  note?: string,
): EnswerTable {
  const table: EnswerTable = { title, columns, rows }
  if (note) table.note = note
  return table
}
