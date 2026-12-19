export type ReceiptSettlementInput = {
  workflow?: { state?: string | null } | null
  duplicateState?: string | null
  duplicateResolution?: string | null
  settlementEligible?: boolean | null
  total?: number | null
  expenseAmount?: number | null
}

export type ReceiptStatusGroup =
  | 'settled'
  | 'submitted'
  | 'returned'
  | 'duplicate_suspect'
  | 'duplicate_confirmed'
  | 'ineligible'

export const SETTLEMENT_STATUS_TOKENS = [
  'all',
  'approved',
  'submitted',
  'pending',
  'returned',
  'settled',
  'unsettled',
  'suspect',
  'confirmed',
  'duplicate',
  'missingAmount',
  'amountMissing',
] as const

const knownSettlementStatusTokens = new Set<string>(
  SETTLEMENT_STATUS_TOKENS.map((token) => token.toLowerCase()),
)

export function isKnownSettlementStatusToken(token: string): boolean {
  return knownSettlementStatusTokens.has(token.trim().toLowerCase())
}

export function parseSettlementStatuses(raw: string | null | undefined): string[] {
  if (!raw) return []

  const statuses: string[] = []
  const seen = new Set<string>()

  for (const part of raw.split(',')) {
    const token = part.trim().toLowerCase()
    if (!token || seen.has(token)) continue
    seen.add(token)
    statuses.push(token)
  }

  return statuses
}

export function isSettlementEligibleReceipt(receipt: ReceiptSettlementInput): boolean {
  if (receipt.settlementEligible === false) return false
  if (receipt.duplicateState === 'suspect') return false
  if (receipt.duplicateResolution === 'duplicate') return false
  return true
}

export function isSettledReceipt(receipt: ReceiptSettlementInput): boolean {
  return isSettlementEligibleReceipt(receipt) && receipt.workflow?.state === 'approved'
}

export function classifyReceiptStatus(receipt: ReceiptSettlementInput): ReceiptStatusGroup {
  if (receipt.duplicateResolution === 'duplicate') return 'duplicate_confirmed'
  if (receipt.duplicateState === 'suspect') return 'duplicate_suspect'
  if (!isSettlementEligibleReceipt(receipt)) return 'ineligible'
  if (receipt.workflow?.state === 'approved') return 'settled'
  if (receipt.workflow?.state === 'returned') return 'returned'
  return 'submitted'
}

export function receiptSettlementLabel(receipt: ReceiptSettlementInput): string {
  switch (classifyReceiptStatus(receipt)) {
    case 'settled':
      return '정산'
    case 'submitted':
      return '대기'
    case 'returned':
      return '보완'
    case 'duplicate_suspect':
      return '중복 의심'
    case 'duplicate_confirmed':
      return '중복 확정'
    case 'ineligible':
      return '정산 제외'
  }
}

export function receiptStatusLabel(receipt: ReceiptSettlementInput): string {
  const group = classifyReceiptStatus(receipt)

  if (group === 'duplicate_suspect') return '중복 의심'
  if (group === 'duplicate_confirmed') return '중복 확정'

  if (group === 'ineligible') {
    return receipt.workflow?.state === 'approved'
      ? '승인 · 정산 제외'
      : '제출 · 정산 제외'
  }

  const workflowLabel =
    receipt.workflow?.state === 'approved'
      ? '승인'
      : receipt.workflow?.state === 'returned'
        ? '보완'
        : '제출'

  return `${workflowLabel} · ${receiptSettlementLabel(receipt)}`
}

export function matchesSettlementStatus(
  receipt: ReceiptSettlementInput,
  raw: string | null | undefined,
): boolean {
  const tokens = parseSettlementStatuses(raw)
  if (tokens.length === 0) return true

  const group = classifyReceiptStatus(receipt)

  for (const token of tokens) {
    switch (token) {
      case 'all':
        return true
      case 'approved':
        // The approved filter is settlement-scoped: the workflow must be
        // approved and the receipt must not be excluded as a duplicate.
        if (receipt.workflow?.state === 'approved' && isSettlementEligibleReceipt(receipt)) {
          return true
        }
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
      case 'missingamount':
      case 'amountmissing':
        if (
          receipt.total === null ||
          receipt.total === undefined ||
          receipt.expenseAmount === null ||
          receipt.expenseAmount === undefined
        ) {
          return true
        }
        break
      default:
        break
    }
  }

  return false
}
