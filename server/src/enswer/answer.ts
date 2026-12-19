import { normalizeEmployeeNo } from '../normalize.ts'
import {
  aggregate,
  aggregateText,
  amountValue,
  deltaWord,
  fetchReceipts,
  filterDescription,
  formatRate,
  formatSignedWon,
  formatWon,
  groupByDepartment,
  groupByEmployee,
  groupByProject,
  groupKnown,
  groupMetricText,
  groupSum,
  koMonthLabel,
  makeTable,
  metricLabel,
  monthLabelWithTag,
  safeEmployees,
  safeProjects,
  sortGroups,
  sumOrNull,
  UNASSIGNED_PROJECT_ID,
  type Aggregate,
  type GroupStat,
} from './analysis.ts'
import {
  clarifyConditions,
  currentKstMonth,
  detectGroupBy,
  detectIntent,
  detectMetricMention,
  extractQuestionFilters,
  groupToBreakdownIntent,
  MAX_QUESTION_LENGTH,
  normalizeScope,
  parsePeriod,
  resolvePeriod,
  residualText,
  sanitizeContext,
  shiftMonth,
  violatesEmployeeScope,
} from './intents.ts'
import { enswerSuggestions } from './suggestions.ts'
import type {
  EnswerAnswerContext,
  EnswerAnswerProvider,
  EnswerAskInput,
  EnswerContext,
  EnswerDataAccess,
  EnswerEmployee,
  EnswerErpSummary,
  EnswerGroupBy,
  EnswerMetric,
  EnswerProject,
  EnswerReceipt,
  EnswerReply,
  EnswerReplyFilters,
  EnswerScope,
  EnswerSummaryCard,
  EnswerTable,
  EnswerTableCell,
  EnswerWorkflowState,
} from './types.ts'

const SCOPE_DENIED_ANSWER =
  '사원 계정으로는 본인의 사용 내역만 조회할 수 있어요. 다른 사원·전체·부서별 내역은 관리자만 볼 수 있습니다.'
const ERP_DENIED_ANSWER = 'ERP 대조 결과는 관리자만 조회할 수 있어요.'
const PROVIDER_ERROR_ANSWER = '답변을 생성하지 못했습니다. 잠시 후 다시 시도해 주세요.'
const DATA_ERROR_ANSWER = '조회 중 문제가 발생했어요. 잠시 후 다시 시도해 주세요.'

type Plan = {
  intent: string
  groupBy: EnswerGroupBy
  month?: string
  compareMonth?: string
  projectId?: string
  department?: string
  employeeNo?: string
  metric: EnswerMetric
  hasUserFilter: boolean
}

function clarifyReply(intent: string, answer: string, suggestions: string[]): EnswerReply {
  return { kind: 'clarify', intent, answer, suggestions }
}

function errorReply(intent: string, answer: string, suggestions: string[]): EnswerReply {
  return { kind: 'error', intent, answer, suggestions }
}

/**
 * Refusals stay data-free, but the data layer still only ever sees the session's own employee number.
 * This keeps the "employeeNo filter is always the session employee" invariant observable even on denial.
 */
function probeOwnScope(data: EnswerDataAccess, scope: EnswerScope): void {
  if (scope.role !== 'employee') return
  try {
    data.listReceipts({ employeeNo: normalizeEmployeeNo(scope.employeeNo) })
  } catch {
    // A refusal must not depend on the data layer being available.
  }
}

function replyFiltersFor(scope: EnswerScope, plan: Plan): EnswerReplyFilters {
  const filters: EnswerReplyFilters = {}
  if (plan.month) filters.month = plan.month
  if (plan.compareMonth) filters.compareMonth = plan.compareMonth
  if (plan.projectId) filters.projectId = plan.projectId
  if (scope.role === 'admin') {
    if (plan.department) filters.department = plan.department
    if (plan.employeeNo) filters.employeeNo = plan.employeeNo
  } else if (scope.employeeNo) {
    filters.employeeNo = scope.employeeNo
  }
  return filters
}

function contextFor(scope: EnswerScope, plan: Plan): EnswerContext {
  const ctx: EnswerContext = { intent: plan.intent, groupBy: plan.groupBy, metric: plan.metric }
  if (plan.month) ctx.month = plan.month
  if (plan.compareMonth) ctx.compareMonth = plan.compareMonth
  if (plan.projectId) ctx.projectId = plan.projectId
  if (scope.role === 'admin') {
    if (plan.department) ctx.department = plan.department
    if (plan.employeeNo) ctx.employeeNo = plan.employeeNo
  }
  return ctx
}

function descriptionFilters(scope: EnswerScope, plan: Plan): { projectId?: string; department?: string; employeeNo?: string } {
  return {
    projectId: plan.projectId,
    department: scope.role === 'admin' ? plan.department : undefined,
    employeeNo: scope.role === 'admin' ? plan.employeeNo : undefined,
  }
}

function subjectPrefix(
  month: string | null | undefined,
  scope: EnswerScope,
  plan: Plan,
  employees: EnswerEmployee[],
  projects: EnswerProject[],
): string {
  const desc = filterDescription(descriptionFilters(scope, plan), employees, projects).trim()
  const parts = [month ? koMonthLabel(month) : '', desc].filter(Boolean)
  return parts.length > 0 ? `${parts.join(' ')} ` : ''
}

function queryFiltersFor(plan: Plan): { projectId?: string; department?: string; employeeNo?: string } {
  return { projectId: plan.projectId, department: plan.department, employeeNo: plan.employeeNo }
}

function groupFact(group: GroupStat): Record<string, unknown> {
  return {
    key: group.key,
    name: group.name,
    projectId: group.projectId,
    employeeNo: group.employeeNo,
    department: group.department,
    count: group.count,
    total: sumOrNull(group.totalKnown, group.totalSum),
    expense: sumOrNull(group.expenseKnown, group.expenseSum),
    totalSum: sumOrNull(group.totalKnown, group.totalSum),
    expenseSum: sumOrNull(group.expenseKnown, group.expenseSum),
    missingTotal: group.totalMissing,
    missingExpense: group.expenseMissing,
  }
}

function receiptState(receipt: EnswerReceipt): EnswerWorkflowState | 'unknown' {
  const state = receipt && receipt.workflow && typeof receipt.workflow === 'object' ? receipt.workflow.state : undefined
  if (state === 'submitted' || state === 'returned' || state === 'approved') return state
  return 'unknown'
}

function workflowLabel(state: EnswerWorkflowState | 'unknown'): string {
  if (state === 'submitted') return '관리자 확인 대기'
  if (state === 'returned') return '사원 보완 대기'
  if (state === 'approved') return '승인 완료'
  return '상태 미확인'
}

function amountCell(value: unknown): EnswerTableCell {
  const amount = amountValue(value)
  return amount === null ? '미인식' : formatWon(amount)
}

function toneForDelta(delta: number | null): EnswerSummaryCard['tone'] {
  if (delta === null) return 'default'
  if (delta > 0) return 'positive'
  if (delta < 0) return 'danger'
  return 'default'
}

// ---------------------------------------------------------------------------
// Monthly summary
// ---------------------------------------------------------------------------

