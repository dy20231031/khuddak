import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createService} from '../integration/app.ts'
import {provider} from '../integration/provider.ts'
import {readXlsx} from '../server/src/xlsx-reader.ts'
import {randomUUID} from 'node:crypto'
import {get as httpGet} from 'node:http'

const codes={admin:randomUUID(),employees:{'1001':randomUUID(),'A-2002':randomUUID()}}
const post=value=>({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)})
const sample={employeeNo:'1001',paidOn:'2026-12-19',businessNo:'000-00-00000',merchantName:'합성문구',
  approvalNo:'00000123',total:16000,taxableSupply:10000,vat:1000,exempt:5000}
const local={KHUDDAK_LLM_PROVIDER:'onsite',KHUDDAK_FINAL_EVALUATION:'1',KHUDDAK_LLM_BASE_URL:'https://mock.invalid/v1',KHUDDAK_LLM_API_KEY:randomUUID()}
const request={manual:true,anonymous:true,receipt:sample,erp:{...sample,taxableSupply:15000,exempt:null}}
const example=()=>Response.json({choices:[{message:{content:JSON.stringify({status:'inconsistent',inspect:['taxableSupply']})}}]})

async function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'khuddak-session-'))
  let app,endpoint
  async function start(){
    app=createService({dataDir:dir,codes,env:{}})
    endpoint='http://127.0.0.1:'+await app.listen(0)
  }
  await start()
  t.after(async()=>{await app.close();rmSync(dir,{recursive:true,force:true})})
  const call=(url,init={})=>fetch(endpoint+url,init)
  async function login(id){
    const data=id?{role:'employee',employeeNo:id,code:codes.employees[id]}:{role:'admin',code:codes.admin}
    const response=await call('/api/session',post(data))
    assert.equal(response.status,200)
    const cookie=response.headers.get('set-cookie')
    assert.match(cookie,/HttpOnly; SameSite=Strict/)
    return (path,init={})=>call('/api'+path,{...init,headers:{...init.headers,cookie:cookie.split(';')[0]}})
  }
  // Native fetch replaces the browser's navigation mode with cors.
  const navigate=path=>new Promise((resolve,reject)=>{
    httpGet(endpoint+path,{headers:{'sec-fetch-site':'cross-site','sec-fetch-mode':'navigate'}},r=>{
      r.resume()
      resolve(r.statusCode)
    }).on('error',reject)
  })
  return {call,login,navigate,restart:async()=>{await app.close();await start()}}
}

test('복합 증빙의 원본 확인은 인증된 관리자에게만 허용한다',async t=>{
  const {call,login}=await setup(t)
  const admin=await login(),employee=await login('1001')
  const file={method:'POST',body:Buffer.from('synthetic')}
  const url='/preview?format=pdf&position=1'
  assert.equal((await call('/api'+url,file)).status,401)
  assert.equal((await employee(url,file)).status,403)
  assert.equal((await admin(url)).status,405)
  assert.equal((await admin('/preview?format=png&position=1',file)).status,415)
  for(const value of ['01','0','-1','1.5','101','1e1','']){
    assert.equal((await admin('/preview?format=pdf&position='+value,file)).status,422)
  }
})

test('비로그인·위조한 관리자 권한·다른 출처·로그아웃을 서버에서 거절한다',async t=>{
  const {call,login,navigate}=await setup(t)
  assert.equal(await navigate('/api/session'),403)
  assert.equal(await navigate('/'),process.env.KHUDDAK_TEST_BUNDLE==='1'?200:await call('/').then(r=>r.status))
  assert.notEqual(await navigate('/'),403)
  assert.equal((await call('/api/receipts')).status,401)
  assert.equal((await call('/api/session',post({role:'admin',code:codes.employees['1001']}))).status,401)
  assert.equal((await call('/api/session',{headers:{origin:'https://example.invalid'}})).status,403)
  const employee=await login('1001')
  assert.equal((await employee('/session',{method:'DELETE'})).status,200)
  assert.equal((await employee('/receipts')).status,401)
})

test('로그인한 직원이 같은 등록 키로 동시에 보내거나 재시작 뒤 재전송해도 자신의 한 건만 나온다',async t=>{
  const {login,restart}=await setup(t)
  const key=randomUUID()
  async function create(call,data){
    const init=post(data)
    init.headers['Idempotency-Key']=key
    return call('/receipts',init)
  }
  const one=await login('1001'),two=await login('A-2002')
  const responses=await Promise.all([create(one,sample),create(one,sample)])
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,201])
  const ids=await Promise.all(responses.map(async r=>(await r.json()).receipt.id))
  assert.equal(ids[0],ids[1])
  assert.equal((await create(two,sample)).status,403)
  const copied=await create(two,{...sample,employeeNo:'A-2002'})
  assert.equal(copied.status,409)
  assert.equal((await copied.json()).error.code,'DUPLICATE_RECEIPT')
  const other=await create(two,{...sample,employeeNo:'A-2002',approvalNo:'00000456'})
  assert.equal(other.status,201)
  assert.notEqual((await other.json()).receipt.id,ids[0])
  await restart()
  const again=await login('1001')
  assert.equal((await create(again,sample)).status,200)
  assert.equal((await (await again('/receipts')).json()).items.length,1)
})

