// Build web first or set KHUDDAK_TEST_ASSETS to a local build directory.
// node --disable-warning=ExperimentalWarning web/e2e/employee-month.mjs
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright-core'
import {createService} from '../../integration/app.ts'
import {readXlsx} from '../../server/src/xlsx-reader.ts'

const started=performance.now()
const dir=mkdtempSync(join(tmpdir(),'khuddak-employee-month-'))
const employeeNo='1001',month='2026-12',reason='프로젝트를 확인해 주세요.'
const codes={admin:randomUUID(),employees:{[employeeNo]:randomUUID()}}
const errors=[]
const service=createService({dataDir:dir,codes,assets:process.env.KHUDDAK_TEST_ASSETS||undefined,
  env:{KHUDDAK_LLM_PROVIDER:'off',KHUDDAK_FINAL_EVALUATION:'0',KHUDDAK_ENSWER:'0'},
  send:async()=>{errors.push('unexpected provider request');throw new Error('blocked')}
})
let host,browser
const button=(page,name)=>page.getByRole('button',{name,exact:true})
const field=(page,name)=>page.getByLabel(name,{exact:true})
const see=(page,text)=>page.getByText(text,{exact:true}).waitFor()
const metrics=page=>page.getByRole('region',{name:'월 전체 합계',exact:true})
const amounts=page=>metrics(page).locator('strong').allTextContents()

async function post(path,body,cookie=''){
  const response=await fetch(host+'/api'+path,{method:'POST',headers:{cookie,'Content-Type':'application/json'},
    body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(6000)})
  assert.ok(response.ok,path+' '+response.status)
  return response
}
async function session(login){
  return (await post('/session',login)).headers.get('set-cookie').split(';')[0]
}
async function fixture(){
  const admin=await session({role:'admin',code:codes.admin})
  const employee=await session({role:'employee',employeeNo,code:codes.employees[employeeNo]})
  async function add(merchantName,paidOn,approvalNo,total,vat,action){
    const input={employeeNo,merchantName,paidOn,approvalNo,total,vat,businessNo:'123-45-67890',
      taxableSupply:total===null||vat===null?null:total-vat,exempt:total===null?null:0,companions:[],
      purposeAccount:'SYN-EXP-01',purposeSubAccount:'SYN-EXP-01-01',projectId:'SYN-PRJ-001'}
    const {receipt}=await (await post('/receipts',input,employee)).json()
    if(action)await post('/receipts/'+receipt.id+'/decision',
      {action,version:receipt.workflow.version,...(action==='return'?{reason}:{})},admin)
    return receipt
  }
  // The oldest item still needs to appear first because it was returned.
  const december=[
    await add('달빛카페','2026-12-03','00001234',11000,1000,'return'),
    await add('해찬문구','2026-12-18','00001235',0,0,'approve'),
    await add('문의서점','2026-12-17','00001236',null,null),
    await add('현장마트','2026-12-16','00001237',4200,null),
    await add('온빛주유소','2026-12-15','00001238',5500,500)
  ]
  await add('미인식점','2026-11-01','00001239',null,null)
  await add('무료점','2026-10-01','00001240',0,0)
  return december
}

async function checkExports(page,receipts){
  // The screen shows just the returned item. Both workbooks must contain the full month.
  for(const [name,sheet] of [['내역 엑셀','영수증'],['ERP 양식 26열','상세']]){
    const link=page.getByRole('link',{name,exact:true})
    const url=new URL(await link.getAttribute('href'),host)
    assert.equal(url.origin,host)
    assert.deepEqual([...url.searchParams],[['month',month]])
    const [file,response]=await Promise.all([page.waitForEvent('download'),page.waitForResponse(url.href),link.click()])
    assert.equal(response.status(),200)
    const {sheets}=readXlsx(readFileSync(await file.path()))
    const rows=sheets.find(s=>s.name===sheet).rows.slice(1)
    assert.deepEqual(rows.map(r=>r[0].value).sort(),receipts.map(r=>r.id).sort())
    const indices=sheet==='영수증'?[10,4,5,9]:[4,2,11,15]
    for(const r of receipts){
      const row=rows.find(line=>line[0].value===r.id)
      assert.deepEqual(indices.map(i=>row[i]?.value??null),[employeeNo,r.approvalNo,r.total,r.expenseAmount])
    }
    if(sheet==='영수증'){
      const totals=sheets.find(s=>s.name==='요약').rows[1]
      assert.deepEqual([5,6,7,8].map(i=>totals[i].value),[20700,15000,1,2])
    }else{
      const draft=sheets.find(s=>s.name==='모바일입력_초안').rows
      assert.equal(draft[0].length,26)
      assert.deepEqual(draft.slice(1).map(r=>r[3].value).sort(),receipts.map(r=>r.approvalNo).sort())
    }
  }
}

