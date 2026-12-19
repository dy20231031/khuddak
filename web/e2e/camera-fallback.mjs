// Run after the web build. Edge emulates touch and viewport size. Empty file
// selection models cancellation, not an OS dialog, camera or permission prompt.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {join} from 'node:path'

const {chromium}=createRequire(import.meta.url)('playwright-core')
const assets=process.env.KHUDDAK_TEST_ASSETS||join(import.meta.dirname,'../dist')
const origin='https://127.0.0.1:49153'
const user={role:'employee',employeeNo:'1001',name:'합성 사원',department:'합성 부서'}
const button=(p,name)=>p.getByRole('button',{name,exact:true})
const field=(p,name)=>p.getByLabel(name,{exact:true})
const click=(p,name)=>button(p,name).click()
const see=(p,text)=>p.getByText(text,{exact:true}).first().waitFor()
const caption='첨부 영수증 미리보기',original='영수증 원본'
const receiptA={merchantName:'합성 문구점',approvalNo:'00001234',businessNo:'000-00-10001',paidOn:'2026-12-19',
  total:16000,taxableSupply:14000,exempt:600,vat:1400}
const receiptB={merchantName:'합성 식당',approvalNo:'00005678',businessNo:'999-99-99999',paidOn:'2026-12-18',
  total:24000,taxableSupply:20000,exempt:2000,vat:2000}
const purpose={'프로젝트':'SYN','계정과목':'SYN-COST','계정세목':'SYN-SUB'}
const fields={'거래처':'merchantName','사업자등록번호':'businessNo','승인번호':'approvalNo','결제일':'paidOn',
  '총 결제금액':'total','과세 공급가액':'taxableSupply','면세 금액':'exempt','부가세':'vat'}
const browser=await chromium.launch({channel:process.env.KHUDDAK_TEST_BROWSER||'msedge',headless:true})

async function choose(p,name,camera,file){
  const pending=p.waitForEvent('filechooser')
  await click(p,name)
  const picker=await pending,input=picker.element()
  assert.equal(picker.isMultiple(),false)
  assert.equal(await input.getAttribute('capture'),camera?'environment':null)
  assert.equal(await input.getAttribute('aria-label'),camera?'카메라로 촬영':'영수증 사진 첨부')
  assert.deepEqual((await input.getAttribute('accept')).split(',').sort(),['image/jpeg','image/png','image/webp'])
  await picker.setFiles(file??[])
  if(!file)await input.dispatchEvent('cancel')
  // A second selection of exactly the same file must still trigger change.
  assert.equal(await input.evaluate(e=>e.value),'')
}

async function sample(p,width){
  const bytes=await p.evaluate(w=>{
    const canvas=document.createElement('canvas')
    canvas.width=w
    canvas.height=240
    const ctx=canvas.getContext('2d')
    ctx.fillStyle='white'
    ctx.fillRect(0,0,w,240)
    ctx.fillStyle='navy'
    ctx.fillText(w===140?'SYNTHETIC 16,000':'SYNTHETIC 24,000',10,30)
    return canvas.toDataURL('image/png').split(',')[1]
  },width)
  return {name:'capture.png',mimeType:'image/png',buffer:Buffer.from(bytes,'base64')}
}

async function image(p,alt,width,previous=''){
  await p.waitForFunction(({alt,width,previous})=>Array.from(document.images).some(img=>
    img.alt===alt&&img.src!==previous&&img.complete&&img.naturalWidth===width&&img.naturalHeight===240
  ),{alt,width,previous})
  return p.getByAltText(alt,{exact:true}).getAttribute('src')
}

async function delayedReplacement(p,file){
  await click(p,'사진 변경')
  // An extensionless image makes readPhoto re-encode the file. Release its
  // real canvas callback only after leaving the photo step.
  await p.evaluate(()=>{
    const encode=HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob=function(callback,...args){
      HTMLCanvasElement.prototype.toBlob=encode
      encode.call(this,blob=>{window.finishPhoto=()=>callback(blob)},...args)
    }
  })
  await choose(p,'다른 사진 선택',false,{...file,name:'camera'})
  await p.waitForFunction(()=>typeof window.finishPhoto==='function')
  assert.ok(await button(p,'이 사진 사용').isDisabled())
  await click(p,'← 이전')
  await p.evaluate(()=>new Promise(done=>{
    window.finishPhoto()
    delete window.finishPhoto
    requestAnimationFrame(()=>requestAnimationFrame(done))
  }))
}

