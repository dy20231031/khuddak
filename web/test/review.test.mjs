import { test } from 'node:test'
import assert from 'node:assert/strict'
import { review } from '../src/core/review.ts'
import samples from '../src/app-cases.json' with { type: 'json' }

for (const example of samples.cases) {
  test(example.id + ' ' + example.description, () => {
    const before = structuredClone(example)
    const result = review(example)
    const expected = example.expected
    assert.equal(result.status, expected.status)
    assert.equal(result.expense, expected.expense)
    assert.equal(result.adminConfirmed, false)
    assert.equal(result.rows.find(r=>r.field==='total').delta, expected.erpMinusAiTotal)
    const additional = ['B', 'G'].includes(example.id) ? ['erp_sum'] : []
    assert.deepEqual(result.issues, [...expected.flags, ...additional])
    assert.deepEqual(example, before)
  })
}
const basic = samples.cases[0]
test('같은 총액이라도 부가세 차액과 ERP 합계 오류를 드러낸다',()=>{
  const result=review(samples.cases.find(x=>x.id==='G'))
  assert.equal(result.expense,15000)
  assert.equal(result.erpExpense,14500)
  assert.equal(result.erpGap,500)
  assert.equal(result.rows.find(r=>r.field==='vat').delta,500)
})
test('사업자번호 구분자를 제거하고 승인번호 앞자리 0은 보존한다',()=>{
  const item=structuredClone(basic)
  item.ai.businessNo='000-00-00000'
  assert.equal(review(item).status,'일치')
  item.ai.approvalNo='1001'
  assert.deepEqual(review(item).issues,['no_candidate'])
})
test('잘못된 날짜, 누락된 키는 자동 연결하지 않는다',()=>{
  for(const patch of [{paidOn:'2026-02-30'},{approvalNo:' '},{businessNo:null}]){
    const item=structuredClone(basic)
    Object.assign(item.ai,patch)
    Object.assign(item.erpCandidates[0],patch)
    assert.deepEqual(review(item).issues,['missing_key'])
  }
})
test('잘못된 금액과 문자형 0을 정수 0으로 간주하지 않는다',()=>{
  for(const vat of [NaN,Infinity,-1,'0',0.5,Number.MAX_SAFE_INTEGER+1]) {
    const result=review({...basic,ai:{...basic.ai,vat}})
    assert.equal(result.status,'확인 필요')
    assert.equal(result.expense,null)
  }
})
test('일치하지 않는 전표 후보는 복수 후보에서 제외한다',()=>{
  const result=review({...basic,erpCandidates:[...basic.erpCandidates,...samples.cases[1].erpCandidates]})
  assert.equal(result.voucherId,'TEST-A-1')
  assert.equal(result.status,'일치')
})
