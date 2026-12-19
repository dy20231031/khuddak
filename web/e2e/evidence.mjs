// Build web first. Run with: node --disable-warning=ExperimentalWarning web/e2e/evidence.mjs
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright-core'
import {createService} from '../../integration/app.ts'
import {buildXlsx} from '../../server/src/xlsx.ts'
import {ERP_LEDGER_COLUMNS} from '../../server/src/erp-ledger.ts'

const started=performance.now(),dir=mkdtempSync(join(tmpdir(),'khuddak-evidence-'))
const codes={admin:randomUUID(),employees:{}},errors=[]
const service=createService({dataDir:dir,codes,assets:process.env.KHUDDAK_TEST_ASSETS,
  env:{KHUDDAK_LLM_PROVIDER:'off',KHUDDAK_FINAL_EVALUATION:'0',KHUDDAK_ENSWER:'1'},
  send:async()=>{errors.push('provider request');throw new Error('blocked')}})
const samples=[
  {merchantName:'합성부가세점',businessNo:'123-45-67890',paidOn:'2026-12-19',total:18000,taxableSupply:16364,
    exempt:1,vat:1635,erpVat:1636,erpSupply:16364},
  {merchantName:'합성혼합과세점',businessNo:'222-22-22222',paidOn:'2026-12-18',total:8200,taxableSupply:7364,
    exempt:100,vat:736,erpVat:736,erpSupply:7464},
  {merchantName:'합성참고점',businessNo:'333-33-33333',paidOn:'2026-12-17',total:11000,taxableSupply:10000,
    exempt:null,vat:null,erpVat:1000,erpSupply:10000},
  {merchantName:'합성반복점',businessNo:'444-44-44444',paidOn:'2026-12-16',total:20000,taxableSupply:10000,
    exempt:9000,vat:1000,erpVat:1000,erpSupply:10000}
]
function ledger(){
  const rows=[ERP_LEDGER_COLUMNS.map(c=>c.label)]
  const transactions=[...samples,{...samples[3],erpVat:1200,erpSupply:12000}]
  for(const [i,s] of transactions.entries()){
    const base={A:s.paidOn,B:'SYN-01',W:s.merchantName,X:s.businessNo}
    for(const cells of [
      {...base,D:'C-'+i,O:'복리후생비',Q:s.total-s.erpVat},
      {...base,D:'V-'+i,O:'부가세대급금',P:s.erpSupply,Q:s.erpVat,AA:s.paidOn},
      {...base,D:'P-'+i,O:'미지급금',R:s.total}
    ])rows.push(ERP_LEDGER_COLUMNS.map(c=>cells[c.letter]??null))
  }
  return {name:'synthetic.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer:buildXlsx([{name:'전표조회_오류 수정 전(원본)',rows}])}
}
let browser,page,images
const button=name=>page.getByRole('button',{name,exact:true})
const field=name=>page.getByLabel(name,{exact:true})
const see=text=>page.getByText(text,{exact:true}).waitFor()
const compare=()=>page.locator('.compare')
async function fixture(index){
  const {erpVat,erpSupply,...receipt}=samples[index]
  const number=text=>page.evaluate(value=>{
    const canvas=document.createElement('canvas')
    canvas.width=300;canvas.height=66
    const ctx=canvas.getContext('2d')
    ctx.fillStyle='white';ctx.fillRect(0,0,300,66)
    ctx.fillStyle='black';ctx.font='28px sans-serif'
    ctx.fillText(value,12,45)
    return canvas.toDataURL()
  },text)
  const snippets=receipt.vat===null?
    {total:await number('Total '+receipt.total),taxableSupply:await number('Supply '+receipt.taxableSupply)}:
    {vat:await number('VAT '+erpVat)}
  const image={name:'synthetic-'+index+'.png',mimeType:'image/png',buffer:Buffer.from((snippets.total??snippets.vat).split(',')[1],'base64')}
  if(receipt.vat===null)Object.assign(receipt,{merchantName:null,businessNo:null})
  const event={type:'receipt',receipt:{...receipt,approvalNo:'0000000'+index,source:'합성 · 모의 OCR',
    location:'사진 1',fingerprint:'mock-'+index,snippets}}
  return {image,event}
}
try{
  const host='http://127.0.0.1:'+await service.listen(0)
  browser=await chromium.launch({channel:process.env.KHUDDAK_TEST_BROWSER||'msedge',headless:true})
  const context=await browser.newContext({locale:'ko-KR',viewport:{width:1280,height:800},serviceWorkers:'block'})
  await context.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url())
    if(url.origin!==host||/^\/api\/(?:onsite|admin|enswer|preview)\b/.test(url.pathname)){
      errors.push('unexpected network or AI request')
      return route.abort()
    }
    if(url.pathname==='/api/vision'){
      const item=images.find(x=>x.image.buffer.equals(req.postDataBuffer()))
      assert.ok(item)
      return route.fulfill({contentType:'application/x-ndjson',
        body:JSON.stringify(item.event)+'\n'+JSON.stringify({type:'done',count:1})+'\n'})
    }
    return route.continue()
  })
  page=await context.newPage()
  page.setDefaultTimeout(7000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto(host)
  await page.getByRole('button',{name:/^관리자/}).first().click()
  await page.locator('input[type=password]').fill(codes.admin)
  await button('로그인').click()
  await field('ERP 엑셀 선택').setInputFiles(ledger())
  await see('synthetic.xlsx')
  images=await Promise.all(samples.map((_,index)=>fixture(index)))
  await field('원본 문서 선택').setInputFiles(images.map(i=>i.image))
  await button('자료 추가').waitFor()
  await compare().locator('.explanation').getByText('확인 필요',{exact:true}).waitFor()
  const vat=compare().locator('tbody tr').filter({has:page.locator('th',{hasText:'부가세'})})
  assert.deepEqual(await vat.locator('td').allInnerTexts(),['1,635원','1,636원','+1원','V-0'])
  assert.equal(await compare().locator('.explanation b').count(),0)
  await button('부가세 원본 부분 확대').click()
  const viewer=page.getByRole('dialog',{name:'원본 크게 보기'})
  await viewer.locator('img').evaluate(img=>img.decode())
  await button('확대').click()
  await see('125%')
  await button('닫기').click()
  await button('판독값 보완').click()
  await field('원본 위치').fill('합성 사진 1')
  await button('보완 후 다시 대조').click()
  assert.equal(await compare().locator('.explanation b').count(),0)
  await button('판독값 보완').click()
  const verified=page.getByRole('checkbox',{name:/원본의 거래처/})
  await verified.check()
  await field('부가세').fill('1636')
  assert.equal(await verified.isChecked(),false)
  await field('면세 금액').fill('0')
  await verified.check()
  await button('보완 후 다시 대조').click()
  await compare().locator('.explanation').getByText('일치',{exact:true}).waitFor()
  assert.match(await page.locator('.sources').innerText(),/관리자 원본 확인/)
  await page.getByText('보완 전 판독값',{exact:true}).click()
  assert.match(await page.locator('.detail details').first().innerText(),/부가세 1,635원/)
  assert.deepEqual(await vat.locator('td').allInnerTexts(),['1,636원','1,636원','0원','V-0'])
  console.log('PASS 부가세 1원 차액 유지·오권장 보류·숫자 확대·원본 확인 및 보완 이력')

  await page.setViewportSize({width:360,height:800})
  await page.locator('.queue-items .kd-row').filter({hasText:samples[1].merchantName}).click()
  await see('현재 ERP 과세 공급가액 7,464원')
  await see('과세 공급가액 권장값 7,364원')
  await see('+100원')
  assert.equal(await compare().locator('.explanation b').count(),1)
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  console.log('PASS 혼합과세 +100원·현재 ERP와 권장값 동시 표시')
  const choose=i=>page.locator('.queue-items .kd-row').filter({hasText:samples[i].merchantName}).click()
  await choose(2)
  await see('검토 후보 · 결제일 · 총액 · 과세 공급가액')
  await compare().locator('.explanation').getByText('확인 필요',{exact:true}).waitFor()
  assert.equal(await compare().locator('.explanation b').count(),0)
  assert.deepEqual(await vat.locator('td').allInnerTexts(),['미확인','1,000원','—','V-2'])
  await choose(3)
  await see('연결 후보 2건')
  const candidates=page.locator('.detail .candidate')
  assert.equal(await candidates.count(),2)
  assert.match(await candidates.nth(0).innerText(),/과세 10,000원 · 부가세 1,000원/)
  assert.match(await candidates.nth(1).innerText(),/과세 12,000원 · 부가세 1,200원/)
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  await candidates.first().getByRole('button',{name:'이 거래 선택'}).click()
  await compare().locator('.explanation').getByText('일치',{exact:true}).waitFor()
  await button('자료 추가').click()
  await Promise.all([page.waitForResponse(host+'/api/erp/xlsx/preview'),field('ERP 엑셀 선택').setInputFiles(ledger())])
  await button('자료 추가').waitFor()
  await choose(3)
  await compare().locator('.explanation').getByText('확인 필요',{exact:true}).waitFor()
  await see('행 미연결')
  assert.deepEqual(errors,[])
  console.log('PASS 미인식 후보 연결·반복 결제 선택과 원장 교체 초기화',((performance.now()-started)/1000).toFixed(2)+'s')
}finally{
  await browser?.close()
  await service.close()
  rmSync(dir,{recursive:true,force:true})
}
