// Duplicate-settlement judgment for receipt registration (#51 P0).
// Pure rules only: no DB, network, console or raw image data. Existing receipts are compared across the whole DB,
// but the returned duplicateOf is populated only when the matching receipt belongs to the same employee.

export type ReceiptDuplicateState = 'none' | 'suspect'
export type ReceiptDuplicateReason =
  | 'SAME_IMAGE'
  | 'SAME_APPROVAL_AND_AMOUNT'
  | 'SAME_APPROVAL_DIFFERENT_DATE'
  | 'SAME_APPROVAL_DIFFERENT_AMOUNT'
  | 'SAME_BUSINESS_DATE_AMOUNT'

export type ReceiptDuplicateCandidate = {
  id: string
  employeeNormalized: string
  businessNoNormalized: string
  paidOn: string
  approvalNo: string | null
  total: number | null
  vat: number | null
  taxableSupply: number | null
  exempt: number | null
  imageHash: string | null
}

export type ReceiptDuplicateDraft = Pick<
  ReceiptDuplicateCandidate,
  'employeeNormalized' | 'businessNoNormalized' | 'paidOn' | 'approvalNo' | 'total' | 'vat' | 'taxableSupply' | 'exempt'
>

export type ReceiptDuplicateJudgment =
  | { state: 'none'; duplicateOf: null; reasons: [] }
  | { state: 'strong' | 'suspect'; duplicateOf: string | null; reasons: ReceiptDuplicateReason[] }

const NONE: ReceiptDuplicateJudgment = { state: 'none', duplicateOf: null, reasons: [] }

function sameAmounts(a: ReceiptDuplicateDraft | ReceiptDuplicateCandidate, b: ReceiptDuplicateCandidate): boolean {
  return a.total === b.total && a.vat === b.vat && a.taxableSupply === b.taxableSupply && a.exempt === b.exempt
}

/**
 * Strong duplicate -> reject atomically with 409 DUPLICATE_RECEIPT.
 *   - identical non-empty image SHA-256 (any employee), or
 *   - same businessNo + paidOn + non-empty approvalNo + same non-null total (the same card transaction).
 * Suspect duplicate -> store, but exclude from settlement until an administrator confirms.
 *   - same businessNo + approvalNo but different payment date or amount (including month-dodging date edits), or
 *   - same businessNo + paidOn + non-null total & vat with at least one side missing approvalNo.
 * Same total with different non-empty approval numbers (or different businessNo/paidOn) is not a duplicate.
 */
export function judgeReceiptDuplicate(
  draft: ReceiptDuplicateDraft,
  imageHash: string | null,
  existing: readonly ReceiptDuplicateCandidate[],
): ReceiptDuplicateJudgment {
  let strong: { candidate: ReceiptDuplicateCandidate; reasons: ReceiptDuplicateReason[] } | null = null
  let suspect: { candidate: ReceiptDuplicateCandidate; reasons: ReceiptDuplicateReason[] } | null = null

  for (const candidate of existing) {
    const strongReasons: ReceiptDuplicateReason[] = []
    const suspectReasons: ReceiptDuplicateReason[] = []
    if (imageHash && candidate.imageHash && imageHash === candidate.imageHash) {
      strongReasons.push('SAME_IMAGE')
    }
    const sameBusiness =
      draft.businessNoNormalized === candidate.businessNoNormalized
    const sameKey =
      draft.businessNoNormalized === candidate.businessNoNormalized && draft.paidOn === candidate.paidOn
    const bothApproval = draft.approvalNo !== null && candidate.approvalNo !== null
    const sameApproval = bothApproval && draft.approvalNo === candidate.approvalNo
    // Strong only when the actual payment date and total also match; a changed date or amount is a suspect.
    if (sameBusiness && sameApproval) {
      if (draft.paidOn === candidate.paidOn && draft.total !== null && draft.total === candidate.total) {
        strongReasons.push('SAME_APPROVAL_AND_AMOUNT')
      } else if (draft.paidOn !== candidate.paidOn) {
        suspectReasons.push('SAME_APPROVAL_DIFFERENT_DATE')
      } else {
        suspectReasons.push('SAME_APPROVAL_DIFFERENT_AMOUNT')
      }
    } else if (
      sameKey &&
      draft.total !== null &&
      draft.vat !== null &&
      draft.total === candidate.total &&
      draft.vat === candidate.vat &&
      !(bothApproval && draft.approvalNo !== candidate.approvalNo)
    ) {
      suspectReasons.push('SAME_BUSINESS_DATE_AMOUNT')
    }

    if (strongReasons.length > 0 && strong === null) strong = { candidate, reasons: strongReasons }
    if (strongReasons.length === 0 && suspectReasons.length > 0 && suspect === null) {
      suspect = { candidate, reasons: suspectReasons }
    }
  }

  const chose = strong ?? suspect
  if (!chose) return NONE
  const sameEmployee = chose.candidate.employeeNormalized === draft.employeeNormalized
  return {
    state: strong ? 'strong' : 'suspect',
    duplicateOf: sameEmployee ? chose.candidate.id : null,
    reasons: chose.reasons,
  }
}
