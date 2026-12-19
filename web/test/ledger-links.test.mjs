import {test} from 'node:test'
import assert from 'node:assert/strict'
import {reconcile,transactions} from '../src/core/ledger.ts'

const paidOn='2026-12-19',voucherNo='SYN-LINK'
const scan={paidOn,voucherNo,source:'로컬 OCR',location:'1쪽',fingerprint:'synthetic',
  businessNo:null,merchantName:null,approvalNo:null,total:16000,vat:null,taxableSupply:10000,exempt:5000,
  snippets:{total:'printed',taxableSupply:'printed'}}
const seller={merchantName:'합성카페',businessNo:'123-45-67890'}
function lines(n,expense=15000,vat=1000,supply=10000,company=seller){
  const v={voucherNo,businessNoNormalized:company.businessNo.replaceAll('-',''),vendorName:company.merchantName}
  return [{...v,lineNo:'C-'+n,sourceRow:n*2,kind:'expense',debit:expense,paymentDate:null,managementAmount2:null},
    {...v,lineNo:'V-'+n,sourceRow:n*2+1,kind:'vat',debit:vat,paymentDate:paidOn,managementAmount2:supply}]
}
const other={merchantName:'합성문구',businessNo:'222-22-22222'}
const one=lines(1)
function hold(result){
  assert.equal(result.status,'확인 필요')
  assert.deepEqual(result.recommendations,[])
}

test('전표 내 날짜·총액이 유일하고 과세 원본까지 맞을 때만 부가세 미인식 건을 참고 연결한다',()=>{
  const [first]=reconcile([scan],one)
  hold(first)
  assert.equal(first.row.tax.lineNo,'V-1')
  assert.equal(first.candidates[0].provisional,true)
  assert.deepEqual(first.candidates[0].signs,['결제일','총액','과세 공급가액'])
  assert.match(first.reasons.join(),/부가세를 원본에서 확인/)
  assert.equal(first.scan.vat,null)
  assert.equal(first.fields.find(f=>f.key==='vat').delta,null)
  for(const patch of [{businessNo:other.businessNo},{warning:'다시 확인'},{location:''},{paidOn:null},
    {merchantName:'합성카페 강남점',taxableSupply:10200},{taxableSupply:9999},{total:18000},{voucherNo:null},
    {total:null},{snippets:{}},{snippets:{total:'only one'}},{original:{...scan,taxableSupply:9900}}]){
    const [held]=reconcile([{...scan,...patch}],one,false)
    assert.equal(held.row,null,JSON.stringify(patch))
    hold(held)
  }
})
test('사업자번호가 다르면 일자·총액·부가세와 상호까지 같아도 자동으로 결부하지 않는다',()=>{
  const input={...scan,...seller,businessNo:other.businessNo,vat:1000}
  const [issue]=reconcile([input],one,false)
  hold(issue)
  assert.equal(issue.row,null)
  assert.equal(issue.candidates[0].conflict,true)
  const [selected]=reconcile([{...input,selectedId:issue.candidates[0].row.id}],one,false)
  hold(selected)
  assert.equal(selected.row.tax.lineNo,'V-1')
  assert.match(selected.reasons.join(),/사업자번호/)
})
test('같은 결제일·총액 후보 중 과세가 같다는 사유로 자동 연결하지 않는다',()=>{
  const rows=[...one,...lines(2,15000,1000,15000,other)]
  for(const ledger of [rows,rows.toReversed()]){
    const [result]=reconcile([scan],ledger,false)
    hold(result)
    assert.equal(result.row,null)
    assert.equal(result.ambiguous,true)
    assert.equal(result.candidates.length,2)
    assert.equal(result.candidates[0].row.tax.lineNo,'V-1')
  }
})
test('동일 사업자·일자·총액 결제가 반복되면 세액과 공급가액이 모두 맞아도 후보를 모두 보인다',()=>{
  const input={...scan,...seller,vat:1000}
  const rows=[...one,...lines(2,14800,1200,12000)]
  const [result]=reconcile([input],rows,false)
  hold(result)
  assert.equal(result.row,null)
  assert.equal(result.ambiguous,true)
  assert.equal(result.candidates.length,2)
  const [selected]=reconcile([{...input,selectedId:result.candidates[0].row.id}],rows,false)
  assert.equal(selected.row.tax.lineNo,'V-1')
  const many=[1,2,3,4,5,6].flatMap(n=>lines(n))
  const [ambiguous]=reconcile([input],many,false)
  assert.equal(ambiguous.candidates.length,6)
})
test('세 번의 분할 승인 금액과 부가세가 함께 맞을 때 원본 한 장으로 개별 전표 수정을 권장하지 않는다',()=>{
  const input={...scan,...seller,vat:1000}
  const office={...seller,merchantName:'합성본점'}
  const rows=[...lines(1,5500,500,5000),...lines(2,3500,200,2000,office),...lines(3,6000,300,3000,office)]
  const results=reconcile([input],rows)
  assert.equal(results.length,1)
  hold(results[0])
  assert.equal(results[0].row,null)
  assert.match(results[0].reasons.join(),/분할 결제/)
  assert.equal(results[0].candidates.length,3)
  // Two real transactions cannot stand in for a third of the same amount.
  const [single]=reconcile([{...input,total:16000,vat:1200,exempt:4800}],
    [...lines(1,5500,500,5000),...lines(2,3800,200,2000,{...seller,merchantName:'법인 본점'})],false)
  assert.equal(single.ambiguous,false)
  assert.doesNotMatch(single.reasons.join(),/분할 결제/)
})
test('부가세행의 명시적인 0과 미확인 금액을 구별해 전표 총액을 임의로 만들지 않는다',()=>{
  assert.equal(transactions(lines(1,15000,0,0))[0].total,15000)
  for(const rows of [[one[0]],lines(1,15000,null,10000)]){
    const [row]=transactions(rows)
    assert.equal(row.total,null)
    assert.equal(row.vat,null)
    assert.equal(row.expense,15000)
  }
})
