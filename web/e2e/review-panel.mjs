// 이슈 #9 관리자 검토 대조표(ComparePanel) 독립 검사.
// 실행(저장소 루트, Node 24):
//   node --disable-warning=ExperimentalWarning --experimental-strip-types web/e2e/review-panel.mjs
// 선택 환경변수:
//   KHUDDAK_TEST_BROWSER (기본 msedge), KHUDDAK_TEST_ASSETS (기본 web/dist),
//   KHUDDAK_CAPTURES (스크린샷 보관 폴더), KHUDDAK_ENSWER=1 (#44 엔서 조작부가 포함된 빌드에서만 조건부 검사).
// 합성 계정·합성 ERP XLSX·임시 로컬 서버만 사용한다. 실제 ERP/LLM/외부 네트워크 호출은 없다.
import {chromium} from 'playwright-core'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {createService} from '../../integration/app.ts'
import {buildXlsx} from '../../server/src/xlsx.ts'
import {ERP_LEDGER_COLUMNS} from '../../server/src/erp-ledger.ts'

const dir=mkdtempSync(join(tmpdir(),'khuddak-review-panel-'))
const captureRoot=process.env.KHUDDAK_CAPTURES
const capture=captureRoot||join(dir,'captures')
mkdirSync(capture,{recursive:true})
const env={...process.env,KHUDDAK_LLM_PROVIDER:'off',KHUDDAK_FINAL_EVALUATION:'0'}
const codes={admin:randomUUID(),employees:{}}
let providerCalls=0
const service=createService({dataDir:dir,codes,env,assets:process.env.KHUDDAK_TEST_ASSETS,
  send:async()=>{providerCalls++;throw new Error('provider calls are forbidden in review-panel QA')}})

const began=performance.now()
let checks=0
let stage='초기화'
let browser
const events=[]
function ok(condition,message){checks++;assert.ok(condition,message)}
function eq(actual,expected,message){checks++;assert.deepEqual(actual,expected,message)}
async function phase(name,fn){
  stage=name
  const before=checks,started=performance.now()
  await fn()
  console.log('PASS',name,'—',checks-before,'checks,',((performance.now()-started)/1000).toFixed(2)+'s')
}

// ---------- 합성 자료 ----------
const DATE='2026-12-19'
const LEDGER_NAME='합성_검토대조_원본.xlsx'
const XLSX_MIME='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const LONG_VOUCHER='V-2026-0000000000000000000000000001'
const LONG_EXPENSE_LINE=LONG_VOUCHER+'-0000000001'
const LONG_VAT_LINE=LONG_VOUCHER+'-0000000002'
const vouchers=[
  // 총액·부가세는 같고 과세 공급가액만 ERP 15,000 vs 영수증 10,000.
  {id:'V-2026-0001',merchant:'합성과세불일치',businessNo:'123-45-67890',paidOn:DATE,expense:15000,vat:1000,supply:15000,lines:['행-001','행-002']},
  // 실제 0원(영세율): 부가세 0, 과세 공급가액 0. ERP managementItem2=0 은 미확인이 아니다.
  {id:'V-2026-0002',merchant:'합성영세율',businessNo:'222-22-22222',paidOn:DATE,expense:15000,vat:0,supply:0,lines:['행-011','행-012']},
  // ERP 과세 공급가액 미입력(null) → '미확인'/'확인 필요'.
  {id:'V-2026-0003',merchant:'합성미확인',businessNo:'333-33-33333',paidOn:DATE,expense:10000,vat:1000,supply:null,lines:['행-021','행-022']},
  // 매우 긴 전표번호·전표행(공백 없는 한 토큰).
  {id:LONG_VOUCHER,merchant:'합성긴전표',businessNo:'444-44-44444',paidOn:DATE,expense:15000,vat:1000,supply:10000,lines:[LONG_EXPENSE_LINE,LONG_VAT_LINE]},
]
const receipts=[
  {voucher:vouchers[0].id,merchant:vouchers[0].merchant,businessNo:vouchers[0].businessNo,paidOn:DATE,approvalNo:'00001234',city:'서울특별시',total:'16000',supply:'10000',exempt:'5000',vat:'1000'},
  {voucher:vouchers[1].id,merchant:vouchers[1].merchant,businessNo:vouchers[1].businessNo,paidOn:DATE,approvalNo:'00005678',city:'부산광역시',total:'15000',supply:'0',exempt:'15000',vat:'0'},
  {voucher:vouchers[2].id,merchant:vouchers[2].merchant,businessNo:vouchers[2].businessNo,paidOn:DATE,approvalNo:'00009012',city:'대구광역시',total:'11000',supply:'10000',exempt:'0',vat:'1000'},
  {voucher:vouchers[3].id,merchant:vouchers[3].merchant,businessNo:vouchers[3].businessNo,paidOn:DATE,approvalNo:'00003456',city:'인천광역시',total:'16000',supply:'10000',exempt:'5000',vat:'1000'},
]
// rehearsal.mjs 의 ledger() 와 같은 방식으로 '수정 전 원본' 시트를 만든다.
function ledger(){
  const rows=[ERP_LEDGER_COLUMNS.map(c=>c.label)]
  for(const [index,v] of vouchers.entries()){
    const total=v.expense+v.vat
    const base={A:DATE,B:v.id,W:v.merchant,X:v.businessNo}
    const cells=[
      {...base,D:v.lines[0],O:'복리후생비',Q:v.expense},
      {...base,D:v.lines[1],O:'부가세대급금',P:v.supply,Q:v.vat,AA:v.paidOn},
      {...base,D:'P-'+String(index+1).padStart(3,'0'),O:'미지급금',R:total},
    ]
    for(const c of cells)rows.push(ERP_LEDGER_COLUMNS.map(column=>c[column.letter]??null))
  }
  return {name:LEDGER_NAME,mimeType:XLSX_MIME,buffer:buildXlsx([{name:'전표조회_오류 수정 전(원본)',rows}])}
}

