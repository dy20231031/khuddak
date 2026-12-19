// Run after the web build with: node --disable-warning=ExperimentalWarning web/e2e/monthly.mjs
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,mkdirSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright-core'
import {createService} from '../../integration/app.ts'
import {readXlsx} from '../../server/src/xlsx-reader.ts'

const started=performance.now()
const dir=mkdtempSync(join(tmpdir(),'khuddak-monthly-'))
const codes={admin:randomUUID(),employees:{'1001':randomUUID(),'A-2002':randomUUID(),'2003':randomUUID()}}
const errors=[]
const service=createService({dataDir:dir,codes,assets:process.env.KHUDDAK_TEST_ASSETS,env:{KHUDDAK_LLM_PROVIDER:'off',KHUDDAK_FINAL_EVALUATION:'0'},
  send:async()=>{errors.push('unexpected provider request');throw new Error('blocked')}})
const capture=process.env.KHUDDAK_CAPTURES
const month='2026-12',department='합성재무팀'
let host,browser,page,pause
let simulateEdit=false
const button=name=>page.getByRole('button',{name,exact:true})
const table=name=>page.getByRole('table',{name,exact:true})
const field=name=>page.getByLabel(name,{exact:true})
const see=text=>page.getByText(text,{exact:true}).filter({visible:true}).first().waitFor()
const params=url=>Object.fromEntries(new URL(url).searchParams)
const queries=[]

async function post(path,body,cookie=''){
  const result=await fetch(host+'/api'+path,{method:'POST',headers:{cookie,'Content-Type':'application/json'},
    body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(6000)})
  if(!result.ok)assert.fail(path+' '+result.status+' '+(await result.json()).error.code)
  return result
}
async function session(employeeNo){
  const login=employeeNo?{role:'employee',employeeNo,code:codes.employees[employeeNo]}:{role:'admin',code:codes.admin}
  return (await post('/session',login)).headers.get('set-cookie').split(';')[0]
}
async function fixture(){
  const admin=await session()
  const employees={}
  async function add(employeeNo,merchantName,paidOn,approvalNo,total,vat,action){
    employees[employeeNo]??=await session(employeeNo)
    const input={employeeNo,merchantName,paidOn,approvalNo,total,vat,businessNo:'123-45-67890',
      taxableSupply:total===null||vat===null?null:total-vat,exempt:total===null?null:0,companions:[],
      purposeAccount:'SYN-EXP-01',purposeSubAccount:'SYN-EXP-01-01',projectId:'SYN-PRJ-001'}
    const {receipt}=await (await post('/receipts',input,employees[employeeNo])).json()
    if(action)await post('/receipts/'+receipt.id+'/decision',
      {action,version:receipt.workflow.version,...(action==='return'?{reason:'합성 사유'}:{})},admin)
    return receipt
  }
  const a=await add('1001','가상문구점','2026-12-19','00001234',17000,1000,'approve')
  const b=await add('A-2002','가상찻집','2026-12-18','00001235',4400,400,'return')
  const c=await add('2003','가상서점','2026-12-17','00001236',null,null)
  const d=await add('A-2002','가상식당','2026-12-16','00001237',3000,null)
  const zero=await add('1001','가상무료점','2026-11-01','00001238',0,0)
  return {a,b,c,d,zero}
}

