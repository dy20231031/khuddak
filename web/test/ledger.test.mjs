import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transactions,reconcile} from '../src/core/ledger.ts'

const common={voucherNo:'DEMO',vendorName:'바다상점',businessNoNormalized:'0000000000',paymentDate:null,managementAmount2:null}
const cost={...common,sourceRow:4,kind:'expense',debit:15000,lineNo:'C-01'}
const tax={...common,sourceRow:18,kind:'vat',debit:1000,paymentDate:'2026-12-19',managementAmount2:10000,lineNo:'V-01'}
const paid={...common,sourceRow:23,kind:'payable',debit:16000,lineNo:'B-99'}
const scan={voucherNo:'DEMO',location:'2쪽',businessNo:'000-00-00000',approvalNo:'00000088',paidOn:'2026-12-19',merchantName:'바다상점',total:16000,vat:1000,exempt:5000,taxableSupply:10000}
const divided=[{...cost,debit:10000},{...cost,sourceRow:5,lineNo:'C-02',debit:5000},tax,paid]
test('#6 · 같은 거래처 비용 2행과 부가세 1행을 유일한 원본 근거로 연결한다',()=>{
 const out=reconcile([scan],divided)
 assert.equal(out.length,1)
 assert.equal(out[0].status,'일치')
 assert.equal(out[0].row.expense,15000)
 assert.equal(out[0].fields.find(f=>f.key==='total').line,'C-01 + C-02 + V-01')
 assert.equal(out[0].row.exempt,null)
})
test('#6 · 여러 조합, 일치하는 합계 없음 또는 판독 불안정은 누락이나 불일치로 단정하지 않는다',()=>{
 for(const [source,rows] of [[scan,[...divided,{...cost,sourceRow:7,debit:5000}]],
    [{...scan,exempt:3000,total:14000},divided],[{...scan,warning:'흐림'},divided]]) {
   const out=reconcile([source],rows)
   assert.ok(out.every(r=>r.status==='확인 필요' && !r.reasons.join().includes('영수증 누락')))
 }
})
test('같은 전표에서 다른 사업자의 비용은 합치지 않는다',()=>{
 const out=reconcile([scan],[...divided,{...cost,sourceRow:6,businessNoNormalized:'2222222222'}])
 assert.equal(out.length,2)
 assert.equal(out[0].status,'일치')
 assert.match(out[1].reasons[0],/영수증 누락/)
})
test('알려진 부가세 불일치만으로 비용행을 임의로 묶지 않는다',()=>{
 const out=reconcile([{...scan,vat:500,exempt:5500}],divided)
 assert.ok(out.every(r=>r.status==='확인 필요'))
})
test('멀리 떨어진 과세행과 비용행을 묶고 합계행과 다른 전표는 제외한다',()=>{
 const ledger=[cost,paid,{...cost,voucherNo:'OTHER'},tax]
 const t=transactions(ledger)
 assert.equal(t.length,2)
 assert.equal(t[0].approvalNo,null)
 assert.equal(t[0].exempt,null)
 const a=reconcile([scan],ledger)
 assert.equal(a.length,1)
 assert.equal(a[0].status,'일치')
 assert.equal(a[0].row.expense,15000)
})
test('과세 공급가액만 틀리면 해당 전표행의 값만 권장한다',()=>{
 const [a]=reconcile([scan],[cost,{...tax,managementAmount2:15000}])
 assert.equal(a.status,'불일치')
 assert.deepEqual(a.recommendations.map(f=>[f.key,f.delta,f.left,f.line]),[['taxableSupply',5000,10000,'V-01']])
 assert.equal(a.fields.find(f=>f.key==='total').delta,0)
})
test('금액이 다르더라도 일자와 거래처가 특정되면 차액을 남긴다',()=>{
 const [a]=reconcile([scan],[{...cost,debit:16000},tax])
 assert.equal(a.status,'불일치')
 assert.equal(a.fields.find(f=>f.key==='total').delta,1000)
})
test('동일 금액만으로 연결하거나 중복으로 단정하지 않는다',()=>{
 const [r]=reconcile([{...scan,businessNo:null,merchantName:null,paidOn:null}],[cost,tax])
 assert.equal(r.status,'확인 필요')
 assert.equal(r.row,null)
 assert.equal(r.duplicate,false)
})
test('동률 후보에서는 첫 거래를 고르지 않으며 한 전표를 여러 원본이 참조하면 경고한다',()=>{
 const also=[{...cost,sourceRow:33},{...tax,sourceRow:34}]
 const [a]=reconcile([scan],[cost,{...tax,sourceRow:5},...also])
 assert.equal(a.ambiguous,true)
 assert.equal(a.row,null)
 assert.equal(a.status,'확인 필요')
 const two=reconcile([scan,{...scan,location:'3쪽'}],[cost,tax])
 assert.equal(two.length,2)
 assert.ok(two.every(r=>r.duplicate && r.status==='확인 필요'))
})
test('서로 다른 위치의 다른 거래, 같은 금액을 모두 유지한다',()=>{
 const tx2=[{...cost,sourceRow:33,businessNoNormalized:'1111111111',vendorName:'들꽃'}, {...tax,sourceRow:34,businessNoNormalized:'1111111111',vendorName:'들꽃'}]
 const two=reconcile([scan,{...scan,location:'3쪽',businessNo:'1111111111',merchantName:'들꽃'}],[cost,tax,...tx2])
 assert.deepEqual(two.map(r=>[r.status,r.duplicate]),[['일치',false],['일치',false]])
})
test('원본 누락과 전표 누락을 양방향으로 구별하고 부가세행 누락을 0으로 해석하지 않는다',()=>{
 const rows=reconcile([scan],[{...cost,vendorName:'다른 가게',businessNoNormalized:'9999999999'}])
 assert.equal(rows.length,2)
 assert.match(rows[0].reasons[0],/전표 누락/)
 assert.match(rows[1].reasons[0],/영수증 누락/)
 assert.equal(rows[1].row.vat,null)
 assert.equal(reconcile([scan],[cost],false).length,1)
})
test('잘못된 사업자번호, 미인식, 흐린 원본은 자동 일치하지 않는다',()=>{
 for(const patch of [{businessNo:'9999999999'},{vat:null},{warning:'흐린 원본'},{total:0}]) {
   assert.equal(reconcile([{...scan,...patch}],[tax,cost])[0].status,'확인 필요')
 }
})
test('행 순서가 바뀌어도 각 거래의 공급가액과 세액을 연결한다',()=>{
 const tx2=[{...cost,sourceRow:33,debit:10000}, {...tax,sourceRow:34,managementAmount2:15000}]
 const two=transactions([tax,tx2[0],cost,tx2[1]])
 assert.deepEqual(two.map(t=>[t.expense,t.taxableSupply]),[[15000,15000],[10000,10000]])
})

