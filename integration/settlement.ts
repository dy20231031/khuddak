// Pure policy shared by the receipt form, finance inbox and versioned approval handler.
type Money = Record<'total' | 'taxableSupply' | 'exempt' | 'vat', number | null>
type Posting = Money & Record<'purposeAccount' | 'purposeSubAccount' | 'projectId', string | null>
const won = (amount:number) => amount.toLocaleString('ko-KR') + '원'

export function checkAmounts({total,taxableSupply,exempt,vat}: Money) {
  const parts = [taxableSupply, exempt, vat].filter((n):n is number => n != null)
  const sum = parts.reduce((a,b) => a+b, 0)
  const complete = parts.length === 3
  const delta = total == null ? null : sum - total
  // An incomplete breakdown gives a lower bound, never a reconstructed amount.
  const conflict = delta != null && (delta > 0 || complete && delta < 0)
  const over = total != null && vat != null && vat > total
  const error = conflict && total != null && delta != null
    ? (over ? '부가세가 총액보다 큽니다. ' : '') +
      (complete ? '세부 금액 합계 ' : '확인된 세부 금액만 ') + won(sum) +
      ' · 총액 ' + won(total) + ' · 차이 ' + (complete ? '' : '최소 ') + (delta > 0 ? '+' : '') + won(delta)
    : ''
  const missing = [total == null && '총 결제금액', vat == null && '부가세'].filter(Boolean)
  const issues = [error, missing.length ? '미확인 금액 · ' + missing.join(', ') : ''].filter(Boolean)
  return { conflict, error, issues, needsReview: !complete && !issues.length }
}

export function checkSettlement(row:Posting) {
  const amounts = checkAmounts(row)
  const missing = [!row.projectId && '프로젝트', !row.purposeAccount && '계정과목', !row.purposeSubAccount && '계정세목'].filter(Boolean)
  const issues = [...amounts.issues]
  if (missing.length) issues.push('미선택 · ' + missing.join(', '))
  return { ...amounts, issues, blocked: !!issues.length, needsReview: !issues.length && amounts.needsReview }
}

export const reviewNotice = '과세 공급가액 또는 면세 금액이 비어 있습니다. 원본에도 금액 구성이 표시되지 않았다면 총액과 부가세를 직접 대조한 뒤 승인하세요.'
