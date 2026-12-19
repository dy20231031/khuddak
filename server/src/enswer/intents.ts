import { normalizeEmployeeNo } from '../normalize.ts'
import type {
  EnswerContext,
  EnswerEmployee,
  EnswerGroupBy,
  EnswerMetric,
  EnswerProject,
  EnswerScope,
} from './types.ts'

export const MAX_QUESTION_LENGTH = 500

const KO_MONTH = '(?:0?[1-9]|1[0-2])'
const NUM_MONTH_RE = new RegExp(
  `(\\d{4})\\s*년\\s*(${KO_MONTH})\\s*월|(\\d{4})\\s*[-./]\\s*(${KO_MONTH})(?![-\\d])|(\\d{1,2})\\s*월`,
  'g',
)
const RELATIVE_MONTH_RE =
  /(이번\s*달|이번달|이번\s*월|금월|현재\s*달|지난\s*달|지난달|저번\s*달|저번달|전\s*월|previous\s*month|last\s*month)/gi
const DELIVERY_WORD_RE = /(^|[\s,.?!])(전달)(?=$|[\s,.?!]|은|는|이|가|의|에|로|과|와|도|보다|대비|별|마다)/g
const COMPARE_MARKER_RE = /(비교|대비|보다|증감|차이|늘었|줄었|늘어|줄어|늘고|줄고|vs\.?|versus|compare)/i

const GROUP_SUFFIX =
  '(?:별로|별|마다|기준|단위|그룹|로\\s*(?:나누|나눠|나눈|묶|집계|정리|구분))'
const PROJECT_GROUP_RE = new RegExp(`프로젝트\\s*${GROUP_SUFFIX}`)
const DEPARTMENT_GROUP_RE = new RegExp(`(?:부서|팀|조직)\\s*${GROUP_SUFFIX}`)
const EMPLOYEE_GROUP_RE = new RegExp(`(?:사원|직원|사람|성명|담당자)\\s*${GROUP_SUFFIX}`)
const EMPLOYEE_GROUP_ALT_RE = /(?:누가|누구|어느\s*사원|어느\s*직원)/

const ERP_RE = /(erp|이알피|불일치|대조|대사)/i
const ERP_REVIEW_RE = /(미검토|검토\s*결과)/i
const ERP_NEEDS_CHECK_RE = /확인\s*필요/
const SUPERLATIVE_RE = /(가장|제일|최대|최고|최다|많이|많은|큰|높은|1위|탑|top|으뜸)/
const PENDING_RE =
  /(아직|미처리|처리되지|처리가?\s*필요|처리할|대기|반려|보완|워크플로|workflow|pending|submitted|returned|제출\s*(?:중|된|한|해야)|검토\s*(?:중|할|가?\s*필요)|확인\s*(?:이\s*)?필요|승인\s*(?:대기|전|이?\s*필요|되지|해야))/
const DATA_CUE_RE =
  /(지출|사용|썼|쓴|쓰|결제|금액|합계|총액|비용|요약|정리|통계|얼마|내역|현황|소비|비용처리)/

const GENERIC_PROJECT_TOKENS = new Set([
  '프로젝트',
  'project',
  'projects',
  '합성',
  '테스트',
  'test',
  '샘플',
  'sample',
  '데모',
  'demo',
])

const VALID_INTENTS = new Set([
  'monthly_summary',
  'month_compare',
  'project_breakdown',
  'department_breakdown',
  'employee_breakdown',
  'top_project',
  'pending_receipts',
  'erp_status',
])

