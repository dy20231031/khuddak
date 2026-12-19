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
    ctx.fillText('SYNTHETIC '+w,10,30)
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

async function exercise(width){
  const began=performance.now()
  const ctx=await browser.newContext({serviceWorkers:'block',isMobile:true,hasTouch:true,locale:'ko-KR',
    timezoneId:'Asia/Seoul',viewport:{width,height:width===360?780:844}})
  const p=await ctx.newPage()
  const errors=[],ocr=[],writes=[]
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
        if(['/api/receipts','/api/lookups/accounts','/api/lookups/employees'].includes(path))return json({items:[]})
      }
      if(path==='/api/vision'&&req.method()==='POST'){
        ocr.push(req.postDataBuffer())
        const receipt={merchantName:'덮어쓰기 금지',approvalNo:'00005678',businessNo:'999-99-99999',
          paidOn:'2001-01-01',total:999,vat:200,taxableSupply:799,exempt:100}
        const end=width===360?{type:'error',message:'모의 판독 중단'}:{type:'done',count:1}
        return route.fulfill({contentType:'application/x-ndjson',
          body:[{type:'receipt',receipt},end].map(e=>JSON.stringify(e)+'\n').join('')})
      }
      if(path==='/api/receipts'&&req.method()==='POST'){
        const form=await new Response(req.postDataBuffer(),{headers:{'Content-Type':req.headers()['content-type']}}).formData()
        writes.push({key:req.headers()['idempotency-key'],metadata:JSON.parse(form.get('metadata')),
          bytes:Buffer.from(await form.get('image').arrayBuffer())})
        // No write ever leaves the browser harness. Compare request keys on
        // either side of a discarded replacement before accepting the last.
        if(writes.length<3)return json({error:{message:'합성 저장 보류 '+writes.length}},503)
        return json({receipt:{id:'synthetic'}},201)
      }
    }
    errors.push('unexpected request '+path)
    return route.abort()
  })
  await p.goto(origin)
  const a=await sample(p,140),b=await sample(p,180)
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
  const values={'거래처':'합성 문구점','사업자등록번호':'000-00-10001','결제일':'2026-12-19','총 결제금액':'10000',
    '승인번호':width===360?'00001234':'','과세 공급가액':'10000','면세 금액':'0','부가세':'0'}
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
  await click(p,'직접 입력')
  await retained()
  await image(p,original,140)
  await click(p,'사용 정보 입력')
  await field(p,'프로젝트').selectOption('SYN')
  await field(p,'외부 동반자').fill('합성 동반자')
  await click(p,'추가')
  const confirmed=p.getByRole('checkbox')
  await confirmed.check()
  await click(p,'등록 완료')
  await see(p,'합성 저장 보류 1')
  await click(p,'사진 변경')
  await choose(p,'다른 사진 선택',false,b)
  await image(p,caption,180)
  await click(p,'← 이전')
  if(width===390)await delayedReplacement(p,b)
  await image(p,original,140)
  assert.equal(await field(p,'프로젝트').inputValue(),'SYN')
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
  await click(p,'이 사진 사용')
  await image(p,original,180)
  if(width===360)await p.getByRole('alert').filter({hasText:'사진은 유지했습니다'}).waitFor()
  else values['승인번호']='00005678'
  await retained()
  assert.equal(ocr.length,1)
  assert.ok(b.buffer.equals(ocr[0]))
  await click(p,'사용 정보 입력')
  assert.equal(await field(p,'프로젝트').inputValue(),'SYN')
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
  assert.deepEqual(errors,[])
  await ctx.close()
  console.log('PASS',width+'px','선택 취소·재선택·교체·등록 키',width===360?'모의 오류 후 입력 유지':'모의 판독 빈칸 보완',
    ((performance.now()-began)/1000).toFixed(2)+'s')
}

try{
  for(const width of [360,390])await exercise(width)
  console.log('Edge 모바일 모의 · 실제 API 요청 0건 · 실기기 및 카메라 권한 미검증')
}finally{await browser.close()}