function computeSummary(
  scope: EnswerScope,
  plan: Plan,
  data: EnswerDataAccess,
  employees: EnswerEmployee[],
  projects: EnswerProject[],
): EnswerReply {
  const month = plan.month as string
  const receipts = fetchReceipts(data, scope, { month, ...queryFiltersFor(plan) })
  const agg = aggregate(receipts)
  const prefix = subjectPrefix(month, scope, plan, employees, projects)
  const base = {
    suggestions: enswerSuggestions(scope),
    context: contextFor(scope, plan),
    filters: replyFiltersFor(scope, plan),
  }
  if (agg.count === 0) {
    return {
      ...base,
      kind: 'empty',
      intent: 'monthly_summary',
      answer: `${prefix}조회된 영수증이 없어 사용 금액을 확인할 수 없어요.`,
      facts: {
        intent: 'monthly_summary',
        month,
        receiptCount: 0,
        total: null,
        expense: null,
        totalSum: null,
        expenseSum: null,
        missingTotal: 0,
        missingExpense: 0,
        missingCount: 0,
      },
    }
  }
  const totalText = agg.totalKnown === 0 ? '미인식' : formatWon(agg.totalSum)
  const expenseText = agg.expenseKnown === 0 ? '미인식' : formatWon(agg.expenseSum)
  let answer: string
  if (agg.totalKnown === 0 && agg.expenseKnown === 0) {
    answer =
      `${prefix}영수증은 ${agg.count}건이지만 모든 영수증의 금액이 미인식이라 합계를 계산할 수 없어요. ` +
      `총 사용 금액(결제 총액)과 비용처리 금액 모두 '미인식' ${agg.count}건입니다.`
  } else {
    answer = `${prefix}영수증은 ${agg.count}건입니다. 총 사용 금액(결제 총액)은 ${totalText}, 비용처리 금액은 ${expenseText}입니다.`
    const notes: string[] = []
    if (agg.totalKnown > 0 && agg.totalMissing > 0) {
      notes.push(`총액 미인식 ${agg.totalMissing}건은 총 사용 금액 합계에서 제외했습니다.`)
    } else if (agg.totalKnown === 0 && agg.totalMissing > 0) {
      notes.push(`총 사용 금액(결제 총액)은 미인식 ${agg.totalMissing}건으로 합계를 계산할 수 없습니다.`)
    }
    if (agg.expenseKnown > 0 && agg.expenseMissing > 0) {
      notes.push(`비용처리 금액 미인식 ${agg.expenseMissing}건은 비용처리 금액 합계에서 제외했습니다.`)
    } else if (agg.expenseKnown === 0 && agg.expenseMissing > 0) {
      notes.push(`비용처리 금액은 미인식 ${agg.expenseMissing}건으로 합계를 계산할 수 없습니다.`)
    }
    if (notes.length > 0) answer += ` ${notes.join(' ')}`
  }
  const cards: EnswerSummaryCard[] = [
    {
      label: '총 사용 금액(결제 총액)',
      value: totalText,
      hint:
        agg.totalKnown > 0
          ? `${agg.totalKnown}건 기준${agg.totalMissing > 0 ? ` · 미인식 ${agg.totalMissing}건 제외` : ''}`
          : `금액 미인식 ${agg.totalMissing}건`,
      tone: agg.totalKnown === 0 ? 'warning' : 'default',
    },
    {
      label: '비용처리 금액',
      value: expenseText,
      hint:
        agg.expenseKnown > 0
          ? `${agg.expenseKnown}건 기준${agg.expenseMissing > 0 ? ` · 미인식 ${agg.expenseMissing}건 제외` : ''}`
          : `금액 미인식 ${agg.expenseMissing}건`,
      tone: agg.expenseKnown === 0 ? 'warning' : 'default',
    },
    { label: '영수증 건수', value: `${agg.count}건` },
  ]
  const noteParts: string[] = []
  if (agg.totalMissing > 0 || agg.expenseMissing > 0) {
    noteParts.push(
      `금액 미인식 건(총액 ${agg.totalMissing}건, 비용처리 ${agg.expenseMissing}건)은 합계에서 제외했습니다.`,
    )
  }
  const tables: EnswerTable[] = [
    makeTable(
      `${prefix}사용 금액 요약`,
      ['기간', '건수', '총 사용 금액(결제 총액)', '비용처리 금액'],
      [[koMonthLabel(month), agg.count, totalText, expenseText]],
      noteParts.join(' ') || undefined,
    ),
  ]
  const facts: Record<string, unknown> = {
    intent: 'monthly_summary',
    month,
    receiptCount: agg.count,
    total: sumOrNull(agg.totalKnown, agg.totalSum),
    expense: sumOrNull(agg.expenseKnown, agg.expenseSum),
    totalSum: sumOrNull(agg.totalKnown, agg.totalSum),
    expenseSum: sumOrNull(agg.expenseKnown, agg.expenseSum),
    totalKnownCount: agg.totalKnown,
    expenseKnownCount: agg.expenseKnown,
    missingTotal: agg.totalMissing,
    missingExpense: agg.expenseMissing,
    missingCount: Math.max(agg.totalMissing, agg.expenseMissing),
  }
  if (plan.projectId) facts.projectId = plan.projectId
  if (scope.role === 'admin' && plan.department) facts.department = plan.department
  if (scope.role === 'admin' && plan.employeeNo) facts.employeeNo = plan.employeeNo
  return { ...base, kind: 'answer', intent: 'monthly_summary', answer, cards, tables, facts }
}

// ---------------------------------------------------------------------------
// Comparison helpers
// ---------------------------------------------------------------------------

type MetricComparison = {
  baseText: string
  compareText: string
  delta: number | null
  deltaText: string
  rateText: string
  comparable: boolean
}

function compareMetric(
  base: Aggregate,
  baseHasData: boolean,
  compare: Aggregate,
  compareHasData: boolean,
  metric: EnswerMetric,
): MetricComparison {
  const baseKnown = metric === 'total' ? base.totalKnown : base.expenseKnown
  const compareKnown = metric === 'total' ? compare.totalKnown : compare.expenseKnown
  const baseSum = metric === 'total' ? base.totalSum : base.expenseSum
  const compareSum = metric === 'total' ? compare.totalSum : compare.expenseSum
  const baseText = !baseHasData ? '자료 없음' : baseKnown === 0 ? '미인식' : formatWon(baseSum)
  const compareText = !compareHasData ? '자료 없음' : compareKnown === 0 ? '미인식' : formatWon(compareSum)
  const comparable = baseHasData && compareHasData && baseKnown > 0 && compareKnown > 0
  const delta = comparable ? baseSum - compareSum : null
  const deltaText = delta === null ? '비교 불가' : formatSignedWon(delta)
  const rate = delta === null ? null : formatRate(baseSum, compareSum)
  const rateText = delta === null ? '비교 불가' : rate ?? '증감률 계산 불가'
  return { baseText, compareText, delta, deltaText, rateText, comparable }
}

function compareSentence(label: string, comparison: MetricComparison, baseName: string, compareName: string): string {
  if (!comparison.comparable || comparison.delta === null) {
    return `${label}은 기준 ${baseName} ${comparison.baseText}, 비교 ${compareName} ${comparison.compareText}이며 증감을 계산할 수 없습니다.`
  }
  if (comparison.delta === 0) {
    return `${label}은 기준 ${baseName} ${comparison.baseText}, 비교 ${compareName} ${comparison.compareText}이며 증감은 0원입니다.`
  }
  return `${label}은 기준 ${baseName} ${comparison.baseText}, 비교 ${compareName} ${comparison.compareText}이며, 비교월 대비 ${comparison.deltaText}(${comparison.rateText}) ${deltaWord(comparison.delta)}했습니다.`
}

function monthFact(month: string, agg: Aggregate, hasData: boolean): Record<string, unknown> {
  return {
    month,
    hasData,
    receiptCount: agg.count,
    total: sumOrNull(agg.totalKnown, agg.totalSum),
    expense: sumOrNull(agg.expenseKnown, agg.expenseSum),
    totalSum: sumOrNull(agg.totalKnown, agg.totalSum),
    expenseSum: sumOrNull(agg.expenseKnown, agg.expenseSum),
    missingTotal: agg.totalMissing,
    missingExpense: agg.expenseMissing,
  }
}

// ---------------------------------------------------------------------------
// Month vs month comparison (no grouping)
// ---------------------------------------------------------------------------

