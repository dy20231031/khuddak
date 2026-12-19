// Run after a web build. Test only the child processes created here, never a live server.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {readXlsx} from '../../server/src/xlsx-reader.ts'
import {check} from '../../deploy/check.ts'

const start=performance.now()
const root=resolve(import.meta.dirname,'../..')
const dir=mkdtempSync(join(tmpdir(),'khuddak-child-restart-'))
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(PATH|SystemRoot|WINDIR|TEMP|TMP|HOME|USERPROFILE)$/i.test(k)))
Object.assign(env,{KHUDDAK_DATA_DIR:dir,KHUDDAK_PROFILE:'local',KHUDDAK_PORT:'0',KHUDDAK_BIND:'127.0.0.1',
  KHUDDAK_LLM_PROVIDER:'off',KHUDDAK_FINAL_EVALUATION:'0',KHUDDAK_ENSWER:'1'})
let child,base,closed
async function boot(){
  child=spawn(process.execPath,['--disable-warning=ExperimentalWarning','integration/start.ts'],{
    cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']})
  closed=once(child,'close')
  child.stderr.resume()
  let timer
  try{
    base=await Promise.race([
      new Promise(resolve=>{
        let output=''
        child.stdout.setEncoding('utf8')
        child.stdout.on('data',part=>{
          output+=part
          const match=output.match(/http:\/\/127\.0\.0\.1:(\d+)\r?\n/)
          if(match)resolve('http://127.0.0.1:'+match[1])
        })
      }),
      closed.then(()=>{throw Error('통합 서버가 준비되기 전에 종료됐습니다.')}),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('통합 서버 시작 시간 초과')),20000)})
    ])
  }finally{clearTimeout(timer)}
  const port=new URL(base).port
  if(env.KHUDDAK_PORT!=='0')assert.equal(port,env.KHUDDAK_PORT)
  env.KHUDDAK_PORT=port
  assert.equal((await check(env)).secure,false)
}
async function stop(){
  if(!child)return
  if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')
  await closed
  child=undefined
}
const post=body=>({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
async function send(cookie,path,options={},expected=200){
  const response=await fetch(base+'/api'+path,{...options,headers:{...options.headers,...(cookie?{cookie}:{})},
    redirect:'error',signal:AbortSignal.timeout(8000)})
  assert.equal(response.status,expected,path+' HTTP '+response.status)
  return response
}
async function login(employeeNo){
  const codes=JSON.parse(readFileSync(join(dir,'access.json'),'utf8'))
  const user=employeeNo?{role:'employee',employeeNo,code:codes.employees[employeeNo]}:{role:'admin',code:codes.admin}
  const res=await send(null,'/session',post(user))
  const cookie=res.headers.get('set-cookie').split(';')[0]
  await res.arrayBuffer()
  return (path,options,status)=>send(cookie,path,options,status)
}

const photo=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
const key=randomUUID()
const create=()=>{
  const form=new FormData()
  form.set('metadata',JSON.stringify({employeeNo:'1001',paidOn:'2026-12-19',merchantName:'합성면세점',
    businessNo:'000-00-00000',approvalNo:'00000120',total:null,exempt:16000,taxableSupply:0,vat:0}))
  form.set('image',new Blob([photo],{type:'image/png'}),'receipt.png')
  return {method:'POST',headers:{'Idempotency-Key':key},body:form}
}
try{
  await boot()
  const first=await login('1001')
  const {receipt}=await (await first('/receipts',create(),201)).json()
  assert.equal(receipt.total,null)
  const path='/receipts/'+receipt.id
  const admin=await login()
  await (await admin(path+'/decision',post({action:'return',version:1,reason:'결제 총액을 확인해 주세요.'}))).json()
  await stop()
  await boot()
  await first('/receipts',{},401)
  const a=await login('1001'),b=await login('A-2002')
  const retry=await (await a('/receipts',create())).json()
  assert.equal(retry.receipt.id,receipt.id)
  assert.equal((await (await a('/receipts')).json()).count,1)
  assert.equal((await (await b('/receipts')).json()).count,0)
  assert.equal(receipt.image.url,'/api'+path+'/image')
  await b(path+'/image',{},404)
  assert.deepEqual(Buffer.from(await (await a(path+'/image')).arrayBuffer()),photo)
  const returned=(await (await a(path)).json()).receipt
  assert.equal(returned.workflow.reason,'결제 총액을 확인해 주세요.')
  const fix=post({total:16000,projectId:'SYN-PRJ-001',purposeAccount:'SYN-EXP-01',purposeSubAccount:'SYN-EXP-01-01'})
  fix.method='PATCH'
  fix.headers['X-Receipt-Version']='2'
  const updated=(await (await a(path,fix)).json()).receipt
  assert.deepEqual([updated.workflow.state,updated.expenseAmount,updated.vat],['submitted',16000,0])
  const finance=await login()
  await (await finance(path+'/decision',post({action:'approve',version:3}))).json()
  await stop()
  env.KHUDDAK_ENSWER='0'
  await boot()
  await finance(path,{},401)
  const pc=await login('1001')
  const settings=await (await pc('/settings')).json()
  assert.equal(settings.enswer,false)
  assert.equal(settings.provider.enabled,false)
  const history=(await (await pc(path+'/workflow')).json()).items
  assert.deepEqual(history.map(x=>x.state),['submitted','returned','submitted','approved'])
  const summary=await (await pc('/summary?month=2026-12')).json()
  assert.deepEqual(summary.total,{receiptCount:1,totalAmount:16000,expenseAmount:16000,missingTotalCount:0,missingExpenseCount:0})
  for(const mobile of [false,true]){
    const file=mobile?'receipts-mobile-draft':'receipts'
    const sheets=readXlsx(Buffer.from(await (await pc('/exports/'+file+'.xlsx?month=2026-12')).arrayBuffer())).sheets
    const row=sheets.find(s=>s.name===(mobile?'모바일입력_초안':'영수증')).rows[1]
    assert.deepEqual((mobile?[3,9,10,15,16]:[4,5,8,9,6]).map(i=>row[i].value),['00000120',16000,0,16000,0])
    if(mobile){
      const detail=sheets.find(s=>s.name==='상세').rows[1]
      assert.deepEqual([11,12,13,14,15].map(i=>detail[i].value),[16000,0,0,16000,16000])
    }
  }
  console.log('PASS 독립 프로세스 재시작 2회 · 세션 만료 · 중복 방지 · 원본 · 보완/승인 이력 · 합계 · 엑셀 재열기',((performance.now()-start)/1000).toFixed(2)+'s')
}finally{
  await stop()
  rmSync(dir,{recursive:true,force:true})
}