// ---------- 공통 UI 도우미 ----------
const button=(p,name)=>p.getByRole('button',{name,exact:true})
const click=(p,name)=>button(p,name).click()
const field=(p,label)=>p.getByLabel(label,{exact:true})
const see=(p,text)=>p.getByText(text,{exact:true}).first().waitFor({state:'visible'})
const panelButton=p=>p.locator('section.compare .section-title button')
function track(p){
  const t={writes:[],previews:[]}
  p.on('request',r=>{if(r.method()!=='GET'){try{t.writes.push(r.method()+' '+new URL(r.url()).pathname)}catch{}}})
  p.on('response',async r=>{try{
    if(new URL(r.url()).pathname==='/api/erp/xlsx/preview'){
      const body=await r.json().catch(()=>null)
      t.previews.push(body?.persisted)
    }
  }catch{}})
  return t
}
async function shot(p,name){
  await p.waitForTimeout(60)
  await p.screenshot({path:join(capture,name+'.png'),fullPage:true})
}
async function reviewButton(p){
  const btn=panelButton(p)
  await btn.waitFor({state:'visible'})
  await p.waitForFunction(()=>{
    const b=document.querySelector('section.compare .section-title button')
    return !!b&&!b.disabled
  },null,{timeout:8000})
  return btn
}
async function login(p){
  await p.goto(host)
  await p.getByRole('button',{name:/^관리자/}).first().click()
  await p.locator('input[type=password]').fill(codes.admin)
  await click(p,'로그인')
  await p.getByRole('heading',{name:'재무 검토',exact:true}).waitFor({state:'visible'})
}
async function uploadLedger(p){
  await field(p,'ERP 엑셀 선택').setInputFiles(ledger())
  await see(p,LEDGER_NAME)
  await p.getByText(/12행 · (?:원본 파일 0개 · )?영수증 후보 0건/).first().waitFor({state:'visible'})
}
async function addScan(p,receipt){
  if(!(await button(p,'직접 입력').count()))await click(p,'자료 추가')
  await click(p,'직접 입력')
  await p.locator('.correction').waitFor({state:'visible'})
  // <label>연결 전표<select>…</select></label> 는 옵션 텍스트까지 레이블 이름에 섞이므로 패널 안 select 를 직접 고른다.
  await p.locator('.correction select').first().selectOption(receipt.voucher)
  const values={'거래처':receipt.merchant,'사업자등록번호':receipt.businessNo,'결제일':receipt.paidOn,'승인번호':receipt.approvalNo,
    '소재지':receipt.city,'총 결제금액':receipt.total,'과세 공급가액':receipt.supply,'면세 금액':receipt.exempt,'부가세':receipt.vat}
  for(const [label,value] of Object.entries(values))await field(p,label).fill(value)
  await click(p,'보완 후 다시 대조')
  await p.locator('.correction').waitFor({state:'detached'})
  await reviewButton(p)
  await p.waitForTimeout(30)
}
async function selectFinding(p,merchant){
  await p.locator('.queue-items .kd-row').filter({hasText:merchant}).first().click()
  await p.waitForFunction(name=>document.querySelector('.review-grid .detail h2')?.textContent===name,merchant,{timeout:8000})
  await reviewButton(p)
  await p.waitForTimeout(30)
}
function readPanel(p){
  return p.locator('section.compare').evaluate(section=>{
    const rows=[...section.querySelectorAll('tbody tr')].map(tr=>{
      const th=tr.querySelector('th'),small=th.querySelector('small')
      const td=name=>tr.querySelector('td[data-label="'+name+'"]')?.textContent.trim()??null
      const sourceLine=tr.querySelector('td.source-line')
      return {label:th.childNodes[0].textContent.trim(),badge:small?.textContent.trim()??'',
        className:tr.className.trim(),receipt:td('영수증'),erp:td('ERP'),delta:td('차액'),line:td('전표행'),
        color:getComputedStyle(th).color,background:getComputedStyle(tr).backgroundColor,
        smallColor:small?getComputedStyle(small).color:null,
        lineWrap:sourceLine?getComputedStyle(sourceLine).overflowWrap:null}
    })
    const flag=section.querySelector('.explanation .flag')
    const btn=section.querySelector('.section-title button')
    return {
      headers:[...section.querySelectorAll('thead th')].map(x=>x.textContent.trim()),
      rows,
      flag:flag?.textContent.trim()??'',flagClass:flag?.className??'',
      reasons:[...section.querySelectorAll('.explanation p')].map(x=>x.textContent.trim()),
      suggestions:[...section.querySelectorAll('.explanation b')].map(x=>x.textContent.trim()),
      button:btn?.textContent.trim()??'',disabled:!!btn?.disabled,
      notes:[...section.children].filter(x=>x.tagName==='SMALL').map(x=>x.textContent.trim()),
      text:section.textContent??'',
    }
  })
}
const byLabel=rows=>Object.fromEntries(rows.map(r=>[r.label,r]))
const pick=(row,keys)=>Object.fromEntries(keys.map(key=>[key,row[key]]))

async function expectPanel(p,{merchant,flag,reasons,suggestions,button='검토 완료'}){
  await selectFinding(p,merchant)
  const panel=await readPanel(p)
  eq(panel.headers,['항목','영수증','ERP','차액','전표행'],merchant+' 대조표 헤더')
  eq(panel.rows.map(r=>r.label),['결제일','거래처','결제금액','과세 공급가액','부가세'],merchant+' 대조 행 순서')
  eq(panel.flag,flag,merchant+' 상태 표시')
  eq(panel.reasons,reasons,merchant+' 확인 사유')
  eq(panel.suggestions,suggestions,merchant+' 수정 권장값')
  eq(panel.button,button,merchant+' 검토 버튼 문구')
  ok(!panel.disabled,merchant+' 검토 버튼 활성')
  return panel
}