function computeMonthlyCompare(
  scope: EnswerScope,
  plan: Plan,
  data: EnswerDataAccess,
  currentMonth: string,
): EnswerReply {
  const baseMonth = plan.month as string
  const compareMonth = plan.compareMonth as string
  const baseReceipts = fetchReceipts(data, scope, { month: baseMonth, ...queryFiltersFor(plan) })
  const compareReceipts = fetchReceipts(data, scope, { month: compareMonth, ...queryFiltersFor(plan) })
  const base = aggregate(baseReceipts)
  const compare = aggregate(compareReceipts)
  const baseHasData = base.count > 0
  const compareHasData = compare.count > 0
  const baseName = monthLabelWithTag(baseMonth, currentMonth)
  const compareName = monthLabelWithTag(compareMonth, currentMonth)
  const baseView = {
    suggestions: enswerSuggestions(scope),
    context: contextFor(scope, plan),
    filters: replyFiltersFor(scope, plan),
  }
  if (!baseHasData && !compareHasData) {
    return {
      ...baseView,
      kind: 'empty',
      intent: 'month_compare',
      answer: `${baseName}과 ${compareName} 모두 조회된 영수증이 없어 비교할 자료가 없어요.`,
      facts: {
        intent: 'month_compare',
        month: baseMonth,
        compareMonth,
        receiptCount: 0,
        missingTotal: 0,
        missingExpense: 0,
        base: monthFact(baseMonth, base, false),
        compare: monthFact(compareMonth, compare, false),
        totalDelta: null,
        expenseDelta: null,
      },
    }
  }
  const totalCmp = compareMetric(base, baseHasData, compare, compareHasData, 'total')
  const expenseCmp = compareMetric(base, baseHasData, compare, compareHasData, 'expense')
  let answer =
    `${baseName}과 ${compareName}을 비교했습니다. ` +
    `${compareSentence('총 사용 금액(결제 총액)', totalCmp, baseName, compareName)} ` +
    `${compareSentence('비용처리 금액', expenseCmp, baseName, compareName)}`
  if ((base.totalMissing + compare.totalMissing > 0) || (base.expenseMissing + compare.expenseMissing > 0)) {
    answer += ` 금액 미인식 건은 합계에서 제외했습니다(총액 미인식 ${base.totalMissing + compare.totalMissing}건, 비용처리 미인식 ${base.expenseMissing + compare.expenseMissing}건).`
  }
  const baseHint = baseHasData ? `${base.count}건` : '조회된 영수증 없음'
  const compareHint = compareHasData ? `${compare.count}건` : '조회된 영수증 없음'
  const cards: EnswerSummaryCard[] = [
    { label: `${baseName} 총 사용 금액(결제 총액)`, value: totalCmp.baseText, hint: baseHint },
    { label: `${compareName} 총 사용 금액(결제 총액)`, value: totalCmp.compareText, hint: compareHint },
    { label: '총 사용 금액 증감', value: totalCmp.deltaText, hint: totalCmp.rateText, tone: toneForDelta(totalCmp.delta) },
    { label: `${baseName} 비용처리 금액`, value: expenseCmp.baseText, hint: baseHint },
    { label: `${compareName} 비용처리 금액`, value: expenseCmp.compareText, hint: compareHint },
    { label: '비용처리 금액 증감', value: expenseCmp.deltaText, hint: expenseCmp.rateText, tone: toneForDelta(expenseCmp.delta) },
  ]
  const tables: EnswerTable[] = [
    makeTable(
      `${baseName} vs ${compareName} 월별 사용 요약`,
      ['기간', '건수', '총 사용 금액(결제 총액)', '비용처리 금액'],
      [
        [baseName, baseHasData ? base.count : '자료 없음', totalCmp.baseText, expenseCmp.baseText],
        [compareName, compareHasData ? compare.count : '자료 없음', totalCmp.compareText, expenseCmp.compareText],
      ],
      '자료가 없는 달은 금액을 지어내지 않고 "자료 없음"으로 표시합니다.',
    ),
    makeTable(
      '증감 비교',
      ['항목', '비교월', '기준월', '증감', '증감률'],
      [
        ['총 사용 금액(결제 총액)', totalCmp.compareText, totalCmp.baseText, totalCmp.deltaText, totalCmp.rateText],
        ['비용처리 금액', expenseCmp.compareText, expenseCmp.baseText, expenseCmp.deltaText, expenseCmp.rateText],
      ],
    ),
  ]
  const facts = {
    intent: 'month_compare',
    month: baseMonth,
    compareMonth,
    receiptCount: base.count + compare.count,
    missingTotal: base.totalMissing + compare.totalMissing,
    missingExpense: base.expenseMissing + compare.expenseMissing,
    base: monthFact(baseMonth, base, baseHasData),
    compare: monthFact(compareMonth, compare, compareHasData),
    totalDelta: totalCmp.delta,
    expenseDelta: expenseCmp.delta,
    totalDeltaText: totalCmp.deltaText,
    expenseDeltaText: expenseCmp.deltaText,
    totalRate: totalCmp.rateText,
    expenseRate: expenseCmp.rateText,
  }
  return { ...baseView, kind: 'answer', intent: 'month_compare', answer, cards, tables, facts }
}

// ---------------------------------------------------------------------------
// Breakdown (single period)
// ---------------------------------------------------------------------------

function breakdownGroups(
  receipts: EnswerReceipt[],
  groupBy: EnswerGroupBy,
  employees: EnswerEmployee[],
  projects: EnswerProject[],
): GroupStat[] {
  if (groupBy === 'department') return groupByDepartment(receipts)
  if (groupBy === 'employee') return groupByEmployee(receipts, employees)
  return groupByProject(receipts, projects)
}

function groupNoun(groupBy: EnswerGroupBy): { singular: string; unit: string; topLabel: string } {
  if (groupBy === 'department') return { singular: '부서', unit: '개', topLabel: '지출이 가장 많은 부서' }
  if (groupBy === 'employee') return { singular: '사원', unit: '명', topLabel: '지출이 가장 많은 사원' }
  return { singular: '프로젝트', unit: '개', topLabel: '지출이 가장 많은 프로젝트' }
}

function groupItemText(group: GroupStat, groupBy: EnswerGroupBy, metric: EnswerMetric): string {
  const metricText = groupMetricText(group, metric)
  if (groupBy === 'employee') {
    return `${group.name}(${group.employeeNo ?? '사번 없음'}, ${group.department ?? '부서 없음'}) ${metricText}(${group.count}건)`
  }
  return `${group.name} ${metricText}(${group.count}건)`
}

