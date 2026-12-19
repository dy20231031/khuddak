import {chromium} from 'playwright-core'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {createService} from '../../integration/app.ts'
import {buildXlsx} from '../../server/src/xlsx.ts'
import {readXlsx} from '../../server/src/xlsx-reader.ts'
import {ERP_LEDGER_COLUMNS} from '../../server/src/erp-ledger.ts'
import {monthNow} from '../src/app/api.ts'

const dir=mkdtempSync(join(tmpdir(),'khuddak-browser-'))
const full=process.argv.includes('--ocr')
const capture=process.env.KHUDDAK_CAPTURES
if(capture)mkdirSync(capture,{recursive:true})
const env={...process.env,KHUDDAK_LLM_PROVIDER:'off',KHUDDAK_FINAL_EVALUATION:'0'}
const codes={admin:randomUUID(),employees:{'1001':randomUUID(),'A-2002':randomUUID()}}
const service=createService({dataDir:dir,codes,env,assets:process.env.KHUDDAK_TEST_ASSETS})
let browser
const events=[]
const began=performance.now()
let last=began
function mark(s){
  const t=performance.now()
  console.log(s,((t-last)/1000).toFixed(2)+'s')
  last=t
}
function ledger(supply){
  const rows=[ERP_LEDGER_COLUMNS.map(c=>c.label)]
  for(const [number,title,debit,credit] of [[1,'복리후생비',15000,null],[2,'부가세대급금',1000,null],[3,'미지급금',null,16000]]){
    const cells={A:monthNow()+'-19',B:'DEMO-001',D:'행-00'+number,O:title,Q:debit,R:credit,
      W:'가상편의점',X:'123-45-67890',P:number===2?supply:null,AA:number===2?monthNow()+'-19':null}
    rows.push(ERP_LEDGER_COLUMNS.map(c=>cells[c.letter]??null))
  }
  return {name:'synthetic.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer:buildXlsx([{name:'전표조회_오류 수정 전(원본)',rows}])}
}
const button=(p,name)=>p.getByRole('button',{name,exact:true})
const click=async(p,name)=>button(p,name).click()
const field=(p,name)=>p.getByLabel(name,{exact:true})
const see=async(p,text)=>p.getByText(text,{exact:true}).filter({visible:true}).first().waitFor({state:'visible'})
async function snapshot(p,name){
  await p.waitForTimeout(100)
  const size=await p.locator('body').evaluate(b=>[b.scrollWidth,document.documentElement.clientWidth])
  if(capture)await p.screenshot({path:join(capture,name+'.png'),fullPage:true})
  assert.ok(size[0]<=size[1]+1,name+' has horizontal overflow '+size)
}
async function login(p,role,id='1001'){
  await p.getByRole('button',{name:role==='admin'?/^관리자/:/^사원/}).first().click()
  if(role==='employee')await field(p,'사번').fill(id)
  await p.locator('input[type=password]').fill(role==='employee'?codes.employees[id]:codes.admin)
  await click(p,'로그인')
  await p.getByRole('heading',{name:role==='admin'?'재무 검토':'내 영수증',exact:true}).first().waitFor({state:'visible'})
}
async function download(p,label){
  const pending=p.waitForEvent('download')
  await p.getByRole('link',{name:label,exact:true}).click()
  const item=await pending
  return readXlsx(readFileSync(await item.path()))
}
try{
  const host='http://127.0.0.1:'+await service.listen(0)
  browser=await chromium.launch({channel:process.env.KHUDDAK_TEST_BROWSER||'msedge',headless:true})
  async function page(width=1366,height=900){
    const context=await browser.newContext({viewport:{width,height},locale:'ko-KR',timezoneId:'Asia/Seoul',
      ...(width<500?{isMobile:true,hasTouch:true}:{})})
    await context.route('**/*',route=>route.request().url().startsWith(host+'/')?route.continue():route.abort())
    const p=await context.newPage()
    p.setDefaultTimeout(7000)
    p.on('pageerror',e=>events.push(e.message))
    await p.goto(host)
    return p
  }
  const pc=await page(), phone=await page(390,844), admin=await page(1440,1000)
  await see(pc,'어떤 업무를 시작할까요?')
  await snapshot(pc,'01-start');await snapshot(phone,'02-mobile')
  await login(pc,'employee')
  await see(pc,'이달에 등록된 영수증이 없습니다.')
  await snapshot(pc,'03-empty')
  mark('사원 로그인')
  await click(pc,'영수증 등록')
  await click(pc,'합성 사진 체험')
  const sample=Buffer.from(await pc.getByAltText('첨부 영수증 미리보기').evaluate(async img=>{
    await img.decode()
    const canvas=document.createElement('canvas')
    canvas.width=img.naturalWidth;canvas.height=img.naturalHeight
    canvas.getContext('2d').drawImage(img,0,0)
    return canvas.toDataURL('image/png').split(',')[1]
  }),'base64')
  await snapshot(pc,'04-photo')
  if(full)await click(pc,'이 사진 사용')
  else await click(pc,'직접 입력')
  await pc.getByRole('heading',{name:'영수증 정보'}).waitFor({timeout:65000})
  await snapshot(pc,'05-amount')
  const zoom=button(pc,'원본 확대')
  await zoom.click()
  await click(pc,'확대')
  await see(pc,'125%')
  await click(pc,'회전')
  await pc.keyboard.press('Escape')
  assert.ok(await zoom.evaluate(el=>el===document.activeElement))
  const target={'거래처':'가상편의점','사업자등록번호':'123-45-67890','결제일':monthNow()+'-19','승인번호':'00001234',
    '총 결제금액':'16000','과세 공급가액':'10000','면세 금액':'5000','부가세':'1000'}
  let corrected=[]
  for(const [label,value] of Object.entries(target)){
    const input=field(pc,label)
    if(await input.inputValue()!==value){corrected.push(label);await input.fill(value)}
  }
  if(full){
    await see(pc,'합성 사진 · 로컬 OCR 판독')
    console.log('합성 사진 8개 필드 중 수동 보완',corrected)
    assert.ok(!corrected.some(label=>['총 결제금액','과세 공급가액','부가세'].includes(label)))
  }
  mark(full?'실제 로컬 OCR과 확인':'직접 입력')
  await see(pc,'15,000원')
  await click(pc,'사용 정보 입력')
  await field(pc,'계정과목').selectOption('SYN-EXP-01')
  await field(pc,'계정세목').selectOption('SYN-EXP-01-01')
  await field(pc,'프로젝트').selectOption('SYN-PRJ-001')
  await field(pc,'내부 사원 검색').fill('둘')
  await pc.getByRole('button',{name:/합성직원 둘/}).click()
  await field(pc,'외부 동반자').fill('가상 동반자')
  await click(pc,'추가')
  await see(pc,'본인 제외 2명')
  await snapshot(pc,'06-purpose')
  await pc.getByRole('checkbox').check()
  await pc.context().clearCookies()
  await click(pc,'등록 완료')
  await see(pc,'다시 로그인')
  await snapshot(pc,'06-renew')
  assert.equal(await button(pc,'등록 완료').count(),0)
  await field(pc,'기존 계정 접근 코드').fill(codes.employees['A-2002'])
  await click(pc,'이어서 작성')
  await see(pc,'사번 또는 접근 코드를 확인하세요.')
  await field(pc,'기존 계정 접근 코드').fill(codes.employees['1001'])
  await click(pc,'이어서 작성')
  await see(pc,'본인 제외 2명')
  await click(pc,'알림 닫기')
  assert.equal(await field(pc,'프로젝트').inputValue(),'SYN-PRJ-001')
  await click(pc,'등록 완료')
  await see(pc,'영수증을 등록했습니다.')
  await button(pc,'가상편의점').waitFor()
  await snapshot(pc,'07-history')
  mark('만료 후 동일 계정만 입력 복원 · 사용 정보와 등록')
  await pc.route('**/api/exports/receipts-mobile-draft.xlsx?*',r=>r.fulfill({status:503,json:{error:{message:'일시 중단'}}}),{times:1})
  await pc.getByRole('link',{name:'ERP 양식 26열'}).click()
  await see(pc,'일시 중단 조회 조건을 유지했습니다. 다시 다운로드해 주세요.')
  await button(pc,'가상편의점').waitFor()
  const monthly=await download(pc,'ERP 양식 26열')
  assert.equal(monthly.sheets[0].rows.length,2)
  assert.deepEqual([3,9,10,15,16,17,22].map(i=>monthly.sheets[0].rows[1][i].value),
    ['00001234',16000,1000,16000,10000,'합성 소모품비','합성 사무용품'])
  assert.equal(monthly.sheets[2].rows[1][8].value,2)
  assert.equal(monthly.sheets[2].rows[1][15].value,15000)
  await login(phone,'employee')
  await see(phone,'16,000원')
  await button(phone,'직접 입력').waitFor()
  await button(phone,'앨범에서 선택').waitFor()
  await snapshot(phone,'08-home')
  await click(phone,'전체 내역 보기')
  await phone.getByRole('button',{name:/가상편의점/}).click()
  await snapshot(phone,'09-mobile-edit')
  await field(phone,'총 결제금액').fill('17000')
  await field(phone,'면세 금액').fill('6000')
  await click(phone,'사용 정보 입력')
  await phone.getByRole('button',{name:/외부 · 가상 동반자/}).click()
  await field(phone,'계정과목').selectOption('SYN-EXP-02')
  await field(phone,'계정세목').selectOption('SYN-EXP-02-01')
  await field(phone,'프로젝트').selectOption('SYN-PRJ-002')
  await phone.getByRole('checkbox').check()
  await click(phone,'수정 저장')
  await see(phone,'변경한 내역을 저장했습니다.')
  await click(pc,'다시 조회')
  await see(pc,'17,000원')
  const modified=await download(pc,'ERP 양식 26열')
  assert.equal(modified.sheets[0].rows[1][9].value,17000)
  assert.equal(modified.sheets[2].rows[1][8].value,1)
  assert.equal(modified.sheets[2].rows[1][7].value,'SYN-PRJ-002')
  mark('엑셀 재열기 및 모바일 수정 후 PC 재조회')

  await login(admin,'admin')
  await snapshot(admin,'10-finance')
  await click(admin,'월별 집계')
  await see(admin,'합성직원 하나 · 1001')
  await see(admin,'17,000원')
  await snapshot(admin,'11-month')
  await click(admin,'전표 대조')
  if(full){
    await field(admin,'ERP 엑셀 선택').setInputFiles(ledger(10000))
    await see(admin,'synthetic.xlsx')
    await click(admin,'등록 사진 가져오기')
    await admin.getByText('사원 등록 사진 · 로컬 OCR',{exact:true}).waitFor({timeout:65000})
    await snapshot(admin,'12-ocr')
    await admin.getByRole('button',{name:'검토 완료',exact:true}).waitFor()
    await see(admin,'결제일, 거래처와 세 가지 금액이 일치합니다.')
    await click(admin,'검토 완료')
    await button(admin,'검토 취소').waitFor()
    await click(admin,'기록 조회')
    await button(admin,'검토 취소').waitFor()
    await click(admin,'자료 추가')
    await field(admin,'ERP 엑셀 선택').setInputFiles(ledger(15000))
    await see(admin,'과세 공급가액 권장값 10,000원')
    await see(admin,'+5,000원')
    await snapshot(admin,'13-mismatch')
    await click(admin,'검토 완료')
    await button(admin,'검토 취소').waitFor()
    await admin.reload()
    await field(admin,'ERP 엑셀 선택').setInputFiles(ledger(15000))
    await see(admin,'synthetic.xlsx')
    await click(admin,'등록 사진 가져오기')
    await button(admin,'검토 취소').waitFor({timeout:65000})
    mark('합성 사진 로컬 독립 판독 · 정상/과세 불일치 · 새로고침 후 검토 기록')
    admin.once('dialog',d=>d.accept())
    await click(admin,'새 대조')
  }
  await click(admin,'합성 예시로 체험')
  await admin.getByRole('button',{name:/^불일치/}).click()
  await see(admin,'+5,000원')
  await snapshot(admin,'14-compare')
  await click(admin,'검토 완료')
  await button(admin,'검토 취소').waitFor()
  await admin.setViewportSize({width:360,height:800})
  await snapshot(admin,'15-mobile-compare')
  await click(pc,'수정')
  await click(pc,'삭제')
  await click(pc,'영구 삭제')
  await see(pc,'영수증과 첨부 사진을 삭제했습니다.')
  const after=await download(pc,'내역 엑셀')
  assert.equal(after.sheets.find(s=>s.name==='영수증').rows.length,1)
  await click(phone,'다시 조회')
  await see(phone,'이달에 등록된 영수증이 없습니다.')
  mark('합성 예시 · 관리자 확인 · 삭제 후 엑셀과 모바일 재조회')

  const second=await page(1280,850)
  await login(second,'employee','A-2002')
  await see(second,'이달에 등록된 영수증이 없습니다.')
  for(const [client,store,number] of [[phone,'가상편의점','00001234'],[second,'가상서점','00005678']]){
    if(client===phone){
      await client.reload()
      await click(client,'직접 입력')
      await client.getByRole('heading',{name:'영수증 정보'}).waitFor()
      await click(client,'내역으로')
      await client.reload()
      await button(client,'앨범에서 선택').waitFor()
    }
    await client.evaluate(()=>{window.receiptClicks=0
      document.addEventListener('click',e=>{if(e.isTrusted)window.receiptClicks++},{capture:true})})
    const started=performance.now()
    if(client===phone){
      const pick=client.waitForEvent('filechooser')
      await click(client,'앨범에서 선택')
      await (await pick).setFiles({name:'album.png',mimeType:'image/png',buffer:sample})
      await client.getByAltText('첨부 영수증 미리보기').waitFor()
    }
    await click(client,'직접 입력')
    for(const [label,value] of Object.entries({...target,'거래처':store,'승인번호':number})){
      await field(client,label).fill(value)
    }
    await click(client,'사용 정보 입력')
    await field(client,'계정과목').selectOption('SYN-EXP-01')
    await field(client,'계정세목').selectOption('SYN-EXP-01-01')
    await field(client,'프로젝트').selectOption('SYN-PRJ-001')
    await client.getByRole('checkbox').check()
    await click(client,'등록 완료')
    await see(client,'영수증을 등록했습니다.')
    const clicks=await client.evaluate(()=>window.receiptClicks)
    assert.ok(Number.isSafeInteger(clicks)&&clicks>0)
    console.log(client===phone?'모바일 폭':'PC','합성 1건 등록 자동화',Math.round(performance.now()-started),'ms',
      clicks,'click events (fill/selectOption 제외)')
    await client.getByRole('button',{name:new RegExp(store)}).first().waitFor()
    assert.equal(await button(client,'사원 제출함').count(),0)
  }
  await click(pc,'다시 조회')
  await button(pc,'가상편의점').waitFor()
  for(const [client,other,own] of [[pc,'가상서점','가상편의점'],[second,'가상편의점','가상서점']]){
    assert.equal(await client.getByText(other,{exact:true}).count(),0)
    const xlsx=await download(client,'ERP 양식 26열')
    assert.equal(xlsx.sheets[0].rows.length,2)
    assert.equal(xlsx.sheets[0].rows[1][6].value,own)
  }
  mark('모바일 A 등록 → PC A 재조회 · PC B 등록 · 두 사원 내역과 엑셀 격리')
  await click(pc,'수정')
  await field(pc,'승인번호').fill('00008888')
  await click(pc,'사용 정보 입력')
  await pc.getByRole('checkbox').check()
  await admin.setViewportSize({width:1440,height:1000})
  await click(admin,'사원 제출함')
  await see(admin,'제출 내역 2건')
  await field(admin,'소속 부서').selectOption('합성재무팀')
  await see(admin,'제출 내역 1건')
  await see(admin,'합성직원 둘 · A-2002')
  await field(admin,'소속 부서').selectOption('')
  await admin.getByRole('button',{name:/가상편의점/}).click()
  await see(admin,'합성직원 하나 · 1001')
  await admin.getByText('첨부 사진 보기').click()
  await admin.getByAltText('사원 제출 사진').waitFor()
  await admin.getByAltText('사원 제출 사진').evaluate(img=>img.decode())
  const note='프로젝트를 다시 확인해 주세요.'
  assert.ok(await button(admin,'보완 요청 보내기').isDisabled())
  await field(admin,'보완 사유').fill(note)
  await snapshot(admin,'16-inbox')
  await click(admin,'보완 요청 보내기')
  await see(admin,'사원에게 보완을 요청했습니다.')
  await click(pc,'수정 저장')
  await button(pc,'최신 내역 다시 보기').waitFor()
  await snapshot(pc,'16-conflict')
  assert.ok(await button(pc,'수정 저장').isDisabled())
  pc.once('dialog',d=>d.accept())
  await click(pc,'최신 내역 다시 보기')
  await see(pc,'관리자 보완 요청 · '+note)
  assert.equal(await field(pc,'승인번호').inputValue(),'00001234')
  await click(pc,'내역으로')
  await click(phone,'다시 조회')
  await phone.getByRole('button',{name:/가상편의점.*보완 요청|보완 요청.*가상편의점/}).click()
  await see(phone,'관리자 보완 요청 · '+note)
  await snapshot(phone,'17-returned')
  await click(phone,'원본 확대')
  await phone.getByAltText('확대한 영수증 원본').evaluate(img=>img.decode())
  await click(phone,'확대')
  await snapshot(phone,'17b-zoom')
  await click(phone,'닫기')
  await see(phone,'관리자 보완 요청 · '+note)
  await click(phone,'사용 정보 입력')
  await field(phone,'프로젝트').selectOption('SYN-PRJ-002')
  await phone.getByRole('checkbox').check()
  await click(phone,'보완 후 재제출')
  await see(phone,'보완한 영수증을 다시 제출했습니다.')
  await click(admin,'다시 조회')
  await button(admin,'영수증 승인').waitFor()
  await click(admin,'영수증 승인')
  await see(admin,'영수증을 승인했습니다.')
  await admin.getByText('제출·검수 이력',{exact:true}).click()
  await admin.locator('.workflow-log li').nth(3).waitFor()
  assert.deepEqual(await admin.locator('.workflow-log li b').allTextContents(),['제출 완료','보완 요청','보완 후 재제출','승인 완료'])
  assert.equal(await admin.locator('.workflow-log p').innerText(),note)
  await snapshot(admin,'18-approved')
  await click(admin,'다시 조회')
  await field(admin,'승인 상태').selectOption('approved')
  await see(admin,'제출 내역 1건')
  await see(admin,'합성직원 하나 · 1001')
  await admin.setViewportSize({width:360,height:800})
  await snapshot(admin,'19-inbox-mobile')
  await click(pc,'다시 조회')
  await click(pc,'보기')
  await see(pc,'승인된 영수증')
  await pc.getByText('제출·검수 이력',{exact:true}).click()
  await pc.locator('.workflow-log li').nth(3).waitFor()
  assert.equal(await pc.locator('.workflow-log p').innerText(),note)
  assert.ok(await field(pc,'총 결제금액').isDisabled())
  assert.equal(await button(pc,'삭제').count(),0)
  await click(pc,'사용 정보 보기')
  assert.ok(await field(pc,'프로젝트').isDisabled())
  assert.equal(await field(pc,'프로젝트').inputValue(),'SYN-PRJ-002')
  await snapshot(pc,'20-read-only')
  await click(pc,'내역으로')
  const approved=await download(pc,'ERP 양식 26열')
  assert.equal(approved.sheets[2].rows[1][7].value,'SYN-PRJ-002')
  await click(second,'다시 조회')
  await button(second,'가상서점').waitFor()
  assert.equal(await second.getByText(note).count(),0)
  await click(pc,'로그아웃')
  await see(pc,'어떤 업무를 시작할까요?')
  mark('관리자 통합 조회·부서 필터·사진·보완 → 모바일 재제출 → 승인 → PC 읽기 전용·엑셀')
  assert.deepEqual(events,[])
  console.log('PASS',((performance.now()-began)/1000).toFixed(2)+'s',full?'local OCR':'manual','onsite LLM calls 0')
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
