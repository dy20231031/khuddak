import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {request} from 'node:https'
import {connect,createServer} from 'node:net'
import {once} from 'node:events'
import {readFileSync,mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {configuration,launch} from '../deploy/runtime.ts'
import {check} from '../deploy/check.ts'

const host='127.0.0.1'
function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'khuddak-deployment-'))
  const built=process.env.KHUDDAK_TEST_BUNDLE==='1'
  const assets=built?join(import.meta.dirname,'../web/dist'):join(dir,'ui')
  const dataDir=join(dir,'data')
  if(!built){
    mkdirSync(join(assets,'assets'),{recursive:true})
    writeFileSync(join(assets,'index.html'),'<script src="/assets/demo.js"></script>')
    writeFileSync(join(assets,'assets/demo.js'),'/* synthetic */')
  }
  let service
  t.after(async()=>{
    await service?.close()
    rmSync(dir,{recursive:true,force:true})
  })
  return {dir,assets,dataDir,start:async env=>service=await launch(env,assets)}
}

async function reserve(){
  const server=createServer()
  await new Promise((ok,no)=>{server.once('error',no);server.listen(0,host,ok)})
  const port=server.address().port
  await new Promise(ok=>server.close(ok))
  return String(port)
}

test('HTTPS 접속 주소와 전용 볼륨이 없으면 공유 실행을 거절한다',()=>{
  assert.equal(configuration({}).bind,host)
  assert.equal(configuration({}).port,8787)
  assert.throws(()=>configuration({KHUDDAK_BIND:'0.0.0.0'}),/HTTPS/)
  assert.throws(()=>configuration({KHUDDAK_PROFILE:'submission'}),/HTTPS/)
  for(const url of ['http://localhost','https://user@localhost','https://localhost/path','https://localhost?foo=1'])
    assert.throws(()=>configuration({KHUDDAK_PUBLIC_ORIGIN:url}),/HTTPS/)
  const sample={KHUDDAK_PROFILE:'submission',KHUDDAK_PUBLIC_ORIGIN:'https://localhost',KHUDDAK_TLS_CERT:'mock',KHUDDAK_TLS_KEY:'mock'}
  assert.throws(()=>configuration(sample),/영속 볼륨/)
  assert.throws(()=>configuration({...sample,KHUDDAK_DATA_DIR:tmpdir(),KHUDDAK_ACCOUNTS_XLSX:'no'}),/계정표/)
})

test('기본 실행은 로컬 인증 서버 한 대이고 환경마다 데이터 폴더를 분리한다',async t=>{
  const {assets,dataDir,start}=setup(t)
  const env={KHUDDAK_PORT:'0',KHUDDAK_DATA_DIR:dataDir}
  const local=await start(env)
  assert.match(local.origin,/^http:\/\/127\.0\.0\.1:\d+$/)
  const result=await check({...env,KHUDDAK_PORT:new URL(local.origin).port})
  assert.equal(result.secure,false)
  assert.ok(result.assets>=1)
  await assert.rejects(launch(env,assets),/이미 실행/)
  await local.close()
  await assert.rejects(launch({...env,KHUDDAK_PROFILE:'evaluation'},assets),/다른 실행 환경/)
  await start(env)
})

