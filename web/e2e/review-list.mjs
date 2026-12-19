// Build web first. Run with node --disable-warning=ExperimentalWarning web/e2e/review-list.mjs
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright-core'
import {createService} from '../../integration/app.ts'

const dir=mkdtempSync(join(tmpdir(),'khuddak-review-list-')),started=performance.now()
const codes={admin:randomUUID(),employees:{}},errors=[]
const service=createService({dataDir:dir,codes,assets:process.env.KHUDDAK_TEST_ASSETS,
  env:{KHUDDAK_LLM_PROVIDER:'off',KHUDDAK_FINAL_EVALUATION:'0',KHUDDAK_ENSWER:'1'},
  send:async()=>{errors.push('unexpected provider request');throw new Error('blocked')}})
let browser
try{
  const host='http://127.0.0.1:'+await service.listen(0)
  browser=await chromium.launch({channel:process.env.KHUDDAK_TEST_BROWSER||'msedge',headless:true})
  const context=await browser.newContext({locale:'ko-KR',viewport:{width:1440,height:920},serviceWorkers:'block'})
  await context.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.origin!==host||/^\/api\/(?:onsite|enswer|admin|erp|vision|preview)\b/.test(url.pathname)){
      errors.push('unexpected request '+url.pathname)
      return route.abort()
    }
    return route.continue()
  })
  const p=await context.newPage()
  p.setDefaultTimeout(8500)
  p.on('pageerror',e=>errors.push(e.message))
  const button=name=>p.getByRole('button',{name,exact:true})
  const click=name=>button(name).click()
  const field=name=>p.getByLabel(name,{exact:true})
  const sort=order=>field('대조 정렬').selectOption({label:order})
  const list=()=>p.locator('.queue-items .kd-row').allInnerTexts().then(items=>items.map(text=>
    ['가상편의점','모래문구','한빛카페'].find(name=>text.includes(name))))
  const selected=()=>p.locator('.review-grid .detail h2').innerText()
  const count=async n=>assert.equal(await p.locator('.review-summary strong').innerText(),'검색 결과 '+n+'건 / 전체 3건')
  const beforeUnload=()=>p.evaluate(()=>{
    const e=new Event('beforeunload',{cancelable:true})
    window.dispatchEvent(e)
    return e.defaultPrevented
  })
  await p.goto(host)
  await p.getByRole('button',{name:/^관리자/}).first().click()
  await p.locator('input[type=password]').fill(codes.admin)
  await click('로그인')
  await click('합성 예시로 체험')
  await p.locator('.compare button:enabled').waitFor()
  await count(3)
  const initial=['가상편의점','모래문구','한빛카페']
  assert.deepEqual(await list(),initial)
  for(const [order,indices] of [
    ['ERP 불일치 우선',[1,2,0]],['차액 큰 순',[1,0,2]],['결제금액 높은 순',[0,1,2]],
    ['결제금액 낮은 순',[2,0,1]],['결제일 오래된 순',[0,1,2]],['결제일 최신순',[2,1,0]]]){
    await sort(order)
    assert.deepEqual(await list(),indices.map(i=>initial[i]),order)
    assert.equal(await selected(),initial[indices[0]])
  }
  await click('검토 완료')
  await p.locator('[data-status="검토 완료"] strong').getByText('1건').waitFor()
  assert.equal(await selected(),'모래문구','목록의 현재 정렬 순서를 따라야 합니다.')
  await sort('미검토 우선')
  assert.deepEqual(await list(),initial)
  await click('미검토만')
  await count(2)
  await p.locator('[data-status="불일치"]').click()
  await field('결제일 시작').fill('2026-12-20')
  await field('결제일 종료').fill('2026-12-20')
  await field('거래 목록 검색').fill('demo01 d-003 16,000')
  await count(1)
  assert.deepEqual(await list(),['모래문구'])
  await p.locator('[data-status="검토 완료"]').click()
  await count(0)
  assert.equal(await p.locator('[data-status="불일치"]').getAttribute('aria-pressed'),'true')
  await field('검토 상태').selectOption({label:'미검토'})
  await count(1)
  await click('판독값 보완')
  assert.ok(await button('필터 초기화').isDisabled())
  assert.ok(await button('새 대조').isDisabled())
  assert.ok(await field('거래 목록 검색').isDisabled())
  await field('거래처').fill('합성 임시 입력')
  await click('월별 집계')
  await click('전표 대조')
  assert.equal(await field('거래처').inputValue(),'합성 임시 입력')
  await click('취소')
  await count(1)
  assert.equal(await field('거래 목록 검색').inputValue(),'demo01 d-003 16,000')
  assert.equal(await selected(),'모래문구')
  await field('결제일 종료').fill('2026-12-19')
  await count(0)
  assert.equal(await p.locator('.review-grid .detail h2').count(),0)
  await p.locator('.review-summary b').waitFor()
  await click('필터 초기화')
  assert.equal(await field('결제일 시작').inputValue(),'')
  assert.equal(await field('거래 목록 검색').inputValue(),'')
  assert.equal(await field('검토 상태').inputValue(),'전체')
  assert.equal(await field('대조 정렬').inputValue(),'기본 순서')
  await count(3)
  await p.locator('[data-status="검토 완료"]').click()
  assert.equal(await selected(),'한빛카페')
  await click('검토 취소')
  await button('검토 완료').waitFor()
  await count(3)
  await p.locator('[data-status="불일치"]').click()
  await field('거래 목록 검색').fill('모래')
  await click('판독값 보완')
  await field('과세 공급가액').fill('')
  await click('보완 후 다시 대조')
  await p.getByText('보완 전 판독값',{exact:true}).waitFor()
  assert.equal(await selected(),'모래문구')
  assert.equal(await field('거래 목록 검색').inputValue(),'모래')
  assert.equal(await p.locator('[data-status="불일치"] strong').innerText(),'0건')
  await click('필터 초기화')
  await p.setViewportSize({width:1440,height:400})
  const queue=p.locator('.queue-items')
  await field('거래 목록 검색').fill('demo')
  await p.locator('.queue-items .kd-row').last().click()
  const scroll=await queue.evaluate(el=>{el.scrollTop=el.scrollHeight;return el.scrollTop})
  assert.ok(scroll>0,'목록이 스크롤 가능한 크기여야 합니다.')
  await click('월별 집계')
  await click('전표 대조')
  assert.equal(await selected(),'한빛카페')
  assert.equal(await field('거래 목록 검색').inputValue(),'demo')
  assert.equal(await queue.evaluate(el=>el.scrollTop),scroll)
  console.log('PASS 복합 검색·정렬·검토 이동·초기화·탭 전환 후 편집값 유지')

  for(const width of [1440,1024,768,390,360]){
    await p.setViewportSize({width,height:800})
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'overflow '+width)
    for(const control of await p.locator('.review-options :is(select,input,button)').all()){
      await control.scrollIntoViewIfNeeded()
      assert.ok(await control.evaluate(el=>{
        const r=el.getBoundingClientRect(),top=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)
        return r.left>=0&&r.right<=innerWidth+1&&el.contains(top)
      }),'가려진 필터 '+width)
    }
  }
  p.once('dialog',dialog=>dialog.accept())
  await click('새 대조')
  await click('직접 입력')
  await field('거래처').fill('합성 임시 거래')
  await field('총 결제금액').fill('7000')
  for(const name of ['ERP 엑셀 선택','원본 문서 선택'])assert.ok(await field(name).isDisabled())
  for(const selector of ['.drop','body']){
    assert.ok(await p.locator(selector).first().evaluate(el=>{
      const dt=new DataTransfer()
      dt.items.add(new File(['synthetic'],'replacement.xlsx'))
      const event=new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true})
      el.dispatchEvent(event)
      return event.defaultPrevented
    }))
  }
  assert.ok(await beforeUnload())
  const warning=p.waitForEvent('dialog')
  const refresh=p.evaluate(()=>location.reload())
  const dialog=await warning
  assert.equal(dialog.type(),'beforeunload')
  await dialog.dismiss()
  await refresh
  assert.equal(await field('거래처').inputValue(),'합성 임시 거래')
  assert.equal(await field('총 결제금액').inputValue(),'7000')
  await click('취소')
  assert.equal(await beforeUnload(),false)
  assert.ok(await field('ERP 엑셀 선택').isEnabled())
  assert.ok(await field('원본 문서 선택').isEnabled())
  assert.deepEqual(errors,[])
  console.log('PASS 360~1440px 필터·편집 중 자료 교체 방지·이탈 경고·외부 호출 0회',((performance.now()-started)/1000).toFixed(2)+'s')
}finally{
  await browser?.close()
  await service.close()
  rmSync(dir,{recursive:true,force:true})
}
