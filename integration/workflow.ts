import { ValidationError } from '../server/src/domain.ts'
import type { SqliteStore } from '../server/src/store.ts'
import { checkSettlement, reviewNotice } from './settlement.ts'

// Authorization is handled by the integrated session router. Never accept identity or state from the body.
export function decideReceipt(store: SqliteStore, id: string, input: Record<string, unknown>) {
  const { action, version } = input
  if (Object.keys(input).some(k => !['action', 'version', 'reason','amountsReviewed'].includes(k)) ||
      ('amountsReviewed' in input && (action !== 'approve' || typeof input.amountsReviewed !== 'boolean')) ||
      (action !== 'approve' && action !== 'return')) {
    throw new ValidationError(422, 'INVALID_DECISION', '승인 또는 보완 요청을 선택하세요.')
  }
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    throw new ValidationError(422, 'INVALID_RECEIPT_VERSION', '검토 중인 영수증의 버전이 필요합니다.')
  }
  const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
  if (action === 'return' && (!reason || [...reason].length > 300 || reason.includes('\0'))) {
    throw new ValidationError(422, 'INVALID_RETURN_REASON', '보완 사유를 1~300자로 입력하세요.')
  }
  if (action === 'approve') {
    const current = store.getReceipt(id)
    // The store rechecks version and state inside the write transaction. Keep its conflict errors.
    if (current?.workflow.version === version && current.workflow.state === 'submitted') {
      if (current.duplicateState === 'suspect') {
        throw new ValidationError(422, 'DUPLICATE_REVIEW_REQUIRED', '중복 의심 내역입니다. 별도 거래인지 확인하거나 보완을 요청하세요.')
      }
      const check = checkSettlement(current)
      if (check.blocked) {
        throw new ValidationError(422, 'SETTLEMENT_INVALID', check.issues.join(' / ') + '. 사원에게 보완을 요청하세요.')
      }
      if (check.needsReview && input.amountsReviewed !== true) {
        throw new ValidationError(422, 'AMOUNT_REVIEW_REQUIRED', reviewNotice)
      }
    }
  }
  const receipt = store.decideReceipt(id, action === 'return'
    ? { action, version, reason }
    : { action, version })
  if (!receipt) throw new ValidationError(404, 'NOT_FOUND', '영수증을 찾을 수 없습니다.')
  return receipt
}
