// Build web first, then run from the repository root with Node 24:
// node --disable-warning=ExperimentalWarning web/e2e/resilience.mjs
import {chromium} from 'playwright-core'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createService} from '../../integration/app.ts'
import {buildXlsx} from '../../server/src/xlsx.ts'
import {ERP_LEDGER_COLUMNS} from '../../server/src/erp-ledger.ts'

const dir=mkdtempSync(join(tmpdir(),'khuddak-resilience-'))
const codes={admin:randomUUID(),employees:{'1001':randomUUID()}}
const errors=[]
let sent=0,browser,host
const service=createService({dataDir:dir,codes,assets:process.env.KHUDDAK_TEST_ASSETS,
  env:{KHUDDAK_LLM_PROVIDER:'off',KHUDDAK_FINAL_EVALUATION:'0'},
  send:async()=>{sent++;throw new Error('Provider calls are forbidden in this rehearsal')}
})
const began=performance.now()
let last=began
function mark(name){
  const now=performance.now()
  console.log('PASS',name,((now-last)/1000).toFixed(2)+'s')
  last=now
}
const button=(p,name)=>p.getByRole('button',{name,exact:true})
const click=(p,name)=>button(p,name).click()
const field=(p,label)=>p.getByLabel(label,{exact:true})
const see=(p,text)=>p.getByText(text,{exact:true}).first().waitFor({state:'visible'})
async function fill(p,values){
  for(const [k,v] of Object.entries(values))await field(p,k).fill(v)
}
async function check(p,values){
  for(const [k,v] of Object.entries(values))assert.equal(await field(p,k).inputValue(),v,k)
}
async function photo(p,alt){
  return p.getByAltText(alt,{exact:true}).evaluate(async img=>{
    await img.decode()
    return [img.src,img.naturalWidth,img.naturalHeight]
  })
}

async function login(admin,intercept){
  const ctx=await browser.newContext({locale:'ko-KR',timezoneId:'Asia/Seoul',serviceWorkers:'block'})
  const p=await ctx.newPage()
  p.setDefaultTimeout(8000)
  p.on('pageerror',e=>errors.push(e.message))
  await ctx.route('**/*',async route=>{
    const req=route.request()
    const url=new URL(req.url())
    if(url.origin!==host){errors.push('non-loopback request blocked');return route.abort()}
    if((admin&&url.pathname==='/api/vision')||(!admin&&url.pathname.startsWith('/api/onsite'))){
      errors.push('unexpected recognition request');return route.abort()
    }
    return intercept(route,url.pathname,req)
  })
  await p.goto(host)
  await p.getByRole('button',{name:admin?/^관리자/:/^사원/}).first().click()
  if(!admin)await field(p,'사번').fill('1001')
  await p.locator('input[type=password]').fill(admin?codes.admin:codes.employees['1001'])
  await click(p,'로그인')
  await p.getByRole('heading',{name:admin?'재무 검토':'내 영수증',exact:true}).waitFor()
  return p
}

