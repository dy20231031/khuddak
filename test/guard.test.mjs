import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readLedgerWorkbook,parseErpLedger,ERP_LEDGER_COLUMNS} from '../server/src/erp-ledger.ts'
import {buildXlsx} from '../server/src/xlsx.ts'
test('수정 후 시트를 첫 번째에 두거나 직접 지정해도 판정에 사용하지 않는다',()=>{
 const rows=[ERP_LEDGER_COLUMNS.map(c=>c.label)]
 const w=readLedgerWorkbook(buildXlsx([{name:'전표조회_오류 수정 후',rows},{name:'전표조회_오류 수정 전(원본)',rows}]))
 assert.equal(w.sheets.length,1)
 assert.match(parseErpLedger(w).sheetName,/수정 전/)
 assert.throws(()=>parseErpLedger(w,{sheetName:'전표조회_오류 수정 후'}),{code:'LEDGER_SHEET_NOT_FOUND'})
})
