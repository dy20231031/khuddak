// Run after the web build with Node 24, Playwright's Edge channel and OpenSSL.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash,X509Certificate} from 'node:crypto'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {launch} from '../../deploy/runtime.ts'
import {check} from '../../deploy/check.ts'
import {readXlsx} from '../../server/src/xlsx-reader.ts'

const {chromium}=createRequire(import.meta.url)('playwright-core')
const host='127.0.0.1'
const dir=mkdtempSync(join(tmpdir(),'khuddak-https-browser-'))
const began=performance.now(),errors=[]
const click=(p,name)=>p.getByRole('button',{name,exact:true}).click()
const field=(p,name)=>p.getByLabel(name,{exact:true})
const see=(p,text)=>p.getByText(text,{exact:true}).first().waitFor()
const status=(p,path)=>p.evaluate(async url=>(await fetch(url,{cache:'no-store'})).status,path)
const get=(p,path)=>p.evaluate(async url=>{
  const r=await fetch(url,{cache:'no-store'})
  if(!r.ok)throw new Error('GET failed '+r.status)
  return r.json()
},path)
const photo=(p,alt)=>p.getByAltText(alt,{exact:true}).evaluate(async img=>{
  await img.decode()
  const canvas=document.createElement('canvas')
  canvas.width=img.naturalWidth
  canvas.height=img.naturalHeight
  const ctx=canvas.getContext('2d')
  ctx.drawImage(img,0,0)
  const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',pixels)))
})
async function workbook(p,name){
  const download=p.waitForEvent('download')
  await p.getByRole('link',{name,exact:true}).click()
  return readXlsx(readFileSync(await (await download).path())).sheets
}

