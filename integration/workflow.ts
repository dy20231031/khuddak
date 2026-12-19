import { ValidationError } from '../server/src/domain.ts'
import type { SqliteStore } from '../server/src/store.ts'

// Authorization is handled by the integrated session router. Never accept identity or state from the body.
export function decideReceipt(store: SqliteStore, id: string, input: Record<string, unknown>) {
  const { action, version } = input
  if (Object.keys(input).some(k => !['action', 'version', 'reason'].includes(k)) ||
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
  const receipt = store.decideReceipt(id, action === 'return'
    ? { action, version, reason }
    : { action, version })
  if (!receipt) throw new ValidationError(404, 'NOT_FOUND', '영수증을 찾을 수 없습니다.')
  return receipt
}