function computeBreakdown(
  scope: EnswerScope,
  plan: Plan,
  data: EnswerDataAccess,
  employees: EnswerEmployee[],
  projects: EnswerProject[],
): EnswerReply {
  const month = plan.month as string
  const receipts = fetchReceipts(data, scope, { month, ...queryFiltersFor(plan) })
  const agg = aggregate(receipts)
  const prefix = subjectPrefix(month, scope, plan, employees, projects)
  const noun = groupNoun(plan.groupBy)
  const base = {
    suggestions: enswerSuggestions(scope),
    context: contextFor(scope, plan),
    filters: replyFiltersFor(scope, plan),
  }
  if (agg.count === 0) {
    return {
      ...base,
      kind: 'empty',
      intent: plan.intent,
      answer: `${prefix}조회된 영수증이 없어 ${noun.singular}별 내역을 확인할 수 없어요.`,
      facts: {
        intent: plan.intent,
        month,
        groupBy: plan.groupBy,
        metric: plan.metric,
        receiptCount: 0,
        missingTotal: 0,
        missingExpense: 0,
        groups: [],
      },
    }
  }
  const groups = sortGroups(breakdownGroups(receipts, plan.groupBy, employees, projects), plan.metric)
  const knownOverall = plan.metric === 'total' ? agg.totalKnown : agg.expenseKnown
  const metricName = metricLabel(plan.metric)
  const labelWord = plan.metric === 'total' ? '총 사용 금액' : '지출'
  const topGroup = groups.find((group) => groupKnown(group, plan.metric) > 0)
  const cards: EnswerSummaryCard[] = []
  if (knownOverall === 0 || !topGroup) {
    cards.push({
      label: `${noun.singular}별 ${metricName}`,
      value: '미인식',
      hint: `모든 영수증의 ${labelWord} 금액 미인식`,
      tone: 'warning',
    })
  } else {
    cards.push({
      label: `${labelWord}이 가장 많은 ${noun.singular}`,
      value: formatWon(groupSum(topGroup, plan.metric)),
      hint: `${topGroup.name} · ${topGroup.count}건`,
      tone: 'default',
    })
  }
  cards.push({ label: `총 ${metricName}`, value: aggregateText(agg, plan.metric), hint: `${agg.count}건` })
  cards.push({ label: `${noun.singular} 수`, value: `${groups.length}${noun.unit}` })

  const columns =
    plan.groupBy === 'employee'
      ? ['사원명', '사번', '부서', '건수', '비용처리 금액(지출)', '총 사용 금액(결제 총액)']
      : [noun.singular, '건수', '비용처리 금액(지출)', '총 사용 금액(결제 총액)']
  const rows: EnswerTableCell[][] = groups.map((group) =>
    plan.groupBy === 'employee'
      ? [
          group.name,
          group.employeeNo ?? '—',
          group.department ?? '—',
          group.count,
          groupMetricText(group, 'expense'),
          groupMetricText(group, 'total'),
        ]
      : [group.name, group.count, groupMetricText(group, 'expense'), groupMetricText(group, 'total')],
  )
  const noteParts: string[] = []
  if (plan.groupBy === 'project' && groups.some((group) => group.projectId === null)) {
    noteParts.push(`프로젝트가 지정되지 않은 영수증은 '프로젝트 미지정'으로 합산했습니다.`)
  }
  if (agg.totalMissing > 0 || agg.expenseMissing > 0) {
    noteParts.push(
      `금액 미인식 건(총액 ${agg.totalMissing}건, 비용처리 ${agg.expenseMissing}건)은 합계에서 제외했습니다.`,
    )
  }
  const tables: EnswerTable[] = [
    makeTable(`${prefix}${noun.singular}별 사용 내역`, columns, rows, noteParts.join(' ') || undefined),
  ]
  const shown = groups.slice(0, 6)
  const itemText = shown.map((group) => groupItemText(group, plan.groupBy, plan.metric)).join(', ')
  const moreText = groups.length > shown.length ? ` 외 ${groups.length - shown.length}${noun.unit}` : ''
  let answer: string
  if (knownOverall === 0) {
    answer =
      `${prefix}${noun.singular}별 사용 내역입니다. ${metricName} 기준으로는 모든 금액이 미인식이라 순위를 계산할 수 없어요. ` +
      `${itemText}${moreText}.`
  } else {
    answer = `${prefix}${noun.singular}별 사용 내역입니다(${metricName} 기준). ${itemText}${moreText}.`
  }
  if (agg.totalMissing > 0 || agg.expenseMissing > 0) {
    answer += ` 금액 미인식 건은 합계에서 제외했습니다(총액 ${agg.totalMissing}건, 비용처리 ${agg.expenseMissing}건).`
  }
  const groupFacts = groups.map(groupFact)
  const facts: Record<string, unknown> = {
    intent: plan.intent,
    month,
    groupBy: plan.groupBy,
    metric: plan.metric,
    receiptCount: agg.count,
    total: sumOrNull(agg.totalKnown, agg.totalSum),
    expense: sumOrNull(agg.expenseKnown, agg.expenseSum),
    totalSum: sumOrNull(agg.totalKnown, agg.totalSum),
    expenseSum: sumOrNull(agg.expenseKnown, agg.expenseSum),
    missingTotal: agg.totalMissing,
    missingExpense: agg.expenseMissing,
    groups: groupFacts,
  }
  facts[`${plan.groupBy}s`] = groupFacts
  return { ...base, kind: 'answer', intent: plan.intent, answer, cards, tables, facts }
}

// ---------------------------------------------------------------------------
// Breakdown comparison (two months, grouped)
// ---------------------------------------------------------------------------