async function decide(p,intent,choice){
  await click(p,intent)
  const dialog=p.getByRole('dialog',{name:'새 사진은 어떤 영수증인가요?'})
  await dialog.waitFor()
  assert.equal(await dialog.getByRole('button').count(),3)
  for(const label of ['같은 영수증 재촬영','새로운 영수증 등록','취소'])assert.ok(await button(dialog,label).isVisible())
  assert.ok(await dialog.evaluate(d=>d.matches(':modal')&&d.scrollWidth<=d.clientWidth+1))
  if(choice==='Escape')await p.keyboard.press('Escape')
  else await click(dialog,choice)
  await dialog.waitFor({state:'detached'})
}

async function setPurpose(p){
  for(const [name,value] of Object.entries(purpose))await field(p,name).selectOption(value)
  await field(p,'외부 동반자').fill('합성 동반자')
  await click(p,'추가')
}

async function exercise(width,mode='retake'){
  const began=performance.now()
  const mobile=width<760
  const ctx=await browser.newContext({serviceWorkers:'block',isMobile:mobile,hasTouch:mobile,locale:'ko-KR',
    timezoneId:'Asia/Seoul',viewport:{width,height:width===360?780:844}})
  const p=await ctx.newPage()
  const errors=[],ocr=[],writes=[]
  const hold=Promise.withResolvers()
  p.setDefaultTimeout(6000)
  p.on('pageerror',e=>errors.push(e.message))
  await ctx.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname
    const json=(data,status=200)=>route.fulfill({status,json:data})
    if(url.origin===origin){
      if(path==='/'||/^\/assets\/[\w.-]+\.(js|css|woff2|svg)$/.test(path))
        return route.fulfill({path:join(assets,path==='/'?'index.html':path)})
      if(req.method()==='GET'){
        if(path==='/api/session')return json({user})
        if(path==='/api/settings')return json({profile:'submission',enswer:false,provider:{enabled:false}})
        if(path==='/api/lookups/projects')return json({items:[{id:'SYN',name:'합성 프로젝트',active:true}]})
        if(path==='/api/lookups/accounts')return json({items:[{account:'SYN-COST',name:'합성 계정',
          subAccounts:[{subAccount:'SYN-SUB',name:'합성 세목'}]}]})
        if(path==='/api/lookups/employees')return json({items:[{employeeNo:'1002',name:'합성 직원',department:'합성 부서'}]})
        if(path==='/api/receipts')return json({items:[]})
      }
      if(path==='/api/vision'&&req.method()==='POST'){
        ocr.push(req.postDataBuffer())
        const initial=mode!=='retake'&&ocr.length===1
        if(mode==='new-stop'&&!initial){
          await hold.promise
          return route.abort('aborted')
        }
        const receipt=initial?{...receiptA,warning:'합성 첫 사진 판독 확인'}:
          mode==='retake'?receiptB:{...receiptB,approvalNo:null}
        const end=!initial&&width===360?{type:'error',message:'모의 판독 중단'}:{type:'done',count:1}
        return route.fulfill({contentType:'application/x-ndjson',
          body:[{type:'receipt',receipt},end].map(e=>JSON.stringify(e)+'\n').join('')})
      }
      if(path==='/api/receipts'&&req.method()==='POST'){
        const form=await new Response(req.postDataBuffer(),{headers:{'Content-Type':req.headers()['content-type']}}).formData()
        writes.push({key:req.headers()['idempotency-key'],metadata:JSON.parse(form.get('metadata')),
          bytes:Buffer.from(await form.get('image').arrayBuffer())})
        // No write ever leaves the browser harness. Compare request keys on
        // either side of a discarded replacement before accepting the last.
        if(writes.length<(mode==='retake'?3:2))return json({error:{message:'합성 저장 보류 '+writes.length}},503)
        return json({receipt:{id:'synthetic'}},201)
      }
    }
    errors.push('unexpected request '+path)
    return route.abort()
  })
  await p.goto(origin)
  const a=await sample(p,140),b=await sample(p,180)
  if(!mobile)await click(p,'영수증 등록')
  if(mode==='retake')await retake(p,width,a,b,writes,ocr)
  else await newReceipt(p,width,a,b,writes,ocr,mode,hold)
  assert.deepEqual(errors,[])
  await ctx.close()
  console.log('PASS',width+'px',mode,ocr.length+'회 모의 OCR · '+writes.length+'회 모의 등록',
    ((performance.now()-began)/1000).toFixed(2)+'s')
}

