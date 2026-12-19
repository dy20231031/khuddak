import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SETTLEMENT_STATUS_TOKENS,
  classifyReceiptStatus,
  isKnownSettlementStatusToken,
  isSettledReceipt,
  isSettlementEligibleReceipt,
  matchesSettlementStatus,
  parseSettlementStatuses,
  receiptSettlementLabel,
  receiptStatusLabel,
  type ReceiptSettlementInput,
} from '../src/settlement-scope.ts'

test('정산 상태 토큰 목록과 알려진 토큰 판별은 정확히 일치한다', () => {
  assert.deepEqual(SETTLEMENT_STATUS_TOKENS, [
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
  ])

  for (const token of SETTLEMENT_STATUS_TOKENS) {
    assert.equal(isKnownSettlementStatusToken(token), true)
    assert.equal(isKnownSettlementStatusToken(`  ${token.toUpperCase()} \t`), true)
  }

  assert.equal(isKnownSettlementStatusToken(''), false)
  assert.equal(isKnownSettlementStatusToken('unknown'), false)
  assert.equal(isKnownSettlementStatusToken('settled '), true)
  assert.equal(isKnownSettlementStatusToken('settled,approved'), false)
})

test('상태 파서는 쉼표 구분, 공백, 대소문자, 빈 값, 중복을 순서대로 정리한다', () => {
  assert.deepEqual(parseSettlementStatuses(null), [])
  assert.deepEqual(parseSettlementStatuses(undefined), [])
  assert.deepEqual(parseSettlementStatuses(''), [])
  assert.deepEqual(parseSettlementStatuses('  , ,,  '), [])
  assert.deepEqual(
    parseSettlementStatuses(' Approved, pending ,APPROVED,, MissingAmount ,pending, UNKNOWN '),
    ['approved', 'pending', 'missingamount', 'unknown'],
  )
  assert.deepEqual(parseSettlementStatuses('settled'), ['settled'])
})

test('정산 제외 사유가 없으면 정산 대상이고 제외 값은 중복 여부보다 넓게 차단한다', () => {
  assert.equal(isSettlementEligibleReceipt({}), true)
  assert.equal(isSettlementEligibleReceipt({ settlementEligible: null }), true)
  assert.equal(isSettlementEligibleReceipt({ settlementEligible: true }), true)
  assert.equal(isSettlementEligibleReceipt({ settlementEligible: false }), false)
  assert.equal(isSettlementEligibleReceipt({ duplicateState: 'suspect' }), false)
  assert.equal(isSettlementEligibleReceipt({ duplicateResolution: 'duplicate' }), false)
  assert.equal(
    isSettlementEligibleReceipt({ duplicateState: 'suspect', duplicateResolution: 'duplicate' }),
    false,
  )
  assert.equal(isSettlementEligibleReceipt({ duplicateState: 'resolved' }), true)
  assert.equal(isSettlementEligibleReceipt({ duplicateResolution: 'ignored' }), true)
})

test('정산 완료는 정산 대상이면서 워크플로가 승인된 경우에만 참이다', () => {
  assert.equal(isSettledReceipt({ workflow: { state: 'approved' } }), true)
  assert.equal(isSettledReceipt({ workflow: { state: 'submitted' } }), false)
  assert.equal(isSettledReceipt({ workflow: { state: 'returned' } }), false)
  assert.equal(isSettledReceipt({ workflow: { state: null } }), false)
  assert.equal(isSettledReceipt({}), false)
  assert.equal(
    isSettledReceipt({ workflow: { state: 'approved' }, settlementEligible: false }),
    false,
  )
  assert.equal(
    isSettledReceipt({ workflow: { state: 'approved' }, duplicateState: 'suspect' }),
    false,
  )
  assert.equal(
    isSettledReceipt({ workflow: { state: 'approved' }, duplicateResolution: 'duplicate' }),
    false,
  )
})

test('상태 분류는 승인, 대기, 보완의 기본 그룹을 결정한다', () => {
  assert.equal(classifyReceiptStatus({ workflow: { state: 'approved' } }), 'settled')
  assert.equal(classifyReceiptStatus({ workflow: { state: 'submitted' } }), 'submitted')
  assert.equal(classifyReceiptStatus({ workflow: { state: 'pending' } }), 'submitted')
  assert.equal(classifyReceiptStatus({ workflow: { state: 'returned' } }), 'returned')
  assert.equal(classifyReceiptStatus({ workflow: { state: null } }), 'submitted')
  assert.equal(classifyReceiptStatus({ workflow: null }), 'submitted')
  assert.equal(classifyReceiptStatus({ workflow: { state: 'unknown' } }), 'submitted')
  assert.equal(classifyReceiptStatus({}), 'submitted')
})