function computeGroupedCompare(
  scope: EnswerScope,
  plan: Plan,
  data: EnswerDataAccess,
  employees: EnswerEmployee[],
  projects: EnswerProject[],
  currentMonth: string,
): EnswerReply {
  const baseMonth = plan.month as string
  const compareMonth = plan.compareMonth as string
  const baseReceipts = fetchReceipts(data, scope, { month: baseMonth, ...queryFiltersFor(plan) })
  const compareReceipts = fetchReceipts(data, scope, { month: compareMonth, ...queryFiltersFor(plan) })
  const base = aggregate(baseReceipts)
  const compare = aggregate(compareReceipts)
  const baseHasData = base.count > 0
  const compareHasData = compare.count > 0
  const baseName = monthLabelWithTag(baseMonth, currentMonth)
  const compareName = monthLabelWithTag(compareMonth, currentMonth)
  const noun = groupNoun(plan.groupBy)
  const metricName = metricLabel(plan.metric)
  const baseView = {
    suggestions: enswerSuggestions(scope),
    context: contextFor(scope, plan),
    filters: replyFiltersFor(scope, plan),
  }
  if (!baseHasData && !compareHasData) {
    return {
      ...baseView,
      kind: 'empty',
      intent: plan.intent,
      answer: `${baseName}과 ${compareName} 모두 조회된 영수증이 없어 ${noun.singular}별 비교 자료가 없어요.`,
      facts: {
        intent: plan.intent,
        month: baseMonth,
        compareMonth,
        groupBy: plan.groupBy,
        metric: plan.metric,
        receiptCount: 0,
        missingTotal: 0,
        missingExpense: 0,
        base: monthFact(baseMonth, base, false),
        compare: monthFact(compareMonth, compare, false),
        groups: [],
      },
    }
  }
  const baseSorted = sortGroups(breakdownGroups(baseReceipts, plan.groupBy, employees, projects), plan.metric)
  const compareSorted = sortGroups(breakdownGroups(compareReceipts, plan.groupBy, employees, projects), plan.metric)
  const baseMap = new Map(baseSorted.map((group) => [group.key, group]))
  const compareMap = new Map(compareSorted.map((group) => [group.key, group]))
  const keys: string[] = []
  for (const group of baseSorted) keys.push(group.key)
  for (const group of compareSorted) if (!keys.includes(group.key)) keys.push(group.key)
  const overallCmp = compareMetric(base, baseHasData, compare, compareHasData, plan.metric)
  type CompareRow = {
    key: string
    name: string
    baseCount: number | null
    compareCount: number | null
    baseText: string
    compareText: string
    baseValue: number
    compareValue: number
    delta: number | null
    deltaText: string
    rateText: string
  }
  const rowsData: CompareRow[] = keys.map((key) => {
    const b = baseMap.get(key)
    const c = compareMap.get(key)
    const name = b?.name ?? c?.name ?? key
    const bKnown = b ? groupKnown(b, plan.metric) : 0
    const cKnown = c ? groupKnown(c, plan.metric) : 0
    const bSum = b ? groupSum(b, plan.metric) : 0
    const cSum = c ? groupSum(c, plan.metric) : 0
    const baseText = !baseHasData
      ? '자료 없음'
      : b
        ? bKnown === 0
          ? '미인식'
          : formatWon(bSum)
        : '0원'
    const compareText = !compareHasData
      ? '자료 없음'
      : c
        ? cKnown === 0
          ? '미인식'
          : formatWon(cSum)
        : '0원'
    const baseComparable = baseHasData && (!b || bKnown > 0)
    const compareComparable = compareHasData && (!c || cKnown > 0)
    const comparable = baseComparable && compareComparable
    const delta = comparable ? bSum - cSum : null
    const rate = delta === null ? null : formatRate(bSum, cSum)
    return {
      key,
      name,
      baseCount: baseHasData ? b?.count ?? 0 : null,
      compareCount: compareHasData ? c?.count ?? 0 : null,
      baseText,
      compareText,
      baseValue: baseHasData && baseComparable ? bSum : -1,
      compareValue: compareHasData && compareComparable ? cSum : -1,
      delta,
      deltaText: delta === null ? '비교 불가' : formatSignedWon(delta),
      rateText: delta === null ? '비교 불가' : rate ?? '증감률 계산 불가',
    }
  })
  rowsData.sort((a, b) => {
    if (a.baseValue !== b.baseValue) return b.baseValue - a.baseValue
    if (a.compareValue !== b.compareValue) return b.compareValue - a.compareValue
    return a.name.localeCompare(b.name, 'ko')
  })
  const columns = [
    noun.singular,
    `${baseName} 건수`,
    `${baseName} ${metricName}`,
    `${compareName} 건수`,
    `${compareName} ${metricName}`,
    '증감',
    '증감률',
  ]
  const tableRows: EnswerTableCell[][] = [
    [
      '전체',
      baseHasData ? base.count : '자료 없음',
      overallCmp.baseText,
      compareHasData ? compare.count : '자료 없음',
      overallCmp.compareText,
      overallCmp.deltaText,
      overallCmp.rateText,
    ],
    ...rowsData.map((row) => [
      row.name,
      row.baseCount === null ? '자료 없음' : row.baseCount,
      row.baseText,
      row.compareCount === null ? '자료 없음' : row.compareCount,
      row.compareText,
      row.deltaText,
      row.rateText,
    ]),
  ]
  const missingTotal = base.totalMissing + compare.totalMissing
  const missingExpense = base.expenseMissing + compare.expenseMissing
  const noteParts: string[] = []
  if (missingTotal > 0 || missingExpense > 0) {
    noteParts.push(`금액 미인식 건(총액 ${missingTotal}건, 비용처리 ${missingExpense}건)은 합계에서 제외했습니다.`)
  }
  const tables: EnswerTable[] = [
    makeTable(
      `${baseName} vs ${compareName} ${noun.singular}별 ${metricName} 비교`,
      columns,
      tableRows,
      noteParts.join(' ') || undefined,
    ),
  ]
  const cards: EnswerSummaryCard[] = [
    { label: `${baseName} 전체 ${metricName}`, value: overallCmp.baseText, hint: baseHasData ? `${base.count}건` : '조회된 영수증 없음' },
    { label: `${compareName} 전체 ${metricName}`, value: overallCmp.compareText, hint: compareHasData ? `${compare.count}건` : '조회된 영수증 없음' },
    { label: `${metricName} 증감`, value: overallCmp.deltaText, hint: overallCmp.rateText, tone: toneForDelta(overallCmp.delta) },
  ]
  const top = rowsData.find((row) => row.baseValue >= 0) ?? rowsData[0]
  if (top) {
    cards.push({
      label: `${baseName} ${noun.singular} 1위`,
      value: top.baseText,
      hint: `${top.name}${top.baseCount !== null ? ` · ${top.baseCount}건` : ''}`,
    })
  }
  let answer =
    `${baseName}과 ${compareName}의 ${noun.singular}별 ${metricName} 비교입니다. ` +
    `${compareSentence(`전체 ${metricName}`, overallCmp, baseName, compareName)}`
  if (top && baseHasData) {
    answer += ` ${baseName} 기준 ${noun.singular} 1위는 ${top.name}(${top.baseText}, ${top.baseCount ?? 0}건)입니다.`
  }
  if (noteParts.length > 0) answer += ` ${noteParts.join(' ')}`
  const facts = {
    intent: plan.intent,
    month: baseMonth,
    compareMonth,
    groupBy: plan.groupBy,
    metric: plan.metric,
    receiptCount: base.count + compare.count,
    missingTotal,
    missingExpense,
    base: monthFact(baseMonth, base, baseHasData),
    compare: monthFact(compareMonth, compare, compareHasData),
    totalDelta: overallCmp.delta,
    deltaText: overallCmp.deltaText,
    rateText: overallCmp.rateText,
    groups: rowsData.map((row) => ({
      key: row.key,
      name: row.name,
      baseCount: row.baseCount,
      compareCount: row.compareCount,
      base: row.baseText,
      compare: row.compareText,
      delta: row.delta,
      deltaText: row.deltaText,
      rate: row.rateText,
    })),
  }
  return { ...baseView, kind: 'answer', intent: plan.intent, answer, cards, tables, facts }
}

// ---------------------------------------------------------------------------
// Top project
// ---------------------------------------------------------------------------

function computeTopProject(
  scope: EnswerScope,
  plan: Plan,
  data: EnswerDataAccess,
  employees: EnswerEmployee[],
  projects: EnswerProject[],
): EnswerReply {
  const month = plan.month as string
  const receipts = fetchReceipts(data, scope, { month, ...queryFiltersFor(plan) })
  const agg = aggregate(receipts)
  const prefix = subjectPrefix(month, scope, plan, employees, projects)
  const base = {
    suggestions: enswerSuggestions(scope),
    context: contextFor(scope, plan),
    filters: replyFiltersFor(scope, plan),
  }
  if (agg.count === 0) {
    return {
      ...base,
      kind: 'empty',
      intent: 'top_project',
      answer: `${prefix}조회된 영수증이 없어 지출이 가장 많은 프로젝트를 확인할 수 없어요.`,
      facts: {
        intent: 'top_project',
        month,
        receiptCount: 0,
        missingTotal: 0,
        missingExpense: 0,
        topExpense: null,
        winners: [],
        projects: [],
      },
    }
  }
  const groups = sortGroups(groupByProject(receipts, projects), 'expense')
  const withKnown = groups.filter((group) => group.expenseKnown > 0)
  const missingNote =
    agg.expenseMissing > 0 ? `비용처리 금액 미인식 ${agg.expenseMissing}건은 제외했습니다.` : ''
  if (withKnown.length === 0) {
    const cards: EnswerSummaryCard[] = [
      {
        label: '지출이 가장 많은 프로젝트',
        value: '미인식',
        hint: `비용처리 금액 미인식 ${agg.expenseMissing}건`,
        tone: 'warning',
      },
      { label: '영수증 건수', value: `${agg.count}건` },
    ]
    const tables: EnswerTable[] = [
      makeTable(
        `${prefix}프로젝트별 지출`,
        ['순위', '프로젝트', '건수', '비용처리 금액(지출)', '총 사용 금액(결제 총액)'],
        groups.map((group) => [
          '-',
          group.name,
          group.count,
          groupMetricText(group, 'expense'),
          groupMetricText(group, 'total'),
        ]),
        missingNote || undefined,
      ),
    ]
    return {
      ...base,
      kind: 'answer',
      intent: 'top_project',
      answer: `${prefix}영수증은 ${agg.count}건이지만 비용처리 금액이 모두 미인식이라 지출이 가장 많은 프로젝트를 판단할 수 없어요.`,
      cards,
      tables,
      facts: {
        intent: 'top_project',
        month,
        receiptCount: agg.count,
        missingTotal: agg.totalMissing,
        missingExpense: agg.expenseMissing,
        topExpense: null,
        winners: [],
        projects: groups.map(groupFact),
      },
    }
  }
  const max = withKnown[0].expenseSum
  const winners = withKnown.filter((group) => group.expenseSum === max)
  let answer: string
  if (winners.length === 1) {
    const winner = winners[0]
    answer = `${prefix}비용처리 금액(지출)이 가장 많은 프로젝트는 ${winner.name}입니다. 비용처리 금액은 ${formatWon(max)}(${winner.count}건)입니다.`
  } else {
    answer =
      `${prefix}비용처리 금액(지출)이 가장 많은 프로젝트는 ${winners.map((winner) => winner.name).join(', ')}로 공동 1위입니다. ` +
      `각각 ${winners.map((winner) => `${formatWon(max)}(${winner.count}건)`).join(', ')}입니다.`
  }
  if (missingNote) answer += ` ${missingNote}`
  const cards: EnswerSummaryCard[] = winners.map((winner) => ({
    label: winners.length > 1 ? '공동 1위 프로젝트' : '지출이 가장 많은 프로젝트',
    value: formatWon(max),
    hint: `${winner.name} · ${winner.count}건`,
    tone: 'positive',
  }))
  cards.push({ label: '총 비용처리 금액(지출)', value: aggregateText(agg, 'expense'), hint: `${agg.count}건` })
  cards.push({ label: '총 사용 금액(결제 총액)', value: aggregateText(agg, 'total'), hint: `${agg.count}건` })
  const topRows = groups.slice(0, 5)
  const rankOf = (group: GroupStat): string | number => {
    if (group.expenseKnown === 0) return '-'
    return withKnown.filter((other) => other.expenseSum > group.expenseSum).length + 1
  }
  const noteParts: string[] = []
  if (winners.length > 1) noteParts.push(`공동 1위 ${winners.length}곳을 모두 표시했습니다.`)
  if (groups.length > topRows.length) noteParts.push(`전체 ${groups.length}개 중 상위 ${topRows.length}개만 표시했습니다.`)
  if (missingNote) noteParts.push(missingNote)
  const tables: EnswerTable[] = [
    makeTable(
      `${prefix}프로젝트별 지출 순위 (상위 ${topRows.length}개)`,
      ['순위', '프로젝트', '건수', '비용처리 금액(지출)', '총 사용 금액(결제 총액)'],
      topRows.map((group) => [
        rankOf(group),
        group.name,
        group.count,
        groupMetricText(group, 'expense'),
        groupMetricText(group, 'total'),
      ]),
      noteParts.join(' ') || undefined,
    ),
  ]
  const facts = {
    intent: 'top_project',
    month,
    receiptCount: agg.count,
    missingTotal: agg.totalMissing,
    missingExpense: agg.expenseMissing,
    topExpense: max,
    winners: winners.map((winner) => ({
      projectId: winner.projectId,
      name: winner.name,
      count: winner.count,
      expense: winner.expenseSum,
      expenseSum: winner.expenseSum,
      total: sumOrNull(winner.totalKnown, winner.totalSum),
      totalSum: sumOrNull(winner.totalKnown, winner.totalSum),
    })),
    projects: groups.map(groupFact),
  }
  return { ...base, kind: 'answer', intent: 'top_project', answer, cards, tables, facts }
}