async function report(expected,rows,total,expense){
  await page.getByRole('heading',{name:'영수증 명세',exact:true}).waitFor()
  assert.deepEqual(await page.locator('.monthly .metrics strong').allTextContents(),[rows.length+'건',total,expense])
  for(const endpoint of ['/api/summary','/api/receipts']){
    assert.deepEqual(queries.findLast(q=>q.path===endpoint)?.filters,expected)
  }
  const names=await table('영수증 명세').locator('tbody tr td:first-child').allTextContents()
  assert.deepEqual(names.sort(),rows.map(row=>row.merchantName).sort())
  for(const row of rows)assert.ok((await table('영수증 명세').getByRole('row',{name:new RegExp(row.merchantName)}).innerText()).includes(row.paidOn))
}
async function exportsFor(filters,receipts){
  filters={...filters,scope:'current'}
  for(const [name,sheet] of [['내역 엑셀','영수증'],['ERP 양식 26열','상세']]){
    const link=page.getByRole('link',{name,exact:true})
    assert.deepEqual(params(new URL(await link.getAttribute('href'),host)),filters)
    const linkPath=await link.getAttribute('href')
    const pending=page.waitForEvent('download')
    const response=page.waitForResponse(r=>r.url()===new URL(linkPath,host).href)
    await link.click()
    const download=await pending
    const excel=await response
    assert.equal(excel.status(),200)
    assert.deepEqual(params(excel.url()),filters)
    const {sheets}=readXlsx(readFileSync(await download.path()))
    if(sheet==='영수증'){
      const totals=sheets.find(s=>s.name==='요약').rows[1]
      for(const [col,field] of [[5,'total'],[6,'expenseAmount']]){
        const recognized=receipts.filter(r=>r[field]!==null)
        assert.equal(totals[col]?.value??null,recognized.length?recognized.reduce((n,r)=>n+r[field],0):null)
        assert.equal(totals[col+2].value,receipts.length-recognized.length)
      }
    }
    const body=sheets.find(s=>s.name===sheet).rows.slice(1)
    assert.deepEqual(body.map(r=>r[0].value).sort(),receipts.map(r=>r.id).sort())
    for(const r of receipts){
      const row=body.find(line=>line[0].value===r.id)
      const keys=sheet==='영수증'?[10,4,5,9]:[4,2,11,15]
      assert.deepEqual(keys.map(k=>row[k]?.value??null),[r.employeeNo,r.approvalNo,r.total,r.expenseAmount])
    }
    if(sheet==='상세'){
      const main=sheets.find(s=>s.name==='모바일입력_초안').rows
      assert.equal(main[0].length,26)
      assert.deepEqual(main.slice(1).map(r=>r[3].value).sort(),receipts.map(r=>r.approvalNo).sort())
    }
  }
}

async function layout(label){
  const dimensions=await page.locator('body').evaluate(body=>[body.scrollWidth,document.documentElement.clientWidth])
  assert.ok(dimensions[0]<=dimensions[1]+1,label+' overflow '+dimensions)
  if(capture){
    mkdirSync(capture,{recursive:true})
    await page.screenshot({path:join(capture,'monthly-'+label+'.png'),fullPage:true})
  }
}