test('상태 분류는 중복 확정, 중복 의심, 기타 정산 제외 사유 순서를 따른다', () => {
  assert.equal(classifyReceiptStatus({ duplicateState: 'suspect' }), 'duplicate_suspect')
  assert.equal(
    classifyReceiptStatus({ duplicateResolution: 'duplicate' }),
    'duplicate_confirmed',
  )
  assert.equal(
    classifyReceiptStatus({
      workflow: { state: 'approved' },
      duplicateState: 'suspect',
      duplicateResolution: 'duplicate',
    }),
    'duplicate_confirmed',
  )
  assert.equal(
    classifyReceiptStatus({
      workflow: { state: 'approved' },
      duplicateState: 'suspect',
    }),
    'duplicate_suspect',
  )
  assert.equal(
    classifyReceiptStatus({
      workflow: { state: 'approved' },
      settlementEligible: false,
    }),
    'ineligible',
  )
  assert.equal(classifyReceiptStatus({ settlementEligible: false }), 'ineligible')
  assert.equal(
    classifyReceiptStatus({
      workflow: { state: 'returned' },
      settlementEligible: false,
    }),
    'ineligible',
  )
})

test('정산 라벨은 모든 상태 그룹을 한국어로 표현한다', () => {
  assert.equal(receiptSettlementLabel({ workflow: { state: 'approved' } }), '정산')
  assert.equal(receiptSettlementLabel({ workflow: { state: 'submitted' } }), '대기')
  assert.equal(receiptSettlementLabel({ workflow: { state: 'returned' } }), '보완')
  assert.equal(receiptSettlementLabel({ duplicateState: 'suspect' }), '중복 의심')
  assert.equal(receiptSettlementLabel({ duplicateResolution: 'duplicate' }), '중복 확정')
  assert.equal(receiptSettlementLabel({ settlementEligible: false }), '정산 제외')
  assert.equal(
    receiptSettlementLabel({
      workflow: { state: 'approved' },
      duplicateResolution: 'duplicate',
    }),
    '중복 확정',
  )
})

test('상태 상세 라벨은 워크플로 접두어와 정산 라벨을 조합한다', () => {
  assert.equal(receiptStatusLabel({ workflow: { state: 'approved' } }), '승인 · 정산')
  assert.equal(receiptStatusLabel({ workflow: { state: 'submitted' } }), '제출 · 대기')
  assert.equal(receiptStatusLabel({ workflow: { state: 'pending' } }), '제출 · 대기')
  assert.equal(receiptStatusLabel({ workflow: { state: null } }), '제출 · 대기')
  assert.equal(receiptStatusLabel({}), '제출 · 대기')
  assert.equal(receiptStatusLabel({ workflow: { state: 'returned' } }), '보완 · 보완')
  assert.equal(receiptStatusLabel({ duplicateState: 'suspect' }), '중복 의심')
  assert.equal(
    receiptStatusLabel({
      workflow: { state: 'approved' },
      duplicateState: 'suspect',
    }),
    '중복 의심',
  )
  assert.equal(receiptStatusLabel({ duplicateResolution: 'duplicate' }), '중복 확정')
  assert.equal(
    receiptStatusLabel({
      workflow: { state: 'approved' },
      duplicateResolution: 'duplicate',
    }),
    '중복 확정',
  )
  assert.equal(
    receiptStatusLabel({ workflow: { state: 'approved' }, settlementEligible: false }),
    '승인 · 정산 제외',
  )
  assert.equal(
    receiptStatusLabel({ workflow: { state: 'returned' }, settlementEligible: false }),
    '제출 · 정산 제외',
  )
  assert.equal(receiptStatusLabel({ settlementEligible: false }), '제출 · 정산 제외')
})