// ---------------------------------------------------------------------------
// Pending receipts (submitted / returned, approved excluded)
// ---------------------------------------------------------------------------

function computePending(
  scope: EnswerScope,
  plan: Plan,
  data: EnswerDataAccess,
  employees: EnswerEmployee[],
  projects: EnswerProject[],
): EnswerReply {
  const month = plan.month
  const receipts = fetchReceipts(data, scope, { month, ...queryFiltersFor(plan) })
  const aggAll = aggregate(receipts)
  const periodLabel = month ? `${koMonthLabel(month)} ` : ''
  const filterDesc = filterDescription(descriptionFilters(scope, plan), employees, projects).trim()
  const prefix = `${periodLabel}${filterDesc}${filterDesc ? ' ' : ''}`
  const pendingWord = scope.role === 'employee' ? '아직 처리되지 않은 영수증' : '처리가 필요한 영수증'
  const base = {
    suggestions: enswerSuggestions(scope),
    context: contextFor(scope, plan),
    filters: replyFiltersFor(scope, plan),
  }
  if (aggAll.count === 0) {
    return {
      ...base,
      kind: 'empty',
      intent: 'pending_receipts',
      answer: `${prefix}조회된 영수증이 없어 처리할 내역을 확인할 수 없어요.`,
      facts: {
        intent: 'pending_receipts',
        month: month ?? null,
        receiptCount: 0,
        pendingCount: 0,
        submittedCount: 0,
        returnedCount: 0,
        approvedCount: 0,
        missingTotal: 0,
        missingExpense: 0,
      },
    }
  }
  const submitted = receipts.filter((receipt) => receiptState(receipt) === 'submitted')
  const returned = receipts.filter((receipt) => receiptState(receipt) === 'returned')
  const approved = receipts.filter((receipt) => receiptState(receipt) === 'approved')
  const pending = [...submitted, ...returned]
  const submittedAgg = aggregate(submitted)
  const returnedAgg = aggregate(returned)
  const pendingAgg = aggregate(pending)
  let answer =
    `${prefix}${pendingWord}은 총 ${pending.length}건입니다. ` +
    `관리자 확인 대기(재제출 포함) ${submitted.length}건, 사원 보완 대기 ${returned.length}건입니다.`
  if (pending.length > 0) {
    answer += ` 처리 필요 영수증의 비용처리 금액은 ${aggregateText(pendingAgg, 'expense')}, 총 사용 금액(결제 총액)은 ${aggregateText(pendingAgg, 'total')}입니다.`
  }
  if (approved.length > 0) answer += ` 승인 완료 ${approved.length}건은 제외했습니다.`
  const cards: EnswerSummaryCard[] = [
    {
      label: pendingWord,
      value: `${pending.length}건`,
      tone: pending.length > 0 ? 'warning' : 'positive',
    },
    { label: '관리자 확인 대기', value: `${submitted.length}건`, hint: '재제출 포함' },
    { label: '사원 보완 대기', value: `${returned.length}건` },
  ]
  if (pending.length > 0) {
    cards.push({
      label: '처리 필요 비용처리 금액',
      value: aggregateText(pendingAgg, 'expense'),
      hint: `${pending.length}건 기준`,
    })
  }
  const aggregateNote = approved.length > 0 ? `승인 완료 ${approved.length}건은 제외했습니다.` : undefined
  const tables: EnswerTable[] = [
    makeTable(
      `${prefix}${pendingWord} 구분`.trim(),
      ['구분', '의미', '건수', '총 사용 금액(결제 총액)', '비용처리 금액(지출)'],
      [
        [
          '관리자 확인 대기',
          '관리자가 확인해야 함(재제출 포함)',
          submitted.length,
          aggregateText(submittedAgg, 'total'),
          aggregateText(submittedAgg, 'expense'),
        ],
        [
          '사원 보완 대기',
          '사원이 보완 후 재제출해야 함',
          returned.length,
          aggregateText(returnedAgg, 'total'),
          aggregateText(returnedAgg, 'expense'),
        ],
      ],
      aggregateNote,
    ),
  ]
  if (pending.length > 0) {
    const shown = pending.slice(0, 20)
    tables.push(
      makeTable(
        '처리 필요 영수증 목록',
        ['결제일', '사원명', '부서', '상태', '총 사용 금액(결제 총액)', '비용처리 금액(지출)'],
        shown.map((receipt) => [
          String(receipt.paidOn ?? '—'),
          String(receipt.employeeName ?? '—'),
          String(receipt.department ?? '—'),
          workflowLabel(receiptState(receipt)),
          amountCell(receipt.total),
          amountCell(receipt.expenseAmount),
        ]),
        pending.length > shown.length ? `총 ${pending.length}건 중 ${shown.length}건만 표시합니다.` : undefined,
      ),
    )
  }
  const facts = {
    intent: 'pending_receipts',
    month: month ?? null,
    receiptCount: receipts.length,
    pendingCount: pending.length,
    submittedCount: submitted.length,
    returnedCount: returned.length,
    approvedCount: approved.length,
    pendingTotal: sumOrNull(pendingAgg.totalKnown, pendingAgg.totalSum),
    pendingExpense: sumOrNull(pendingAgg.expenseKnown, pendingAgg.expenseSum),
    submittedTotal: sumOrNull(submittedAgg.totalKnown, submittedAgg.totalSum),
    submittedExpense: sumOrNull(submittedAgg.expenseKnown, submittedAgg.expenseSum),
    returnedTotal: sumOrNull(returnedAgg.totalKnown, returnedAgg.totalSum),
    returnedExpense: sumOrNull(returnedAgg.expenseKnown, returnedAgg.expenseSum),
    missingTotal: aggAll.totalMissing,
    missingExpense: aggAll.expenseMissing,
  }
  return { ...base, kind: 'answer', intent: 'pending_receipts', answer, cards, tables, facts }
}

