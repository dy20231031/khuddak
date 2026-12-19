import {chromium} from 'playwright-core'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {randomUUID} from 'node:crypto'
import {createService} from '../../integration/app.ts'

if(!process.argv[2])throw new Error('demo/generate.mjs로 생성한 합성 파일 폴더를 지정하세요.')
const source=resolve(process.argv[2])
const capture=process.env.KHUDDAK_CAPTURES
if(capture)mkdirSync(capture,{recursive:true})
const dir=mkdtempSync(join(tmpdir(),'khuddak-document-ui-'))
const codes={admin:randomUUID(),employees:{}}
const env={...process.env,KHUDDAK_LLM_PROVIDER:'off',KHUDDAK_FINAL_EVALUATION:'0'}
let calls=0
const server=createService({dataDir:dir,codes,env,assets:process.env.KHUDDAK_TEST_ASSETS,send:async()=>{calls++;throw new Error('disabled')}})
const errors=[]
let browser,p
const click=async name=>p.getByRole('button',{name,exact:true}).click()
const filter=name=>p.locator('[data-status="'+name+'"]')
const see=async name=>p.getByText(name,{exact:true}).first().waitFor()
const start=performance.now()
try{
  const host='http://127.0.0.1:'+await server.listen(0)
  browser=await chromium.launch({channel:process.env.KHUDDAK_TEST_BROWSER||'msedge',headless:true})
  p=await browser.newPage({viewport:{width:1440,height:1050},locale:'ko-KR',timezoneId:'Asia/Seoul'})
  p.setDefaultTimeout(6500)
  p.on('pageerror',e=>errors.push(e.message))
  await p.route('**/*',route=>route.request().url().startsWith(host+'/')?route.continue():route.abort())
  await p.goto(host)
  await p.getByRole('button',{name:/^관리자/}).click()
  await p.locator('input[type=password]').fill(codes.admin)
  await click('로그인')
  await see('재무 검토')
  const formats=process.argv.slice(3).length?process.argv.slice(3):['pptx','pdf','xlsx','png']
  for(const ext of formats){
    assert.ok(['pptx','pdf','xlsx','png'].includes(ext))
    const began=performance.now()
    const ledger='합성 ERP 전표 2건.xlsx'
    await p.getByLabel('ERP 엑셀 선택').setInputFiles(join(source,ledger))
    await see(ledger)
    const files=ext==='png'?['[SYN-001] 합성 영수증 예시마트.png','[SYN-002] 합성 영수증 합성문구.png']:['합성 증빙 2건.'+ext]
    await p.getByLabel('원본 문서 선택').setInputFiles(files.map(f=>join(source,f)))
    await p.getByRole('button',{name:'자료 추가',exact:true}).waitFor({timeout:150000})
    for(const [status,n] of [['전체',2],['불일치',1],['확인 필요',0],['일치',1]]){
      assert.equal(await filter(status).locator('strong').innerText(),n+'건',ext+' '+status)
    }
    await filter('일치').click()
    await see('결제일, 거래처와 세 가지 금액이 일치합니다.')
    await filter('불일치').click()
    await see('+100원')
    await see('과세 공급가액 권장값 10,000원')
    await p.getByAltText('과세 공급가액 원본 부분',{exact:true}).evaluate(img=>img.decode())
    await click('과세 공급가액 원본 부분 확대')
    const zoom=p.getByRole('dialog',{name:'원본 크게 보기'})
    await zoom.locator('img').evaluate(img=>img.decode())
    await zoom.getByRole('button',{name:'닫기'}).click()
    await zoom.waitFor({state:'hidden'})
    assert.ok(await p.locator('.detail .sources').getByText('SYN-001',{exact:true}).isVisible())
    await click('원본 확대')
    const viewer=p.getByRole('dialog',{name:'원본 크게 보기'})
    const image=viewer.getByAltText('확대한 영수증 원본')
    await image.waitFor({timeout:40000})
    await image.evaluate(img=>img.decode())
    assert.ok(await image.evaluate(img=>img.naturalWidth>100&&img.naturalHeight>100))
    await viewer.getByText('다름 · +100원',{exact:true}).waitFor()
    await click('확대')
    await see('125%')
    await click('회전')
    assert.ok(await image.evaluate(img=>img.style.transform.includes('90deg')))
    await click('기본 배율')
    if(capture)await p.screenshot({path:join(capture,'original-'+ext+'.png')})
    await p.keyboard.press('Escape')
    await viewer.waitFor({state:'detached'})
    if(capture)await p.screenshot({path:join(capture,'batch-'+ext+'.png'),fullPage:true})
    const saved=p.waitForResponse(r=>r.url()===host+'/api/reviews'&&r.request().method()==='POST')
    await click('검토 완료')
    assert.equal((await (await saved).json()).confirmed,true)
    const checked=p.waitForResponse(r=>r.url()===host+'/api/reviews/query')
    await click('기록 조회')
    assert.equal((await (await checked).json()).items.filter(r=>r.confirmed).length,1)
    await filter('검토 완료').click()
    await see('+100원')
    const undone=p.waitForResponse(r=>r.url()===host+'/api/reviews'&&r.request().method()==='POST')
    await click('검토 취소')
    assert.equal((await (await undone).json()).confirmed,false)
    await p.getByRole('button',{name:'검토 완료',exact:true}).waitFor()
    assert.equal(await filter('검토 완료').locator('strong').innerText(),'0건')
    await filter('불일치').click()
    await click('판독값 보완')
    await p.getByLabel('과세 공급가액',{exact:true}).fill('')
    await click('보완 후 다시 대조')
    await see('보완 전 판독값')
    assert.equal(await filter('확인 필요').locator('strong').innerText(),'1건')
    assert.equal(await filter('불일치').locator('strong').innerText(),'0건')
    await click('판독값 보완')
    await p.getByLabel('과세 공급가액',{exact:true}).fill('10000')
    await click('보완 후 다시 대조')
    await see('+100원')
    assert.equal(await filter('불일치').locator('strong').innerText(),'1건')
    console.log('PASS',ext,'2건 · 일치 1 / +100원 1 · 원본 근거 · 확인 저장/조회/취소 · 판독 보완',
      ((performance.now()-began)/1000).toFixed(2)+'s')
    p.once('dialog',dialog=>dialog.accept())
    await click('새 대조')
    await see('1. ERP 전표 선택')
  }
  assert.equal(calls,0)
  assert.deepEqual(errors,[])
  console.log('PASS',((performance.now()-start)/1000).toFixed(2)+'s','synthetic docs · local OCR · provider calls',calls)
}catch(e){
  if(capture&&p)await p.screenshot({path:join(capture,'document-failure.png'),fullPage:true}).catch(()=>{})
  throw e
}finally{
  await browser?.close()
  await server.close()
  rmSync(dir,{force:true,recursive:true})
}
