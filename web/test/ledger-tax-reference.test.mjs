import {test} from 'node:test'
import assert from 'node:assert/strict'
import {reconcile,transactions} from '../src/core/ledger.ts'

const paidOn='2026-12-19',voucherNo='SYN-TAX'
const scan={paidOn,voucherNo,source:'로컬 OCR',location:'1쪽',fingerprint:'synthetic-one',
  businessNo:null,merchantName:null,approvalNo:null,total:18000,vat:null,taxableSupply:16364,exempt:null,
  snippets:{total:'printed',taxableSupply:'printed'}}
const company={voucherNo,businessNoNormalized:'1234567890',vendorName:'합성 가맹점'}
function pair(n,day=paidOn,amount=16364,vat=1636,printed=amount){
  return [{...company,lineNo:'C-'+n,sourceRow:n*2,kind:'expense',debit:amount,paymentDate:null,managementAmount2:null},
    {...company,lineNo:'V-'+n,sourceRow:n*2+1,kind:'vat',debit:vat,paymentDate:day,managementAmount2:printed}]
}
const first=pair(1)
const repeated=[...first,...pair(2,'2026-12-20')]
const hold=result=>{
  assert.equal(result.status,'확인 필요')
  assert.deepEqual(result.recommendations,[])
}

test('반복 비용행은 지정하지 않고 원본 두 금액과 결제일로 유일한 부가세행만 참고한다',()=>{
  for(const rows of [repeated,repeated.toReversed()]){
    const [result]=reconcile([scan],rows,false)
    hold(result)
    assert.equal(result.row?.tax?.lineNo,'V-1')
    assert.equal(result.row.taxReference,true)
    assert.equal(result.row.uncertain,true)
    assert.equal(result.row.cost,null)
    assert.deepEqual(result.row.costs,[])
    assert.equal(result.row.expense,null)
    assert.equal(result.row.total,null)
    assert.equal(result.scan.vat,null)
    assert.equal(result.row.vat,1636)
    assert.equal(result.fields.find(f=>f.key==='vat').delta,null)
    assert.equal(result.fields.find(f=>f.key==='total').right,null)
    assert.ok(result.fields.every(f=>!f.line?.includes('C-')))
    assert.equal(result.candidates[0].provisional,true)
    assert.match(result.reasons.join(),/부가세행만/)
    const [selected]=reconcile([{...scan,selectedId:result.row.id}],rows,false)
    hold(selected)
    assert.equal(selected.row.id,result.row.id)
    assert.equal(selected.row.cost,null)
    assert.equal(selected.row.total,null)
    assert.equal(transactions(rows)[0].total,18000,'원장은 변경하지 않는다.')
  }
  const withCoverage=reconcile([scan],repeated,true)
  assert.equal(withCoverage.length,2)
  assert.equal(withCoverage.filter(f=>f.row?.tax?.lineNo==='V-1').length,1)
  assert.ok(withCoverage.every(f=>f.status==='확인 필요'))
})

test('원본 금액·범위·증거가 부족하거나 다른 식별자와 충돌하면 부가세행을 지정하지 않는다',()=>{
  for(const patch of [{voucherNo:null},{location:''},{warning:'다시 확인'},{fingerprint:''},{paidOn:null},
    {businessNo:'222-22-22222'},{merchantName:'다른 지점'},{snippets:{}},{snippets:{total:'printed'}},
    {total:17999},{taxableSupply:16363},{vat:1635},{exempt:1},{employee:scan},{original:{...scan,paidOn:null},corrected:true}]){
    const [result]=reconcile([{...scan,...patch}],repeated,false)
    hold(result)
    assert.equal(result.row,null,JSON.stringify(patch))
  }
})

test('동일 결제 후보·미결 비용의 동액 부가세행·영수증 경쟁에서는 임의 선택하지 않는다',()=>{
  const sameDay=[...first,...pair(2)]
  const missingCost={...pair(3)[1],businessNoNormalized:'2222222222',vendorName:'합성 다른점'}
  for(const rows of [sameDay,[...repeated,missingCost],[...repeated,...pair(4,paidOn,15000,3000)]]){
    const [result]=reconcile([scan],rows,false)
    hold(result)
    assert.equal(result.row,null)
  }
  for(const source of [scan,{...scan,fingerprint:'synthetic-two',location:'2쪽'}]){
    for(const result of reconcile([scan,source],repeated,false)){
      hold(result)
      assert.equal(result.row,null)
    }
  }
  const manual={...scan,paidOn:null,fingerprint:'manual',location:'수동 선택',selectedId:transactions(repeated)[0].id}
  for(const sources of [[scan,manual],[manual,scan]]){
    const results=reconcile(sources,repeated,false)
    assert.equal(results.find(f=>f.scan===scan).row,null)
    assert.equal(results.find(f=>f.scan===manual).row.id,manual.selectedId)
  }
})