// ---------------------------------------------------------------------------
// ERP reconciliation summary (admin only)
// ---------------------------------------------------------------------------

function computeErp(data: EnswerDataAccess, scope: EnswerScope, plan: Plan): EnswerReply {
  const base = {
    suggestions: enswerSuggestions(scope),
    context: contextFor(scope, plan),
    filters: replyFiltersFor(scope, plan),
  }
  let raw: EnswerErpSummary | null = null
  try {
    raw = typeof data.erpSummary === 'function' ? data.erpSummary() : null
  } catch {
    raw = null
  }
  const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
  if (
    !raw ||
    typeof raw !== 'object' ||
    !isNumber(raw.total) ||
    !isNumber(raw.matched) ||
    !isNumber(raw.mismatch) ||
    !isNumber(raw.needsReview)
  ) {
    return {
      ...base,
      kind: 'empty',
      intent: 'erp_status',
      answer: 'ERP 대조 요약 정보가 없어 확인할 수 없어요. ERP 대조가 완료된 뒤 다시 물어봐 주세요.',
      facts: { intent: 'erp_status', erp: null, receiptCount: 0, missingTotal: 0, missingExpense: 0 },
    }
  }
  const clean: EnswerErpSummary = {
    total: raw.total,
    matched: raw.matched,
    mismatch: raw.mismatch,
    needsReview: raw.needsReview,
  }
  if (isNumber(raw.confirmed)) clean.confirmed = raw.confirmed
  if (isNumber(raw.unreviewed)) clean.unreviewed = raw.unreviewed
  let answer = `ERP 대조 결과는 전체 ${clean.total}건 중 일치 ${clean.matched}건, 불일치 ${clean.mismatch}건, 확인 필요 ${clean.needsReview}건입니다.`
  if (clean.confirmed !== undefined) answer += ` 확인 완료 ${clean.confirmed}건입니다.`
  if (clean.unreviewed !== undefined) answer += ` 미검토 ${clean.unreviewed}건입니다.`
  const cards: EnswerSummaryCard[] = [
    { label: 'ERP 대조 대상', value: `${clean.total}건` },
    { label: '일치', value: `${clean.matched}건`, tone: 'positive' },
    { label: '불일치', value: `${clean.mismatch}건`, tone: clean.mismatch > 0 ? 'danger' : 'default' },
    { label: '확인 필요', value: `${clean.needsReview}건`, tone: clean.needsReview > 0 ? 'warning' : 'default' },
  ]
  const rows: EnswerTableCell[][] = [
    ['전체', clean.total],
    ['일치', clean.matched],
    ['불일치', clean.mismatch],
    ['확인 필요', clean.needsReview],
  ]
  if (clean.confirmed !== undefined) {
    cards.push({ label: '확인 완료', value: `${clean.confirmed}건` })
    rows.push(['확인 완료', clean.confirmed])
  }
  if (clean.unreviewed !== undefined) {
    cards.push({
      label: '미검토',
      value: `${clean.unreviewed}건`,
      tone: clean.unreviewed > 0 ? 'warning' : 'default',
    })
    rows.push(['미검토', clean.unreviewed])
  }
  const tables: EnswerTable[] = [makeTable('ERP 대조 현황', ['구분', '건수'], rows, '미검토 건수는 영수증 처리 필요 건수와 별개입니다.')]
  const facts: Record<string, unknown> = {
    intent: 'erp_status',
    erp: clean,
    total: clean.total,
    matched: clean.matched,
    mismatch: clean.mismatch,
    needsReview: clean.needsReview,
    receiptCount: clean.total,
    missingTotal: 0,
    missingExpense: 0,
  }
  if (clean.confirmed !== undefined) facts.confirmed = clean.confirmed
  if (clean.unreviewed !== undefined) facts.unreviewed = clean.unreviewed
  return { ...base, kind: 'answer', intent: 'erp_status', answer, cards, tables, facts }
}

// ---------------------------------------------------------------------------
// Provider hook
// ---------------------------------------------------------------------------

