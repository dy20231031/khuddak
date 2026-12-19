import {test} from 'node:test'
import assert from 'node:assert/strict'
import {reconcile} from '../src/core/ledger.ts'
import {compareRows,evidenceNote,fingerprint,revisedScan} from '../src/app/compare.ts'

const base={voucherNo:'SYN-A',location:'1쪽',source:'로컬 OCR',fingerprint:'synthetic',
  merchantName:'합성상점',businessNo:'123-45-67890',approvalNo:'00001234',paidOn:'2026-12-19'}
const vatScan={...base,total:18000,taxableSupply:16364,exempt:null,vat:1635}
function compare(scan,cost=16364,vat=1636,supply=16364){
  const row={voucherNo:base.voucherNo,vendorName:base.merchantName,businessNoNormalized:'1234567890'}
  return reconcile([scan],[
    {...row,kind:'expense',lineNo:'C',sourceRow:2,debit:cost,managementAmount2:null,paymentDate:null},
    {...row,kind:'vat',lineNo:'V',sourceRow:3,debit:vat,managementAmount2:supply,paymentDate:base.paidOn}
  ],false)[0]
}
function held(finding){
  assert.equal(finding.status,'확인 필요')
  assert.deepEqual(finding.recommendations,[])
  assert.ok(compareRows(finding).every(r=>r.suggestion===undefined))
}

test('OCR 부가세 1,635원과 ERP 1,636원의 차이는 1원 그대로 남기며 권장하지 않는다',()=>{
  for(const exempt of [null,0,1]){
    const result=compare({...vatScan,exempt})
    held(result)
    const row=compareRows(result).find(r=>r.label==='부가세')
    assert.deepEqual([row.receipt,row.erp,row.equal,row.delta],['1,635원','1,636원',false,'+1원'])
    assert.match(result.reasons.join(),/검산|1원 적습니다|원본 숫자/)
  }
  held(compare({...vatScan,vat:1637,taxableSupply:16363,exempt:0}))
  held(compare({...vatScan,total:17999,exempt:0}))
  held(compare({...vatScan,total:18001,vat:1636,exempt:1}))
  assert.equal(compare({...vatScan,vat:1636,exempt:0}).status,'일치')
})
test('판독 위치나 다른 필드 변경만으로 신뢰 경고를 해제하지 않고 원본 확인을 별도로 기록한다',async()=>{
  const input={...vatScan,warning:'숫자가 흐릿합니다.',exempt:1}
  const edited=revisedScan(input,{...input,location:'2쪽',city:'합성시'})
  const result=compare(edited)
  held(result)
  assert.ok(result.reasons.includes(input.warning))
  assert.equal(edited.original.vat,1635)
  const checked=compare({...edited,checkedAgainstOriginal:true})
  assert.equal(checked.status,'불일치')
  assert.deepEqual(checked.recommendations.map(f=>[f.key,f.left,f.right,f.delta]),[['vat',1635,1636,1]])
  assert.match(evidenceNote(checked),/관리자 원본 확인/)
  assert.notEqual(await fingerprint(result),await fingerprint(checked))
  held(compare({...edited,exempt:0,checkedAgainstOriginal:true}))
  held(compare({...edited,exempt:null,checkedAgainstOriginal:true}))
})
test('미인식·세부금액 초과·거래처 충돌과 부족한 전표 근거를 자동 수정하지 않는다',()=>{
  const s={...base,total:16000,taxableSupply:10000,exempt:5000,vat:1000}
  for(const patch of [{exempt:null},{exempt:6000},{vat:null,taxableSupply:16000},{vat:18000},
    {taxableSupply:-1},{vat:0.01},{businessNo:'999-99-99999'},{location:' '},{paidOn:null},
    {warning:'같은 항목에 금액 후보가 여러 개입니다.'},{employee:{...s,taxableSupply:15000}}]){
    held(compare({...s,...patch},15000,1000,15000))
  }
  held(compare(s,15000,null,15000))
  const excessive=compare({...s,taxableSupply:16000},15000,1000,15000)
  assert.match(excessive.reasons.join(),/6,000원 많습니다/)
})
test('혼합과세와 합성 원본에서 검산된 과세 공급가액만 권장하고 전표 정정 후 일치한다',()=>{
  for(const [total,taxableSupply,exempt,vat,cost,erp] of [
    [8200,7364,100,736,7464,7464],[16000,10000,5000,1000,15000,10100],
    [16000,10000,5000,1000,15000,15000],[16000,10000,5000,1000,15000,10001]
  ]){
    const scan={...base,total,taxableSupply,exempt,vat}
    const before=compare(scan,cost,vat,erp)
    assert.equal(before.row.expense,cost)
    assert.equal(before.status,'불일치')
    assert.deepEqual(before.recommendations.map(f=>[f.key,f.left,f.right,f.delta]),[['taxableSupply',taxableSupply,erp,erp-taxableSupply]])
    assert.match(evidenceNote(before),/세부 합계/)
    assert.equal(compare(scan,cost,vat,taxableSupply).status,'일치')
  }
})
test('동일한 금액도 관리자가 원본을 확인한 대조와 자동 판독 기록을 구분한다',async()=>{
  const s={...base,total:0,taxableSupply:0,exempt:0,vat:0}
  const auto=compare(s,0,0,0),human=compare({...s,checkedAgainstOriginal:true},0,0,0)
  assert.equal(auto.status,'일치')
  assert.equal(human.status,'일치')
  assert.notEqual(await fingerprint(auto),await fingerprint(human))
})

test('합성 샘플 생성 단계의 OCR 전 입력도 과세 +100원 검산을 유지한다',()=>{
  const {source,fingerprint,location,voucherNo,...merchant}=base
  const value={...merchant,total:16000,vat:1000,exempt:5000,taxableSupply:10000}
  assert.deepEqual(compare(value,15000,1000,10100).recommendations.map(r=>[r.key,r.delta]),[['taxableSupply',100]])
  held(compare({...value,source,fingerprint},15000,1000,10100))
})

test('면세액을 추정하지 않고 유일한 거래와 원본 세 금액이 뒷받침하는 과세 항목만 권장한다',()=>{
  const snippets={total:'total crop',taxableSupply:'supply crop',vat:'vat crop'}
  const scan={...base,merchantName:'합성지점',businessNo:null,total:8200,taxableSupply:7364,exempt:null,vat:736,snippets}
  const before=compare(scan,7464,736,7464)
  assert.equal(before.row.expense,7464)
  assert.equal(before.status,'불일치')
  assert.deepEqual(before.recommendations.map(f=>[f.key,f.left,f.delta]),[['taxableSupply',7364,100]])
  assert.match(evidenceNote(before),/면세 금액은 미확인/)
  assert.equal(before.scan.exempt,null)
  assert.match(before.reasons.join(),/판독 상호/)
  for(const patch of [{snippets:{}},{snippets:{...snippets,vat:undefined}},{warning:'흐릿한 숫자'},
    {businessNo:'999-99-99999'},{taxableSupply:8000},{total:8100},{vat:735},{voucherNo:null}]){
    held(compare({...scan,...patch},7464,736,7464))
  }
  held(compare(scan,7464,736,7450))
  held(compare(scan,7464,736,7364))
  const corrected={...scan,merchantName:base.merchantName,checkedAgainstOriginal:true}
  assert.equal(compare(corrected,7464,736,7364).status,'일치')
})