async function employee(){
  const photos=[],writes=[]
  const release=Promise.withResolvers()
  const p=await login(false,async(route,path,req)=>{
    if(path==='/api/vision'){
      photos.push(req.postDataBuffer())
      if(photos.length===1)return route.fulfill({status:200,contentType:'application/x-ndjson',body:''})
      if(photos.length===2)return route.abort('internetdisconnected')
      if(photos.length===4)return route.fulfill({status:200,contentType:'application/x-ndjson',body:[
        {type:'receipt',receipt:{merchantName:'덮어쓰기 금지',total:999,vat:1000,approvalNo:'12345678'}},
        {type:'done',count:1}
      ].map(x=>JSON.stringify(x)+'\n').join('')})
      await release.promise
      return route.abort('aborted')
    }
    if(path==='/api/receipts'&&req.method()==='POST'){
      // Drop only the first response after the real local server has committed the upload.
      const response=await route.fetch({maxRedirects:0})
      const {receipt}=await response.json()
      writes.push({key:req.headers()['idempotency-key'],status:response.status(),id:receipt?.id})
      return writes.length===1?route.abort('connectionreset'):route.fulfill({response})
    }
    return route.continue()
  })
  const month=await field(p,'조회 월').inputValue()
  const details={'거래처':'가상편의점','사업자등록번호':'123-45-67890','결제일':month+'-19','승인번호':'00001234',
    '총 결제금액':'16000','과세 공급가액':'10000','면세 금액':'5000','부가세':'1000'}
  await click(p,'영수증 등록')
  await click(p,'합성 사진 체험')
  const original=await photo(p,'첨부 영수증 미리보기')
  assert.ok(original[0].startsWith('blob:')&&original[1]>0&&original[2]>0)
  await click(p,'직접 입력')
  await fill(p,details)
  async function retained(origin='직접 입력'){
    await see(p,'영수증 정보')
    await see(p,origin)
    await check(p,details)
    assert.deepEqual(await photo(p,'영수증 원본'),original)
  }
  for(const message of [/인식이 중단|비어 있는 인식 응답/,/응답을 받지 못했습니다/]){
    await click(p,'사진 변경')
    await click(p,'이 사진 사용')
    const warning=p.getByRole('alert').filter({hasText:'사진은 유지했습니다'})
    await warning.waitFor()
    assert.match(await warning.innerText(),message)
    await retained()
  }
  assert.equal(photos.length,2)
  mark('OCR 빈 응답과 연결 실패 후 사진 및 8개 입력값 유지')

  await click(p,'사진 변경')
  try{
    const pending=p.waitForRequest(r=>new URL(r.url()).pathname==='/api/vision')
    await click(p,'이 사진 사용')
    await pending
    await click(p,'인식 중단 후 직접 입력')
    await retained()
  }finally{release.resolve()}
  assert.equal(photos.length,3)
  assert.ok(photos[0]?.length>0&&photos.every(data=>data.equals(photos[0])))
  assert.equal(await p.getByRole('alert').count(),0)
  mark('OCR 응답 대기 중 직접 입력으로 전환')
  await field(p,'승인번호').fill('')
  await field(p,'부가세').fill('0')
  await click(p,'빈칸만 로컬 OCR 재시도')
  await see(p,'합성 사진 · 로컬 OCR 판독')
  await check(p,{...details,'승인번호':'12345678','부가세':'0'})
  await fill(p,details)
  mark('OCR 재시도 시 빈 승인번호만 보완하고 입력값과 실제 0원 보존')

  await click(p,'사용 정보 입력')
  const purpose={'계정과목':'SYN-EXP-01','계정세목':'SYN-EXP-01-01','프로젝트':'SYN-PRJ-001'}
  for(const [k,v] of Object.entries(purpose))await field(p,k).selectOption(v)
  await field(p,'외부 동반자').fill('가상 동반자')
  await click(p,'추가')
  const confirm=p.getByRole('checkbox')
  await confirm.check()
  await click(p,'등록 완료')
  await see(p,'응답을 받지 못했습니다. 입력을 유지했습니다. 연결 상태를 확인하세요.')
  await check(p,purpose)
  await see(p,'본인 제외 1명')
  assert.ok(await confirm.isChecked())
  assert.deepEqual(await photo(p,'영수증 원본'),original)
  await click(p,'금액 확인')
  await retained('합성 사진 · 로컬 OCR 판독')
  await click(p,'사용 정보 입력')
  assert.equal(writes.length,1)
  assert.equal(writes[0].status,201)
  assert.ok(writes[0].key&&writes[0].id)
  await click(p,'등록 완료')
  await see(p,'영수증을 등록했습니다.')
  await button(p,'가상편의점').waitFor()
  assert.deepEqual(writes,[writes[0],{...writes[0],status:200}])
  const result=await p.request.get(host+'/api/receipts?month='+month,{maxRedirects:0})
  assert.equal(result.status(),200)
  const {items}=await result.json()
  assert.equal(items.length,1)
  const [r]=items
  assert.equal(r.id,writes[0].id)
  assert.deepEqual([r.total,r.projectId,r.purposeAccount,r.purposeSubAccount,r.companions[0].name],
    [16000,'SYN-PRJ-001','SYN-EXP-01','SYN-EXP-01-01','가상 동반자'])
  const stored=await p.request.get(host+'/api/receipts/'+r.id+'/image',{maxRedirects:0})
  assert.equal(stored.status(),200)
  assert.ok((await stored.body()).equals(photos[0]),'저장 후 원본 사진 바이트 불일치')
  await p.context().close()
  mark('저장 성공 후 응답 유실과 수동 재시도 · 같은 키와 원본으로 1건 저장')
  return details
}

