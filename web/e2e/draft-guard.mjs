// Run against a local build. All navigation, session and form requests are fulfilled in memory.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {join} from 'node:path'

const {chromium}=createRequire(import.meta.url)('playwright-core')
const host='https://127.0.0.1:49155'
const assets=process.env.KHUDDAK_TEST_ASSETS||join(import.meta.dirname,'../dist')
const owner={role:'employee',employeeNo:'1001',name:'합성 작성자',department:'합성 부서'}
const other={role:'employee',employeeNo:'2002',name:'합성 동료',department:'합성 부서'}
const receipt={employeeNo:owner.employeeNo,merchantName:'합성 문구점',businessNo:'000-00-10001',paidOn:'2026-12-19',
  approvalNo:'00001234',total:16000,taxableSupply:16000,exempt:0,vat:0,
  projectId:'SYN',purposeAccount:null,purposeSubAccount:null,companions:[]}
const fields={'거래처':'merchantName','사업자등록번호':'businessNo','결제일':'paidOn','승인번호':'approvalNo',
  '총 결제금액':'total','과세 공급가액':'taxableSupply','면세 금액':'exempt','부가세':'vat'}
const btn=(p,name)=>p.getByRole('button',{name,exact:true})
const click=(p,name)=>btn(p,name).click()
const see=(p,text)=>p.getByText(text,{exact:true}).first().waitFor()
const field=(p,name)=>p.getByLabel(name,{exact:true})
const stored=p=>p.evaluate(()=>sessionStorage.getItem('khuddak.receipt-draft.v1'))
const browser=await chromium.launch({channel:process.env.KHUDDAK_TEST_BROWSER||'msedge',headless:true})

async function exercise(test,width=1280){
  const began=performance.now()
  const state={user:owner,rows:[],writes:[],dialogs:[],accept:true,errors:[],logouts:0}
  const ctx=await browser.newContext({locale:'ko-KR',serviceWorkers:'block',viewport:{width,height:844},
    isMobile:width<760,hasTouch:width<760})
  const p=await ctx.newPage()
  p.setDefaultTimeout(7000)
  p.on('pageerror',e=>state.errors.push(e.message))
  p.on('dialog',async d=>{
    state.dialogs.push(d.type())
    if(state.accept)await d.accept()
    else await d.dismiss()
  })
  await ctx.route('**/*',async r=>{
    const req=r.request(),url=new URL(req.url()),path=url.pathname,method=req.method()
    const json=(data,status=200)=>r.fulfill({json:data,status})
    const error=(message,code='OFFLINE',status=503)=>json({error:{message,code}},status)
    if(url.origin===host){
      if(path==='/previous')return r.fulfill({contentType:'text/html',body:'<p>synthetic</p>'})
      if(path==='/'||/^\/assets\/[\w.-]+\.(js|css|woff2|svg)$/.test(path))
        return r.fulfill({path:join(assets,path==='/'?'index.html':path),headers:{'Cache-Control':'no-store'}})
      if(path==='/api/session'){
        if(method==='DELETE'){
          state.logouts++
          if(state.offline)return error('합성 연결 실패')
          state.user=null
        }
        if(method==='POST'){
          const input=req.postDataJSON()
          if(input.employeeNo!==owner.employeeNo||input.code!=='SYN-code-A')return error('합성 인증 실패','LOGIN',401)
          state.user=owner
        }
        if(state.changed)return error('합성 세션 변경','SESSION_CHANGED',409)
        return json({user:state.user})
      }
      if(method==='GET'){
        if(path==='/api/settings')return json({profile:'submission',enswer:false,provider:{enabled:false}})
        if(path==='/api/lookups/projects')return json({items:[{id:'SYN',name:'합성 프로젝트',active:true}]})
        if(path==='/api/lookups/employees')return json({items:[other]})
        if(path==='/api/lookups/accounts')return json({items:[]})
        if(path==='/api/receipts')return json({items:state.rows})
        if(path==='/api/receipts/synthetic')return json({receipt:state.rows[0]})
      }
      if(path==='/api/receipts'&&method==='POST'){
        const form=await new Response(req.postDataBuffer(),{headers:{'Content-Type':req.headers()['content-type']}}).formData()
        state.writes.push({key:req.headers()['idempotency-key'],data:JSON.parse(form.get('metadata')),image:form.has('image')})
        if(!state.user)return error('합성 세션 만료','AUTH',401)
        if(state.offline)return r.abort('connectionreset')
        return json({receipt:{id:'synthetic'}},201)
      }
    }
    state.errors.push('unexpected '+method+' '+path)
    return r.abort()
  })
  try{
    await p.goto(host+'/previous')
    await p.goto(host)
    await btn(p,'직접 입력').waitFor()
    await test(p,state)
    assert.deepEqual(state.errors,[])
    console.log('PASS',test.name,width+'px',((performance.now()-began)/1000).toFixed(2)+'s')
  }finally{await ctx.close()}
}

