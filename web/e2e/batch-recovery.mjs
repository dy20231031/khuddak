// Node 24, built web assets. Every browser request is fulfilled in memory.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {join} from 'node:path'

const {chromium}=createRequire(import.meta.url)('playwright-core')
const root=process.env.KHUDDAK_TEST_ASSETS||join(import.meta.dirname,'../dist')
const origin='https://127.0.0.1:49153'
const browser=await chromium.launch({headless:true,channel:process.env.KHUDDAK_TEST_BROWSER||'msedge'})
const began=performance.now(),calls=[],errors=[],release=Promise.withResolvers()
const file=(name,text)=>({name,mimeType:'application/pdf',buffer:Buffer.from(text)})
const receipt=(merchantName,location,fingerprint)=>({type:'receipt',receipt:{merchantName,location,fingerprint,
  source:'합성 검증 · 모의 판독',businessNo:'000-00-00000',paidOn:'2026-12-19',approvalNo:'00001234',
  total:16000,vat:1000,taxableSupply:10000,exempt:5000}})
const a=receipt('정상 첫째','1쪽','a'),b=receipt('정상 둘째','2쪽','b')
const partial=receipt('부분 성공','1쪽','c')
const person=id=>({id,image:{mime:'image/png'},merchantName:'합성 사원',total:16000,vat:1000})
let photos=0
try{
  const ctx=await browser.newContext({serviceWorkers:'block',locale:'ko-KR',viewport:{width:1366,height:900}})
  const p=await ctx.newPage()
  p.setDefaultTimeout(6500)
  p.on('pageerror',e=>errors.push(e.message))
  await ctx.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname
    const json=(data,status=200)=>route.fulfill({status,json:data})
    const stream=(...events)=>route.fulfill({contentType:'application/x-ndjson',
      body:events.map(e=>JSON.stringify(e)+'\n').join('')})
    const done=(...events)=>stream(...events,{type:'done',count:events.length})
    if(url.origin===origin){
      if(path==='/'||/^\/assets\/[\w.-]+\.(js|css|woff2|svg)$/.test(path))
        return route.fulfill({path:join(root,path==='/'?'index.html':path)})
      if(path==='/api/session')return json({user:{role:'admin'}})
      if(path==='/api/settings')return json({profile:'submission',enswer:false,provider:{enabled:false}})
      if(path==='/api/reviews/query')return json({items:req.postDataJSON().refs.map(ref=>({ref,confirmed:false,stamp:null}))})
      if(path==='/api/erp/xlsx/preview')return json({ledger:{issues:[],rows:[
        {kind:'expense',voucherNo:'SYN-1',sourceRow:2,lineNo:'1',debit:15000,vendorName:'정상 첫째',
          paymentDate:null,managementAmount2:null,businessNoNormalized:'0000000000'}]}})
      if(path==='/api/receipts')return json({items:[person('member01'),person('member02')]})
      if(path==='/api/receipts/member01/image'&&++photos===1)return json({error:{message:'사진 읽기 실패'}},503)
      if(path==='/api/receipts/member01/image'||path==='/api/receipts/member02/image')
        return route.fulfill({contentType:'image/png',body:path.split('/')[3]})
      if(path==='/api/vision'){
        const id=req.postDataBuffer().toString()
        calls.push(id)
        const first=calls.filter(v=>v===id).length===1
        if(id==='ok')return done(a,b)
        if(id==='partial')return first?stream(partial,{type:'error',message:'2쪽 읽기 실패'}):done(partial,receipt('추가 성공','2쪽','d'))
        if(id==='empty')return first?done():done(receipt('재인식','1쪽','e'))
        if(id==='broken')return json({error:{message:'문서 열기 실패'}},422)
        if(id==='damaged')return stream(partial,{type:'error',message:'두 번째 사진 누락'})
        if(id==='repaired')return done(partial,receipt('복구한 사진','2쪽','g'))
        if(id==='new')return done(receipt('교체 성공','1쪽','f'))
        if(id==='wait'&&first){await release.promise;return done(receipt('중단 후 응답','1쪽','late'))}
        if(id==='next'||id==='wait'||id==='member01'||id==='member02')return done(receipt(id,'1쪽',id))
        if(id==='copy')return done(a)
      }
    }
    errors.push('unexpected request '+path)
    return route.abort()
  })
  const button=(name,scope=p)=>scope.getByRole('button',{name,exact:true})
  const click=(name,scope)=>button(name,scope).click()
  const row=name=>p.getByRole('listitem').filter({hasText:name})
  const recovery=p.getByRole('region',{name:'원본별 재처리'})
  const add=async files=>{
    if(await button('자료 추가').isVisible())await click('자료 추가')
    await p.getByLabel('원본 문서 선택').setInputFiles(files)
  }
  async function counts(files,candidates,failed){
    await p.getByText('원본 파일 '+files+'개 · 영수증 후보 '+candidates+'건').waitFor()
    await button('중단').waitFor({state:'hidden'})
    if(failed)await recovery.getByRole('heading',{name:'다시 확인할 원본 '+failed+'개'}).waitFor()
    else await recovery.waitFor({state:'detached'})
    assert.equal(await p.locator('[data-status="전체"] strong').innerText(),candidates+'건')
  }
  await p.goto(origin)
  await p.getByLabel('ERP 엑셀 선택').setInputFiles(file('합성.xlsx','mock'))
  await p.getByText('합성.xlsx',{exact:true}).waitFor()
  const ok=file('정상.pdf','ok')
  await add([ok,file('일부.pdf','partial'),file('빈파일.pdf','empty'),file('실패.pdf','broken'),ok])
  await counts(4,3,3)
  assert.deepEqual(calls,['ok','partial','empty','broken'])
  await row('일부.pdf').getByText(/후보 1건 유지.*2쪽 읽기 실패/).waitFor()
  await p.getByRole('button',{name:/부분 성공/}).click()
  await click('판독값 보완')
  await p.getByLabel('원본 위치').fill('수정한 위치')
  await click('보완 후 다시 대조')
  for(const name of ['일부.pdf','빈파일.pdf'])await row(name).getByRole('checkbox').check()
  await click('선택한 파일 다시 시도 (2)')
  await counts(4,5,1)
  assert.deepEqual(calls.slice(4),['partial','empty'])
  await p.getByRole('button',{name:/부분 성공.*수정한 위치/}).waitFor()
  await p.setViewportSize({width:390,height:844})
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  const chooser=p.waitForEvent('filechooser')
  await click('파일 교체',row('실패.pdf'))
  await (await chooser).setFiles(file('다시.pdf','new'))
  await counts(4,6,0)
  assert.equal(calls.at(-1),'new')
  await p.setViewportSize({width:1366,height:900})
  console.log('PASS · 혼합 성공, 부분 수신, 빈 응답, 동일 원본, 보완값 보존, 선택 재시도와 교체')

  const waiting=p.waitForRequest(r=>new URL(r.url()).pathname==='/api/vision')
  await add([file('대기.pdf','wait'),file('다음.pdf','next')])
  await waiting
  await click('중단')
  await counts(6,6,2)
  release.resolve()
  assert.equal(calls.at(-1),'wait')
  await click('다시 시도',row('다음.pdf'))
  await counts(6,7,1)
  await click('제외',row('대기.pdf'))
  await counts(5,7,0)
  assert.equal(await p.getByText('중단 후 응답').count(),0)
  await add([file('정상.pdf','copy')])
  await counts(5,7,0)
  await p.getByText(/이미 추가한 원본 1개/).waitFor()
  await add([file('별도.pdf','copy')])
  await counts(6,8,0)
  await p.getByText(/중복 의심 · 같은 이미지/).waitFor()
  console.log('PASS · 중단 후 대기 원본 복구, 제외, 별도 파일의 중복 의심 유지')

  await click('자료 추가')
  await click('등록 사진 가져오기')
  await counts(8,9,1)
  await row('등록-member01.png').getByText(/사진 읽기 실패/).waitFor()
  await click('다시 시도',row('등록-member01.png'))
  await counts(8,10,0)
  assert.deepEqual(calls.slice(-2),['member02','member01'])
  assert.equal(photos,2)
  p.once('dialog',dialog=>dialog.accept())
  await click('새 대조')
  await p.getByText('1. ERP 전표 선택',{exact:true}).waitFor()
  await add([ok])
  await counts(1,2,0)
  assert.equal(calls.filter(v=>v==='ok').length,2)
  await add([file('잘린.pdf','damaged')])
  await counts(2,3,1)
  await p.getByLabel('잘린.pdf 교체 파일').setInputFiles(file('고친.pdf','repaired'))
  await counts(2,4,0)
  assert.equal(await p.getByRole('button',{name:/부분 성공/}).count(),1)
  p.once('dialog',dialog=>dialog.accept())
  await click('새 대조')
  await add([file('오류.pdf','broken')])
  await counts(1,0,1)
  await click('제외',row('오류.pdf'))
  await button('합성 예시로 체험').waitFor()
  assert.deepEqual(errors,[])
  console.log('PASS · 등록 사진 개별 복구와 초기화 · 실제 API 요청 0건',((performance.now()-began)/1000).toFixed(2)+'s')
}finally{
  release.resolve()
  await browser.close()
}