try{
  host='http://127.0.0.1:'+await service.listen(0)
  const {a,b,c,d,zero}=await fixture()
  browser=await chromium.launch({channel:'msedge',headless:true})
  const context=await browser.newContext({locale:'ko-KR',timezoneId:'Asia/Seoul',serviceWorkers:'block',
    viewport:{width:1440,height:960}})
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url())
    if(url.origin!==host||url.pathname.startsWith('/api/onsite')||url.pathname==='/api/vision'){
      errors.push('unexpected external or recognition request')
      return route.abort()
    }
    if(['/api/summary','/api/receipts'].includes(url.pathname)){
      queries.push({path:url.pathname,filters:params(url)})
      if(simulateEdit&&url.pathname==='/api/summary'){
        simulateEdit=false
        const summary=await (await route.fetch({maxRedirects:0})).json()
        summary.total.totalAmount+=1000
        return route.fulfill({json:summary})
      }
      if(pause&&url.pathname===pause.path&&url.searchParams.get(pause.key)===pause.value){
        await pause.release.promise
      }
    }
    return route.continue()
  })
  page=await context.newPage()
  page.setDefaultTimeout(8000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.clock.setFixedTime(new Date('2026-12-19T12:00:00+09:00'))
  await page.goto(host)
  await page.getByRole('button',{name:/^관리자/}).click()
  await page.locator('input[type=password]').fill(codes.admin)
  await button('로그인').click()
  await button('월별 집계').click()
  await report({month},[a,b,c,d],'24,400원','20,000원')
  await see('합성직원 하나 · 1001')
  await see('17,000원')
  await see('총액 미확인 1건 · 비용 미확인 2건은 해당 합계에서 제외합니다.')
  for(const [receipt,state] of [[a,'승인 완료'],[b,'보완 요청'],[c,'제출 완료']]){
    await table('영수증 명세').getByRole('row',{name:new RegExp(receipt.merchantName)}).getByText(state,{exact:true}).waitFor()
  }
  assert.equal(await table('부서별 집계').locator('th').first().evaluate(el=>getComputedStyle(el).position),'sticky')
  assert.equal(await table('영수증 명세').locator('td.num').first().evaluate(el=>getComputedStyle(el).textAlign),'right')
  await layout('desktop')
  console.log('PASS 전체 합계, 일부 미확인, 승인·보완·제출 상태')

  await button(department).click()
  await report({month,department},[b,c,d],'7,400원','4,000원')
  assert.equal(await field('부서').inputValue(),department)
  assert.equal(await field('사원').locator('option').count(),3)
  await exportsFor({month,department},[b,c,d])
  await button('합성직원 둘 · A-2002').click()
  await report({month,department,employeeNo:'A-2002'},[b,d],'7,400원','4,000원')
  await exportsFor({month,department,employeeNo:'A-2002'},[b,d])
  console.log('PASS 부서 → 사원 명세와 필터별 정규·26열 엑셀 재열기')

  // Keep a response pending while a newer filter replaces it.
  async function duringLoad(path,key,value,change,next){
    pause={path,key,value,release:Promise.withResolvers()}
    try{
      const requested=page.waitForRequest(req=>new URL(req.url()).pathname===path&&params(req.url())[key]===value)
      await Promise.all([requested,change()])
      await page.getByRole('status').filter({hasText:'집계와 영수증 명세'}).waitFor()
      assert.equal(await page.locator('.monthly .metrics, .monthly table').count(),0)
      assert.equal(await page.locator('.monthly').getByText('가상찻집',{exact:true}).count(),0)
      if(next)await next()
    }finally{pause.release.resolve();pause=undefined}
  }
  await button('전체 사원 보기').click()
  await report({month,department},[b,c,d],'7,400원','4,000원')
  await duringLoad('/api/receipts','employeeNo','A-2002',
    ()=>field('사원').selectOption('A-2002'),()=>field('사원').selectOption('2003'))
  await report({month,department,employeeNo:'2003'},[c],'미확인','미확인')
  for(const name of ['부서별 집계','사원별 집계']){
    const line=table(name).locator('tbody tr')
    assert.deepEqual((await line.locator('td.num').allTextContents()).slice(-2),['미확인','미확인'])
  }
  await exportsFor({month,department,employeeNo:'2003'},[c])
  await duringLoad('/api/summary','department','합성개발1팀',()=>field('부서').selectOption('합성개발1팀'))
  await report({month,department:'합성개발1팀'},[a],'17,000원','16,000원')
  assert.equal(await field('사원').inputValue(),'')
  await duringLoad('/api/summary','month','2026-11',()=>field('조회 월').fill('2026-11'))
  await report({month:'2026-11'},[zero],'0원','0원')
  assert.equal(await field('부서').inputValue(),'')
  await field('조회 월').fill('2026-10')
  await report({month:'2026-10'},[],'0원','0원')
  await see('선택한 월에 등록된 내역이 없습니다.')
  console.log('PASS 이전 응답 차단, 전부 미확인과 0원·0건 구분')

  await page.setViewportSize({width:360,height:800})
  await button('필터 초기화').click()
  await report({month},[a,b,c,d],'24,400원','20,000원')
  await layout('narrow')
  await field('사원').selectOption('1001')
  await report({month,employeeNo:'1001'},[a],'17,000원','16,000원')
  await exportsFor({month,employeeNo:'1001'},[a])
  simulateEdit=true
  await button('새로고침').click()
  await see('조회 중에 등록 내역이 바뀌었습니다. 새로고침해 주세요.')
  assert.equal(await page.locator('.monthly .metrics, .monthly table').count(),0)
  await button('새로고침').click()
  await report({month,employeeNo:'1001'},[a],'17,000원','16,000원')
  assert.deepEqual(errors,[])
  console.log('PASS 360px 초기화·개인 엑셀·조회 중 수정 모사와 재조회',((performance.now()-started)/1000).toFixed(2)+'s')
}finally{
  pause?.release.resolve()
  await browser?.close()
  await service.close()
  rmSync(dir,{recursive:true,force:true})
}
