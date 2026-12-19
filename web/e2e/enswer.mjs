// Run after building web. Pass a demo/generate.mjs folder to include a real
// spreadsheet import with synthetic receipts and the local OCR engine.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {chromium} from 'playwright-core'
import {createService} from '../../integration/app.ts'
import {monthNow} from '../src/app/api.ts'

const scenarios={
  employee:['이번 달 내 총 사용 금액은?','아직 처리되지 않은 영수증은?','프로젝트별로 얼마를 사용했어?','지난달과 비교하면 얼마나 사용했어?'],
  admin:['이번 달 전체 사용 금액은?','프로젝트별 지출 합계를 보여줘.','지출이 가장 많은 프로젝트는?','사원별 사용 금액을 보여줘.','처리가 필요한 영수증은 몇 건이야?']
}
const docs=process.argv[2]&&resolve(process.argv[2])
const capture=process.env.KHUDDAK_CAPTURES
const codes={admin:randomUUID(),employees:{'1001':randomUUID(),'A-2002':randomUUID()}}
const dir=mkdtempSync(join(tmpdir(),'khd-enswer-'))
const errors=[],calls=[]
const services=[]
let browser,current,failed=false
const btn=(p,name)=>p.getByRole('button',{name,exact:true})
const click=(p,name)=>btn(p,name).click()
const chat=p=>p.getByRole('dialog',{name:'엔서 대화'})
const routeId='/api/enswer/ask'
const post=body=>({method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
const start=performance.now()
async function boot(on){
  const env={KHUDDAK_PROFILE:'local',KHUDDAK_ENSWER:on?'1':'0',KHUDDAK_LLM_PROVIDER:'off',KHUDDAK_FINAL_EVALUATION:'0'}
  for(const key of ['PATH','SystemRoot','WINDIR','USERPROFILE','HOME','TEMP','TMP','LOCALAPPDATA','LANG','SYSTEMDRIVE',
    'KHUDDAK_PYTHON','KHUDDAK_OCR_LIB'])if(process.env[key])env[key]=process.env[key]
  const service=createService({dataDir:join(dir,on?'on':'off'),codes,env,assets:process.env.KHUDDAK_TEST_ASSETS,
    send:async()=>{errors.push('unexpected provider');throw new Error('blocked')}})
  services.push(service)
  return 'http://127.0.0.1:'+await service.listen(0)
}
async function seed(host,id,total,n,offset=0){
  const login=await fetch(host+'/api/session',post({role:'employee',employeeNo:id,code:codes.employees[id]}))
  assert.equal(login.status,200)
  const date=new Date(monthNow()+'-01T00:00:00Z')
  date.setUTCMonth(date.getUTCMonth()+offset)
  const body=post({employeeNo:id,paidOn:date.toISOString().slice(0,10),merchantName:'합성상점',approvalNo:String(n).padStart(8,'0'),
    businessNo:'123-45-67890',total,vat:0,taxableSupply:total,exempt:0,projectId:'SYN-PRJ-001'})
  body.headers.cookie=login.headers.get('set-cookie').split(';')[0]
  assert.equal((await fetch(host+'/api/receipts',body)).status,201)
}
async function page(host,width=1440,height=960){
  const ctx=await browser.newContext({locale:'ko-KR',timezoneId:'Asia/Seoul',viewport:{width,height},serviceWorkers:'block'})
  await ctx.route('**/*',route=>{
    const r=route.request(),url=new URL(r.url())
    if(url.origin!==host||url.pathname.includes('/onsite/')){
      errors.push('unexpected host or provider');return route.abort()
    }
    if(url.pathname===routeId&&r.method()==='POST'){
      calls.push(r.postDataJSON())
      if(failed)return route.fulfill({status:503,json:{error:{code:'OFFLINE',message:'엔서 일시 중단'}}})
    }
    return route.continue()
  })
  const p=await ctx.newPage()
  current=p
  p.setDefaultTimeout(8500)
  p.on('pageerror',e=>errors.push(e.message))
  await p.goto(host)
  return p
}
async function login(p,id){
  await p.getByRole('button',{name:id?/^사원/:/^관리자/}).first().click()
  if(id)await p.getByLabel('사번',{exact:true}).fill(id)
  await p.locator('input[type=password]').fill(id?codes.employees[id]:codes.admin)
  await click(p,'로그인')
  await btn(p,id?'업무 메뉴':'로그아웃').waitFor()
}
async function open(p,role){
  assert.equal(await p.locator('.appbar [aria-controls="enswer-window"]').count(),0)
  assert.equal(await p.locator('button[aria-controls="enswer-window"]').count(),1)
  await click(p,'엔서 열기')
  const box=chat(p)
  await box.waitFor()
  const expected=scenarios[role]
  for(const text of expected)await btn(box,text).waitFor()
  const actual=(await box.getByRole('button').allTextContents()).filter(s=>Object.values(scenarios).flat().includes(s))
  assert.deepEqual(actual,expected)
  await layout(p)
}
async function layout(p){
  const win=await chat(p).boundingBox(),toggle=await btn(p,'엔서 최소화').boundingBox()
  const {width,height}=p.viewportSize()
  assert.ok(win.x>=0&&win.x+win.width<=width+1&&win.y>=0)
  assert.ok(toggle.y>=win.y+win.height-1&&toggle.y+toggle.height<=height+1)
  assert.ok(toggle.x+toggle.width>width-65&&toggle.y+toggle.height>height-65)
  assert.ok(await chat(p).evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  assert.ok(await p.locator('body').evaluate(el=>el.scrollWidth<=document.documentElement.clientWidth+1))
}
async function ask(p,text,direct=false){
  const first=calls.length
  const pending=p.waitForResponse(r=>r.url().endsWith(routeId)&&r.request().method()==='POST')
  if(direct){
    const input=chat(p).getByRole('textbox').last()
    await input.fill(text)
    await input.press('Enter')
  }else await click(chat(p),text)
  const response=await pending
  assert.equal(calls.length,first+1)
  assert.equal(calls.at(-1).question,text)
  if(failed){assert.equal(response.status(),503);return}
  assert.equal(response.status(),200)
  const result=await response.json()
  assert.ok(['answer','empty','clarify'].includes(result.kind))
  const words=result.answer.trim().split(/\s+/).slice(0,3).join(' ')
  await chat(p).getByText(words,{exact:false}).last().waitFor()
  await p.waitForFunction(()=>{
    const list=document.querySelector('.enswer-messages')
    const reply=list?.querySelector('.enswer-msg-assistant:last-child .enswer-bubble')
    if(!reply||list.getAttribute('aria-busy')!=='false')return false
    const {top,bottom}=list.getBoundingClientRect()
    const start=reply.getBoundingClientRect().top
    return start>=top-1&&start<bottom
  })
  return result
}
async function recommendations(p,role){
  for(const text of scenarios[role]){
    await click(chat(p),'새 대화')
    const result=await ask(p,text)
    assert.equal(result.kind,'answer',text)
    if(role==='employee')assert.doesNotMatch(JSON.stringify(result),/87,654|99,999|합성직원 둘/)
    await layout(p)
  }
  await click(chat(p),'새 대화')
  console.log('PASS',role,'추천',scenarios[role].length,'개 각각 클릭 1회 조회 1회 및 답변 첫 문장 표시')
}
async function snapshot(p,name){
  if(capture)await p.screenshot({path:join(capture,'enswer-'+name+'.png')})
}
try{
  browser=await chromium.launch({channel:process.env.KHUDDAK_TEST_BROWSER||'msedge',headless:true})
  const off=await boot(false)
  for(const id of ['1001',null]){
    const p=await page(off)
    await login(p,id)
    assert.equal(await p.locator('.ed-dock').count(),0)
    if(id)await click(p,'직접 입력')
    else await click(p,'합성 예시로 체험')
    await p.context().close()
  }
  assert.equal(calls.length,0)
  console.log('PASS 비활성 사원·관리자 화면 및 채팅 요청 0회')
  const host=await boot(true)
  await seed(host,'1001',12345,1)
  await seed(host,'1001',4507,2,-1)
  await seed(host,'A-2002',87654,3)
  const a=await page(host)
  await login(a,'1001')
  await click(a,'직접 입력')
  await a.getByLabel('거래처',{exact:true}).fill('작성 중인 합성 입력')
  await open(a,'employee')
  await snapshot(a,'employee')
  await recommendations(a,'employee')
  const mine=await ask(a,'이번 달 내 승인 금액은?',true)
  assert.equal(mine.kind,'clarify')
  assert.match(mine.answer,/내 영수증/)
  assert.doesNotMatch(mine.answer,/12,345원|87,654원|99,999원/)
  await click(chat(a),'새 대화')
  assert.match((await ask(a,scenarios.employee[0])).answer,/12,345원/)
  const first=await ask(a,scenarios.employee[2])
  const key=calls.at(-1).conversation
  assert.ok(!calls.some(x=>'erp' in x||'employeeNo' in x||'role' in x))
  await click(chat(a),'최소화')
  await chat(a).waitFor({state:'hidden'})
  await click(a,'엔서 복원')
  assert.match(await chat(a).innerText(),/12,345원/)
  const follow=await ask(a,'그럼 지난달은?',true)
  assert.equal(follow.intent,first.intent)
  assert.equal(calls.at(-1).conversation,key)
  assert.match(await chat(a).innerText(),/4,507원/)
  await chat(a).locator('.enswer-table-section summary').last().click()
  await chat(a).getByRole('table').last().waitFor()
  await a.setViewportSize({width:360,height:740})
  await layout(a)
  await snapshot(a,'mobile')
  await click(chat(a),'새 대화')
  await btn(chat(a),scenarios.employee[0]).waitFor()
  assert.doesNotMatch(await chat(a).innerText(),/4,507원/)
  const reset=await ask(a,'그럼 지난달은?',true)
  assert.notEqual(reset.intent,first.intent)
  assert.notEqual(calls.at(-1).conversation,key)
  await click(chat(a),'닫기')
  await a.setViewportSize({width:1440,height:960})
  assert.equal(await a.getByLabel('거래처',{exact:true}).inputValue(),'작성 중인 합성 입력')
  await open(a,'employee')
  assert.doesNotMatch(await chat(a).innerText(),/4,507원|그럼 지난달은/)
  failed=true
  await ask(a,scenarios.employee[1])
  await click(chat(a),'닫기')
  failed=false
  assert.equal(await a.getByLabel('거래처',{exact:true}).inputValue(),'작성 중인 합성 입력')
  if(await btn(a,'업무 메뉴').isVisible())await click(a,'업무 메뉴')
  // Cancel once, then explicitly discard the synthetic draft before switching employees.
  async function confirmLogout(leave) {
    const request=a.waitForEvent('dialog')
    const press=click(a,'로그아웃')
    const dialog=await request
    const question=dialog.message()
    if(leave)await dialog.accept()
    else await dialog.dismiss()
    await press
    assert.match(question,/작성 중인 내용과 임시저장/)
  }
  await confirmLogout(false)
  assert.equal(await a.getByLabel('거래처',{exact:true}).inputValue(),'작성 중인 합성 입력')
  await confirmLogout(true)
  await login(a,'A-2002')
  assert.equal(await btn(a,'이어서 작성').count(),0)
  await open(a,'employee')
  assert.doesNotMatch(await chat(a).innerText(),/4,507원|12,345원|일시 중단/)
  assert.match((await ask(a,scenarios.employee[0])).answer,/87,654원/)
  console.log('PASS 사원 추천 즉시 전송·후속·최소화·복원·새 대화·오류 입력 보존·계정 교체·360px')
  const admin=await page(host)
  await login(admin,null)
  await click(admin,'합성 예시로 체험')
  await btn(admin,'검토 완료').waitFor()
  await open(admin,'admin')
  await snapshot(admin,'admin')
  await recommendations(admin,'admin')
  const approval=await ask(admin,'이번 달 전체 승인 금액은?',true)
  assert.equal(approval.kind,'clarify')
  assert.match(approval.answer,/실제 정산 대상/)
  assert.doesNotMatch(approval.answer,/99,999원/)
  await click(chat(admin),'새 대화')
  assert.match((await ask(admin,scenarios.admin[0])).answer,/99,999원/)
  const project=await ask(admin,scenarios.admin[1])
  assert.ok(project.cards?.length&&project.tables?.length)
  await chat(admin).locator('.enswer-table-section summary').last().click()
  await chat(admin).getByRole('table').last().waitFor()
  await snapshot(admin,'project')
  const q='현재 ERP 대조에서 불일치는 몇 건인가요?'
  const counts=await ask(admin,q,true)
  assert.deepEqual(counts.facts?.erp,{total:3,matched:1,mismatch:1,needsReview:1,confirmed:0,unreviewed:3})
  await chat(admin).getByText(/합성 예시 · 모의 판독/).first().waitFor()
  await snapshot(admin,'erp')
  await admin.keyboard.press('Escape')
  await click(admin,'검토 완료')
  await admin.locator('[data-status="검토 완료"] strong').getByText('1건').waitFor()
  await click(admin,'엔서 복원')
  assert.equal((await ask(admin,q,true)).facts?.erp.confirmed,1)
  await click(chat(admin),'닫기')
  admin.once('dialog',d=>d.accept())
  await click(admin,'새 대조')
  await open(admin,'admin')
  assert.equal((await ask(admin,q,true)).facts?.erp,undefined)
  await click(chat(admin),'닫기')
  if(docs){
    await admin.getByLabel('ERP 엑셀 선택').setInputFiles(join(docs,'합성 ERP 전표 2건.xlsx'))
    await admin.getByText('합성 ERP 전표 2건.xlsx',{exact:true}).first().waitFor()
    await admin.getByLabel('원본 문서 선택').setInputFiles(join(docs,'합성 증빙 2건.pdf'))
    await btn(admin,'자료 추가').waitFor({timeout:120000})
    await btn(admin,'검토 완료').waitFor()
    await open(admin,'admin')
    const sheet=await ask(admin,q,true)
    assert.deepEqual(sheet.facts?.erp,{total:2,matched:1,mismatch:1,needsReview:0,confirmed:0,unreviewed:2})
    await chat(admin).getByText(/로컬 OCR/).first().waitFor()
    await snapshot(admin,'ledger')
    console.log('PASS 실제 XLSX 읽기와 로컬 PDF 인식 후 일치 1건·불일치 1건 연동')
  }
  console.log('PASS 관리자 추천·통계 카드와 표·확인 후 ERP 집계·초기화')
  assert.deepEqual(errors,[])
  console.log('PASS 엔서 통합',((performance.now()-start)/1000).toFixed(2)+'s','외부 AI 0회')
}catch(e){
  if(capture&&current&&!current.isClosed())await snapshot(current,'failure').catch(()=>{})
  throw e
}finally{
  await browser?.close()
  for(const service of services)await service.close()
  rmSync(dir,{recursive:true,force:true})
}