async function applyProvider(
  reply: EnswerReply,
  scope: EnswerScope,
  provider: EnswerAnswerProvider | undefined,
): Promise<EnswerReply> {
  if (!provider || typeof provider.compose !== 'function') return reply
  if (reply.kind !== 'answer' && reply.kind !== 'empty') return reply
  const facts =
    reply.facts && typeof reply.facts === 'object' && !Array.isArray(reply.facts)
      ? (reply.facts as Record<string, unknown>)
      : {}
  const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
  const answerContext: EnswerAnswerContext = {
    role: scope.role,
    intent: reply.intent,
    kind: reply.kind,
    period: {
      month: reply.context?.month ?? null,
      compareMonth: reply.context?.compareMonth ?? null,
    },
    month: reply.filters?.month ?? null,
    compareMonth: reply.filters?.compareMonth ?? null,
    groupBy: reply.context?.groupBy ?? 'none',
    metric: reply.context?.metric ?? 'expense',
    filters: { ...(reply.filters ?? {}) },
    receiptCount: num(facts.receiptCount),
    counts: {
      receipts: num(facts.receiptCount),
      pending: num(facts.pendingCount),
      submitted: num(facts.submittedCount),
      returned: num(facts.returnedCount),
      approved: num(facts.approvedCount),
    },
    missing: { total: num(facts.missingTotal), expense: num(facts.missingExpense) },
    cards: reply.cards ? [...reply.cards] : [],
    tables: reply.tables ? [...reply.tables] : [],
    facts: reply.facts ?? null,
  }
  try {
    const composed = await provider.compose(answerContext)
    if (typeof composed !== 'string' || composed.trim().length === 0) {
      return {
        kind: 'error',
        intent: reply.intent,
        answer: PROVIDER_ERROR_ANSWER,
        suggestions: reply.suggestions,
      }
    }
    return { ...reply, answer: composed.trim() }
  } catch {
    return {
      kind: 'error',
      intent: reply.intent,
      answer: PROVIDER_ERROR_ANSWER,
      suggestions: reply.suggestions,
    }
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export async function askEnswer(input: EnswerAskInput): Promise<EnswerReply> {
  const scope = normalizeScope(input?.scope)
  const suggestions = enswerSuggestions(scope)
  const rawQuestion = input?.question as unknown
  if (typeof rawQuestion !== 'string') {
    return clarifyReply('invalid', '질문을 이해하지 못했어요. 궁금한 내용을 문장으로 입력해 주세요.', suggestions)
  }
  const normalized = rawQuestion.normalize('NFKC').replace(/\s+/g, ' ').trim()
  if (!normalized) {
    return clarifyReply('invalid', '질문을 입력해 주세요. 예: 이번 달 내 총 사용 금액은?', suggestions)
  }
  if (normalized.length > MAX_QUESTION_LENGTH) {
    return clarifyReply('invalid', '질문이 너무 길어요. 500자 이내로 간단히 다시 물어봐 주세요.', suggestions)
  }
  const data = input.data
  if (!data || typeof data.listReceipts !== 'function') {
    return errorReply('error', DATA_ERROR_ANSWER, suggestions)
  }
  const currentMonth = currentKstMonth(input.now)
  const question = resolvePeriod(normalized, currentMonth)
  if (!question) {
    return clarifyReply('clarify', '조회할 연도와 월을 정확히 알려주세요. 두 달을 대조하려면 비교라고 적어 주세요.', suggestions)
  }
  const employees = safeEmployees(data)
  const projects = safeProjects(data)

  if (scope.role === 'employee' && violatesEmployeeScope(question, scope.employeeNo, employees)) {
    probeOwnScope(data, scope)
    return clarifyReply('scope_denied', SCOPE_DENIED_ANSWER, suggestions)
  }

  const parsedPeriod = parsePeriod(question, currentMonth)
  let detected = detectIntent(question)
  const questionGroup = detectGroupBy(question)
  if (!detected && parsedPeriod.compareMode && parsedPeriod.month && parsedPeriod.compareMonth) {
    // "11월과 12월 비교" style questions with no other data cue still mean a month comparison.
    const compareGroup = questionGroup ?? 'none'
    detected = {
      intent:
        compareGroup === 'project'
          ? 'project_breakdown'
          : compareGroup === 'department'
            ? 'department_breakdown'
            : compareGroup === 'employee'
              ? 'employee_breakdown'
              : 'month_compare',
      groupBy: compareGroup,
    }
  }
  const explicitMetric = detectMetricMention(question)
  const questionFilters = extractQuestionFilters(question, scope, employees, projects)
  const context = sanitizeContext(input.context)
  const residual = residualText(question, { employees, projects, currentMonth })
  const clarification = clarifyConditions(question, residual, scope, employees, projects, detected?.intent)
  if (clarification) return clarifyReply('clarify', clarification, suggestions)
  const allGroups = !!questionGroup && /^(전체|전사)$/.test(residual)
  const canInherit = context !== null && (residual.length === 0 || allGroups)

  let plan: Plan | null = null
  if (detected && (!context || !canInherit)) {
    const intent =
      parsedPeriod.compareMode && detected.intent === 'monthly_summary' ? 'month_compare' : detected.intent
    plan = {
      intent,
      groupBy: detected.groupBy,
      month: parsedPeriod.month,
      compareMonth: parsedPeriod.compareMode ? parsedPeriod.compareMonth : undefined,
      projectId: questionFilters.projectId,
      department: scope.role === 'admin' ? questionFilters.department : undefined,
      employeeNo: scope.role === 'admin' ? questionFilters.employeeNo : scope.employeeNo,
      metric: explicitMetric ?? 'expense',
      hasUserFilter: Boolean(
        questionFilters.projectId ||
          (scope.role === 'admin' && (questionFilters.department || questionFilters.employeeNo)),
      ),
    }
  } else if (context && canInherit) {
    // A new amount request must not reuse a workflow subset or the reconciliation summary.
    const newSummary = detected?.intent === 'monthly_summary' &&
      (context.intent === 'pending_receipts' || context.intent === 'erp_status')
    const groupBy: EnswerGroupBy = questionGroup ?? (newSummary ? 'none' : context.groupBy) ?? 'none'
    let intent = newSummary ? 'monthly_summary' : context.intent
    if (questionGroup) intent = groupToBreakdownIntent(questionGroup)
    let month = context.month
    let compareMonth = context.compareMonth
    if (parsedPeriod.hasPeriod) {
      month = parsedPeriod.month
      compareMonth = parsedPeriod.compareMode ? parsedPeriod.compareMonth : undefined
      if (parsedPeriod.compareMode && (intent === 'monthly_summary' || intent === 'month_compare')) {
        intent = 'month_compare'
      }
    }
    if (
      ['monthly_summary', 'month_compare', 'project_breakdown', 'department_breakdown', 'employee_breakdown'].includes(
        intent,
      )
    ) {
      if (groupBy === 'project') intent = 'project_breakdown'
      else if (groupBy === 'department') intent = 'department_breakdown'
      else if (groupBy === 'employee') intent = 'employee_breakdown'
      else intent = compareMonth ? 'month_compare' : 'monthly_summary'
    }
    const projectId = questionFilters.projectId ?? (allGroups ? undefined : context.projectId)
    // A newly named employee or team replaces the prior subject. A month-only follow-up keeps it.
    const keepSubject = !allGroups && !questionFilters.employeeNo && !questionFilters.department
    const department = scope.role === 'admin' ? (keepSubject ? context.department : questionFilters.department) : undefined
    const employeeNo = scope.role === 'admin' ? (keepSubject ? context.employeeNo : questionFilters.employeeNo) : scope.employeeNo
    plan = {
      intent,
      groupBy,
      month,
      compareMonth,
      projectId,
      department,
      employeeNo,
      metric: explicitMetric ?? context.metric ?? 'expense',
      hasUserFilter: Boolean(projectId || department || (scope.role === 'admin' && employeeNo)),
    }
  } else if (!context && !detected) {
    return clarifyReply(
      'clarify',
      '이전 질문의 조건을 이어받을 수 없어요. 기간과 대상을 함께 알려주세요. 예: 이번 달 프로젝트별 지출',
      suggestions,
    )
  } else {
    return clarifyReply(
      'unknown',
      '질문을 이해하지 못했어요. 기간·대상·지표를 넣어 다시 물어봐 주세요. 예: 이번 달 프로젝트별 지출',
      suggestions,
    )
  }

  if (plan.compareMonth && plan.intent === 'monthly_summary') plan.intent = 'month_compare'
  if (!plan.compareMonth && plan.intent === 'month_compare') plan.intent = 'monthly_summary'

  if (
    plan.intent === 'monthly_summary' &&
    !plan.month &&
    !plan.compareMonth &&
    plan.groupBy === 'none' &&
    !plan.hasUserFilter
  ) {
    return clarifyReply(
      'clarify',
      '어느 기간의 지출이 궁금하신가요? 기간과 기준을 알려주세요. 예: 이번 달, 지난달, 2026년 11월',
      suggestions,
    )
  }

  if (
    scope.role === 'employee' &&
    (plan.intent === 'department_breakdown' ||
      plan.intent === 'employee_breakdown' ||
      plan.groupBy === 'department' ||
      plan.groupBy === 'employee')
  ) {
    probeOwnScope(data, scope)
    return clarifyReply('scope_denied', SCOPE_DENIED_ANSWER, suggestions)
  }
  if (scope.role === 'employee' && plan.intent === 'erp_status') {
    probeOwnScope(data, scope)
    return clarifyReply('scope_denied', ERP_DENIED_ANSWER, suggestions)
  }

  const defaultMonthIntents = new Set([
    'monthly_summary',
    'month_compare',
    'project_breakdown',
    'department_breakdown',
    'employee_breakdown',
    'top_project',
  ])
  if (defaultMonthIntents.has(plan.intent)) {
    if (!plan.month) plan.month = currentMonth
    if (plan.intent === 'month_compare' && !plan.compareMonth) plan.compareMonth = shiftMonth(currentMonth, -1)
  }

  let reply: EnswerReply
  try {
    switch (plan.intent) {
      case 'month_compare':
        reply = computeMonthlyCompare(scope, plan, data, currentMonth)
        break
      case 'project_breakdown':
      case 'department_breakdown':
      case 'employee_breakdown':
        reply = plan.compareMonth
          ? computeGroupedCompare(scope, plan, data, employees, projects, currentMonth)
          : computeBreakdown(scope, plan, data, employees, projects)
        break
      case 'top_project':
        reply = computeTopProject(scope, plan, data, employees, projects)
        break
      case 'pending_receipts':
        reply = computePending(scope, plan, data, employees, projects)
        break
      case 'erp_status':
        reply = computeErp(data, scope, plan)
        break
      case 'monthly_summary':
      default:
        reply = computeSummary(scope, plan, data, employees, projects)
        break
    }
  } catch {
    return errorReply(plan.intent, DATA_ERROR_ANSWER, suggestions)
  }
  if (reply.kind === 'answer' && question.includes('승인금액')) {
    reply.answer = '카드 승인금액 기준으로 관리자 승인 여부와 관계없이 집계합니다. ' + reply.answer
  }
  return applyProvider(reply, scope, input.provider)
}

export function isEnswerEnabled(env?: Record<string, string | undefined>): boolean {
  return env?.KHUDDAK_ENSWER === '1'
}

export function createEnswer(options: Omit<EnswerAskInput, 'question'>): {
  ask(question: string): Promise<EnswerReply>
  suggestions(): string[]
} {
  return {
    ask(question: string) {
      return askEnswer({ ...options, question })
    },
    suggestions() {
      let now: Date | undefined
      try {
        now = options.now ? options.now() : undefined
      } catch {
        now = undefined
      }
      return enswerSuggestions(options.scope, now)
    },
  }
}
