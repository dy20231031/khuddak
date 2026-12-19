// Build web first, then run: node --disable-warning=ExperimentalWarning web/e2e/admin-draft.mjs
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright-core'
import {createService} from '../../integration/app.ts'
import {buildXlsx} from '../../server/src/xlsx.ts'
import {ERP_LEDGER_COLUMNS} from '../../server/src/erp-ledger.ts'

const dir=mkdtempSync(join(tmpdir(),'khuddak-admin-draft-')),started=performance.now()
const codes={admin:randomUUID(),employees:{}},errors=[],reviews=[]
const service=createService({dataDir:dir,codes,assets:process.env.KHUDDAK_TEST_ASSETS,
  env:{KHUDDAK_LLM_PROVIDER:'off',KHUDDAK_FINAL_EVALUATION:'0',KHUDDAK_ENSWER:'1'},
  send:async()=>{errors.push('unexpected provider request');throw new Error('blocked')}})
let browser
const row={A:'2026-12-19',B:'SYN-DRAFT',W:'합성무료점',X:'123-45-67890'}
const rows=[ERP_LEDGER_COLUMNS.map(c=>c.label)]
for(const line of [{...row,D:'C',O:'복리후생비',Q:0},{...row,D:'V',O:'부가세대급금',Q:0,P:0,AA:row.A},
  {...row,D:'P',O:'미지급금',R:0}])rows.push(ERP_LEDGER_COLUMNS.map(c=>line[c.letter]??null))
const ledger={name:'draft.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  buffer:buildXlsx([{name:'전표조회_오류 수정 전(원본)',rows}])}
try{
  const host='http://127.0.0.1:'+await service.listen(0)
  browser=await chromium.launch({channel:process.env.KHUDDAK_TEST_BROWSER||'msedge',headless:true})
  const context=await browser.newContext({locale:'ko-KR',viewport:{width:1440,height:920},serviceWorkers:'block'})
  await context.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.origin!==host||/^\/api\/(?:onsite|enswer|admin|preview)\b/.test(url.pathname)){
      errors.push('unexpected request')
      return route.abort()
    }
    if(url.pathname==='/api/vision'){
      const event={type:'receipt',receipt:{merchantName:null,paidOn:null,approvalNo:null,businessNo:null,
        total:null,taxableSupply:null,exempt:null,vat:null,fingerprint:'empty',source:'모의 OCR',location:'1쪽'}}
      return route.fulfill({contentType:'application/x-ndjson',body:JSON.stringify(event)+'\n{"type":"done","count":1}\n'})
    }
    if(url.pathname.startsWith('/api/reviews'))reviews.push(url.pathname)
    return route.continue()
  })
  const p=await context.newPage()
  p.setDefaultTimeout(7000)
  p.on('pageerror',e=>errors.push(e.message))
  const button=name=>p.getByRole('button',{name,exact:true})
  const click=name=>button(name).click()
  const field=name=>p.getByLabel(name,{exact:true})
  const summary=()=>p.locator('.metrics.filters strong').allInnerTexts()
  const empty=['0건','0건','0건','0건','0건']
  const open=async()=>{
    if(!await button('직접 입력').isVisible())await click('자료 추가')
    await click('직접 입력')
    await p.locator('.correction').waitFor()
  }
  await p.goto(host)
  await p.getByRole('button',{name:/^관리자/}).first().click()
  await p.locator('input[type=password]').fill(codes.admin)
  await click('로그인')
  await field('ERP 엑셀 선택').setInputFiles(ledger)
  await p.getByText('draft.xlsx',{exact:true}).waitFor()
  assert.deepEqual(await summary(),empty)
  await open()
  const during=await summary()
  await click('취소')
  assert.deepEqual(await summary(),empty,'취소 후 빈 거래가 남았습니다.')
  assert.deepEqual(during,empty,'저장 전 임시 내역이 집계되었습니다.')
  assert.equal(await button('검토 완료').count(),0)
  assert.equal(await p.locator('.queue-items .kd-row').count(),0)
  assert.deepEqual(reviews,[])
  await open()
  await field('거래처').fill('   ')
  await field('원본 위치').fill('미완성 증빙')
  await field('소재지').fill('합성시')
  assert.ok(await button('보완 후 다시 대조').isDisabled())
  await field('거래처').fill('합성 임시 입력')
  await click('취소')
  assert.deepEqual(await summary(),empty)
  assert.deepEqual(reviews,[])
  console.log('PASS 빈 입력과 부분 입력 취소 · 0건 유지 및 검토 요청 0회')

  await open()
  assert.equal(await field('거래처').inputValue(),'')
  for(const [key,value] of Object.entries({'거래처':row.W,'사업자등록번호':row.X,'결제일':row.A,'승인번호':'00001000',
    '총 결제금액':'0','과세 공급가액':'0','면세 금액':'0','부가세':'0'}))await field(key).fill(value)
  assert.deepEqual(await summary(),empty)
  await click('보완 후 다시 대조')
  await p.locator('.compare button:enabled').waitFor()
  assert.deepEqual(await summary(),['1건','0건','0건','1건','0건'])
  await click('검토 완료')
  await button('검토 취소').waitFor()
  const saved=await summary(),requests=[...reviews]
  assert.deepEqual(saved,['1건','0건','0건','1건','1건'])
  await p.setViewportSize({width:360,height:800})
  await open()
  await field('총 결제금액').fill('1000')
  assert.equal(await button('검토 완료').count(),0)
  assert.deepEqual(await summary(),saved)
  await click('취소')
  await button('검토 취소').waitFor()
  assert.deepEqual(await summary(),saved)
  assert.deepEqual(reviews,requests)
  assert.equal(await p.locator('.queue-items .kd-row').count(),1)
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  console.log('PASS 실제 0원은 저장 후 1건 · 360px 취소 시 기존 검토 보존')

  if(!await field('원본 문서 선택').count())await click('자료 추가')
  await field('원본 문서 선택').setInputFiles({name:'empty.pdf',mimeType:'application/pdf',buffer:Buffer.from('synthetic')})
  await p.locator('.queue-items .kd-row').filter({hasText:'거래처 미확인'}).click()
  await button('검토 완료').waitFor()
  assert.ok(await button('검토 완료').isDisabled())
  assert.equal(reviews.filter(path=>path==='/api/reviews').length,1)
  assert.deepEqual(errors,[])
  console.log('PASS 빈 OCR 결과 검토 불가 · 외부 호출 0회',((performance.now()-started)/1000).toFixed(2)+'s')
}finally{
  await browser?.close()
  await service.close()
  rmSync(dir,{recursive:true,force:true})
}
