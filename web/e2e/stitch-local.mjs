import {chromium} from 'playwright-core'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {createService} from '../../integration/app.ts'
import {monthNow} from '../src/app/api.ts'

const dir=mkdtempSync(join(tmpdir(),'khuddak-browser-'))
const capture=process.env.KHUDDAK_CAPTURES
if(capture)mkdirSync(capture,{recursive:true})
const env={...process.env,KHUDDAK_ENSWER:'1',KHUDDAK_LLM_PROVIDER:'off',KHUDDAK_FINAL_EVALUATION:'0'}
const codes={admin:randomUUID(),employees:{'1001':randomUUID(),'A-2002':randomUUID()}}
const service=createService({dataDir:dir,codes,env,assets:process.env.KHUDDAK_TEST_ASSETS})
let browser
const events=[]
const button=(p,name)=>p.getByRole('button',{name,exact:true})
const click=async(p,name)=>button(p,name).click()
const field=(p,name)=>p.getByLabel(name,{exact:true})
const see=async(p,text)=>p.getByText(text,{exact:true}).first().waitFor({state:'visible'})
async function snapshot(p,name){
  await p.waitForTimeout(100)
  const size=await p.locator('body').evaluate(b=>[b.scrollWidth,document.documentElement.clientWidth])
  if(capture)await p.screenshot({path:join(capture,name+'.png'),fullPage:name!=='keypad'})
  assert.ok(size[0]<=size[1]+1,name+' has horizontal overflow '+size)
}
async function login(p,role,id='1001'){
  await p.getByRole('button',{name:role==='admin'?/^관리자/:/^사원/}).first().click()
  if(role==='employee')await field(p,'사번').fill(id)
  await p.locator('input[type=password]').fill(role==='employee'?codes.employees[id]:codes.admin)
  await click(p,'로그인')
  await p.getByRole('heading',{name:role==='admin'?'재무 검토':'내 영수증',exact:true}).first().waitFor({state:'visible'})
}
try{
  const host='http://127.0.0.1:'+await service.listen(0)
  browser=await chromium.launch({channel:process.env.KHUDDAK_TEST_BROWSER||'msedge',headless:true})
  async function page(width=1366,height=900){
    const context=await browser.newContext({viewport:{width,height},locale:'ko-KR',timezoneId:'Asia/Seoul',
      ...(width<500?{isMobile:true,hasTouch:true}:{})})
    await context.route('**/*',route=>route.request().url().startsWith(host+'/')?route.continue():route.abort())
    const p=await context.newPage()
    p.setDefaultTimeout(15000)
    p.on('pageerror',e=>events.push(e.message))
    await p.goto(host,{waitUntil:'domcontentloaded'})
    const logo=p.locator('#brand-intro img')
    await logo.evaluate(img=>img.decode())
    assert.equal(await p.locator('#root').isVisible(),false)
    const box=await logo.boundingBox()
    assert.ok(Math.abs(box.x+box.width/2-width/2)<1 && Math.abs(box.y+box.height/2-height/2)<1)
    if(capture)await p.screenshot({path:join(capture,'intro-'+width+'.png')})
    return p
  }
  const pc=await page(), phone=await page(390,844), admin=await page(1440,1000)
  await phone.locator('.market header').waitFor()
  await phone.evaluate(()=>document.fonts.ready)
  for(const [selector,x,y,w,h] of [
    ['.market header',0,0,390,56],['.market section svg',24,208,342,185],
    ['.market section:nth-child(4) button',24,494,342,67],
    ['.quick button',24,690,163,56],['.quick button+button',203,690,163,56],
    ['.market nav>div',24,758,342,62]
  ]){
    const rect=await phone.locator(selector).first().boundingBox()
    assert.deepEqual(rect,{x,y,width:w,height:h},selector)
  }
  await snapshot(phone,'entry')
  await click(phone,'사원 로그인')
  await snapshot(phone,'login')
  await click(phone,'업무 선택')
  await login(pc,'employee')
  await see(pc,'이달에 등록된 영수증이 없습니다.')
  await pc.evaluate(async month=>{
    const merchants=['예시마트','가상문구','예시교통','가상서점','예시식당','가상인쇄','예시카페','가상택시']
    for(const [i,day] of [1,2,4,6,7,9,11,12,13,15,16,18,19].entries()){
      const vat=[1100,3200,1000,6500,2000,900,2800,1000,4700,1300,2900,3800,2100][i]
      const exempt=i===7?5000:0
      const metadata={employeeNo:'1001',merchantName:merchants[(i+1)%8],businessNo:'123-45-67890',approvalNo:String(i+116).padStart(6,'0'),paidOn:month+'-'+String(day).padStart(2,'0'),total:vat*11+exempt,vat,taxableSupply:vat*10,exempt,projectId:i===11?null:'SYN-PRJ-001',purposeAccount:'SYN-EXP-01',purposeSubAccount:'SYN-EXP-01-01',companions:[]}
      const data=new FormData()
      data.set('metadata',JSON.stringify(metadata))
      const response=await fetch('/api/receipts',{method:'POST',body:data,headers:{'Idempotency-Key':crypto.randomUUID()}})
      if(!response.ok)throw Error(await response.text())
    }
  },monthNow())
  await click(pc,'다시 조회')
  await pc.locator('.open-list .kd-row').nth(12).waitFor()
  await login(phone,'employee')
  for(const [p,width] of [[pc,1280],[pc,1440],[phone,390],[phone,360]]){
    await p.setViewportSize({width,height:width>800?900:844})
    await p.locator('.plot button:enabled').first().waitFor()
    await p.evaluate(()=>document.fonts.ready)
    await snapshot(p,'receipts-'+width)
  }
  const ask=async(p,count,name)=>{
    await click(p,'엔서 열기')
    const items=p.locator('.enswer-empty button')
    await items.first().waitFor()
    assert.equal(await items.count(),count)
    await snapshot(p,'questions-'+name)
    const result=p.waitForResponse(r=>r.url().endsWith('/enswer/ask')&&r.request().method()==='POST')
    await items.first().click()
    const answer=await (await result).json()
    assert.equal(answer.kind,'answer')
    await p.locator('.enswer-msg-assistant').first().waitFor()
    assert.match(await p.locator('.enswer-msg-assistant').innerText(),/371,300/)
    await snapshot(p,'answer-'+name)
    await p.locator('.enswer-table-section summary').first().click()
    await p.locator('.enswer-table').first().waitFor()
    await click(p,'최소화')
    await click(p,'엔서 복원')
    await p.locator('.enswer-msg-assistant').waitFor()
    await click(p,'새 대화')
    await items.first().waitFor()
    await click(p,'닫기')
    assert.equal(await p.locator('.enswer-msg-assistant').count(),0)
    assert.ok(await button(p,'엔서 열기').evaluate(el=>el===document.activeElement))
  }
  await ask(phone,4,'mobile')
  await ask(pc,4,'employee')
  await pc.locator('.plot button:enabled').first().click()
  await button(pc,'확인할 영수증').click()
  assert.equal(await pc.locator('tbody tr').count(),1)
  await click(phone,'1주')
  assert.equal(await phone.locator('.plot button').count(),7)
  await click(phone,'요약 금액 가리기')
  await see(phone,'••••••')
  await click(phone,'요약 금액 가리기')
  await click(phone,'전체')
  const chooser=phone.waitForEvent('filechooser')
  await click(phone,'앨범에서 선택')
  await (await chooser).setFiles([])
  await click(phone,'내역 검색 열기')
  await field(phone,'내역 검색').fill('예시마트')
  await click(phone,'홈으로')
  await click(phone,'전체 내역 보기')
  await snapshot(phone,'receipt-list')
  const last=phone.locator('.open-list .kd-row').last()
  await last.scrollIntoViewIfNeeded()
  await last.click()
  await field(phone,'거래처').waitFor()
  await phone.reload()
  await click(phone,'직접 입력')
  await field(phone,'거래처').waitFor()
  await click(phone,'금액 키패드')
  await click(phone,'1')
  await click(phone,'6')
  await snapshot(phone,'keypad')
  await click(phone,'0')
  await click(phone,'0')
  await click(phone,'0')
  await click(phone,'금액 적용')
  assert.equal(await field(phone,'총 결제금액').inputValue(),'16000')
  await login(admin,'admin')
  await click(admin,'합성 예시로 체험')
  await admin.getByRole('button',{name:/^불일치/}).click()
  await see(admin,'+5,000원')
  for(const width of [1440,1280,390,360]){
    await admin.setViewportSize({width,height:920})
    await snapshot(admin,'audit-'+width)
  }
  await admin.setViewportSize({width:1440,height:950})
  await ask(admin,5,'admin')
  const other=await page(1280,900)
  await login(other,'employee','A-2002')
  await click(other,'엔서 열기')
  await other.locator('.enswer-empty button').first().click()
  await other.locator('.enswer-msg-assistant').waitFor()
  assert.doesNotMatch(await other.locator('.enswer-msg-assistant').innerText(),/371,300/)
  assert.deepEqual(events,[])
  console.log('PASS views')
} catch(e){
  if(capture&&browser){
    for(const [i,c] of browser.contexts().entries()){
      const p=c.pages()[0]
      if(p&&!p.isClosed())await p.screenshot({path:join(capture,'failure-'+i+'.png'),fullPage:true}).catch(()=>{})
    }
  }
  console.error('browser errors',events)
  throw e
} finally{
  await browser?.close()
  await service.close()
  rmSync(dir,{recursive:true,force:true})
}
