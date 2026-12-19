import type { ReceiptRecord } from '../store.ts'

export type EnswerRole = 'employee' | 'admin'
export type EnswerScope = { role: 'employee'; employeeNo: string } | { role: 'admin' }
export type EnswerWorkflowState = 'submitted' | 'returned' | 'approved'

export type EnswerReceipt = Pick<
  ReceiptRecord,
  | 'id'
  | 'employeeNo'
  | 'employeeName'
  | 'department'
  | 'paidOn'
  | 'projectId'
  | 'purposeAccount'
  | 'total'
  | 'taxableSupply'
  | 'exempt'
  | 'vat'
  | 'expenseAmount'
> & {
  workflow: { state: EnswerWorkflowState }
  settlementEligible?: boolean | null
  duplicateState?: 'none' | 'suspect' | null
  duplicateResolution?: 'distinct' | 'duplicate' | null
  projectName?: string | null
}

export type EnswerProject = { id: string; name: string }
export type EnswerEmployee = { employeeNo: string; name: string; department: string }

export type EnswerFilters = {
  month?: string | null
  employeeNo?: string | null
  department?: string | null
  status?: string | null
  settlementOnly?: boolean | null
}

export type EnswerErpSummary = {
  total: number
  matched: number
  mismatch: number
  needsReview: number
  confirmed?: number
  unreviewed?: number
}

export type EnswerDataAccess = {
  listReceipts(filters: EnswerFilters): EnswerReceipt[]
  listProjects(): EnswerProject[]
  listEmployees(): EnswerEmployee[]
  erpSummary?(): EnswerErpSummary | null
}

export type EnswerTableCell = string | number | null
export type EnswerTable = {
  title: string
  columns: string[]
  rows: EnswerTableCell[][]
  note?: string
}

export type EnswerCardTone = 'default' | 'positive' | 'warning' | 'danger'
export type EnswerSummaryCard = {
  label: string
  value: string
  hint?: string
  tone?: EnswerCardTone
}

export type EnswerGroupBy = 'project' | 'department' | 'employee' | 'workflow' | 'none'
export type EnswerMetric = 'expense' | 'total'

export type EnswerContext = {
  intent: string
  groupBy?: EnswerGroupBy
  month?: string
  compareMonth?: string
  projectId?: string
  employeeNo?: string
  department?: string
  metric?: EnswerMetric
}

export type EnswerReplyFilters = {
  month?: string
  compareMonth?: string
  projectId?: string
  employeeNo?: string
  department?: string
}

export type EnswerReplyKind = 'answer' | 'clarify' | 'empty' | 'error'

export type EnswerReply = {
  kind: EnswerReplyKind
  intent: string
  answer: string
  suggestions: string[]
  cards?: EnswerSummaryCard[]
  tables?: EnswerTable[]
  context?: EnswerContext
  filters?: EnswerReplyFilters
  facts?: unknown
}

/**
 * Provider input: computed, aggregated context only.
 * Deliberately excludes the raw question, the data access/store, keys and raw DB rows.
 */
export type EnswerAnswerContext = {
  role: EnswerRole
  intent: string
  kind: 'answer' | 'empty'
  period: { month: string | null; compareMonth: string | null }
  month: string | null
  compareMonth: string | null
  groupBy: EnswerGroupBy
  metric: EnswerMetric
  filters: EnswerReplyFilters
  receiptCount: number
  counts: {
    receipts: number
    pending: number
    submitted: number
    returned: number
    approved: number
  }
  missing: { total: number; expense: number }
  cards: EnswerSummaryCard[]
  tables: EnswerTable[]
  facts: unknown
}

export type EnswerAnswerProvider = {
  name: string
  compose(ctx: EnswerAnswerContext): string | Promise<string>
}

export type EnswerAskInput = {
  question: string
  scope: EnswerScope
  data: EnswerDataAccess
  context?: EnswerContext
  now?: () => Date
  provider?: EnswerAnswerProvider
}

export type EnswerCreateOptions = Omit<EnswerAskInput, 'question'>

export type EnswerClient = {
  ask(question: string): Promise<EnswerReply>
  suggestions(): string[]
}