async function form(p,check=false){
  for(const [label,key] of Object.entries(fields)){
    if(check)assert.equal(await field(p,label).inputValue(),String(receipt[key]),label)
    else await field(p,label).fill(String(receipt[key]))
  }
}
async function usage(p){
  await click(p,'사용 정보 입력')
  await field(p,'프로젝트').selectOption('SYN')
  await field(p,'내부 사원 검색').fill('동료')
  await click(p,'합성 동료 · 합성 부서')
  await field(p,'외부 동반자').fill('모의 방문자')
  await click(p,'추가')
  await p.getByRole('checkbox').check()
}
async function reloadDraft(p,s){
  const before=s.dialogs.length
  await p.reload()
  await see(p,'작성 중인 영수증이 있습니다.')
  assert.deepEqual(s.dialogs.slice(before),['beforeunload'])
}
async function draft(p){
  await click(p,'직접 입력')
  await form(p)
  await usage(p)
}

async function backAndRetry(p,s){
  await click(p,'직접 입력')
  await field(p,'부가세').fill('0')
  s.accept=false
  await click(p,'내역으로')
  assert.equal(s.dialogs.at(-1),'confirm')
  assert.equal(await field(p,'부가세').inputValue(),'0')
  s.accept=true
  await p.goBack()
  assert.equal(s.dialogs.at(-1),'beforeunload')
  assert.equal(p.url(),host+'/previous')
  await p.goForward()
  await see(p,'작성 중인 영수증이 있습니다.')
  await click(p,'이어서 작성')
  assert.equal(await field(p,'부가세').inputValue(),'0')
  await form(p)
  await usage(p)
  s.offline=true
  await click(p,'등록 완료')
  await p.getByRole('alert').filter({hasText:'응답을 받지 못했습니다'}).waitFor()
  const raw=await stored(p)
  assert.doesNotMatch(raw,/합성 작성자|합성 동료|합성 부서|합성 프로젝트|approval"|photoRead|data:image|blob:/)
  await reloadDraft(p,s)
  await click(p,'이어서 작성')
  await form(p,true)
  await click(p,'사용 정보 입력')
  await see(p,'본인 제외 2명')
  assert.equal(await field(p,'프로젝트').inputValue(),'SYN')
  assert.equal(await p.getByRole('checkbox').isChecked(),false)
  s.offline=false
  await p.getByRole('checkbox').check()
  await click(p,'등록 완료')
  await see(p,'영수증을 등록했습니다.')
  assert.equal(s.writes.length,2)
  assert.ok(s.writes[0].key)
  assert.deepEqual(s.writes[1],s.writes[0])
  assert.equal(await stored(p),null)
}

async function missingPhoto(p,s){
  await click(p,'영수증 등록')
  await click(p,'합성 사진 체험')
  await btn(p,'이 사진 사용').waitFor()
  await click(p,'직접 입력')
  await form(p)
  const raw=await stored(p)
  assert.ok(raw.length<1800)
  assert.doesNotMatch(raw,/data:image|blob:|sample\.png|image\/png|base64/)
  await reloadDraft(p,s)
  await click(p,'이어서 작성')
  await form(p,true)
  assert.ok(await btn(p,'사용 정보 입력').isDisabled())
  await click(p,'사진 다시 첨부')
  await click(p,'← 이전')
  await form(p,true)
  await click(p,'사진 다시 첨부')
  await click(p,'합성 사진 체험')
  await btn(p,'이 사진 사용').waitFor()
  await click(p,'직접 입력')
  await click(p,'같은 영수증 재촬영')
  await p.getByAltText('영수증 원본',{exact:true}).waitFor()
  await form(p,true)
  assert.ok(await btn(p,'사용 정보 입력').isEnabled())
  await reloadDraft(p,s)
  await click(p,'이어서 작성')
  await click(p,'사진 없이 계속')
  await usage(p)
  await click(p,'등록 완료')
  await see(p,'영수증을 등록했습니다.')
  assert.equal(s.writes[0].image,false)
  assert.equal(await stored(p),null)
}

async function expirationAndLogout(p,s){
  await draft(p)
  s.user=null
  await click(p,'등록 완료')
  await see(p,'다시 로그인')
  assert.equal(await btn(p,'등록 완료').count(),0)
  await field(p,'기존 계정 접근 코드').fill('SYN-code-B')
  await click(p,'이어서 작성')
  await see(p,'합성 인증 실패')
  await field(p,'기존 계정 접근 코드').fill('SYN-code-A')
  await click(p,'이어서 작성')
  await see(p,'본인 제외 2명')
  assert.equal(await p.getByRole('checkbox').isChecked(),true)
  assert.doesNotMatch(await stored(p),/SYN-code/)
  s.accept=false
  await click(p,'로그아웃')
  assert.equal(s.logouts,0)
  s.accept=true
  s.offline=true
  await click(p,'로그아웃')
  await p.getByRole('alert').filter({hasText:'로그아웃을 확인할 수 없습니다'}).waitFor()
  assert.ok(await stored(p))
  s.offline=false
  await click(p,'로그아웃')
  await see(p,'어떤 업무를 시작할까요?')
  assert.equal(await stored(p),null)
  s.user=other
  await p.reload()
  await btn(p,'직접 입력').waitFor()
  assert.equal(await btn(p,'이어서 작성').count(),0)
  await click(p,'직접 입력')
  assert.equal(await field(p,'거래처').inputValue(),'')
}

async function accountBoundary(p,s){
  await click(p,'직접 입력')
  await field(p,'거래처').fill('이전 작성자만')
  assert.ok(await stored(p))
  s.user=other
  await p.reload()
  await btn(p,'직접 입력').waitFor()
  assert.equal(await stored(p),null)
  await click(p,'직접 입력')
  assert.equal(await field(p,'거래처').inputValue(),'')
  await field(p,'거래처').fill('다음 작성자만')
  s.changed=true
  await p.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await see(p,'어떤 업무를 시작할까요?')
  assert.equal(await stored(p),null)
  assert.equal(await p.locator('.workspace').count(),0)
}

async function refreshBoundary(p,s){
  await click(p,'직접 입력')
  await field(p,'거래처').fill('기존 작성자만')
  await reloadDraft(p,s)
  // Replace the account after the recovery prompt appeared but before the click.
  s.user=other
  await click(p,'이어서 작성')
  await see(p,'어떤 업무를 시작할까요?')
  assert.equal(await stored(p),null)
  assert.equal(await field(p,'거래처').count(),0)
  await p.reload()
  await click(p,'직접 입력')
  await field(p,'거래처').fill('다음 작성자만')
  s.user={role:'admin'}
  await p.reload()
  await btn(p,'전표 대조').waitFor()
  assert.equal(await stored(p),null)
  assert.equal(await btn(p,'이어서 작성').count(),0)
}

async function expiredStorage(p){
  await click(p,'직접 입력')
  await field(p,'거래처').fill('만료 예정')
  const saved=JSON.parse(await stored(p))
  saved.at-=9*60*60*1000
  for(const value of [JSON.stringify(saved),'{invalid']){
    await p.evaluate(v=>sessionStorage.setItem('khuddak.receipt-draft.v1',v),value)
    await p.reload()
    await btn(p,'직접 입력').waitFor()
    assert.equal(await stored(p),null)
    assert.equal(await btn(p,'이어서 작성').count(),0)
  }
}

async function editConflict(p,s){
  s.rows=[{...receipt,id:'synthetic',employeeName:owner.name,department:owner.department,
    workflow:{version:2,state:'submitted',updatedAt:null,reason:null},expenseAmount:16000,totalCompanions:0}]
  await click(p,'다시 조회')
  await click(p,'전체 내역 보기')
  await click(p,'수정')
  assert.equal(await stored(p),null)
  await field(p,'총 결제금액').fill('17000')
  s.accept=false
  await click(p,'이전')
  assert.equal(await field(p,'총 결제금액').inputValue(),'17000')
  s.accept=true
  await reloadDraft(p,s)
  await click(p,'이어서 작성')
  await see(p,'영수증 수정')
  assert.equal(await field(p,'총 결제금액').inputValue(),'17000')
  await reloadDraft(p,s)
  s.rows[0].workflow={version:3,state:'approved',updatedAt:null,reason:null}
  await click(p,'이어서 작성')
  await p.getByRole('alert').filter({hasText:'기존 영수증이 변경'}).waitFor()
  assert.equal(await field(p,'총 결제금액').count(),0)
  assert.equal(s.writes.length,0)
  await click(p,'임시저장 삭제')
  await btn(p,'직접 입력').waitFor()
  assert.equal(await stored(p),null)
}

async function unavailableStorage(p,s){
  await p.evaluate(()=>{Storage.prototype.setItem=()=>{throw new DOMException('synthetic','QuotaExceededError')}})
  await click(p,'직접 입력')
  await field(p,'거래처').fill('보존된 입력')
  await p.getByRole('alert').filter({hasText:'임시저장을 사용할 수 없습니다'}).waitFor()
  assert.equal(await stored(p),null)
  s.accept=false
  await click(p,'내역으로')
  assert.equal(await field(p,'거래처').inputValue(),'보존된 입력')
  s.accept=true
  await click(p,'내역으로')
  await see(p,'내 영수증')
}

try{
  await exercise(backAndRetry,390)
  await exercise(missingPhoto)
  await exercise(expirationAndLogout)
  await exercise(accountBoundary,390)
  await exercise(refreshBoundary)
  await exercise(expiredStorage)
  await exercise(editConflict)
  await exercise(unavailableStorage)
  console.log('PASS Edge 합성 모의 · 외부 전송 및 실제 API 0건')
}finally{await browser.close()}