// ---------- 레이아웃·가림 검사 도우미 ----------
async function overflowReport(p){
  return p.evaluate(()=>{
    const doc=document.documentElement
    const measure=el=>el?{scroll:el.scrollWidth,client:el.clientWidth,right:Math.round(el.getBoundingClientRect().right)}:null
    return {
      viewport:[window.innerWidth,window.innerHeight],
      doc:[doc.scrollWidth,doc.clientWidth],
      body:[document.body.scrollWidth,doc.clientWidth],
      workspace:measure(document.querySelector('.workspace')),
      page:measure(document.querySelector('.page')),
      detail:measure(document.querySelector('.review-grid .detail')),
      compare:measure(document.querySelector('section.compare')),
      scroll:measure(document.querySelector('section.compare .table-scroll')),
      table:measure(document.querySelector('section.compare table')),
    }
  })
}
async function assertNoHorizontalOverflow(p,label){
  const m=await overflowReport(p)
  ok(m.doc[0]<=m.doc[1]+1,label+' document 가로 넘침: '+JSON.stringify(m.doc))
  ok(m.body[0]<=m.body[1]+1,label+' body 가로 넘침: '+JSON.stringify(m.body))
  for(const key of ['workspace','page','detail','compare','scroll','table']){
    const value=m[key]
    if(!value)continue
    ok(value.scroll<=value.client+1,`${label} ${key} 가로 넘침: ${JSON.stringify(value)}`)
  }
  return m
}
// center 좌표의 최상단 요소가 대상(또는 그 자손)인지 확인한다. 헤더·고정 요소·다른 컨트롤이 덮으면 실패.
async function hit(p,locator,name,{block='center'}={}){
  const el=locator.first()
  await el.waitFor({state:'visible'})
  if(block!=='none'){
    // scrollIntoView 는 문서뿐 아니라 #44 의 .workspace 처럼 overflow 스크롤 컨테이너 안에서도
    // 대상이 실제로 보이도록 맞춘 뒤 좌표를 잰다.
    await el.evaluate((node,block)=>node.scrollIntoView({block,inline:'nearest'}),block)
    await p.waitForTimeout(60)
  }
  const result=await el.evaluate(node=>{
    const describe=el=>{
      if(!el)return null
      const cls=typeof el.className==='string'?el.className:(el.className?.baseVal??'')
      return el.tagName.toLowerCase()+(cls?'.'+cls.trim().split(/\s+/).join('.'):'')+' "'+(el.textContent??'').trim().replace(/\s+/g,' ').slice(0,28)+'"'
    }
    const r=node.getBoundingClientRect()
    const x=r.left+r.width/2,y=r.top+r.height/2
    const top=document.elementFromPoint(x,y)
    return {ok:!!top&&(top===node||node.contains(top)),x:Math.round(x),y:Math.round(y),
      rect:[r.left,r.top,r.width,r.height].map(Math.round),viewport:[window.innerWidth,window.innerHeight],
      top:describe(top),self:describe(node)}
  })
  ok(result.ok,`${name} 조작부 가림: ${JSON.stringify(result)}`)
  return result
}
async function clickFilter(p,name){
  const b=p.locator('.metrics.filters [data-status="'+name+'"]')
  const result=await hit(p,b,'필터 '+name)
  await b.click()
  return result
}

// ---------- 브라우저·페이지 ----------
let host=''
async function openPage(width,height){
  const context=await browser.newContext({viewport:{width,height},locale:'ko-KR',timezoneId:'Asia/Seoul',
    ...(width<500?{isMobile:true,hasTouch:true}:{})})
  await context.route('**/*',route=>{
    const url=route.request().url()
    if(url===host||url.startsWith(host+'/'))return route.continue()
    events.push('외부 요청 차단 '+url)
    return route.abort()
  })
  const p=await context.newPage()
  p.setDefaultTimeout(8000)
  p.on('pageerror',e=>events.push('pageerror '+e.message))
  return p
}