let service,browser
try{
  const key=join(dir,'local.key'),cert=join(dir,'local.pem'),config=join(dir,'local.cnf')
  writeFileSync(config,'[req]\ndistinguished_name=dn\nx509_extensions=leaf\n[dn]\n[leaf]\nsubjectAltName=IP:127.0.0.1\n')
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost',
    '-config',config,'-keyout',key,'-out',cert],{stdio:'ignore',windowsHide:true})
  const socket=createServer()
  await new Promise((ok,no)=>{socket.once('error',no);socket.listen(0,host,ok)})
  const port=String(socket.address().port),origin='https://'+host+':'+port
  await new Promise(ok=>socket.close(ok))
  const env={KHUDDAK_BIND:host,KHUDDAK_PORT:port,KHUDDAK_PUBLIC_ORIGIN:origin,KHUDDAK_PROFILE:'submission',
    KHUDDAK_DATA_DIR:join(dir,'data'),KHUDDAK_TLS_CERT:cert,KHUDDAK_TLS_KEY:key,KHUDDAK_TLS_CA:cert,
    KHUDDAK_ENSWER:'0',KHUDDAK_LLM_PROVIDER:'off',KHUDDAK_FINAL_EVALUATION:'0'}
  async function start(){
    service=await launch(env,process.env.KHUDDAK_TEST_ASSETS)
    assert.equal(service.origin,origin)
    assert.ok((await check(env)).secure)
  }
  await start()
  const codes=JSON.parse(readFileSync(join(service.dataDir,'access.json'),'utf8'))
  // Trust only this ephemeral key in this process. No system certificate changes.
  const spki=new X509Certificate(readFileSync(cert)).publicKey.export({type:'spki',format:'der'})
  const pin=createHash('sha256').update(spki).digest('base64')
  browser=await chromium.launch({channel:process.env.KHUDDAK_TEST_BROWSER||'msedge',headless:true,
    args:['--no-proxy-server','--ignore-certificate-errors-spki-list='+pin]})
  async function client(mobile){
    const ctx=await browser.newContext({locale:'ko-KR',timezoneId:'Asia/Seoul',serviceWorkers:'block',
      viewport:mobile?{width:390,height:844}:{width:1366,height:900},isMobile:mobile,hasTouch:mobile})
    await ctx.route('**/*',route=>{
      const url=new URL(route.request().url())
      if(url.origin===origin&&!/^\/api\/(erp|enswer|vision|onsite)(\/|$)/.test(url.pathname))return route.continue()
      errors.push('허용되지 않은 요청')
      return route.abort()
    })
    const p=await ctx.newPage()
    p.setDefaultTimeout(8000)
    p.on('pageerror',e=>errors.push(e.message))
    return p
  }
  async function login(p,id){
    await p.goto(origin)
    await see(p,'어떤 업무를 시작할까요?')
    await p.getByRole('button',{name:id?/^사원/:/^관리자/}).first().click()
    if(id)await field(p,'사번').fill(id)
    await p.locator('input[type=password]').fill(id?codes.employees[id]:codes.admin)
    await click(p,'로그인')
    await p.getByRole('heading',{name:id?'내 영수증':'재무 검토',exact:true}).first().waitFor()
    const cookie=(await p.context().cookies(origin)).find(c=>c.name==='kd_session')
    assert.ok(cookie?.secure&&cookie.httpOnly&&cookie.sameSite==='Strict')
    return cookie.value
  }
  const clients=await Promise.all([true,false,false,false].map(client))
  const [phone,pc,b,admin]=clients
  const signIn=()=>Promise.all(clients.map((p,i)=>login(p,['1001','1001','A-2002',null][i])))
  const before=await signIn()
  assert.equal(new Set(before).size,4)
  const settings=await get(admin,'/api/settings')
  assert.deepEqual([settings.profile,settings.enswer,settings.provider.enabled],['submission',false,false])

  await click(phone,'영수증 촬영하기')
  await click(phone,'합성 사진 체험')
  const original=await photo(phone,'첨부 영수증 미리보기')
  await click(phone,'직접 입력')
  const day=await phone.evaluate(()=>new Date().toLocaleDateString('sv-SE').slice(0,7)+'-19')
  const fields={'거래처':'가상편의점','사업자등록번호':'123-45-67890','결제일':day,'승인번호':'00001234',
    '총 결제금액':'16000','과세 공급가액':'10000','면세 금액':'5000','부가세':'1000'}
  for(const [label,value] of Object.entries(fields))await field(phone,label).fill(value)
  await click(phone,'사용 정보 입력')
  await field(phone,'계정과목').selectOption('SYN-EXP-01')
  await field(phone,'계정세목').selectOption('SYN-EXP-01-01')
  await field(phone,'프로젝트').selectOption('SYN-PRJ-001')
  await phone.getByRole('checkbox').check()
  await click(phone,'등록 완료')
  await see(phone,'영수증을 등록했습니다.')
  await click(pc,'다시 조회')
  await click(pc,'가상편의점')
  assert.deepEqual(await photo(pc,'영수증 원본'),original)
  const {items}=await get(pc,'/api/receipts')
  assert.equal(items.length,1)
  const path='/api/receipts/'+items[0].id,image=items[0].image.url
  async function isolated(){
    await see(b,'이달에 등록된 영수증이 없습니다.')
    assert.equal((await get(b,'/api/receipts')).items.length,0)
    for(const url of [path,image,path+'/workflow'])assert.equal(await status(b,url),404)
  }
  const note='합성 프로젝트를 다시 확인해 주세요.'
  await click(admin,'사원 제출함')
  await see(admin,'제출 내역 1건')
  await field(admin,'보완 사유').fill(note)
  await click(admin,'보완 요청 보내기')
  await see(admin,'사원에게 보완을 요청했습니다.')
  await isolated()
  console.log('HTTPS 독립 세션 4개 · 모바일 폭 등록 · PC 사진 일치 · 보완과 격리 확인')

  // Keep every tab and cookie jar open. On a stuck shutdown the outer finally
  // releases the test browser before waiting for the server to finish closing.
  const stopped=performance.now()
  let deadline
  try{
    await Promise.race([service.close(),new Promise((_,reject)=>{
      deadline=setTimeout(()=>reject(new Error('브라우저 연결 유지 중 HTTPS 종료가 9초를 초과했습니다.')),9000)
    })])
  }finally{clearTimeout(deadline)}
  const closed=performance.now()
  await start()
  console.log('열린 탭 4개 · 종료',Math.round(closed-stopped),'ms · 같은 HTTPS 주소로 재기동과 상태 점검',
    Math.round(performance.now()-closed),'ms')
  for(const [i,p] of clients.entries()){
    assert.ok((await p.context().cookies(origin)).some(c=>c.name==='kd_session'&&c.value===before[i]))
    assert.equal(await status(p,'/api/receipts'),401)
  }
  const after=await signIn()
  assert.equal(new Set([...before,...after]).size,8)
  await isolated()
  await click(pc,'보완 요청 보기')
  await see(pc,'관리자 보완 요청 · '+note)
  assert.deepEqual(await photo(pc,'영수증 원본'),original)
  await click(pc,'사용 정보 입력')
  assert.equal(await field(pc,'프로젝트').inputValue(),'SYN-PRJ-001')
  await field(pc,'프로젝트').selectOption('SYN-PRJ-002')
  await pc.getByRole('checkbox').check()
  await click(pc,'보완 후 재제출')
  await see(pc,'보완한 영수증을 다시 제출했습니다.')
  await click(admin,'사원 제출함')
  await click(admin,'영수증 승인')
  await see(admin,'영수증을 승인했습니다.')
  const history=await get(phone,path+'/workflow')
  assert.deepEqual(history.items.map(e=>[e.state,e.reason,e.version]),[
    ['submitted',null,1],['returned',note,2],['submitted',null,3],['approved',null,4]])
  await click(pc,'다시 조회')
  await pc.locator('.wide-table tbody tr').filter({hasText:'가상편의점'}).getByText('승인 완료',{exact:true}).waitFor()
  const [sheets,other]=await Promise.all([workbook(pc,'ERP 양식 26열'),workbook(b,'내역 엑셀')])
  assert.equal(sheets[0].rows.length,2)
  assert.equal(other.find(s=>s.name==='영수증').rows.length,1)
  assert.deepEqual([3,6,9,10].map(i=>sheets[0].rows[1][i].value),['00001234','가상편의점',16000,1000])
  assert.equal(sheets[2].rows[1][7].value,'SYN-PRJ-002')
  assert.deepEqual(errors,[])
  console.log('PASS · 재로그인 · 보완 사유와 사진 보존 · 재제출 · 승인 · 엑셀 재열기',((performance.now()-began)/1000).toFixed(2)+'s')
}finally{
  await browser?.close()
  await service?.close()
  rmSync(dir,{recursive:true,force:true})
}
