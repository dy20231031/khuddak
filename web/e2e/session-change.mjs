import {chromium} from 'playwright-core'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempSync,rmSync} from 'node:fs'
import assert from 'node:assert/strict'
import {createService} from '../../integration/app.ts'

const dir=mkdtempSync(join(tmpdir(),'khuddak-session-switch-'))
const codes={admin:randomUUID(),employees:{'1001':randomUUID(),'A-2002':randomUUID()}}
const service=createService({dataDir:dir,codes,env:{KHUDDAK_LLM_PROVIDER:'off',KHUDDAK_ENSWER:'1'},
  assets:process.env.KHUDDAK_TEST_ASSETS})
let browser
const start=performance.now()
const failures=[]
const button=(p,name)=>p.getByRole('button',{name,exact:true})
try{
  const host='http://127.0.0.1:'+await service.listen(0)
  browser=await chromium.launch({channel:process.env.KHUDDAK_TEST_BROWSER||'msedge',headless:true})
  for(const [first,last] of [['1001','A-2002'],['1001',null],[null,'1001'],['1001','1001']]){
    const ctx=await browser.newContext({viewport:{width:1366,height:850},locale:'ko-KR',serviceWorkers:'block'})
    await ctx.route('**/*',r=>r.request().url().startsWith(host+'/')?r.continue():r.abort())
    const p=await ctx.newPage()
    p.setDefaultTimeout(6500)
    p.on('pageerror',e=>failures.push(e.message))
    const login=async id=>{
      const data=id?{role:'employee',employeeNo:id,code:codes.employees[id]}:{role:'admin',code:codes.admin}
      const r=await ctx.request.post(host+'/api/session',{data})
      assert.equal(r.status(),200)
    }
    await login(first)
    await p.goto(host)
    await button(p,'엔서 열기').waitFor()
    if(first){
      await button(p,'직접 입력').click()
      await p.getByLabel('거래처',{exact:true}).fill('이전 세션의 입력')
    }else{
      await button(p,'합성 예시로 체험').click()
      await button(p,'검토 완료').waitFor()
    }
    // A second tab signs in and replaces the shared cookie while the first tab
    // is still showing an edit or a pending review.
    await login(last)
    const who=await ctx.request.get(host+'/api/session').then(r=>r.json())
    const changed=p.waitForResponse(r=>r.status()===409)
    if(first)await p.evaluate(()=>window.dispatchEvent(new Event('focus')))
    else await button(p,'검토 완료').click()
    const response=await changed
    assert.equal((await response.json()).error.code,'SESSION_CHANGED')
    await p.getByRole('heading',{name:'어떤 업무를 시작할까요?'}).waitFor()
    assert.equal(await p.locator('.workspace,.ed-dock,.compare').count(),0)
    assert.doesNotMatch(await p.locator('body').innerText(),/이전 세션의 입력|합성직원 하나|검토 완료/)
    const after=await ctx.request.get(host+'/api/session').then(r=>r.json())
    assert.deepEqual(after,who)
    assert.equal(after.user.role,last?'employee':'admin')
    if(last)assert.equal(after.user.employeeNo,last)
    await ctx.close()
  }
  assert.deepEqual(failures,[])
  console.log('PASS 사원↔관리자, 사원 A→B, 동일 계정 재로그인 · 이전 창 자료와 엔서 해제 · 현재 세션 보존',
    ((performance.now()-start)/1000).toFixed(2)+'s')
}finally{await browser?.close();await service.close();rmSync(dir,{recursive:true,force:true})}