const FILLER_TOKENS = new Set([
  '그럼',
  '그러면',
  '그럼요',
  '그런데',
  '그리고',
  '그건',
  '그거',
  '그것',
  '그',
  '이번엔',
  '이번에는',
  '다시',
  '또',
  '또는',
  '다음은',
  '다음',
  '은',
  '는',
  '이',
  '가',
  '을',
  '를',
  '에',
  '에서',
  '에선',
  '에서는',
  '로',
  '으로',
  '로는',
  '으로는',
  '도',
  '만',
  '좀',
  '요',
  '어때',
  '어때요',
  '보여줘',
  '보여주세요',
  '보여줄래',
  '보여',
  '알려줘',
  '알려주세요',
  '알려줄래',
  '알려',
  '부탁해',
  '부탁해요',
  '해줘',
  '줘',
  '주세요',
  '돼',
  '되나요',
  '되지',
  '됐어',
  '되었어',
  '됐나요',
  '해주세요',
  '해요',
  '할래',
  '집계해줘',
  '정리해줘',
  '비교해줘',
  '대해서',
  '대해',
  '관한',
  '관해서',
  '기준으로',
  '기준',
  '쪽',
  '건',
  '거',
  '게',
  '수',
  '있어',
  '있나요',
  '있어요',
  '있을까',
  '될까',
  '일까',
  '이야',
  '이지',
  '인가요',
  '인가',
  '야',
  '지',
  '까',
  '별',
  '별로',
  '마다',
  '는지',
  '은지',
  '이랑',
  '랑',
  '과',
  '와',
  '로도',
  '으로도',
])

const COMPARE_STRIP_RE =
  /(?:과|와|이랑|랑)\s*비교(?:하면|해서|해|한|해요|할\s*때|했을\s*때)?|(?:보다|대비|에\s*비해|에\s*비하면)|비교(?:하면|해서|해|한|해요|했을\s*때)?|대비(?:하면|해|한|해요)?|증감|차이|vs\.?|versus|compare/gi
const CUE_STRIP_RE =
  /(총\s*사용(?:\s*금액)?|총액|결제(?:\s*총액)?|금액|비용처리(?:\s*금액)?|지출|사용|썼어|썼지|쓴|쓰|합계|요약|정리|통계|얼마(?:나|야|였지|인가|에요)?|현황|내역|소비|승인\s*금액)/gi
const GROUP_WORD_RE = /프로젝트|부서|사원|직원|사람|성명|담당자|팀|조직/g

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

export function isMonthString(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value)
}

export function currentKstMonth(getNow?: () => Date): string {
  let base = new Date()
  if (typeof getNow === 'function') {
    try {
      const provided = getNow()
      if (provided instanceof Date && Number.isFinite(provided.getTime())) base = provided
      else if (typeof provided === 'string' || typeof provided === 'number') {
        const parsed = new Date(provided)
        if (Number.isFinite(parsed.getTime())) base = parsed
      }
    } catch {
      // fall through to the system clock
    }
  }
  // Shift the absolute instant by +9h and read UTC parts: that is the KST calendar.
  const kst = new Date(base.getTime() + 9 * 60 * 60 * 1000)
  return `${kst.getUTCFullYear()}-${pad2(kst.getUTCMonth() + 1)}`
}

