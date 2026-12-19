import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../server/src/app.ts'
import { readXlsx } from '../server/src/xlsx-reader.ts'
import { review } from '../web/src/core/review.ts'

test('AX-03 | 등록 → 재조회 → 독립 판독과 전표 대조 → 집계·엑셀 재열기', async t => {
  const dataDir = mkdtempSync(join(tmpdir(),'ax03-'))
  const app = createApp({dataDir})
  t.after(async () => { await app.close(); rmSync(dataDir,{recursive:true,force:true}) })
  const base = 'http://127.0.0.1:' + await app.listen() + '/api/'
  async function call(path, payload) {
    const res = await fetch(base+path, payload ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)} : {})
    assert.ok(res.ok, path+' '+res.status)
    return res.json()
  }
  const read = {businessNo:'000-00-00000', paidOn:'2026-12-19',total:16000,taxableSupply:10000,exempt:5000,vat:1000}
  for (const [approvalNo,delta] of [['00031',0],['00032',500]]) {
    const ai = {...read,approvalNo}
    const {receipt} = await call('receipts',{...ai, employeeNo:'1001', merchantName:'가상매장', purposeAccount:'SYN-EXP-01',purposeSubAccount:'SYN-EXP-01-01',projectId:'SYN-PRJ-001'})
    const saved = (await call('receipts/'+receipt.id)).receipt
    assert.equal(saved.expenseAmount,15000)
    assert.equal(saved.approvalNo,approvalNo)
    await call('erp/import',{rows:[{...ai,vat:1000+delta,voucherId:'SYN-'+approvalNo}]})
    const {items} = await call('erp/candidates?businessNo=0000000000&paidOn=2026-12-19&approvalNo='+approvalNo)
    const r = review({ai,erpCandidates:items})
    assert.equal(r.status,delta?'불일치':'일치')
    assert.equal(r.rows.find(x=>x.field==='vat').delta,delta)
    assert.equal(r.erpExpense,15000-delta)
    assert.equal(r.adminConfirmed,false)
  }
  const params = '?month=2026-12&employeeNo=1001'
  const {total} = await call('summary'+params)
  assert.deepEqual([total.receiptCount,total.totalAmount,total.expenseAmount],[2,32000,30000])
  const file = await fetch(base+'exports/receipts.xlsx'+params)
  const xlsx = readXlsx(Buffer.from(await file.arrayBuffer()))
  const rows = xlsx.sheets.find(s=>s.name==='영수증').rows.slice(1)
  assert.deepEqual(rows.map(r=>r[4].value).sort(),['00031','00032'])
  for(const row of rows) assert.deepEqual([row[5].value,row[6].value,row[9].value],[16000,10000,15000])
})
