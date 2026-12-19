export type EnswerUiCardTone = 'default' | 'positive' | 'warning' | 'danger'

export type EnswerUiCard = {
  label: string
  value: string
  hint?: string
  tone?: EnswerUiCardTone
}

export type EnswerUiTable = {
  title: string
  columns: string[]
  rows: Array<Array<string | number | null>>
  note?: string
}

export type EnswerUiKind = 'answer' | 'clarify' | 'empty' | 'error'

export type EnswerUiReply = {
  kind: EnswerUiKind
  answer: string
  suggestions?: string[]
  cards?: EnswerUiCard[]
  tables?: EnswerUiTable[]
}

export type EnswerUiRole = 'employee' | 'admin'

/** Exact recommendation wording shared with the server suggestions. */
export const ENSWER_DEFAULT_SUGGESTIONS: Readonly<Record<EnswerUiRole, readonly string[]>> = {
  employee: [
    '이번 달 내 총 사용 금액은?',
    '아직 처리되지 않은 영수증은?',
    '프로젝트별로 얼마를 사용했어?',
    '지난달과 비교하면 얼마나 사용했어?',
  ],
  admin: [
    '이번 달 전체 사용 금액은?',
    '프로젝트별 지출 합계를 보여줘.',
    '지출이 가장 많은 프로젝트는?',
    '사원별 사용 금액을 보여줘.',
    '처리가 필요한 영수증은 몇 건이야?',
  ],
}

export const ENSWER_ERROR_MESSAGE = '답변을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.'
export const ENSWER_DISABLED_MESSAGE = '지금은 ENSWER를 사용할 수 없어요. 잠시 후 다시 시도해 주세요.'
export const ENSWER_LOADING_MESSAGE = '조회 중…'
export const ENSWER_INPUT_PLACEHOLDER = '궁금한 내용을 입력해 주세요'

function cleanText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

function cleanStringList(value: unknown, limit: number): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const result: string[] = []
  for (const item of value) {
    const text = cleanText(item)
    if (text && !result.includes(text)) result.push(text)
    if (result.length >= limit) break
  }
  return result.length > 0 ? result : undefined
}

/** Initial suggestion buttons: the prop wins when it has usable strings, otherwise the role defaults. */
export function enswerInitialSuggestions(role: EnswerUiRole, suggestions?: readonly string[]): string[] {
  const fromProps = cleanStringList(suggestions, 8)
  if (fromProps && fromProps.length > 0) return fromProps
  return [...ENSWER_DEFAULT_SUGGESTIONS[role === 'admin' ? 'admin' : 'employee']]
}

/** Safe, generic error text. The raw exception is intentionally ignored so no key/path/stack leaks. */
export function enswerErrorMessage(_error?: unknown, fallback: string = ENSWER_ERROR_MESSAGE): string {
  return cleanText(fallback) ?? ENSWER_ERROR_MESSAGE
}

export function enswerKindLabel(kind: EnswerUiKind): string {
  if (kind === 'clarify') return '되묻기'
  if (kind === 'empty') return '자료 없음'
  if (kind === 'error') return '오류'
  return '답변'
}

export function enswerShouldSend(text: string, disabled: boolean, pending: boolean): boolean {
  return typeof text === 'string' && text.trim().length > 0 && !disabled && !pending
}

function normalizeCards(value: unknown): EnswerUiCard[] | undefined {
  if (!Array.isArray(value)) return undefined
  const cards: EnswerUiCard[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const raw = item as Record<string, unknown>
    const label = cleanText(raw.label)
    const cardValue = cleanText(raw.value)
    if (!label || !cardValue) continue
    const card: EnswerUiCard = { label, value: cardValue }
    const hint = cleanText(raw.hint)
    if (hint) card.hint = hint
    if (raw.tone === 'positive' || raw.tone === 'warning' || raw.tone === 'danger') {
      card.tone = raw.tone as EnswerUiCardTone
    }
    else card.tone = 'default'
    cards.push(card)
    if (cards.length >= 8) break
  }
  return cards.length > 0 ? cards : undefined
}

function normalizeCell(value: unknown): string | number | null {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  return null
}

function normalizeTables(value: unknown): EnswerUiTable[] | undefined {
  if (!Array.isArray(value)) return undefined
  const tables: EnswerUiTable[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const raw = item as Record<string, unknown>
    const columns = Array.isArray(raw.columns)
      ? raw.columns.map((column) => (typeof column === 'string' ? column : String(column ?? ''))).filter((column) => column.length > 0)
      : []
    if (columns.length === 0) continue
    const rows: Array<Array<string | number | null>> = Array.isArray(raw.rows)
      ? raw.rows
          .filter((row): row is unknown[] => Array.isArray(row))
          .map((row) => columns.map((_, index) => normalizeCell(row[index])))
      : []
    const title = cleanText(raw.title) ?? '표'
    const table: EnswerUiTable = { title, columns, rows }
    const note = cleanText(raw.note)
    if (note) table.note = note
    tables.push(table)
    if (tables.length >= 4) break
  }
  return tables.length > 0 ? tables : undefined
}

/** Defensive normalisation of whatever the parent's sendQuestion resolved with. Invalid payloads become a safe error reply. */
export function normalizeEnswerReply(raw: unknown): EnswerUiReply {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { kind: 'error', answer: ENSWER_ERROR_MESSAGE }
  }
  const value = raw as Record<string, unknown>
  const kind: EnswerUiKind =
    value.kind === 'answer' || value.kind === 'clarify' || value.kind === 'empty' || value.kind === 'error'
      ? value.kind
      : 'error'
  const answer = cleanText(value.answer)
  if (!answer) return { kind: 'error', answer: ENSWER_ERROR_MESSAGE }
  const reply: EnswerUiReply = { kind, answer }
  const suggestions = cleanStringList(value.suggestions, 8)
  if (suggestions && suggestions.length > 0) reply.suggestions = suggestions
  const cards = normalizeCards(value.cards)
  if (cards && cards.length > 0) reply.cards = cards
  const tables = normalizeTables(value.tables)
  if (tables && tables.length > 0) reply.tables = tables
  return reply
}