test('빈 필터와 all 토큰은 모든 영수증과 일치한다', () => {
  const receipts: ReceiptSettlementInput[] = [
    {},
    { workflow: { state: 'approved' } },
    { workflow: { state: 'returned' } },
    { duplicateState: 'suspect' },
    { duplicateResolution: 'duplicate' },
    { settlementEligible: false },
  ]

  for (const receipt of receipts) {
    assert.equal(matchesSettlementStatus(receipt, ''), true)
    assert.equal(matchesSettlementStatus(receipt, null), true)
    assert.equal(matchesSettlementStatus(receipt, undefined), true)
    assert.equal(matchesSettlementStatus(receipt, ' , '), true)
    assert.equal(matchesSettlementStatus(receipt, 'all'), true)
    assert.equal(matchesSettlementStatus(receipt, 'unknown, ALL'), true)
  }
})

test('승인 필터는 승인되었고 정산 대상인 영수증에만 일치한다', () => {
  const approved = { workflow: { state: 'approved' } }

  assert.equal(matchesSettlementStatus(approved, 'approved'), true)
  assert.equal(matchesSettlementStatus(approved, ' APPROVED '), true)
  assert.equal(matchesSettlementStatus({ workflow: { state: 'submitted' } }, 'approved'), false)
  assert.equal(matchesSettlementStatus({ workflow: { state: 'returned' } }, 'approved'), false)
  assert.equal(
    matchesSettlementStatus(
      { workflow: { state: 'approved' }, settlementEligible: false },
      'approved',
    ),
    false,
  )
  assert.equal(
    matchesSettlementStatus(
      { workflow: { state: 'approved' }, duplicateState: 'suspect' },
      'approved',
    ),
    false,
  )
  assert.equal(
    matchesSettlementStatus(
      { workflow: { state: 'approved' }, duplicateResolution: 'duplicate' },
      'approved',
    ),
    false,
  )
})

test('submitted와 pending 별칭은 제출·대기 그룹에만 일치한다', () => {
  const submitted = { workflow: { state: 'submitted' } }
  const pending = { workflow: { state: 'pending' } }
  const unknown = { workflow: { state: 'other' } }
  const missingState = {}

  for (const receipt of [submitted, pending, unknown, missingState]) {
    assert.equal(matchesSettlementStatus(receipt, 'submitted'), true)
    assert.equal(matchesSettlementStatus(receipt, 'pending'), true)
    assert.equal(matchesSettlementStatus(receipt, 'PENDING'), true)
  }

  assert.equal(matchesSettlementStatus({ workflow: { state: 'approved' } }, 'submitted'), false)
  assert.equal(matchesSettlementStatus({ workflow: { state: 'returned' } }, 'pending'), false)
  assert.equal(matchesSettlementStatus({ duplicateState: 'suspect' }, 'submitted'), false)
  assert.equal(matchesSettlementStatus({ settlementEligible: false }, 'submitted'), false)
})

test('returned 필터는 반환 그룹에만 일치한다', () => {
  const returned = { workflow: { state: 'returned' } }

  assert.equal(matchesSettlementStatus(returned, 'returned'), true)
  assert.equal(matchesSettlementStatus({ workflow: { state: 'submitted' } }, 'returned'), false)
  assert.equal(matchesSettlementStatus({ workflow: { state: 'approved' } }, 'returned'), false)
  assert.equal(
    matchesSettlementStatus({ workflow: { state: 'returned' }, settlementEligible: false }, 'returned'),
    false,
  )
  assert.equal(
    matchesSettlementStatus(
      { workflow: { state: 'returned' }, duplicateState: 'suspect' },
      'returned',
    ),
    false,
  )
})

test('settled는 정산 그룹에만, unsettled는 미정산 전체에 일치한다', () => {
  const settled = { workflow: { state: 'approved' } }
  const unsettledReceipts: ReceiptSettlementInput[] = [
    { workflow: { state: 'submitted' } },
    { workflow: { state: 'returned' } },
    { duplicateState: 'suspect' },
    { duplicateResolution: 'duplicate' },
    { settlementEligible: false },
    { workflow: { state: 'approved' }, settlementEligible: false },
    { workflow: { state: 'approved' }, duplicateResolution: 'duplicate' },
  ]

  assert.equal(matchesSettlementStatus(settled, 'settled'), true)
  assert.equal(matchesSettlementStatus(settled, 'unsettled'), false)

  for (const receipt of unsettledReceipts) {
    assert.equal(matchesSettlementStatus(receipt, 'settled'), false)
    assert.equal(matchesSettlementStatus(receipt, 'unsettled'), true)
  }
})

