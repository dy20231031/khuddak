export const fields = ['total', 'taxableSupply', 'exempt', 'vat'] as const
export type Field = typeof fields[number]
export type Evidence = Record<Field, number | null> & {
  businessNo: string | null
  paidOn: string | null
  approvalNo: string | null
}
export type Voucher = Evidence & { voucherId: string }
export type ReviewInput = { ai: Evidence, erpCandidates: Voucher[] }
export type Issue = Field | 'missing_key' | 'no_candidate' | 'multiple_candidates' | 'ai_sum' | 'erp_sum'

function key(row: Evidence) {
  const business = typeof row.businessNo === 'string' ? row.businessNo.replace(/[\s-]/g, '') : ''
  const approval = typeof row.approvalNo === 'string' ? row.approvalNo.trim() : ''
  const date = row.paidOn
  if (!/^\d{10}$/.test(business) || !approval || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  const day = new Date(date + 'T00:00:00Z')
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== date) return null
  return JSON.stringify([business, date, approval])
}

export function won(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function expenseOf(row: Evidence | null) {
  const total = won(row?.total), vat = won(row?.vat)
  return total === null || vat === null || vat > total ? null : total - vat
}

// 세부 합계에서 총액을 뺀다. 미인식은 0원으로 보정하지 않는다.
function sumGap(row: Evidence | null) {
  if (!row || fields.some(field => won(row[field]) === null)) return null
  return row.taxableSupply! + row.exempt! + row.vat! - row.total!
}

export function review({ai, erpCandidates}: ReviewInput) {
  const identifier = key(ai)
  const matches = identifier ? erpCandidates.filter(row => key(row) === identifier) : []
  const voucher = matches.length === 1 ? matches[0] : null
  const issues: Issue[] = []
  if (!identifier) issues.push('missing_key')
  else if (!matches.length) issues.push('no_candidate')
  else if (!voucher) issues.push('multiple_candidates')
  let missing = !voucher
  const rows = fields.map(field => {
    const left = won(ai[field]), right = won(voucher?.[field])
    const delta = left === null || right === null ? null : right - left
    if (delta === null) missing = true
    if (voucher && delta !== 0) issues.push(field)
    return {field, ai:left, erp:right, delta}
  })
  const aiGap = sumGap(ai), erpGap = sumGap(voucher)
  if (aiGap) issues.push('ai_sum')
  if (erpGap) issues.push('erp_sum')
  const status = missing ? '확인 필요' : issues.length ? '불일치' : '일치'
  return {
    status, issues, rows, aiGap, erpGap, expense:expenseOf(ai), erpExpense:expenseOf(voucher),
    candidateIds:matches.map(v => v.voucherId), voucherId:voucher?.voucherId ?? null,
    adminConfirmed:false as const
  }
}
export type ReviewResult = ReturnType<typeof review>