async function checkWidth(page,label){
  const [content,viewport]=await page.evaluate(()=>[document.body.scrollWidth,document.documentElement.clientWidth])
  assert.ok(content<=viewport+1,label+' overflow '+content+' > '+viewport)
}
async function checkHistory(page,receipts){
  const monthly=['5건','20,700원','15,000원','3건']
  await see(metrics(page),'20,700원')
  assert.deepEqual(await amounts(page),monthly)
  assert.deepEqual(await metrics(page).locator('.employee-missing').allTextContents(),['미확인 1건 제외','미확인 2건 제외'])
  const list=page.locator('.employee-month .small-list .kd-row:visible, .employee-month .wide-table tbody tr:visible')
  assert.equal(await list.count(),5)
  assert.match(await list.first().innerText(),/달빛카페/)
  assert.ok((await list.first().innerText()).includes('보완 사유 · '+reason))
  await checkWidth(page,'내역')

  const status=field(page,'내역 상태'),search=field(page,'내역 검색')
  for(const [label,merchants] of [
    ['확인 필요',['문의서점','현장마트']],['제출 완료',['온빛주유소']],['승인 완료',['해찬문구']],['보완 요청',['달빛카페']]
  ]){
    await status.selectOption({label})
    const texts=await list.allInnerTexts()
    assert.equal(texts.length,merchants.length)
    for(const name of merchants)assert.ok(texts.some(t=>t.includes(name)&&t.includes(label)),name+' '+label)
    if(label==='확인 필요')assert.ok(texts.some(t=>t.includes('문의서점')&&t.includes('미확인')))
    if(label==='승인 완료')assert.ok(texts[0].includes('0원'))
    if(label==='보완 요청')assert.ok(texts[0].includes(reason))
    assert.deepEqual(await amounts(page),monthly)
    await see(page,'목록 '+texts.length+'건 · 월 합계와 엑셀은 전체 5건 기준입니다.')
  }
  await checkWidth(page,'보완 요청')
  await checkExports(page,receipts)
  await button(page,'필터 초기화').click()
  assert.equal(await list.count(),5)
  await search.fill('프로젝트를 확인')
  assert.equal(await list.count(),1)
  assert.ok((await list.first().innerText()).includes(reason))
  await search.fill('아무도없음')
  await see(page,'검색 결과가 없습니다.')
  await button(page,'보완 요청 1건 보기').click()
  assert.equal(await list.count(),1)
  assert.equal(await status.locator('option:checked').innerText(),'보완 요청')
  assert.equal(await search.inputValue(),'')
}

async function checkMonths(page){
  const picker=field(page,'조회 월')
  const empty=['0건','0원','0원','0건']
  for(const [value,expected] of [
    ['2026-11',['1건','미확인','미확인','1건']],['2026-10',['1건','0원','0원','0건']],['2026-09',empty]
  ]){
    await Promise.all([page.waitForResponse(host+'/api/receipts?month='+value),picker.fill(value)])
    await page.locator('.employee-month .metrics[aria-busy=false]').waitFor()
    assert.deepEqual(await amounts(page),expected)
    assert.equal(await field(page,'내역 상태').locator('option:checked').innerText(),'전체 상태')
    assert.equal(await page.locator('.employee-scope').count(),0)
  }
  // A delayed or failed query must not look like an empty month.
  const delay=Promise.withResolvers()
  await page.route(host+'/api/receipts?month=2026-08',async route=>{
    await delay.promise
    await route.fulfill({status:500,json:{error:{code:'TEST',message:'임시 조회 실패'}}})
  },{times:1})
  try{
    await picker.fill('2026-08')
    await see(page,'불러오는 중…')
    assert.deepEqual(await amounts(page),['…','…','…','…'])
  }finally{delay.resolve()}
  await see(page,'월별 내역을 불러오지 못했습니다. 다시 조회해 주세요.')
  assert.deepEqual(await amounts(page),['—','—','—','—'])
  await button(page,'다시 조회').click()
  await see(page,'이달에 등록된 영수증이 없습니다.')
  assert.deepEqual(await amounts(page),empty)
}

async function runWidth(width,receipts){
  const phone=width<=760
  const context=await browser.newContext({viewport:{width,height:915},locale:'ko-KR',timezoneId:'Asia/Seoul',
    serviceWorkers:'block',...(phone?{isMobile:true,hasTouch:true}:{})})
  try{
    await context.route('**/*',route=>{
      const url=new URL(route.request().url())
      if(url.origin!==host||/^\/api\/(?:onsite|vision|enswer|preview)\b/.test(url.pathname)){
        errors.push('unexpected network or recognition request')
        return route.abort()
      }
      return route.continue()
    })
    const page=await context.newPage()
    page.setDefaultTimeout(8000)
    page.on('pageerror',error=>errors.push(error.message))
    await page.clock.setFixedTime(new Date('2026-12-19T12:00:00+09:00'))
    await page.goto(host)
    await page.getByRole('button',{name:/^사원/}).first().click()
    await field(page,'사번').fill(employeeNo)
    await page.locator('input[type=password]').fill(codes.employees[employeeNo])
    await button(page,'로그인').click()
    if(phone){
      const summary=page.locator('.kd-month-summary')
      await see(summary,'20,700원')
      assert.deepEqual(await summary.locator('dd').allTextContents(),
        ['5건','20,700원','미확인 1건 제외','15,000원','미확인 2건 제외'])
      assert.ok((await page.locator('.phone-home .kd-row').first().innerText()).includes('보완 사유 · '+reason))
      await checkWidth(page,'모바일 홈')
      await button(page,'전체 내역 보기').click()
    }
    await checkHistory(page,receipts)
    await checkMonths(page)
    assert.deepEqual(errors,[])
    console.log('PASS',width+'px','보완 우선·상태 4종·월 전체 엑셀 2종·미확인/0원/빈 달·조회 실패 복구')
  }finally{await context.close()}
}

try{
  host='http://127.0.0.1:'+await service.listen(0)
  const receipts=await fixture()
  browser=await chromium.launch({channel:process.env.KHUDDAK_TEST_BROWSER||'msedge',headless:true})
  for(const width of [320,360,390,768,1024,1440])await runWidth(width,receipts)
  assert.deepEqual(errors,[])
  console.log('PASS',((performance.now()-started)/1000).toFixed(2)+'s','synthetic · provider calls 0')
}finally{
  await browser?.close()
  await service.close()
  rmSync(dir,{recursive:true,force:true})
}