let pc,trackingPc,mobile,trackingMobile
try{
  host='http://127.0.0.1:'+await service.listen(0)
  browser=await chromium.launch({channel:process.env.KHUDDAK_TEST_BROWSER||'msedge',headless:true})
  pc=await openPage(1440,1000)
  trackingPc=track(pc)
  trackingMobile={writes:[],previews:[]}

  // ===== 1. PC 1440×1000: 합성 원장 + 직접 입력 스캔 4건 =====
  await phase('1) PC 1440×1000 대조표 표시·의미(불일치/0원/미확인/긴 전표행)',async()=>{
    await login(pc)
    await see(pc,'전표와 증빙을 올리면 대조 결과가 표시됩니다.')
    await uploadLedger(pc)
    for(const receipt of receipts)await addScan(pc,receipt)
    for(const name of ['전체','불일치','확인 필요','일치','검토 완료']){
      const expected={'전체':'4건','불일치':'1건','확인 필요':'1건','일치':'2건','검토 완료':'0건'}[name]
      eq((await pc.locator('.metrics.filters [data-status="'+name+'"] strong').innerText()).trim(),expected,'필터 '+name+' 건수')
    }
    ok(await pc.locator('.notice').count()===0,'대조 준비 중 오류 알림 없음')
    await assertNoHorizontalOverflow(pc,'1440×1000')

    // 1-a. 총액은 같고 과세 공급가액만 다른 경우
    const a=await expectPanel(pc,{merchant:'합성과세불일치',flag:'불일치',
      reasons:['과세 공급가액 값이 다릅니다.'],suggestions:['과세 공급가액 권장값 10,000원']})
    const ra=byLabel(a.rows)
    eq(a.flagClass,'flag bad','불일치 배지 class')
    eq(pick(ra['결제일'],['receipt','erp','delta','line','badge','className']),
      {receipt:DATE.replaceAll('-','.'),erp:DATE.replaceAll('-','.'),delta:'—',line:'행-002',badge:'일치',className:''},'결제일 행')
    eq(pick(ra['거래처'],['receipt','erp','delta','line','badge','className']),
      {receipt:'합성과세불일치',erp:'합성과세불일치',delta:'—',line:'행-002',badge:'일치',className:''},'거래처 행')
    eq(pick(ra['결제금액'],['receipt','erp','delta','line','badge','className']),
      {receipt:'16,000원',erp:'16,000원',delta:'0원',line:'행-001 + 행-002',badge:'일치',className:''},'총액 행(동일)')
    eq(pick(ra['과세 공급가액'],['receipt','erp','delta','line','badge','className']),
      {receipt:'10,000원',erp:'15,000원',delta:'+5,000원',line:'행-002',badge:'다름',className:'different'},'과세 공급가액 행(불일치)')
    eq(pick(ra['부가세'],['receipt','erp','delta','line','badge','className']),
      {receipt:'1,000원',erp:'1,000원',delta:'0원',line:'행-002',badge:'일치',className:''},'부가세 행')
    ok(ra['과세 공급가액'].color==='rgb(159, 18, 57)','불일치 행 글자색 '+ra['과세 공급가액'].color)
    ok(ra['과세 공급가액'].background==='rgb(254, 226, 226)','불일치 행 배경색 '+ra['과세 공급가액'].background)
    ok(ra['과세 공급가액'].smallColor==='rgb(159, 18, 57)','불일치 행 배지 색 '+ra['과세 공급가액'].smallColor)
    ok(ra['결제금액'].color!==ra['과세 공급가액'].color,'같은 금액 행과 다른 금액 행 글자색 구분')
    ok(ra['결제금액'].background!==ra['과세 공급가액'].background,'같은 금액 행과 다른 금액 행 배경 구분')
    ok(a.notes.includes('차액은 ERP에서 영수증을 뺀 값입니다.'),'차액 방향 안내 문구')
    ok(a.notes.includes('검토 이력만 남기며 ERP에 직접 쓰지 않습니다.'),'ERP 미기록 안내 문구')
    ok(a.text.includes('과세 공급가액 권장값 10,000원'),'수정 권장값 표시')
    ok(ra['과세 공급가액'].erp==='15,000원','ERP 값은 영수증 값으로 덮어쓰지 않음')
    const sourcesA=await pc.locator('.review-grid .detail .sources').innerText()
    ok(sourcesA.includes('비용 15,000원 · 부가세 1,000원'),'총액·부가세·비용은 같고 과세 공급가액만 다른 ERP 요약')
    ok(sourcesA.includes(vouchers[0].id),'연결된 ERP 전표번호 표시')
    await shot(pc,'pc-01-mismatch')

    // 1-b. 실제 0원(부가세 0/과세 공급가액 0) vs 미확인(null) 구별
    const b=await expectPanel(pc,{merchant:'합성영세율',flag:'일치',
      reasons:['결제일, 거래처와 세 가지 금액이 일치합니다.'],suggestions:[]})
    const rb=byLabel(b.rows)
    eq(b.flagClass,'flag good','일치 배지 class')
    for(const label of ['결제일','거래처','결제금액','과세 공급가액','부가세']){
      eq([rb[label].badge,rb[label].className],['일치',''],label+' 0원 거래 일치 표시')
    }
    eq(pick(rb['과세 공급가액'],['receipt','erp','delta']),{receipt:'0원',erp:'0원',delta:'0원'},'과세 공급가액 0원 표시')
    eq(pick(rb['부가세'],['receipt','erp','delta']),{receipt:'0원',erp:'0원',delta:'0원'},'부가세 0원 표시')
    eq(pick(rb['결제금액'],['receipt','erp','delta']),{receipt:'15,000원',erp:'15,000원',delta:'0원'},'영세율 거래 총액 표시')
    ok(!b.text.includes('미확인'),'0원 거래에 미확인 표시 없음')
    ok(rb['부가세'].background!==ra['과세 공급가액'].background,'0원 일치 행이 불일치 강조와 구별')
    await shot(pc,'pc-02-zero')

    const c=await expectPanel(pc,{merchant:'합성미확인',flag:'확인 필요',
      reasons:['과세 공급가액 값을 확인하세요.'],suggestions:[]})
    const rc=byLabel(c.rows)
    eq(c.flagClass,'flag wait','확인 필요 배지 class')
    eq(pick(rc['과세 공급가액'],['receipt','erp','delta','badge','className']),
      {receipt:'10,000원',erp:'미확인',delta:'—',badge:'미확인',className:'absent'},'과세 공급가액 미확인 행')
    ok(rc['과세 공급가액'].erp!=='0원'&&!rc['과세 공급가액'].erp.includes('0원'),'미확인 ERP 값이 0원으로 보이지 않음')
    ok(rc['과세 공급가액'].receipt==='10,000원','미확인 행의 영수증 값은 유지')
    ok(rc['과세 공급가액'].background==='rgb(255, 248, 230)','미확인 행 배경색 '+rc['과세 공급가액'].background)
    ok(rc['과세 공급가액'].smallColor==='rgb(138, 64, 9)','미확인 배지 색 '+rc['과세 공급가액'].smallColor)
    eq(pick(rc['과세 공급가액'],['badge','className']),{badge:'미확인',className:'absent'},'0원과 다른 미확인 표시')
    ok(c.text.includes('미확인')&&c.text.includes('0원'),'같은 패널 안에 미확인과 0원 표시가 구분되어 존재')
    eq(pick(rc['결제금액'],['receipt','erp','delta','badge','className']),
      {receipt:'11,000원',erp:'11,000원',delta:'0원',badge:'일치',className:''},'미확인 거래의 총액 행')
    eq(pick(rc['부가세'],['receipt','erp','delta','badge','className']),
      {receipt:'1,000원',erp:'1,000원',delta:'0원',badge:'일치',className:''},'미확인 거래의 부가세 행')
    await shot(pc,'pc-03-absent')

    // 1-c. 매우 긴 전표번호·전표행
    const d=await expectPanel(pc,{merchant:'합성긴전표',flag:'일치',
      reasons:['결제일, 거래처와 세 가지 금액이 일치합니다.'],suggestions:[]})
    const rd=byLabel(d.rows)
    eq(rd['결제일'].line,LONG_VAT_LINE,'긴 전표행(부가세 행)')
    eq(rd['결제금액'].line,LONG_EXPENSE_LINE+' + '+LONG_VAT_LINE,'긴 전표행(총액 행: 비용행 + 부가세행)')
    eq(rd['과세 공급가액'].line,LONG_VAT_LINE,'긴 전표행(과세 공급가액 행)')
    ok(d.rows.every(r=>r.lineWrap==='anywhere'),'전표행 셀 overflow-wrap:anywhere')
    const sourcesText=await pc.locator('.review-grid .detail .sources').innerText()
    ok(sourcesText.includes(LONG_VOUCHER),'긴 전표번호가 원문 그대로 표시')
    ok(sourcesText.includes('직접 입력 4'),'원본 위치 표시')
    const cells=await pc.locator('section.compare td.source-line').evaluateAll(tds=>tds.map(td=>{
      const r=td.getBoundingClientRect()
      return {text:td.textContent.trim(),scroll:td.scrollWidth,client:td.clientWidth,right:r.right,left:r.left}
    }))
    for(const cell of cells){
      ok(cell.scroll<=cell.client+1,'1440 긴 전표행 셀 가로 넘침 '+JSON.stringify(cell))
      ok(cell.right<=1441&&cell.left>=-1,'1440 긴 전표행 셀이 화면 밖으로 벗어남 '+JSON.stringify(cell))
    }
    ok(cells.some(x=>x.text===LONG_VAT_LINE)&&cells.some(x=>x.text===LONG_EXPENSE_LINE+' + '+LONG_VAT_LINE),'긴 전표행 원문 유지')
    await shot(pc,'pc-04-long-lines')

    // 1-d. PC 1366×900: 긴 전표행 상태에서 넘침·가림 없음
    await pc.setViewportSize({width:1366,height:900})
    await pc.waitForTimeout(120)
    await selectFinding(pc,'합성긴전표')
    await assertNoHorizontalOverflow(pc,'1366×900 긴 전표행')
    await hit(pc,panelButton(pc),'1366 검토 버튼')
    await hit(pc,pc.locator('.queue-items .kd-row').filter({hasText:'합성긴전표'}).first(),'1366 거래 목록 항목')
    await shot(pc,'pc-05-1366-long-lines')
    await pc.setViewportSize({width:1440,height:1000})
    await pc.waitForTimeout(120)
  })

  // ===== 2. 검토 완료/취소 토글·저장·새로고침 유지·ERP 비변경 =====
  await phase('2) 검토 완료→검토 취소 토글·저장·새로고침/재접속 유지·ERP 원본 비변경',async()=>{
    trackingPc.writes.length=0
    let hold=1
    await pc.route('**/api/reviews',async route=>{
      if(route.request().method()==='POST'&&hold>0){hold--;await new Promise(resolve=>setTimeout(resolve,900))}
      await route.continue()
    })
    await selectFinding(pc,'합성과세불일치')
    eq((await panelButton(pc).innerText()).trim(),'검토 완료','초기 버튼 문구')

    await panelButton(pc).click()
    await pc.waitForFunction(()=>{
      const b=document.querySelector('section.compare .section-title button')
      return !!b&&b.disabled
    },null,{timeout:1500})
    ok(await panelButton(pc).isDisabled(),'확인 요청 중 검토 버튼 disabled')
    // 저장 후 다음 미검토 거래로 자동 이동한다.
    await pc.waitForFunction(()=>document.querySelector('.review-grid .detail h2')?.textContent==='합성영세율',null,{timeout:8000})
    await reviewButton(pc)
    eq(trackingPc.writes,['POST /api/reviews'],'검토 완료 시 저장 요청은 /api/reviews 한 건뿐')

    await selectFinding(pc,'합성과세불일치')
    eq((await panelButton(pc).innerText()).trim(),'검토 취소','확인 후 버튼 문구 토글')
    eq(await pc.locator('.review-grid .detail .section-title .flag').allInnerTexts(),['불일치','검토 완료'],'상세 상태 배지')
    ok((await pc.locator('.queue-items .kd-row').filter({hasText:'합성과세불일치'}).first().innerText()).includes('검토 완료 · '),'목록 검토 완료 표식')
    ok(await pc.locator('.review-grid .detail').getByText(/^마지막 확인 변경 · /).count()===1,'마지막 확인 시각 표시')
    ok(await pc.locator('.notice').count()===0,'확인 저장 중 오류 알림 없음')
    await shot(pc,'pc-06-confirmed')

    // 새로고침 후 같은 합성 자료를 다시 올려 완료 상태가 서버에서 복원되는지 확인
    await pc.reload()
    await pc.getByRole('heading',{name:'재무 검토',exact:true}).waitFor({state:'visible'})
    await uploadLedger(pc)
    await addScan(pc,receipts[0])
    const restored=await readPanel(pc)
    eq(restored.flag,'불일치','새로고침 후 상태')
    eq(restored.button,'검토 취소','새로고침 후 완료 상태 유지')
    eq(await pc.locator('.review-grid .detail .section-title .flag').allInnerTexts(),['불일치','검토 완료'],'새로고침 후 검토 완료 배지')
    ok((await pc.locator('.queue-items .kd-row').filter({hasText:'합성과세불일치'}).first().innerText()).includes('검토 완료 · '),'새로고침 후 목록 표식')
    ok(await pc.locator('.review-grid .detail').getByText(/^마지막 확인 변경 · /).count()===1,'새로고침 후 마지막 확인 시각')
    const restoredVoucher=await pc.locator('.review-grid .detail .sources').innerText()
    ok(restoredVoucher.includes(vouchers[0].id),'새로고침 후 ERP 전표 표시 유지')
    await shot(pc,'pc-07-reloaded-confirmed')

    // 검토 취소 → '검토 완료'로 복귀, 서버에도 취소 저장
    await panelButton(pc).click()
    await pc.waitForFunction(()=>document.querySelector('section.compare .section-title button')?.textContent.trim()==='검토 완료',null,{timeout:8000})
    await reviewButton(pc)
    eq(trackingPc.writes.filter(w=>w==='POST /api/reviews').length,2,'확인·취소 저장 요청 두 건')
    eq(await pc.locator('.review-grid .detail .section-title .flag').allInnerTexts(),['불일치'],'취소 후 검토 완료 배지 제거')
    ok(!(await pc.locator('.queue-items .kd-row').filter({hasText:'합성과세불일치'}).first().innerText()).includes('검토 완료 · '),'취소 후 목록 표식 제거')
    await shot(pc,'pc-08-cancelled')

    // 취소 후 다시 새로고침해 취소 상태가 유지되는지 확인
    await pc.reload()
    await pc.getByRole('heading',{name:'재무 검토',exact:true}).waitFor({state:'visible'})
    await uploadLedger(pc)
    await addScan(pc,receipts[0])
    const cancelledAgain=await readPanel(pc)
    eq(cancelledAgain.button,'검토 완료','취소 후 새로고침해도 미검토 상태')
    eq(await pc.locator('.review-grid .detail .section-title .flag').allInnerTexts(),['불일치'],'취소 유지 시 검토 완료 배지 없음')
    ok(!(await pc.locator('.queue-items .kd-row').filter({hasText:'합성과세불일치'}).first().innerText()).includes('검토 완료 · '),'취소 유지 시 목록 표식 없음')
    await shot(pc,'pc-09-reloaded-cancelled')

    // 업로드한 ERP 원본은 persisted:false 로만 읽혔고, 쓰기 요청은 검토 저장 API 뿐이다.
    await pc.waitForTimeout(80)
    ok(trackingPc.previews.length>=1&&trackingPc.previews.every(v=>v===false),'ERP XLSX 미리보기 persisted:false '+JSON.stringify(trackingPc.previews))
    const unexpected=trackingPc.writes.filter(w=>!/^POST \/api\/(reviews|reviews\/query|erp\/xlsx\/preview)$/.test(w))
    eq(unexpected,[],'허용되지 않은 쓰기 요청 없음')
    eq(trackingPc.writes.filter(w=>w==='POST /api/reviews').length,2,'검토 저장 요청이 서버로 전달됨')
    ok(!trackingPc.writes.some(w=>w.includes('/onsite')||w.includes('/vision')||w.includes('/receipts')),'LLM·영수증 쓰기 API 호출 없음')
  })

  // ===== 3. 모바일 360×800: 레이아웃·실제 클릭·가림 =====
  await phase('3) 모바일 360×800 대조표·스크롤 위치 가림·실제 클릭',async()=>{
    mobile=await openPage(360,800)
    trackingMobile=track(mobile)
    await login(mobile)
    await uploadLedger(mobile)
    for(const receipt of receipts)await addScan(mobile,receipt)
    for(const name of ['전체','불일치','확인 필요','일치']){
      const expected={'전체':'4건','불일치':'1건','확인 필요':'1건','일치':'2건'}[name]
      eq((await mobile.locator('.metrics.filters [data-status="'+name+'"] strong').innerText()).trim(),expected,'360 필터 '+name+' 건수')
    }

    // 모든 거래를 360px에서 렌더링하며 넘침 확인
    for(const [i,receipt] of receipts.entries()){
      await selectFinding(mobile,receipt.merchant)
      await assertNoHorizontalOverflow(mobile,'360×800 '+receipt.merchant)
      const panel=await readPanel(mobile)
      eq(panel.rows.length,5,'360 '+receipt.merchant+' 대조 행 수')
      eq(panel.headers,['항목','영수증','ERP','차액','전표행'],'360 '+receipt.merchant+' 헤더 유지')
      await shot(mobile,'m-'+(i+1)+'-'+receipt.merchant)
    }
    await assertNoHorizontalOverflow(mobile,'360×800 긴 전표행')

    // 긴 전표행이 있는 상태에서 셀 줄바꿈/원문 유지 + 버튼과 표가 겹치지 않음
    await selectFinding(mobile,'합성긴전표')
    const cells=await mobile.locator('section.compare td.source-line').evaluateAll(tds=>tds.map(td=>{
      const r=td.getBoundingClientRect()
      return {text:td.textContent.trim(),scroll:td.scrollWidth,client:td.clientWidth,right:r.right,left:r.left,top:r.top,bottom:r.bottom}
    }))
    for(const cell of cells){
      ok(cell.scroll<=cell.client+1,'360 긴 전표행 셀 가로 넘침 '+JSON.stringify(cell))
      ok(cell.right<=361&&cell.left>=-1,'360 긴 전표행 셀이 화면 밖 '+JSON.stringify(cell))
    }
    ok(cells.some(x=>x.text===LONG_VAT_LINE)&&cells.some(x=>x.text===LONG_EXPENSE_LINE+' + '+LONG_VAT_LINE),'360 긴 전표행 원문 유지')
    const buttonAboveTable=await mobile.locator('section.compare').evaluate(section=>{
      const btn=section.querySelector('.section-title button').getBoundingClientRect()
      const table=section.querySelector('table').getBoundingClientRect()
      return btn.bottom<=table.top+0.5
    })
    ok(buttonAboveTable,'360 검토 버튼이 표/금액 행을 가리지 않음')

    // 주요 조작부 hit-test: center 좌표 최상단 요소가 대상 자신이어야 한다.
    await hit(mobile,panelButton(mobile),'360 검토 버튼')
    await hit(mobile,panelButton(mobile),'360 검토 버튼(스크롤 하단 정렬)',{block:'end'})
    const tabHits=[]
    for(const name of ['전표 대조','사원 제출함','월별 집계'])tabHits.push(await hit(mobile,button(mobile,name),'360 탭 '+name))
    for(const name of ['전체','불일치','확인 필요','일치','검토 완료'])await hit(mobile,mobile.locator('.metrics.filters [data-status="'+name+'"]'),'360 필터 '+name)
    await hit(mobile,mobile.locator('input[aria-label="거래 목록 검색"]'),'360 거래 목록 검색')
    await hit(mobile,mobile.locator('.queue-items .kd-row').filter({hasText:'합성긴전표'}).first(),'360 거래 목록 항목')
    await hit(mobile,mobile.locator('.review-grid .detail .section-title .link').filter({hasText:'기록 조회'}),'360 기록 조회')
    await hit(mobile,button(mobile,'판독값 보완'),'360 판독값 보완')
    await hit(mobile,button(mobile,'자료 추가'),'360 자료 추가')
    await hit(mobile,button(mobile,'새 대조'),'360 새 대조')
    ok(tabHits.every(x=>x.ok),'360 탭 조작부 모두 최상단')

    // 실제 클릭: 탭 전환 후 복귀
    await click(mobile,'월별 집계')
    await mobile.getByText('월별 경비 집계',{exact:true}).waitFor({state:'visible'})
    await click(mobile,'전표 대조')
    await mobile.locator('section.compare').waitFor({state:'visible'})
    await selectFinding(mobile,'합성긴전표')
    await click(mobile,'사원 제출함')
    await mobile.getByText('사원 제출 내역',{exact:true}).waitFor({state:'visible'})
    await click(mobile,'전표 대조')
    await mobile.locator('section.compare').waitFor({state:'visible'})

    // 실제 클릭: 필터 전환 후 복귀(대조표 상태 유지)
    await clickFilter(mobile,'불일치')
    await mobile.waitForFunction(()=>document.querySelectorAll('.queue-items .kd-row').length===1,null,{timeout:8000})
    ok((await mobile.locator('.queue-items .kd-row').first().innerText()).includes('합성과세불일치'),'360 불일치 필터 결과')
    await selectFinding(mobile,'합성과세불일치')
    await shot(mobile,'m-05-filter-mismatch')
    await clickFilter(mobile,'전체')
    await mobile.waitForFunction(()=>document.querySelectorAll('.queue-items .kd-row').length===4,null,{timeout:8000})

    // 실제 클릭: 360px에서 검토 완료 → 검토 취소 토글
    await selectFinding(mobile,'합성과세불일치')
    await hit(mobile,panelButton(mobile),'360 검토 완료 버튼')
    await panelButton(mobile).click()
    await mobile.waitForFunction(()=>document.querySelector('.review-grid .detail h2')?.textContent==='합성영세율',null,{timeout:8000})
    await reviewButton(mobile)
    await selectFinding(mobile,'합성과세불일치')
    eq((await readPanel(mobile)).button,'검토 취소','360 확인 후 버튼 문구')
    eq(await mobile.locator('.review-grid .detail .section-title .flag').allInnerTexts(),['불일치','검토 완료'],'360 확인 후 배지')
    await hit(mobile,panelButton(mobile),'360 검토 취소 버튼')
    await panelButton(mobile).click()
    await mobile.waitForFunction(()=>document.querySelector('section.compare .section-title button')?.textContent.trim()==='검토 완료',null,{timeout:8000})
    await reviewButton(mobile)
    eq((await readPanel(mobile)).button,'검토 완료','360 취소 후 버튼 문구 복귀')
    eq(await mobile.locator('.review-grid .detail .section-title .flag').allInnerTexts(),['불일치'],'360 취소 후 배지 복귀')

    // 가로 390px에서도 넘침·가림 없음
    await mobile.setViewportSize({width:390,height:844})
    await mobile.waitForTimeout(120)
    await selectFinding(mobile,'합성긴전표')
    await assertNoHorizontalOverflow(mobile,'390×844 긴 전표행')
    await hit(mobile,panelButton(mobile),'390 검토 버튼')
    await hit(mobile,panelButton(mobile),'390 검토 버튼(스크롤 하단 정렬)',{block:'end'})
    await shot(mobile,'m-06-390-long-lines')

    const unexpected=trackingMobile.writes.filter(w=>!/^POST \/api\/(reviews|reviews\/query|erp\/xlsx\/preview|session)$/.test(w))
    eq(unexpected,[],'모바일에서 허용되지 않은 쓰기 요청 없음')
    ok(trackingMobile.previews.length>=1&&trackingMobile.previews.every(v=>v===false),'모바일 ERP XLSX 미리보기 persisted:false')
  })

  // ===== 4. #44 엔서 조작부가 있는 빌드에서만 조건부 검사 =====
  stage='4) #44 엔서 조작부 조건부 검사'
  await mobile.setViewportSize({width:360,height:800})
  await mobile.waitForTimeout(120)
  await selectFinding(mobile,'합성긴전표')
  if(await mobile.locator('.ed-dock').count()){
    await phase('4) #44 엔서 조작부 표시 중 360px 대조표 조작부 가림 검사',async()=>{
      const launcher=mobile.locator('.ed-dock .ed-button').first()
      await launcher.waitFor({state:'visible'})
      await hit(mobile,launcher,'엔서 플로팅 버튼')
      // 대조표 버튼을 화면 중앙/스크롤 하단에 두고 플로팅 버튼과 겹침·가림을 수치로 확인
      for(const block of ['center','end']){
        await panelButton(mobile).first().evaluate((node,block)=>node.scrollIntoView({block,inline:'nearest'}),block)
        await mobile.waitForTimeout(80)
        const report=await mobile.evaluate(()=>{
          const node=document.querySelector('section.compare .section-title button')
          const dock=document.querySelector('.ed-dock .ed-button')
          if(!node||!dock)return {missing:true}
          const r=node.getBoundingClientRect(),d=dock.getBoundingClientRect()
          const overlap=!(r.right<=d.left||r.left>=d.right||r.bottom<=d.top||r.top>=d.bottom)
          const top=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)
          return {overlap,topHit:!!top&&(top===node||node.contains(top)),
            button:[r.left,r.top,r.width,r.height].map(Math.round),dock:[d.left,d.top,d.width,d.height].map(Math.round),
            top:top?top.tagName.toLowerCase()+'.'+(typeof top.className==='string'?top.className:'')+' '+(top.textContent??'').trim().slice(0,20):null}
        })
        ok(!report.missing,'엔서 조작부/검토 버튼 확인')
        ok(!report.overlap,'엔서 플로팅 버튼과 검토 버튼 겹침('+block+'): '+JSON.stringify(report))
        ok(report.topHit,'엔서 표시 중 검토 버튼 가림('+block+'): '+JSON.stringify(report))
      }
      await hit(mobile,launcher,'엔서 표시 중 플로팅 버튼')
      await hit(mobile,panelButton(mobile),'엔서 표시 중 검토 버튼')
      for(const name of ['월별 집계','전표 대조'])await hit(mobile,button(mobile,name),'엔서 표시 중 탭 '+name)
      await hit(mobile,mobile.locator('.metrics.filters [data-status="일치"]'),'엔서 표시 중 필터 일치')
      await hit(mobile,mobile.locator('input[aria-label="거래 목록 검색"]'),'엔서 표시 중 검색')
      await shot(mobile,'m-07-enwer-360')
      // PC 1440×1000에서도 플로팅 버튼/오른쪽 여백이 대조표 조작부를 덮지 않는지 확인
      await pc.setViewportSize({width:1440,height:1000})
      await pc.reload()
      await pc.getByRole('heading',{name:'재무 검토',exact:true}).waitFor({state:'visible'})
      await uploadLedger(pc)
      await addScan(pc,receipts[0])
      const dockPc=pc.locator('.ed-dock .ed-button').first()
      await dockPc.waitFor({state:'visible'})
      await hit(pc,dockPc,'1440 엔서 플로팅 버튼')
      await pc.waitForTimeout(80)
      const pcReport=await pc.evaluate(()=>{
        const node=document.querySelector('section.compare .section-title button')
        const dock=document.querySelector('.ed-dock .ed-button')
        if(!node||!dock)return {missing:true}
        const r=node.getBoundingClientRect(),d=dock.getBoundingClientRect()
        return {overlap:!(r.right<=d.left||r.left>=d.right||r.bottom<=d.top||r.top>=d.bottom),
          button:[r.left,r.top,r.width,r.height].map(Math.round),dock:[d.left,d.top,d.width,d.height].map(Math.round)}
      })
      ok(!pcReport.missing&&!pcReport.overlap,'1440 엔서 플로팅 버튼과 검토 버튼 겹침: '+JSON.stringify(pcReport))
      await hit(pc,panelButton(pc),'1440 엔서 표시 중 검토 버튼')
      await assertNoHorizontalOverflow(pc,'1440×1000 엔서 표시')
      await shot(pc,'pc-09-enwer')
    })
  }else{
    console.log('SKIP 4) 엔서 조작부(#44) — 이 빌드에는 .ed-dock 이 없습니다 (KHUDDAK_ENSWER='+(process.env.KHUDDAK_ENSWER??'미설정')+', 엔서 연동 빌드에서 KHUDDAK_ENSWER=1 로 조건부 실행)')
  }

  // ===== 5. 마무리: 페이지 오류·외부 호출 없음 =====
  await phase('5) 오류·외부 호출 없음 및 결과 요약',async()=>{
    eq(events,[],'pageerror / 차단된 외부 요청 없음')
    eq(providerCalls,0,'LLM·외부 제공자 호출 0건')
    await mobile.context().close()
    await pc.context().close()
  })
  console.log('PASS review-panel —',checks,'checks,',((performance.now()-began)/1000).toFixed(2)+'s',
    '| browsers:',process.env.KHUDDAK_TEST_BROWSER||'msedge',captureRoot?'| captures: KHUDDAK_CAPTURES':'| captures: temp only')
}catch(e){
  if(browser){
    for(const [i,context] of browser.contexts().entries()){
      const p=context.pages()[0]
      if(p&&!p.isClosed())await p.screenshot({path:join(capture,'failure-'+i+'.png'),fullPage:true}).catch(()=>{})
    }
  }
  console.error('FAIL',stage,'—',e?.message??e)
  console.error('  checks passed:',checks,'| page errors:',JSON.stringify(events))
  process.exitCode=1
}finally{
  await browser?.close()
  await service.close()
  rmSync(dir,{recursive:true,force:true})
}