export function shiftMonth(month: string, delta: number): string {
  const year = Number(month.slice(0, 4))
  const mon = Number(month.slice(5, 7))
  const shifted = new Date(Date.UTC(year, mon - 1 + delta, 1))
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}`
}

export type ParsedPeriod = {
  months: string[]
  hasPeriod: boolean
  compareMode: boolean
  month?: string
  compareMonth?: string
}

type MonthHit = { index: number; month: string }

/** Bind a relative year before interpreting an otherwise bare month. */
export function resolvePeriod(question: string, currentMonth: string): string | null {
  const year = Number(currentMonth.slice(0, 4))
  const offsets: Record<string, number> = { 재작년: -2, 작년: -1, 지난해: -1, 전년: -1, 올해: 0, 금년: 0, 내년: 1 }
  const text = question.replace(/(재작년|작년|지난해|전년|올해|금년|내년)\s*(?=\d+\s*월)/g,
    (_, token: string) => String(year + offsets[token]) + '년 ')
  // Never let a malformed date or unsupported range silently fall back to this month.
  for (const hit of text.matchAll(/(\d+)\s*월|\d{4}\s*[-./]\s*(\d+)/g)) {
    if (!/^(?:0?[1-9]|1[0-2])$/.test(hit[1] ?? hit[2])) return null
  }
  if (/작년|지난해|전년|올해|금년|내년|\d+\s*년(?!\s*\d+\s*월)|\d+\s*월\s*\d+\s*일|\d{4}[-./]\d+[-./]\d+/.test(text)) return null
  if (/(?:월|달|\d)\s*(?:부터|까지|~|∼)|(?:최근|지난)\s*\d+\s*개월|분기|다음\s*달|지지난\s*달/.test(text)) return null
  const hits = collectMonthHits(text, currentMonth)
  if (hits.length > 2 || (hits.length === 2 && !COMPARE_MARKER_RE.test(text))) return null
  return text
}

function collectMonthHits(question: string, currentMonth: string): MonthHit[] {
  const hits: MonthHit[] = []
  const curYear = Number(currentMonth.slice(0, 4))
  const curMon = Number(currentMonth.slice(5, 7))
  const prevMonth = shiftMonth(currentMonth, -1)
  const monthRe = new RegExp(NUM_MONTH_RE.source, 'g')
  let match: RegExpExecArray | null
  while ((match = monthRe.exec(question)) !== null) {
    let year: number
    let mon: number
    if (match[1]) {
      year = Number(match[1])
      mon = Number(match[2])
    } else if (match[3]) {
      year = Number(match[3])
      mon = Number(match[4])
    } else {
      mon = Number(match[5])
      // A bare "11월" means the most recent such month: same year if not in the future.
      year = mon <= curMon ? curYear : curYear - 1
    }
    if (Number.isFinite(year) && mon >= 1 && mon <= 12) {
      hits.push({ index: match.index, month: `${year}-${pad2(mon)}` })
    }
    if (match[0].length === 0) monthRe.lastIndex += 1
  }
  const relRe = new RegExp(RELATIVE_MONTH_RE.source, 'gi')
  while ((match = relRe.exec(question)) !== null) {
    const token = match[1].toLowerCase()
    const isPrevious = /(지난|저번|전\s*월|last|previous)/.test(token)
    hits.push({ index: match.index, month: isPrevious ? prevMonth : currentMonth })
  }
  const deliveryRe = new RegExp(DELIVERY_WORD_RE.source, 'g')
  while ((match = deliveryRe.exec(question)) !== null) {
    hits.push({ index: match.index + match[1].length, month: prevMonth })
  }
  hits.sort((a, b) => a.index - b.index)
  return hits
}

export function parsePeriod(question: string, currentMonth: string): ParsedPeriod {
  const current = isMonthString(currentMonth) ? currentMonth : currentKstMonth()
  const prevMonth = shiftMonth(current, -1)
  const hits = collectMonthHits(question, current)
  const months: string[] = []
  for (const hit of hits) if (!months.includes(hit.month)) months.push(hit.month)
  const compareMarker = COMPARE_MARKER_RE.test(question)
  const result: ParsedPeriod = { months, hasPeriod: months.length > 0, compareMode: false }
  if (months.length >= 2) {
    result.compareMode = true
    if (months.includes(current) && months.includes(prevMonth)) {
      result.month = current
      result.compareMonth = prevMonth
    } else {
      result.month = months[0]
      result.compareMonth = months[1]
    }
  } else if (months.length === 1) {
    const only = months[0]
    if (compareMarker && only === prevMonth) {
      // "지난달과 비교" / "전월 대비" without another month: base is this month, compare is last month.
      result.compareMode = true
      result.month = current
      result.compareMonth = only
    } else {
      result.month = only
    }
  }
  return result
}

export function detectGroupBy(question: string): EnswerGroupBy | undefined {
  const candidates: Array<{ index: number; group: EnswerGroupBy }> = []
  const project = PROJECT_GROUP_RE.exec(question)
  if (project) candidates.push({ index: project.index, group: 'project' })
  const department = DEPARTMENT_GROUP_RE.exec(question)
  if (department) candidates.push({ index: department.index, group: 'department' })
  const employee = EMPLOYEE_GROUP_RE.exec(question)
  if (employee) candidates.push({ index: employee.index, group: 'employee' })
  const employeeAlt = EMPLOYEE_GROUP_ALT_RE.exec(question)
  if (employeeAlt) candidates.push({ index: employeeAlt.index, group: 'employee' })
  if (candidates.length === 0) return undefined
  candidates.sort((a, b) => a.index - b.index)
  return candidates[0].group
}

export type DetectedIntent = { intent: string; groupBy: EnswerGroupBy }

export function detectIntent(question: string): DetectedIntent | null {
  if (ERP_RE.test(question) || ERP_REVIEW_RE.test(question)) return { intent: 'erp_status', groupBy: 'none' }
  // "확인 필요 건수" is an ERP review question; "확인이 필요한 영수증" is receipt workflow work.
  if (ERP_NEEDS_CHECK_RE.test(question) && !/영수증/.test(question)) {
    return { intent: 'erp_status', groupBy: 'none' }
  }
  if (/프로젝트/.test(question) && SUPERLATIVE_RE.test(question)) {
    return { intent: 'top_project', groupBy: 'project' }
  }
  if (PENDING_RE.test(question)) return { intent: 'pending_receipts', groupBy: 'workflow' }
  const group = detectGroupBy(question)
  if (group === 'project') return { intent: 'project_breakdown', groupBy: 'project' }
  if (group === 'department') return { intent: 'department_breakdown', groupBy: 'department' }
  if (group === 'employee') return { intent: 'employee_breakdown', groupBy: 'employee' }
  if (DATA_CUE_RE.test(question)) return { intent: 'monthly_summary', groupBy: 'none' }
  return null
}

export function detectMetricMention(question: string): EnswerMetric | undefined {
  const wantsTotal = /(총\s*사용|총액|결제\s*총액|결제|total|승인\s*금액|승인금액)/i.test(question)
  const wantsExpense = /(비용처리|지출|expense|실\s*사용)/i.test(question)
  if (wantsTotal && !wantsExpense) return 'total'
  if (wantsExpense && !wantsTotal) return 'expense'
  return undefined
}

export function normalizeScope(raw: EnswerScope | null | undefined): EnswerScope {
  if (raw && typeof raw === 'object' && (raw as { role?: unknown }).role === 'admin') return { role: 'admin' }
  const employeeNo =
    raw && typeof raw === 'object' && typeof (raw as { employeeNo?: unknown }).employeeNo === 'string'
      ? (raw as { employeeNo: string }).employeeNo
      : ''
  // Least privilege: anything that is not an explicit admin scope is an employee scope.
  return { role: 'employee', employeeNo }
}

export function sanitizeContext(raw: unknown): EnswerContext | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const value = raw as Record<string, unknown>
  if (typeof value.intent !== 'string' || !VALID_INTENTS.has(value.intent)) return null
  const ctx: EnswerContext = { intent: value.intent }
  if (
    typeof value.groupBy === 'string' &&
    ['project', 'department', 'employee', 'workflow', 'none'].includes(value.groupBy)
  ) {
    ctx.groupBy = value.groupBy as EnswerGroupBy
  }
  if (isMonthString(value.month)) ctx.month = value.month
  if (isMonthString(value.compareMonth)) ctx.compareMonth = value.compareMonth
  if (value.metric === 'expense' || value.metric === 'total') ctx.metric = value.metric
  if (typeof value.projectId === 'string' && value.projectId.trim().length <= 64) {
    const trimmed = value.projectId.trim()
    if (trimmed) ctx.projectId = trimmed
  }
  if (typeof value.employeeNo === 'string' && value.employeeNo.trim().length <= 64) {
    const trimmed = value.employeeNo.trim()
    if (trimmed) ctx.employeeNo = trimmed
  }
  if (typeof value.department === 'string' && value.department.trim().length <= 64) {
    const trimmed = value.department.trim()
    if (trimmed) ctx.department = trimmed
  }
  return ctx
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function findProjectInQuestion(question: string, projects: EnswerProject[]): EnswerProject | undefined {
  const lower = question.normalize('NFKC').toLowerCase()
  const compact = lower.replace(/\s+/g, '')
  let best: { project: EnswerProject; score: number } | undefined
  for (const project of projects) {
    if (!project || typeof project.id !== 'string' || typeof project.name !== 'string') continue
    const id = project.id.toLowerCase()
    const name = project.name.toLowerCase()
    const nameCompact = name.replace(/\s+/g, '')
    let score = 0
    if (id.length >= 3 && lower.includes(id)) score = Math.max(score, id.length + 100)
    if (name.length >= 2 && (lower.includes(name) || (nameCompact.length >= 2 && compact.includes(nameCompact)))) {
      score = Math.max(score, name.length + 50)
    }
    if (score === 0) {
      for (const token of name.split(/\s+/)) {
        if (token.length < 2 || GENERIC_PROJECT_TOKENS.has(token)) continue
        if (lower.includes(token)) {
          score = Math.max(score, token.length)
          break
        }
      }
    }
    if (score > 0 && (!best || score > best.score)) best = { project, score }
  }
  return best?.project
}

export function findEmployeeInQuestion(question: string, employees: EnswerEmployee[]): EnswerEmployee | undefined {
  const lower = question.normalize('NFKC').toLowerCase()
  const compact = lower.replace(/\s+/g, '')
  let best: { employee: EnswerEmployee; score: number } | undefined
  for (const employee of employees) {
    if (!employee) continue
    const rawNo = String(employee.employeeNo ?? '')
    const no = rawNo.toLowerCase()
    const noNorm = normalizeEmployeeNo(rawNo).toLowerCase()
    const name = String(employee.name ?? '').toLowerCase()
    const nameCompact = name.replace(/\s+/g, '')
    let score = 0
    if (no.length >= 2) {
      if (/^\d+$/.test(no)) {
        const re = new RegExp(`(?<![\\d-])${escapeRegExp(no)}(?![\\d-])`)
        if (re.test(lower)) score = Math.max(score, no.length + 100)
      } else if (lower.includes(no) || (noNorm.length >= 2 && compact.includes(noNorm))) {
        score = Math.max(score, no.length + 100)
      }
    }
    if (name.length >= 2 && (lower.includes(name) || (nameCompact.length >= 2 && compact.includes(nameCompact)))) {
      score = Math.max(score, name.length + 50)
    }
    if (score > 0 && (!best || score > best.score)) best = { employee, score }
  }
  return best?.employee
}

export function findDepartmentInQuestion(question: string, employees: EnswerEmployee[]): string | undefined {
  const text = question.normalize('NFKC')
  const lower = text.toLowerCase()
  const departments = new Set<string>()
  for (const employee of employees) {
    if (employee && typeof employee.department === 'string' && employee.department.trim()) {
      departments.add(employee.department.trim())
    }
  }
  let best: string | undefined
  for (const department of departments) {
    if (lower.includes(department.toLowerCase()) && (!best || department.length > best.length)) best = department
  }
  return best
}

export type QuestionFilters = { projectId?: string; department?: string; employeeNo?: string }

export function extractQuestionFilters(
  question: string,
  scope: EnswerScope,
  employees: EnswerEmployee[],
  projects: EnswerProject[],
): QuestionFilters {
  const project = findProjectInQuestion(question, projects)
  if (scope.role === 'employee') {
    // Employees may narrow their own receipts by project, but never by another employee or department.
    return project ? { projectId: project.id } : {}
  }
  const employee = findEmployeeInQuestion(question, employees)
  const department = findDepartmentInQuestion(question, employees)
  const filters: QuestionFilters = {}
  if (project) filters.projectId = project.id
  if (employee) filters.employeeNo = employee.employeeNo
  if (department) filters.department = department
  return filters
}

function mentionsEmployee(question: string, employee: EnswerEmployee): boolean {
  const lower = question.normalize('NFKC').toLowerCase()
  const compact = lower.replace(/\s+/g, '')
  const rawNo = String(employee.employeeNo ?? '')
  const no = rawNo.toLowerCase()
  const noNorm = normalizeEmployeeNo(rawNo).toLowerCase()
  if (no.length >= 2) {
    if (/^\d+$/.test(no)) {
      const re = new RegExp(`(?<![\\d-])${escapeRegExp(no)}(?![\\d-])`)
      if (re.test(lower)) return true
    } else if (lower.includes(no) || (noNorm.length >= 2 && compact.includes(noNorm))) {
      return true
    }
  }
  const name = String(employee.name ?? '').toLowerCase()
  const nameCompact = name.replace(/\s+/g, '')
  if (name.length >= 2 && (lower.includes(name) || (nameCompact.length >= 2 && compact.includes(nameCompact)))) return true
  return false
}

export function violatesEmployeeScope(
  question: string,
  selfEmployeeNo: string,
  employees: EnswerEmployee[],
): boolean {
  const text = question.normalize('NFKC')
  const selfNorm = normalizeEmployeeNo(selfEmployeeNo)
  for (const employee of employees) {
    if (!employee) continue
    if (normalizeEmployeeNo(String(employee.employeeNo ?? '')) === selfNorm) continue
    if (mentionsEmployee(text, employee)) return true
  }
  // Unknown employee-number-looking tokens are treated as an attempt to name another employee.
  const idTokens = text.match(/(?<![A-Za-z0-9-])(?:[A-Za-z]-\d{2,}|[A-Za-z]\d{3,})(?![A-Za-z0-9-])/g) ?? []
  for (const token of idTokens) {
    if (normalizeEmployeeNo(token) !== selfNorm) return true
  }
  if (/(다른\s*(?:사원|직원|사람|부서|팀)|타인|타\s*(?:사원|직원|부서|팀)|관리자|전사|회사\s*전체|조직\s*전체)/.test(text)) {
    return true
  }
  if (/(?:부서|사원|직원|팀|조직|성명|사람)\s*(?:별로|별|마다|기준|단위)/.test(text)) return true
  if (/전체|모든\s*(?:사원|직원)/.test(text) && !/(?:^|\s)(?:내가|내|본인|제|나의|저의)(?:\s|의|전체)/.test(text)) return true
  // Even the user's own department is a group request, never a synonym for "my receipts".
  return /부서|우리\s*팀|소속\s*팀|팀원|조직|(?:^|\s)팀(?:\s|의|은|이|만|$)/.test(text) || !!findDepartmentInQuestion(text, employees)
}

export type ResidualOptions = {
  employees: EnswerEmployee[]
  projects: EnswerProject[]
  currentMonth?: string
}

/** Returns the part of the question that is not a period/group/filter/metric/filler phrase. */
export function residualText(question: string, options: ResidualOptions): string {
  let text = question.normalize('NFKC')
  const terms: string[] = []
  for (const project of options.projects) {
    if (!project) continue
    if (typeof project.id === 'string' && project.id.length >= 2) terms.push(project.id)
    if (typeof project.name === 'string' && project.name.length >= 2) {
      terms.push(project.name)
      for (const token of project.name.split(/\s+/)) {
        if (token.length >= 2 && !GENERIC_PROJECT_TOKENS.has(token.toLowerCase())) terms.push(token)
      }
    }
  }
  for (const employee of options.employees) {
    if (!employee) continue
    if (typeof employee.employeeNo === 'string' && employee.employeeNo.length >= 2) terms.push(employee.employeeNo)
    if (employee.employeeNo) terms.push(normalizeEmployeeNo(employee.employeeNo))
    if (typeof employee.name === 'string' && employee.name.length >= 2) terms.push(employee.name)
    if (typeof employee.department === 'string' && employee.department.length >= 2) terms.push(employee.department)
  }
  terms.sort((a, b) => b.length - a.length)
  for (const term of terms) {
    if (term) text = text.replace(new RegExp(escapeRegExp(term).replace(/ +/g, '\\s*'), 'gi'), ' ')
  }
  text = text.replace(new RegExp(NUM_MONTH_RE.source, 'g'), ' ')
  text = text.replace(new RegExp(RELATIVE_MONTH_RE.source, 'gi'), ' ')
  text = text.replace(new RegExp(DELIVERY_WORD_RE.source, 'g'), ' ')
  text = text.replace(new RegExp(PROJECT_GROUP_RE.source, 'g'), ' ')
  text = text.replace(new RegExp(DEPARTMENT_GROUP_RE.source, 'g'), ' ')
  text = text.replace(new RegExp(EMPLOYEE_GROUP_RE.source, 'g'), ' ')
  text = text.replace(new RegExp(EMPLOYEE_GROUP_ALT_RE.source, 'g'), ' ')
  text = text.replace(new RegExp(COMPARE_STRIP_RE.source, 'gi'), ' ')
  text = text.replace(new RegExp(CUE_STRIP_RE.source, 'gi'), ' ')
  text = text.replace(new RegExp(GROUP_WORD_RE.source, 'g'), ' ')
  const tokens = text
    .split(/[\s,?!.~·]+/)
    .map((token) => token.trim())
    .filter(Boolean)
  return tokens.filter((token) => !FILLER_TOKENS.has(token)).join(' ')
}

export function groupToBreakdownIntent(groupBy: EnswerGroupBy): string {
  if (groupBy === 'project') return 'project_breakdown'
  if (groupBy === 'department') return 'department_breakdown'
  if (groupBy === 'employee') return 'employee_breakdown'
  if (groupBy === 'workflow') return 'pending_receipts'
  return 'monthly_summary'
}

/** The planner supports one entity of each kind, without exclusions or status subsets. */
export function clarifyConditions(
  question: string,
  residual: string,
  scope: EnswerScope,
  employees: EnswerEmployee[],
  projects: EnswerProject[],
  intent?: string,
): string | null {
  if (/제외|빼고|빼면|빼서|뺀|말고|제하고|아닌/.test(question)) {
    return '제외 조건을 적용할 수 없어요. 포함할 대상 한 곳을 지정해 주세요.'
  }
  // The ERP column name 승인금액 refers to card payments, including receipts awaiting review.
  // Don't silently substitute that metric for an ambiguous request about approvals.
  if (/미\s*승인|승인\s+금액|승인\s*액/.test(question)) {
    const review = scope.role === 'admin'
      ? '관리자가 승인한 합계는 월별 집계의 ‘실제 정산 대상’에서 확인하세요.'
      : '관리자 승인 여부는 내 영수증의 ‘승인 완료’에서 확인하세요.'
    return review + ' 카드 결제 합계를 보려면 ‘이번 달 결제 총액’으로 물어봐 주세요.'
  }
  if (/승인(?!\s*(?:금액|액))|보완|반려|재제출|제출\s*(?:완료|된|한|대기|중)|처리\s*완료|approved|returned|submitted/i.test(question)) {
    return '개별 처리 상태로 한정할 수 없어요. 전체 사용 금액이나 처리가 필요한 영수증으로 물어봐 주세요.'
  }
  const target = '대상을 한 가지로 확인하기 어려워요. 등록된 사번, 부서명 또는 프로젝트명을 하나씩 지정해 주세요.'
  if (scope.role === 'admin' && /(?:^|\s)(내|나의|내가|본인|저의|제)(?:\s|$)/.test(residual)) return target
  const departments = new Set(employees.map(e => e.department).filter(d => d && question.toLowerCase().includes(d.toLowerCase())))
  if (departments.size > 1 || employees.filter(e => mentionsEmployee(question, e)).length > 1 ||
      projects.filter(p => findProjectInQuestion(question, [p])).length > 1) return target
  if (!intent || intent === 'erp_status') return null
  if (!departments.size && /부서|우리\s*팀|소속\s*팀/.test(question) &&
      !DEPARTMENT_GROUP_RE.test(question) && !/전체|모든/.test(question)) return target
  // A name or identifier left after removing periods, known filters and request wording
  // cannot be silently discarded. Otherwise a narrow request can return a company total.
  const general = /^(?:각|전체|전사|본인|저의|내|내가|나의|제|모든|전부|총합?|한|한번|했어|했는지|했나요|했지|한거|영수증|사번|님|건수|기록|돈|가장|제일|많은|많이|최대|최다|최고|높은|큰|누구|실|비용|등록한|등록된|순위)(?:은|는|이|가|을|를|의|만|도|요|으로)?$/
  const pending = /^(?:아직|미처리|처리되지|않은|처리할|처리가?|필요한?|대기|미결|몇|수|건이야|건인가요|남은|있어|pending)(?:은|는|이|가|을|를|의|만|도|요)?$/i
  if (residual.split(/\s+/).some(word => word && !general.test(word) &&
      !(intent === 'pending_receipts' && pending.test(word)))) return target
  return null
}