async function retake(p,width,a,b,writes,ocr){
  await choose(p,'앨범에서 선택',false)
  await button(p,'영수증 촬영하기').waitFor()
  if(width===360){
    await click(p,'영수증 촬영하기')
    await choose(p,'촬영하기',true)
    assert.equal(await button(p,'이 사진 사용').count(),0)
    await click(p,'직접 입력')
  }else{
    await choose(p,'앨범에서 선택',false,a)
    await image(p,caption,140)
    await click(p,'직접 입력')
  }
  const values={'거래처':'합성 문구점','사업자등록번호':'000-00-10001','결제일':'2026-12-19','총 결제금액':'16000',
    '승인번호':width===360?'00001234':'','과세 공급가액':'16000','면세 금액':'0','부가세':'0'}
  for(const [k,v] of Object.entries(values))await field(p,k).fill(v)
  const retained=async()=>{
    for(const [k,v] of Object.entries(values))assert.equal(await field(p,k).inputValue(),v,k)
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  }
  const attach=width===360?'사진 첨부':'사진 변경'
  await click(p,attach)
  await choose(p,width===360?'촬영하기':'다시 촬영',true)
  await click(p,'← 이전')
  await retained()
  await click(p,attach)
  if(width===360)await choose(p,'촬영하기',true,a)
  const first=await image(p,caption,140)
  await choose(p,'다시 촬영',true,a)
  const second=await image(p,caption,140,first)
  await choose(p,'다른 사진 선택',false)
  assert.equal(await image(p,caption,140),second)
  await choose(p,'다른 사진 선택',false,{name:'other.pdf',mimeType:'application/pdf',buffer:Buffer.from('mock')})
  await see(p,'JPG, PNG 또는 WebP 사진을 선택하세요.')
  assert.equal(await image(p,caption,140),second)
  await decide(p,'직접 입력','같은 영수증 재촬영')
  await retained()
  await image(p,original,140)
  await click(p,'사용 정보 입력')
  await setPurpose(p)
  const confirmed=p.getByRole('checkbox')
  await confirmed.check()
  await click(p,'등록 완료')
  await see(p,'합성 저장 보류 1')
  await click(p,'사진 변경')
  await choose(p,'다른 사진 선택',false,b)
  await image(p,caption,180)
  await click(p,'← 이전')
  if(width===390)await delayedReplacement(p,b)
  await click(p,'사진 변경')
  await choose(p,'다른 사진 선택',false,b)
  await image(p,caption,180)
  await decide(p,width===360?'직접 입력':'이 사진 사용','취소')
  await image(p,original,140)
  for(const [name,value] of Object.entries(purpose))assert.equal(await field(p,name).inputValue(),value)
  assert.ok(await confirmed.isChecked())
  assert.equal(ocr.length,0)
  await click(p,'등록 완료')
  await see(p,'합성 저장 보류 2')
  assert.ok(writes[0].key&&writes[0].key===writes[1].key)
  assert.deepEqual(writes[0].metadata,writes[1].metadata)
  assert.ok(writes.every(w=>a.buffer.equals(w.bytes)))

  await click(p,'사진 변경')
  await choose(p,width===360?'다시 촬영':'다른 사진 선택',width===360,b)
  await image(p,caption,180)
  await decide(p,'이 사진 사용','같은 영수증 재촬영')
  await image(p,original,180)
  if(width===360)await p.getByRole('alert').filter({hasText:'사진은 유지했습니다'}).waitFor()
  else{
    values['승인번호']='00005678'
    const review=p.getByRole('alert').filter({hasText:'새 판독과 다른 항목'})
    await review.waitFor()
    await see(review,'입력 16,000원')
    await see(review,'판독 24,000원')
    for(const name of Object.keys(fields))assert.equal(await review.getByText(name,{exact:true}).count(),name==='승인번호'?0:1)
    await field(p,'사업자등록번호').fill('9999999999')
    assert.equal(await review.getByText('사업자등록번호',{exact:true}).count(),0)
    await field(p,'사업자등록번호').fill(values['사업자등록번호'])
    await click(p,'사진 변경')
    await choose(p,'다른 사진 선택',false,a)
    await image(p,caption,140)
    await decide(p,'직접 입력','Escape')
    await image(p,original,180)
    await see(review,'판독 24,000원')
  }
  await retained()
  assert.equal(ocr.length,1)
  assert.ok(b.buffer.equals(ocr[0]))
  await click(p,'사용 정보 입력')
  for(const [name,value] of Object.entries(purpose))assert.equal(await field(p,name).inputValue(),value)
  assert.equal(await confirmed.isChecked(),false)
  await confirmed.check()
  await click(p,'등록 완료')
  await see(p,'영수증을 등록했습니다.')
  assert.equal(writes.length,3)
  assert.ok(writes[2].key&&writes[2].key!==writes[0].key)
  assert.ok(b.buffer.equals(writes[2].bytes))
  assert.equal(writes[2].metadata.approvalNo,values['승인번호'])
  assert.equal(writes[2].metadata.vat,0)
  assert.equal(writes[2].metadata.projectId,'SYN')
  assert.deepEqual(writes[2].metadata.companions,[{type:'external',name:'합성 동반자'}])
  assert.equal(writes[2].metadata.total,16000)
  assert.equal(writes[2].metadata.purposeAccount,'SYN-COST')
  assert.equal(writes[2].metadata.purposeSubAccount,'SYN-SUB')
}

