import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ValidationError,
  calculateExpense,
  normalizeBusinessNo,
  normalizeEmployeeNo,
  validateReceiptInput,
} from '../src/domain.ts'
import { createSyntheticLookup } from '../src/lookup.ts'

const lookup = createSyntheticLookup()

function validInput() {
  return {
    employeeNo: '1001',
    merchantName: '합성 가맹점 A',
    businessNo: '000-00-00000',
    paidOn: '2026-12-19',
    approvalNo: '00001001',
    total: 16000,
    taxableSupply: 10000,
    exempt: 5000,
    vat: 1000,
    purposeAccount: 'SYN-EXP-01',
    purposeSubAccount: 'SYN-EXP-01-01',
    projectId: 'SYN-PRJ-001',
    companions: [
      { type: 'internal', employeeNo: 'A-2002' },
      { type: 'external', name: '합성 외부인' },
    ],
  }
}

function expectCode(fn: () => unknown, code: string, status = 422) {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof ValidationError)
    assert.equal(error.code, code)
    assert.equal(error.status, status)
    return true
  })
}

test('정상 합성 입력에서 원 표기 보존, 정규화, 비용처리 금액을 계산한다', () => {
  const draft = validateReceiptInput(validInput(), lookup)
  assert.equal(draft.employeeNo, '1001')
  assert.equal(draft.employeeName, '합성직원 하나')
  assert.equal(draft.department, '합성개발1팀')
  assert.equal(draft.businessNo, '000-00-00000')
  assert.equal(draft.businessNoNormalized, '0000000000')
  assert.equal(draft.approvalNo, '00001001')
  assert.equal(draft.expenseAmount, 15000)
  assert.equal(draft.totalCompanions, 2)
  assert.deepEqual(draft.companions, [
    {
      type: 'internal',
      employeeNo: 'A-2002',
      normalizedEmployeeNo: 'A2002',
      name: '합성직원 둘',
      department: '합성재무팀',
    },
    { type: 'external', name: '합성 외부인' },
  ])
})

test('승인번호 문자열 앞자리 0과 실제 0원을 보존하고 미인식 null을 0으로 바꾸지 않는다', () => {
  const zero = validateReceiptInput(
    { ...validInput(), approvalNo: '00000007', total: 12000, taxableSupply: 0, exempt: 12000, vat: 0 },
    lookup,
  )
  assert.equal(zero.approvalNo, '00000007')
  assert.equal(zero.expenseAmount, 12000)
  assert.equal(calculateExpense(12000, 0), 12000)
  assert.equal(calculateExpense(12000, null), null)
  assert.equal(calculateExpense(null, 0), null)

  const missing = validateReceiptInput({ ...validInput(), vat: null }, lookup)
  assert.equal(missing.vat, null)
  assert.equal(missing.expenseAmount, null)
})

test('사업자번호와 사번은 비교용으로만 정규화한다', () => {
  assert.equal(normalizeBusinessNo(' 000 00 00000 '), '0000000000')
  assert.equal(normalizeEmployeeNo(' a-2002 '), 'A2002')
  const draft = validateReceiptInput(
    { ...validInput(), employeeNo: ' a-2002 ', businessNo: '123 45 67890', approvalNo: ' 00001001 ', companions: [] },
    lookup,
  )
  assert.equal(draft.employeeNo, 'a-2002')
  assert.equal(draft.department, '합성재무팀')
  assert.equal(draft.businessNo, '123 45 67890')
  assert.equal(draft.businessNoNormalized, '1234567890')
  assert.equal(draft.approvalNo, '00001001')
})

test('잘못된 금액·날짜·키 형식은 422로 거부한다', () => {
  expectCode(() => validateReceiptInput({ ...validInput(), total: '16000' }, lookup), 'INVALID_AMOUNT')
  expectCode(() => validateReceiptInput({ ...validInput(), vat: -1 }, lookup), 'INVALID_AMOUNT')
  expectCode(() => validateReceiptInput({ ...validInput(), vat: 0.5 }, lookup), 'INVALID_AMOUNT')
  expectCode(() => validateReceiptInput({ ...validInput(), paidOn: '2026-02-30' }, lookup), 'INVALID_DATE')
  expectCode(
    () => validateReceiptInput({ ...validInput(), approvalNo: 1001 }, lookup),
    'INVALID_APPROVAL_NO',
  )
  expectCode(() => validateReceiptInput({ ...validInput(), vat: 16001 }, lookup), 'VAT_EXCEEDS_TOTAL')
})

test('등록되지 않은 사원·프로젝트·계정과 짝이 맞지 않는 계정은 거부한다', () => {
  expectCode(() => validateReceiptInput({ ...validInput(), employeeNo: 'NO-SUCH' }, lookup), 'UNKNOWN_EMPLOYEE')
  expectCode(() => validateReceiptInput({ ...validInput(), projectId: 'NO-SUCH' }, lookup), 'UNKNOWN_PROJECT')
  expectCode(
    () => validateReceiptInput({ ...validInput(), purposeSubAccount: 'SYN-EXP-01-99' }, lookup),
    'UNKNOWN_ACCOUNT',
  )
  expectCode(
    () => validateReceiptInput({ ...validInput(), purposeSubAccount: null }, lookup),
    'ACCOUNT_PAIR_REQUIRED',
  )
})

test('동반인 입력은 내부 사원 조회와 외부인 직접 입력을 구분한다', () => {
  expectCode(
    () => validateReceiptInput({ ...validInput(), companions: [{ type: 'internal', employeeNo: 'NO-SUCH' }] }, lookup),
    'UNKNOWN_COMPANION',
  )
  expectCode(
    () => validateReceiptInput({ ...validInput(), companions: [{ type: 'external', name: '   ' }] }, lookup),
    'INVALID_COMPANION',
  )
  const noCompanions = validateReceiptInput({ ...validInput(), companions: undefined }, lookup)
  assert.equal(noCompanions.totalCompanions, 0)
  assert.deepEqual(noCompanions.companions, [])
})