test('사원별 목록·상세·첨부·수정·삭제·엑셀·요약 제한과 관리자 전용 검토',async t=>{
  const {login}=await setup(t)
  const one=await login('1001'),two=await login('A-2002'),admin=await login()
  const data=new FormData()
  data.set('metadata',JSON.stringify(sample))
  data.set('image',new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')],{type:'image/png'}),'test.png')
  const {receipt}=await (await one('/receipts',{method:'POST',body:data})).json()
  const url='/receipts/'+receipt.id
  assert.equal((await one(url+'/image')).status,200)
  for(const [path,init] of [[url],[url+'/image'],[url,{...post({total:9}),method:'PATCH'}],[url,{method:'DELETE'}]]){
    assert.equal((await two(path,init)).status,404,path)
  }
  assert.equal((await two('/receipts',post(sample))).status,403)
  assert.equal((await one(url,{...post({employeeNo:'A-2002'}),method:'PATCH'})).status,403)
  assert.equal((await admin('/receipts',post(sample))).status,403)
  assert.equal((await (await two('/receipts')).json()).items.length,0)
  assert.equal((await (await one('/summary')).json()).total.totalAmount,16000)
  assert.equal((await (await two('/summary')).json()).total.totalAmount,0)
  assert.equal((await (await admin('/summary')).json()).total.totalAmount,16000)
  for(const file of ['receipts','receipts-mobile-draft']){
    const path='/exports/'+file+'.xlsx'
    assert.equal((await two(path+'?employeeNo=1001')).status,403)
    const book=readXlsx(Buffer.from(await (await two(path)).arrayBuffer()))
    assert.equal(book.sheets.find(s=>s.name===(file==='receipts'?'영수증':'모바일입력_초안')).rows.length,1)
    assert.ok(!JSON.stringify(book.sheets).includes('합성문구'))
  }
  for(const route of ['/erp/xlsx/preview','/erp/import','/reviews','/reviews/query','/onsite/check','/vision?format=pdf'])
    assert.equal((await one(route,post({}))).status,403,route)
  assert.equal((await one('/erp/candidates')).status,403)
  assert.equal((await one('/receipts?employeeNo=A-2002')).status,403)
  assert.equal((await admin('/onsite/check',post(request))).status,403)
  assert.equal((await admin(url)).status,200)
})

test('관리자 확인과 취소는 재시작 후에도 남고 다른 화면의 오래된 변경은 충돌한다',async t=>{
  const {login,restart}=await setup(t)
  const ref='b'.repeat(64)
  let admin=await login()
  const update=(confirmed,previous)=>admin('/reviews',post({ref,confirmed,previous}))
  const first=await (await update(true,null)).json()
  assert.equal(first.confirmed,true)
  assert.deepEqual(await (await update(true,null)).json(),first)
  await restart()
  assert.equal((await admin('/reviews/query',post({refs:[ref]}))).status,401)
  admin=await login()
  assert.deepEqual((await (await admin('/reviews/query',post({refs:[ref]}))).json()).items,[first])
  assert.equal((await update(false,null)).status,409)
  assert.equal((await (await update(false,first.stamp)).json()).confirmed,false)
})

test('현장 모델은 명시적으로 설정하고 직접 요청한 비식별 숫자 한 건만 전달한다',async()=>{
  let calls=0
  const fake=async(url,init)=>{
    calls++
    const body=JSON.parse(init.body)
    assert.ok(!init.body.includes('합성문구'))
    assert.ok(!init.body.includes('00000123'))
    assert.equal(body.reasoning_effort,'none')
    assert.equal(body.model,'qwen3.5:27b')
    assert.equal(url,'https://mock.invalid/v1/chat/completions')
    assert.equal(init.redirect,'error')
    assert.ok(init.signal instanceof AbortSignal)
    return example()
  }
  await assert.rejects(provider({env:{},send:fake}).check(request),{status:403})
  const ai=provider({env:local,send:fake})
  await assert.rejects(ai.check({...request,manual:false}),{status:422})
  await assert.rejects(ai.check({...request,anonymous:false}),{status:422})
  assert.equal(calls,0)
  const result=await ai.check(request)
  assert.deepEqual([result.source,result.status,result.inspect],['모의 응답','inconsistent',['taxableSupply']])
  assert.equal(calls,1)
})

test('현장 모델의 객체형 inspect 응답은 검증된 키만 남기고 실제 차이가 있는 항목을 표시한다',async()=>{
  const content=JSON.stringify({status:'inconsistent',inspect:[
    {key:'total',receipt:16000,erp:16000},
    {key:'taxableSupply',receipt:10000,erp:15000},
    {key:'exempt',receipt:5000,erp:5000},
    {key:'vat',receipt:1000,erp:1000},
  ]})
  const ai=provider({env:local,send:async()=>Response.json({choices:[{message:{content}}]})})
  const result=await ai.check(request)
  assert.deepEqual([result.status,result.inspect],['inconsistent',['taxableSupply']])
  let calls=0
  const invalid=provider({env:local,send:async()=>{calls++;return Response.json({choices:[{message:{content:JSON.stringify({status:'balanced',inspect:[{key:'unknown'}]})}}]})}})
  await assert.rejects(invalid.check(request),{status:503})
  assert.equal(calls,1)
})

test('모의 연결 실패·빈 본문·빈 답·시간 초과 시 자동 재시도 없이 입력을 유지한다',async()=>{
  const before=JSON.stringify(request)
  for(const fail of [()=>{throw Error()},()=>new Response(''),()=>Response.json({choices:[{message:{content:''}}]}),
    ()=>{throw new DOMException('Timeout','TimeoutError')},()=>new Response(null,{status:503})]){
    let count=0,clock=0
    const ai=provider({env:local,send:async()=>++count===1?fail():example(),now:()=>clock})
    await assert.rejects(ai.check(request),{status:503})
    await assert.rejects(ai.check(request),{status:429})
    assert.equal(count,1)
    assert.equal(JSON.stringify(request),before)
    clock+=11000
    assert.equal((await ai.check(request)).source,'모의 응답')
    assert.equal(count,2)
  }
})
test('모의 지연 중 두 번째 모델 호출을 전송하지 않는다',async()=>{
  let release
  const ai=provider({env:local,send:()=>new Promise(r=>{release=r})})
  const first=ai.check(request)
  await assert.rejects(ai.check(request),{status:429})
  release(example())
  assert.equal((await first).status,'inconsistent')
})

test('현장 모델의 잘못된 JSON, 인증 거부, 모델 전환 실패는 재전송 없이 입력을 보존한다',async()=>{
  const before=JSON.stringify(request)
  let calls=0
  for(const response of [Response.json({choices:[{message:{content:'{bad'}}]}),new Response(null,{status:401})]){
    const ai=provider({env:local,send:async()=>{calls++;return response}})
    await assert.rejects(ai.check(request),{status:503})
  }
  const invalid=provider({env:{...local,KHUDDAK_LLM_MODEL:'unsupported'},send:async()=>{calls++;return example()}})
  await assert.rejects(invalid.check(request),{status:403})
  assert.equal(calls,2)
  assert.equal(JSON.stringify(request),before)
})
test('OCR 공통 필드와 비활성 외부 연결은 0과 미인식, 원본 위치를 보존한다',async()=>{
  const {recognition}=await import('../integration/recognition.ts')
  let calls=0
  const ai=recognition({},async()=>{calls++;return {}})
  const r=ai.local({total:16000,vat:0,location:'2쪽',approvalNo:'0008',erp:{taxableSupply:999}})
  assert.deepEqual([r.vat,r.expenseAmount,r.taxableSupply,r.location,r.approvalNo],[0,16000,null,'2쪽','0008'])
  assert.ok(r.missing.includes('taxableSupply'))
  await assert.rejects(ai.synthetic(new Uint8Array()),{status:403})
  assert.equal(calls,0)
})

test('평가 모드와 제출 모드 분리, 외부 합성 어댑터는 승인과 범위 모두 필요',async()=>{
  const {recognition}=await import('../integration/recognition.ts')
  let calls=0
  const fixture=async()=>{calls++;return {total:16000,vat:1000,city:'서울시'}}
  const config={KHUDDAK_EXTERNAL_SCOPE:'synthetic',KHUDDAK_EXTERNAL_APPROVED:'1'}
  for(const env of [{...config,KHUDDAK_EXTERNAL_SCOPE:''},{...config,KHUDDAK_EXTERNAL_APPROVED:'0'},
    {...config,KHUDDAK_PROFILE:'evaluation'},{...config,KHUDDAK_FINAL_EVALUATION:'1'}]){
    await assert.rejects(recognition(env,fixture).synthetic(new Uint8Array()),{status:403})
  }
  assert.equal(calls,0)
  const row=await recognition(config,fixture).synthetic(new Uint8Array([1]))
  assert.deepEqual([row.provider,row.expenseAmount,row.city],['EXTERNAL_API',15000,'서울시'])
  assert.equal(calls,1)
  for(const profile of ['local','submission']){
    const api=recognition({...local,KHUDDAK_PROFILE:profile},undefined,async()=>{calls++;return example()})
    assert.equal(api.describe().enabled,false)
    await assert.rejects(api.check(request),{status:403})
  }
  assert.equal(calls,1)
})