async function newReceipt(p,width,a,b,writes,ocr,mode,hold){
  await choose(p,'앨범에서 선택',false,a)
  await image(p,caption,140)
  await click(p,'이 사진 사용')
  await see(p,'합성 첫 사진 판독 확인')
  for(const [name,k] of Object.entries(fields))assert.equal(await field(p,name).inputValue(),String(receiptA[k]))
  await click(p,'사용 정보 입력')
  await setPurpose(p)
  await field(p,'내부 사원 검색').fill('합성 직원')
  await click(p,'합성 직원 · 합성 부서')
  await see(p,'본인 제외 2명')
  const confirmed=p.getByRole('checkbox')
  await confirmed.check()
  await click(p,'등록 완료')
  await see(p,'합성 저장 보류 1')
  assert.ok(a.buffer.equals(writes[0].bytes)&&a.buffer.equals(ocr[0]))
  assert.equal(writes[0].metadata.total,16000)
  assert.equal(writes[0].metadata.companions.length,2)
  await field(p,'내부 사원 검색').fill('이전 검색')
  await field(p,'외부 동반자').fill('추가 전 입력')
  await click(p,'이전')
  await click(p,'이전')
  await choose(p,'다른 사진 선택',false,b)
  await image(p,caption,180)
  const scan=mode!=='new-manual',stop=mode==='new-stop'
  const pending=stop&&p.waitForRequest(req=>new URL(req.url()).pathname==='/api/vision')
  try{
    await decide(p,scan?'이 사진 사용':'직접 입력','새로운 영수증 등록')
    if(pending){
      await pending
      await click(p,'인식 중단 후 직접 입력')
    }
  }finally{hold.resolve()}
  await image(p,original,180)
  const success=scan&&!stop&&width!==360
  await see(p,success?'로컬 OCR 판독':'직접 입력')
  const alerts=p.locator('.entry').getByRole('alert')
  const failed=scan&&!stop&&!success
  if(failed)await alerts.filter({hasText:'사진은 유지했습니다'}).waitFor()
  assert.equal(await alerts.count(),failed?1:0)
  assert.equal(ocr.length,scan?2:1)
  if(scan)assert.ok(b.buffer.equals(ocr[1]))
  for(const [name,k] of Object.entries(fields)){
    // A partial scan cannot supply the old approval number. A failed scan
    // must leave no data from either the previous photo or a partial response.
    const expected=success&&k!=='approvalNo'?String(receiptB[k]):''
    assert.equal(await field(p,name).inputValue(),expected,name)
    if(!expected)await field(p,name).fill(String(receiptB[k]))
  }
  await click(p,'사용 정보 입력')
  for(const name of [...Object.keys(purpose),'내부 사원 검색','외부 동반자'])assert.equal(await field(p,name).inputValue(),'',name)
  await see(p,'본인 제외 0명')
  assert.equal(await confirmed.isChecked(),false)
  assert.ok(await button(p,'등록 완료').isDisabled())
  await confirmed.check()
  await click(p,'등록 완료')
  await see(p,'영수증을 등록했습니다.')
  assert.equal(writes.length,2)
  assert.ok(writes[1].key&&writes[1].key!==writes[0].key)
  assert.ok(b.buffer.equals(writes[1].bytes))
  assert.deepEqual(writes[1].metadata,{...receiptB,employeeNo:user.employeeNo,
    purposeAccount:null,purposeSubAccount:null,projectId:null,companions:[]})
}

try{
  for(const width of [360,390])await exercise(width)
  await exercise(390,'new-manual')
  for(const width of [360,390])await exercise(width,'new-scan')
  await exercise(1280,'new-stop')
  console.log('Edge PC·모바일 모의 · 실제 API 요청 0건 · 실기기 및 카메라 권한 미검증')
}finally{await browser.close()}