function ledger(date){
  const rows=[ERP_LEDGER_COLUMNS.map(c=>c.label)]
  for(const [number,title,debit,credit] of [[1,'복리후생비',15000,null],[2,'부가세대급금',1000,null],[3,'미지급금',null,16000]]){
    const cells={A:date,B:'SYN-001',D:'행-00'+number,O:title,Q:debit,R:credit,W:'가상편의점',
      X:'123-45-67890',P:number===2?15000:null,AA:number===2?date:null}
    rows.push(ERP_LEDGER_COLUMNS.map(c=>cells[c.letter]??null))
  }
  return {name:'synthetic.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer:buildXlsx([{name:'전표조회_오류 수정 전(원본)',rows}])}
}

async function admin(details){
  const checks=[]
  const p=await login(true,async(route,path,req)=>{
    // Make the disabled feature visible in this browser context only. Never forward its requests.
    if(path==='/api/settings'){
      const res=await route.fetch({maxRedirects:0})
      const settings=await res.json()
      if(settings.provider.enabled)errors.push('server provider enabled')
      return route.fulfill({json:{...settings,reviewModel:'onsite',provider:{enabled:true,source:'모의 설정',model:null}}})
    }
    if(path==='/api/onsite/check'){
      checks.push(req.postDataJSON())
      return route.fulfill({status:503,json:{error:{message:'모의 오류 · 현장 응답을 받지 못했습니다.'}}})
    }
    return route.continue()
  })
  await click(p,'전표 대조')
  await field(p,'ERP 엑셀 선택').setInputFiles(ledger(details['결제일']))
  await see(p,'synthetic.xlsx')
  await click(p,'직접 입력')
  await fill(p,details)
  await click(p,'보완 후 다시 대조')
  await see(p,'+5,000원')
  await see(p,'과세 공급가액 권장값 10,000원')
  const ask=button(p,'사내 LLM으로 한 건 확인')
  await button(p,'검토 완료').click({trial:true}) // Wait for the current comparison's review record.
  await ask.waitFor()
  const consent=p.getByRole('checkbox',{name:/비식별 금액/})
  assert.ok(await ask.isDisabled())
  assert.equal(checks.length,0)
  await consent.check()
  await ask.click()
  await see(p,'모의 오류 · 현장 응답을 받지 못했습니다.')
  assert.ok(await ask.isDisabled())
  assert.equal(await consent.isChecked(),false)
  await see(p,'+5,000원')
  await see(p,'과세 공급가액 권장값 10,000원')
  const saved=p.waitForResponse(r=>new URL(r.url()).pathname==='/api/reviews')
  await click(p,'검토 완료')
  const record=await (await saved).json()
  assert.ok(record.confirmed&&record.ref&&record.stamp)
  await button(p,'검토 취소').waitFor()
  const queried=p.waitForResponse(r=>new URL(r.url()).pathname==='/api/reviews/query')
  await click(p,'기록 조회')
  const response=await queried
  assert.equal(response.status(),200)
  assert.deepEqual((await response.json()).items,[record])
  await button(p,'검토 취소').waitFor()
  assert.deepEqual(checks,[{kind:'onsite',manual:true,anonymous:true,
    receipt:{total:16000,vat:1000,exempt:5000,taxableSupply:10000},
    erp:{total:16000,vat:1000,exempt:null,taxableSupply:15000}}])
  await p.context().close()
  mark('관리자 모의 503 후 대조값 유지 및 수동 검토 저장·재조회')
}

try{
  host='http://127.0.0.1:'+await service.listen(0)
  browser=await chromium.launch({channel:'msedge',headless:true})
  const details=await employee()
  await admin(details)
  assert.deepEqual(errors,[])
  assert.equal(sent,0)
  console.log('PASS',((performance.now()-began)/1000).toFixed(2)+'s','synthetic · mocked OCR and LLM · provider calls 0')
}finally{
  await browser?.close()
  await service.close()
  rmSync(dir,{recursive:true,force:true})
}
