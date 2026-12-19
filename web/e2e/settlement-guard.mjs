import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright-core'
import {createService} from '../../integration/app.ts'
import {monthNow} from '../src/app/api.ts'

const dir=mkdtempSync(join(tmpdir(),'khuddak-guards-'))
const start=performance.now()
const codes={admin:randomUUID(),employees:{'1001':randomUUID(),'A-2002':randomUUID()}}
const events=[]
const service=createService({dataDir:dir,codes,assets:process.env.KHUDDAK_TEST_ASSETS,
  env:{KHUDDAK_LLM_PROVIDER:'off',KHUDDAK_ENSWER:'1'},
  send:async()=>{events.push('provider');throw new Error('blocked')}})
let browser,host
const month=monthNow(), paidOn=month+'-08'
const button=(p,name)=>p.getByRole('button',{name,exact:true})
const field=(p,name)=>p.getByLabel(name,{exact:true})
const click=(p,name)=>button(p,name).click()
const shot=async(p,name)=>{
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  if(process.env.KHUDDAK_CAPTURES)await p.screenshot({path:join(process.env.KHUDDAK_CAPTURES,'guard-'+name+'.png'),fullPage:true})
}
async function page(id,width=1366){
  const p=await browser.newPage({viewport:{width,height:900},locale:'ko-KR',serviceWorkers:'block'})
  p.setDefaultTimeout(9500)
  await p.route('**/*',route=>{
    const u=new URL(route.request().url())
    if(u.origin!==host||/\/(onsite|vision|admin\/connections|preview)\b/.test(u.pathname)){
      events.push('unexpected request');return route.abort()
    }
    return route.continue()
  })
  p.on('pageerror',e=>events.push(e.message))
  await p.goto(host)
  await click(p,id?'사원 로그인':'관리자 로그인')
  if(id)await field(p,'사번').fill(id)
  await p.locator('input[type=password]').fill(id?codes.employees[id]:codes.admin)
  await click(p,'로그인')
  await button(p,id?'직접 입력':'사원 제출함').waitFor()
  return p
}
async function fill(p,supply='10000'){
  await click(p,'직접 입력')
  for(const [label,value] of Object.entries({'거래처':'모의검산점','사업자등록번호':'000-00-00000','승인번호':'00004001',
      '결제일':paidOn,'총 결제금액':'16000','과세 공급가액':supply,'면세 금액':'5000','부가세':'1000'}))await field(p,label).fill(value)
}
async function usage(p){
  await click(p,'사용 정보 입력')
  await field(p,'계정과목').selectOption('SYN-EXP-01')
  await field(p,'계정세목').selectOption('SYN-EXP-01-01')
  await field(p,'프로젝트').selectOption('SYN-PRJ-001')
  await p.getByRole('checkbox').check()
}
async function submit(p,code){
  const sent=p.waitForResponse(r=>r.url()===host+'/api/receipts'&&r.request().method()==='POST')
  await click(p,'등록 완료')
  const response=await sent
  assert.equal(response.status(),code)
  return response.json()
}
try{
  host='http://127.0.0.1:'+await service.listen(0)
  browser=await chromium.launch({channel:process.env.KHUDDAK_TEST_BROWSER||'msedge',headless:true})
  const [phone,pc,admin,other]=await Promise.all([page('1001',360),page('1001'),page(),page('A-2002',390)])
  await fill(phone,'16000')
  await phone.getByText(/22,000원.*\+6,000원/).waitFor()
  assert.equal(await field(phone,'과세 공급가액').getAttribute('aria-invalid'),'true')
  await shot(phone,'employee-invalid')
  await usage(phone)
  await phone.getByText(/보완 대상 · 현재 상태/).waitFor()
  const {receipt}=await submit(phone,201)
  await click(admin,'사원 제출함')
  await admin.getByText(/22,000원.*\+6,000원/).waitFor()
  assert.ok(await button(admin,'영수증 승인').isDisabled())
  await shot(admin,'finance-invalid')
  await click(admin,'보완 사유에 넣기')
  await click(admin,'보완 요청 보내기')
  await admin.getByText('사원에게 보완을 요청했습니다.').waitFor()
  await click(phone,'다시 조회')
  await phone.locator('.open-list .kd-row').filter({hasText:'보완 사유'}).first().click()
  await field(phone,'과세 공급가액').fill('10000')
  await click(phone,'사용 정보 입력')
  await phone.getByRole('checkbox').check()
  await click(phone,'보완 후 재제출')
  await phone.getByText('보완한 영수증을 다시 제출했습니다.').waitFor()
  await click(admin,'다시 조회')
  await click(admin,'영수증 승인')
  await admin.getByText('영수증을 승인했습니다.').waitFor()
  await click(pc,'다시 조회')
  await button(pc,'모의검산점').waitFor()
  const change=month==='2026-11'?'2026-12':'2026-11'
  await field(pc,'조회 월').fill(change)
  await fill(pc)
  await pc.getByText('중복 확인 · 본인 등록 내역').waitFor()
  await usage(pc)
  const own=await submit(pc,409)
  assert.equal(own.error.details.duplicateOf,receipt.id)
  await pc.getByText(/저장하지 않았습니다/).waitFor()
  await shot(pc,'duplicate-compare')
  await fill(other)
  await usage(other)
  const denied=await submit(other,409)
  assert.ok(!JSON.stringify(denied).includes(receipt.id))
  assert.equal(await other.locator('.duplicate-compare').count(),0)
  const result=await admin.request.get(host+'/api/receipts?month='+month)
  const {items}=await result.json()
  assert.deepEqual(items.map(r=>[r.total,r.expenseAmount,r.workflow.state]),[[16000,15000,'approved']])
  const possible=await pc.request.post(host+'/api/receipts',{data:{
    employeeNo:'1001',paidOn:month+'-09',merchantName:'판정검사',businessNo:'000-00-00000',
    approvalNo:'00004001',total:16000,taxableSupply:10000,exempt:5000,vat:1000,
    purposeAccount:'SYN-EXP-01',purposeSubAccount:'SYN-EXP-01-01',projectId:'SYN-PRJ-001'}})
  assert.equal(possible.status(),201)
  assert.equal((await possible.json()).receipt.duplicateState,'suspect')
  await click(admin,'월별 집계')
  await admin.getByText(/중복 검토 1건을 합계에서 제외/).waitFor()
  await admin.locator('.monthly .metrics').getByText('16,000원',{exact:true}).waitFor()
  await click(admin,'엔서 열기')
  await click(admin,'이번 달 전체 사용 금액은?')
  const answer=admin.locator('.enswer-msg-assistant .enswer-bubble').last()
  await answer.filter({hasText:'16,000원'}).waitFor()
  assert.ok(!(await answer.innerText()).includes('32,000원'))
  await click(admin,'닫기')
  await click(admin,'사원 제출함')
  await admin.locator('.queue-items .kd-row').filter({hasText:'판정검사'}).click()
  assert.ok(await button(admin,'영수증 승인').isDisabled())
  admin.once('dialog',d=>d.accept())
  await click(admin,'중복 확정')
  await admin.getByText('중복 확정으로 정산에서 제외했습니다.').waitFor()
  await shot(admin,'suspect')
  assert.deepEqual(events,[])
  console.log('PASS PC·360·390 · 6,000원 경고와 승인 잠금 · 보완·재제출·승인 · 다른 달 비교 · 타인 비노출 · 16,000원 1건',((performance.now()-start)/1000).toFixed(2)+'s')
}finally{
  await browser?.close()
  await service.close()
  rmSync(dir,{recursive:true,force:true})
}