test('임시 TLS 직접 연결로 PC·모바일 동일 세션 범위 및 재시작 후 사진·DB·확인 이력을 검증한다',async t=>{
  const {dir,dataDir,start}=setup(t)
  const key=join(dir,'test-only.key'),cert=join(dir,'test-only.pem'),config=join(dir,'test.cnf')
  writeFileSync(config,'[req]\ndistinguished_name=dn\nx509_extensions=leaf\n[dn]\n[leaf]\nsubjectAltName=IP:127.0.0.1,DNS:localhost\n')
  try{
    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost',
      '-config',config,'-keyout',key,'-out',cert],{stdio:['ignore','ignore','pipe'],windowsHide:true})
  }catch(error){
    if(error.code==='ENOENT')return t.skip('OpenSSL 실행 파일이 필요합니다.')
    throw error
  }
  const port=await reserve(),origin='https://localhost:'+port
  const env={KHUDDAK_PROFILE:'submission',KHUDDAK_BIND:host,KHUDDAK_PORT:port,KHUDDAK_PUBLIC_ORIGIN:origin,
    KHUDDAK_TLS_KEY:key,KHUDDAK_TLS_CERT:cert,KHUDDAK_TLS_CA:cert,KHUDDAK_DATA_DIR:dataDir,
    KHUDDAK_LLM_PROVIDER:'onsite',KHUDDAK_FINAL_EVALUATION:'1',KHUDDAK_LLM_BASE_URL:'https://mock.invalid',KHUDDAK_LLM_API_KEY:'mock'}
  const srv=await start(env)
  assert.equal(srv.origin,origin)
  const result=await check(env)
  assert.equal(result.secure,true)
  assert.ok(result.assets>=1)
  const codes=JSON.parse(readFileSync(join(dataDir,'access.json'),'utf8'))
  async function call(path,{cookie,body,headers={},method=body?'POST':'GET'}={}){
    const input=body&&await new Response(body instanceof FormData?body:JSON.stringify(body))
    const bytes=input?Buffer.from(await input.arrayBuffer()):null
    return new Promise((ok,no)=>{
      const req=request({
        hostname:host,port,path,method,servername:'localhost',ca:readFileSync(cert),agent:false,
        headers:{Host:new URL(origin).host,Origin:origin,...(cookie?{Cookie:cookie}:{}),
          ...(bytes?{'Content-Type':body instanceof FormData?input.headers.get('content-type'):'application/json',
            'Content-Length':bytes.length}:{}),...headers},
      },res=>{
        const chunks=[]
        res.on('data',c=>chunks.push(c))
        res.on('end',()=>{
          const buffer=Buffer.concat(chunks)
          const json=res.headers['content-type']?.includes('application/json')?JSON.parse(buffer.toString()):undefined
          ok({status:res.statusCode,cookie:res.headers['set-cookie']?.[0],json,buffer})
        })
        res.on('error',no)
      })
      req.on('error',no)
      req.end(bytes)
    })
  }
  async function login(id){
    const body=id?{role:'employee',employeeNo:id,code:codes.employees[id]}:{role:'admin',code:codes.admin}
    const session=await call('/api/session',{body})
    assert.equal(session.status,200)
    assert.match(session.cookie,/; HttpOnly; SameSite=Strict; Max-Age=\d+; Secure$/)
    return session.cookie.split(';')[0]
  }
  assert.equal((await call('/api/health',{headers:{Host:'127.0.0.1:'+port}})).status,403)
  assert.equal((await call('/api/health',{headers:{Origin:'http://localhost:'+port}})).status,403)
  assert.equal((await call('/access.json')).status,404)
  const mobile=await login('1001'),pc=await login('1001'),admin=await login()
  assert.notEqual(mobile,pc)
  assert.equal((await call('/api/settings',{cookie:admin})).json.provider.enabled,false)
  assert.equal((await call('/api/onsite/check',{cookie:admin,body:{}})).status,403)
  const form=new FormData()
  const photo=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
  form.set('metadata',JSON.stringify({employeeNo:'1001',businessNo:'000-00-00000',merchantName:'합성문구',paidOn:'2026-12-19',
    total:16000,vat:1000,exempt:5000,taxableSupply:10000,approvalNo:'00001234'}))
  form.set('image',new Blob([photo],{type:'image/png'}),'demo.png')
  const saved=await call('/api/receipts',{cookie:mobile,body:form})
  assert.equal(saved.status,201)
  const receipt=saved.json.receipt
  assert.equal((await call('/api/receipts',{cookie:pc})).json.items[0].id,receipt.id)
  assert.equal((await call(receipt.image.url,{cookie:await login('2003')})).status,404)
  const ref='a'.repeat(64)
  const decision=await call('/api/reviews',{cookie:admin,body:{ref,confirmed:true,previous:null}})
  assert.equal(decision.status,200)
  // A preconnect sends no TLS handshake. A separate upload must still complete
  // when shutdown begins, even if its body arrives after the idle grace period.
  const idle=connect(Number(port),host)
  await once(idle,'connect')
  const pending=request({hostname:host,port,path:'/api/reviews/query',method:'POST',
    servername:'localhost',ca:readFileSync(cert),agent:false,headers:{
      Host:new URL(origin).host,Origin:origin,Cookie:admin,'Content-Type':'application/json',Expect:'100-continue'}})
  const body=JSON.stringify({refs:[ref]})
  const continued=once(pending,'continue')
  pending.flushHeaders()
  await continued
  const reply=once(pending,'response')
  let expired=false
  const cutoff=setTimeout(()=>{expired=true;idle.destroy();pending.destroy()},7000)
  try{
    const stopping=srv.close()
    await new Promise(done=>setTimeout(done,1200))
    pending.end(body)
    const [response]=await reply
    assert.equal(response.statusCode,200)
    const chunks=[]
    for await(const chunk of response)chunks.push(chunk)
    assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString()).items,[decision.json])
    await stopping
    assert.equal(expired,false,'unopened TLS connection blocked the restart')
  }finally{
    clearTimeout(cutoff)
    idle.destroy()
    pending.destroy()
  }
  await start(env)
  assert.equal((await call('/api/receipts',{cookie:pc})).status,401)
  const employee=await login('1001')
  assert.equal((await call('/api/receipts',{cookie:employee})).json.items[0].id,receipt.id)
  assert.deepEqual((await call(receipt.image.url,{cookie:employee})).buffer,photo)
  const after=await call('/api/reviews/query',{cookie:await login(),body:{refs:[ref]}})
  assert.deepEqual(after.json.items,[decision.json])
  assert.match((await call('/api/session',{cookie:employee,method:'DELETE'})).cookie,/Max-Age=0; Secure$/)
})