test('suspect, confirmed, duplicate 필터는 중복 상태를 구분하고 묶는다', () => {
  const suspect = { duplicateState: 'suspect' }
  const confirmed = { duplicateResolution: 'duplicate' }
  const both = { duplicateState: 'suspect', duplicateResolution: 'duplicate' }
  const normal = { workflow: { state: 'approved' } }

  assert.equal(matchesSettlementStatus(suspect, 'suspect'), true)
  assert.equal(matchesSettlementStatus(suspect, 'confirmed'), false)
  assert.equal(matchesSettlementStatus(suspect, 'duplicate'), true)

  assert.equal(matchesSettlementStatus(confirmed, 'confirmed'), true)
  assert.equal(matchesSettlementStatus(confirmed, 'suspect'), false)
  assert.equal(matchesSettlementStatus(confirmed, 'duplicate'), true)

  assert.equal(matchesSettlementStatus(both, 'confirmed'), true)
  assert.equal(matchesSettlementStatus(both, 'suspect'), false)
  assert.equal(matchesSettlementStatus(both, 'duplicate'), true)

  assert.equal(matchesSettlementStatus(normal, 'suspect'), false)
  assert.equal(matchesSettlementStatus(normal, 'confirmed'), false)
  assert.equal(matchesSettlementStatus(normal, 'duplicate'), false)
})

test('금액 누락 필터는 null과 undefined를 누락으로 보고 0을 알려진 금액으로 본다', () => {
  const complete = { total: 10000, expenseAmount: 0 }
  const missingCases: ReceiptSettlementInput[] = [
    { total: null, expenseAmount: 10000 },
    { total: 10000, expenseAmount: null },
    { total: null, expenseAmount: null },
    {},
    { total: undefined, expenseAmount: 10000 },
    { total: 10000, expenseAmount: undefined },
  ]

  for (const receipt of missingCases) {
    assert.equal(matchesSettlementStatus(receipt, 'missingAmount'), true)
    assert.equal(matchesSettlementStatus(receipt, 'amountMissing'), true)
    assert.equal(matchesSettlementStatus(receipt, 'AMOUNTMISSING'), true)
  }

  assert.equal(matchesSettlementStatus({ total: 0, expenseAmount: 0 }, 'missingAmount'), false)
  assert.equal(matchesSettlementStatus({ total: 0, expenseAmount: null }, 'missingAmount'), true)
  assert.equal(matchesSettlementStatus({ total: null, expenseAmount: 0 }, 'amountMissing'), true)
  assert.equal(matchesSettlementStatus(complete, 'missingAmount'), false)
  assert.equal(matchesSettlementStatus(complete, 'amountMissing'), false)
})

test('쉼표 필터는 토큰을 OR로 결합하고 공백, 대소문자, 중복을 허용한다', () => {
  const approved = { workflow: { state: 'approved' } }
  const returned = { workflow: { state: 'returned' } }
  const submitted = { workflow: { state: 'submitted' } }
  const suspect = { duplicateState: 'suspect' }
  const confirmed = { duplicateResolution: 'duplicate' }

  assert.equal(matchesSettlementStatus(approved, 'returned, APPROVED'), true)
  assert.equal(matchesSettlementStatus(returned, 'approved,returned'), true)
  assert.equal(matchesSettlementStatus(submitted, 'pending, returned, settled'), true)
  assert.equal(matchesSettlementStatus(suspect, 'confirmed, suspect'), true)
  assert.equal(matchesSettlementStatus(confirmed, 'pending, duplicate'), true)
  assert.equal(matchesSettlementStatus({ total: null }, 'approved, missingAmount'), true)
  assert.equal(matchesSettlementStatus(submitted, 'approved,returned,confirmed'), false)
  assert.equal(matchesSettlementStatus(submitted, 'pending,pending, PENDING'), true)
})

test('알 수 없는 토큰은 일치하지 않고 유효한 토큰과의 OR에서는 무시된다', () => {
  const approved = { workflow: { state: 'approved' } }

  assert.equal(matchesSettlementStatus(approved, 'bogus'), false)
  assert.equal(matchesSettlementStatus({}, 'bogus'), false)
  assert.equal(matchesSettlementStatus(approved, 'bogus,approved'), true)
  assert.equal(matchesSettlementStatus({}, 'bogus,unknown,invalid'), false)
})