const bag={...scan,total:8200,vat:736,taxableSupply:7364,exempt:100}
const repeat=[
 {...cost,debit:7464},{...tax,sourceRow:5,debit:736,managementAmount2:7464},
 {...cost,sourceRow:7,lineNo:'C-02',debit:2200},
 {...tax,sourceRow:8,lineNo:'V-02',paymentDate:'2026-12-17',debit:220,managementAmount2:2200}
]
test('v4 비용과 과세 공급가액을 구분하고 공급가액만 권장한다',()=>{
 const [before]=reconcile([bag],repeat,false)
 assert.equal(before.status,'불일치')
 assert.equal(before.row.expense,7464)
 assert.deepEqual(before.recommendations.map(f=>[f.key,f.left,f.delta]),[['taxableSupply',7364,100]])
 const fixed=repeat.map(r=>r===repeat[1]?{...r,managementAmount2:7364}:r)
 const [after]=reconcile([bag],fixed.reverse(),false)
 assert.equal(after.status,'일치')
 assert.deepEqual(after.recommendations,[])
})
test('다른 날짜의 동일 사업자와 분할 비용을 전표 안에서 구별한다',()=>{
 const rows=[...repeat.slice(2),{...tax,debit:736,managementAmount2:7364},
  {...cost,debit:7000},{...cost,sourceRow:11,lineNo:'C-03',debit:464}]
 const [a]=reconcile([bag],rows,false)
 assert.equal(a.status,'일치')
 assert.equal(a.row.costs.length,2)
 for(const extra of [{...cost,debit:7464,sourceRow:22},{...tax,debit:736,sourceRow:23}]){
  assert.equal(reconcile([bag],[...rows,extra],false)[0].status,'확인 필요')
 }
})
test('동일한 비용행을 요구하는 서로 다른 원본과 불확실한 판독은 확정하지 않는다',()=>{
 const other={...bag,location:'3쪽',paidOn:'2026-12-17',vat:220,total:7684}
 const out=reconcile([bag,other],repeat,false)
 assert.ok(out.every(r=>r.status==='확인 필요'))
 assert.equal(reconcile([{...bag,warning:'흐림'}],repeat,false)[0].status,'확인 필요')
})

test('한 영수증과 같은 날 두 승인분의 총액·부가세 합이 맞으면 단일 거래 수정을 권하지 않는다',()=>{
 const ledger=[
  {...cost,debit:12000},{...tax,sourceRow:5,debit:700,managementAmount2:7000},
  {...cost,sourceRow:7,lineNo:'C-02',debit:3000},
  {...tax,sourceRow:8,lineNo:'V-02',debit:300,managementAmount2:3000},
 ]
 const results=reconcile([scan],ledger)
 assert.equal(results.length,1)
 assert.equal(results[0].status,'확인 필요')
 assert.equal(results[0].ambiguous,true)
 assert.match(results[0].reasons.join(),/분할 결제/)
 assert.deepEqual(results[0].recommendations,[])
})

test('같은 사업자번호의 OCR 상호 차이는 보류하고 독립적인 금액 차이만 권장한다',()=>{
 const receipt={...scan,merchantName:'합성 지점',fingerprint:'photo'}
 const [a]=reconcile([receipt],[cost,tax])
 assert.equal(a.status,'확인 필요')
 assert.ok(a.fields.some(f=>f.key==='merchantName' && f.equal===false))
 assert.deepEqual(a.recommendations,[])
 const [b]=reconcile([receipt],[cost,{...tax,managementAmount2:10100}])
 assert.equal(b.status,'불일치')
 assert.deepEqual(b.recommendations.map(f=>[f.key,f.delta]),[['taxableSupply',100]])
 assert.equal(reconcile([{...receipt,corrected:true}],[cost,tax])[0].status,'불일치')
})

test('결제일 누락과 OCR 상호 차이가 함께 있으면 업체가 같아도 상호를 변경하지 않는다',()=>{
 const proof={...scan,merchantName:'영수증 지점',paidOn:null,fingerprint:'no-date',
   snippets:{total:'printed',vat:'printed',taxableSupply:'printed'}}
 const [result]=reconcile([proof],[cost,tax])
 assert.equal(result.status,'확인 필요')
 assert.ok(result.fields.some(f=>f.key==='merchantName'&&f.equal===false))
 assert.deepEqual(result.recommendations,[])
 assert.ok(result.reasons.some(s=>s.includes('판독 상호')))
})
