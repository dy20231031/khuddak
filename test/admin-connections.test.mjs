import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,readdirSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {createService} from '../integration/app.ts'
import {employees,projects} from '../integration/erp-catalog.ts'

const route='/admin/connections'
const company='https://erp.example.invalid'
const student=randomUUID(),privateKey=randomUUID()
async function setup(t,options={}){
  const dir=mkdtempSync(join(tmpdir(),'khuddak-connections-'))
  const calls=[]
  const codes={admin:randomUUID(),employees:{'1001':randomUUID()}}
  const send=async(url,init)=>{
    const target=new URL(url)
    calls.push({target,init})
    if(options.handle){
      const response=await options.handle(target,init)
      if(response)return response
    }
    if(target.pathname==='/org-chart')return Response.json({departments:[{dept_name:'합성 본부',children:[{name:'파랑팀',members:['가상 사원']}]}]})
    if(target.pathname==='/projects/search')return Response.json({projects:target.searchParams.get('q')==='테스트'?[]:[{project_no:'P-0001',project_name:'모의 프로젝트'}]})
    if(target.pathname==='/expense-categories')return Response.json([{account:'C01',account_name:'교통',sub_accounts:[{sub_account:'S01',name:'택시'}]}])
    if(target.pathname==='/v1/chat/completions')return Response.json({choices:[{message:{content:'{"status":"balanced","inspect":[]}'}}]})
    throw new Error('Unexpected request')
  }
  const env={KHUDDAK_PROFILE:'local',KHUDDAK_ADMIN_CONNECTIONS:'1',KHUDDAK_ERP_BASE_URL:company,...options.env}
  let app,root
  async function start(){
    if(app)await app.close()
    app=createService({dataDir:dir,env,codes,send})
    root='http://127.0.0.1:'+await app.listen(0)+'/api'
  }
  await start()
  t.after(async()=>{await app.close();rmSync(dir,{recursive:true,force:true})})
  function client(cookie=''){
    return async(path=route,body,headers={})=>{
      const r=await fetch(root+path,{method:body?'POST':'GET',headers:{cookie,'Content-Type':'application/json',...headers},body:body?JSON.stringify(body):undefined})
      const text=await r.text()
      assert.ok(!text.includes(student)&&!text.includes(privateKey))
      return {status:r.status,data:JSON.parse(text),cookie:r.headers.get('set-cookie')?.split(';')[0]}
    }
  }
  async function login(role){
    const res=await client()('/session',{role,employeeNo:'1001',code:role==='admin'?codes.admin:codes.employees['1001']})
    assert.equal(res.status,200)
    return client(res.cookie)
  }
  return {dir,calls,login,start,guest:client(),admin:await login('admin'),employee:await login('employee')}
}
const connect={action:'connect',key:student}
const personal={action:'model',kind:'openai',key:privateKey,model:'demo-model',approved:true}

test('주최 측 조직도의 DeptName·children·employees[].EmpName을 읽는다',()=>{
  const parsed=employees([{DeptSeq:1,UppDeptSeq:0,DeptName:'합성 본부',employees:[],children:[
    {DeptSeq:2,UppDeptSeq:1,DeptName:'합성팀',employees:[{EmpName:'가상 사원'}],children:[]},
  ]}])
  assert.equal(parsed.length,1)
  assert.equal(parsed[0].name,'가상 사원')
  assert.equal(parsed[0].department,'합성 본부 / 합성팀')
  assert.match(parsed[0].employeeNo,/^DIR-/)
})

test('주최 측 프로젝트의 PJTNo·PJTName·ISComplete를 읽는다',()=>{
  const parsed=projects({items:[
    {PJTNo:'2026123456',PJTName:'합성 프로젝트',PJTTypeSeq:1,ISComplete:'0'},
    {PJTNo:'2026654321',PJTName:'완료 프로젝트',PJTTypeSeq:2,ISComplete:'1'},
  ]})
  assert.deepEqual(parsed,[
    {id:'2026123456',name:'합성 프로젝트',active:true},
    {id:'2026654321',name:'완료 프로젝트',active:false},
  ])
})

test('실제 프로젝트 응답 형식이어도 연결과 검색이 적용된다',async t=>{
  const {admin,employee}=await setup(t,{handle:(target)=>{
    if(target.pathname==='/projects/search'&&target.searchParams.get('q')==='실제')
      return Response.json({items:[{PJTNo:'2026123456',PJTName:'합성 프로젝트',PJTTypeSeq:1,ISComplete:'0'}]})
  }})
  const result=await admin(route,{...connect,query:'실제'})
  assert.equal(result.status,200)
  assert.equal(result.data.check.applied,true)
  assert.equal(result.data.check.report.projects.count,1)
  const found=await employee('/lookups/projects/search',{query:'실제'})
  assert.equal(found.status,200)
  assert.deepEqual(found.data.items,[{id:'2026123456',name:'합성 프로젝트',active:true}])
})

test('관리자 전용 설정은 사원, 타 출처와 미인증 요청을 거절한다',async t=>{
  const {guest,admin,employee,calls}=await setup(t)
  assert.equal((await guest()).status,401)
  assert.equal((await employee()).status,403)
  assert.equal((await employee(route,connect)).status,403)
  assert.equal((await employee('/admin/review',{})).status,403)
  assert.equal((await admin(route,connect,{origin:'https://different.invalid'})).status,403)
  assert.equal((await admin(route,{...connect,key:''})).status,422)
  assert.equal((await admin(route,{...connect,query:'가'})).status,422)
  assert.equal(calls.length,0)
})
test('입력 주소를 확인한 후에만 키를 전송한다',async t=>{
  const {admin,calls}=await setup(t,{env:{KHUDDAK_ERP_BASE_URL:''}})
  for(const address of ['https://other.invalid','https://user@erp.invalid','http://127.0.0.1','https://erp.invalid?x=1']){
    assert.equal((await admin(route,{...connect,address})).status,422)
  }
  assert.equal(calls.length,0)
})
test('ERP 키 하나로 세 번만 검사하고, 빈 프로젝트 결과와 세목을 처리한다',async t=>{
  const {admin,employee,calls}=await setup(t)
  const {data}=await admin(route,connect)
  assert.equal(data.check.applied,true)
  assert.equal(data.check.report.projects.count,0)
  assert.equal(data.check.report.organization.count,1)
  assert.equal(data.check.report.accounts.count,1)
  assert.doesNotMatch(JSON.stringify(data),/가상 사원|파랑팀|모의 프로젝트|교통|erp\.example/)
  assert.equal(calls.length,3)
  for(const {target,init} of calls){
    assert.equal(target.origin,company)
    assert.equal(init.headers['X-API-Key'],student)
    assert.equal(init.redirect,'error')
    assert.equal(init.method,'GET')
  }
  assert.equal((await employee('/settings')).data.organization,'erp')
  assert.deepEqual((await employee('/lookups/employees')).data.items,[])
  const staff=(await employee('/lookups/employees/search',{query:'파랑'})).data.items
  assert.equal(staff[0].name,'가상 사원')
  const categories=(await employee('/lookups/accounts')).data.items
  assert.equal(categories[0].subAccounts[0].subAccount,'S01')
  assert.equal((await employee('/lookups/projects/search',{query:'모'})).status,422)
  assert.equal(calls.length,3)
  const projects=(await employee('/lookups/projects/search',{query:'모의'})).data.items
  assert.equal(projects[0].id,'P-0001')
  assert.equal(calls.at(-1).target.searchParams.get('limit'),'10')
  const item={employeeNo:'1001',merchantName:'예시',businessNo:'0000000000',paidOn:'2026-12-19',total:1000,taxableSupply:1000,vat:0,exempt:0,approvalNo:null,projectId:projects[0].id,
    purposeAccount:'C01',purposeSubAccount:'S01',companions:[{type:'internal',employeeNo:staff[0].employeeNo}]}
  assert.equal((await employee('/receipts',{...item,purposeSubAccount:'wrong'})).status,422)
  const registered=await employee('/receipts',item)
  assert.equal(registered.status,201,registered.data.error?.message)
  await admin(route,{action:'disconnect'})
  assert.equal((await employee('/settings')).data.organization,'synthetic')
  assert.equal((await employee('/lookups/projects/search',{query:'모의'})).status,409)
  assert.equal(calls.length,4)
})
test('키 교체 실패와 잘못된 응답은 새 설정에 반영하지 않는다',async t=>{
  const {admin,employee,calls}=await setup(t,{handle:(url,init)=>{
    if(init.headers['X-API-Key']===student)return
    if(url.pathname==='/org-chart')return new Response(privateKey,{status:401})
    if(url.pathname==='/expense-categories')return Response.json({unknown:privateKey})
  }})
  assert.equal((await admin(route,connect)).data.check.applied,true)
  const {data}=await admin(route,{...connect,key:privateKey})
  assert.equal(data.check.applied,false)
  assert.equal(data.check.report.organization.http,401)
  assert.equal(data.check.report.accounts.ok,false)
  assert.equal(data.erp.enabled,true)
  await employee('/lookups/projects/search',{query:'모의'})
  assert.equal(calls.at(-1).init.headers['X-API-Key'],student)
})
test('개인 API는 동의한 합성 금액만 전송하고 키와 조직도는 재시작 시 초기화한다',async t=>{
  const {admin,login,calls,dir,start}=await setup(t)
  assert.equal((await admin(route,{...personal,approved:false})).status,422)
  assert.equal((await admin(route,{...personal,kind:'other'})).status,403)
  assert.equal(calls.length,0)
  assert.equal((await admin(route,personal)).data.ai.kind,'openai')
  assert.equal((await admin('/admin/review',{kind:'openai',sample:1,manual:true,anonymous:true,receipt:{total:123456789},name:'가상 사원'})).status,200)
  for(const {target,init} of calls){
    assert.equal(target.origin,'https://api.openai.com')
    assert.equal(init.redirect,'error')
    assert.equal(init.headers.Authorization,'Bearer '+privateKey)
    assert.doesNotMatch(init.body,/123456789|가상 사원/)
  }
  assert.equal(calls.length,2)
  await admin(route,connect)
  for(const entry of readdirSync(dir,{withFileTypes:true}))if(entry.isFile()){
    const bytes=readFileSync(join(dir,entry.name))
    for(const v of [privateKey,student,'가상 사원'])assert.equal(bytes.includes(v),false)
  }
  await start()
  const fresh=await login('admin')
  const state=(await fresh()).data
  assert.equal(state.erp.enabled,false)
  assert.equal(state.ai.kind,'none')
})
test('Ollama는 서버 PC에서 네 가지 금액만 확인하며 해제 후 다시 호출하지 않는다',async t=>{
  const {admin,calls}=await setup(t)
  const input={kind:'ollama',manual:true,anonymous:true}
  const amounts={total:1100,vat:100,exempt:0,taxableSupply:1000,merchantName:'가상 상점'}
  await admin(route,{...personal,kind:'ollama'})
  assert.equal((await admin('/admin/review',{...input,receipt:amounts,erp:amounts})).status,200)
  assert.equal(calls.at(-1).target.origin,'http://127.0.0.1:11434')
  assert.equal(calls.at(-1).init.headers.Authorization,undefined)
  assert.doesNotMatch(calls.at(-1).init.body,/가상 상점/)
  await admin(route,{action:'model',kind:'none'})
  assert.equal((await admin('/admin/review',input)).status,403)
  assert.equal(calls.length,2)
})
test('사내 LLM은 평가 설정을 요구하며 키 적용만으로 호출하지 않는다',async t=>{
  const {admin,calls}=await setup(t,{env:{KHUDDAK_PROFILE:'evaluation',KHUDDAK_FINAL_EVALUATION:'1',KHUDDAK_LLM_BASE_URL:'https://onsite.invalid/v1'}})
  assert.equal((await admin(route,personal)).status,403)
  assert.equal((await admin(route,{...personal,kind:'onsite'})).data.ai.kind,'onsite')
  assert.equal(calls.length,0)
  const money={total:1100,vat:100,exempt:0,taxableSupply:1000}
  const input={manual:true,anonymous:true,receipt:money,erp:money}
  assert.equal((await admin('/onsite/check',{...input,anonymous:false})).status,422)
  assert.equal((await admin('/onsite/check',input)).status,200)
  assert.equal(calls.length,1)
  assert.equal(JSON.parse(calls[0].init.body).model,'qwen3.5:27b')
  assert.equal(calls[0].target.origin,'https://onsite.invalid')
})
test('제출 환경에서는 실제 ERP, 개인 API, 사내 모델 연결을 차단한다',async t=>{
  const {admin,calls}=await setup(t,{env:{KHUDDAK_PROFILE:'submission'}})
  assert.equal((await admin()).data.locked,true)
  for(const body of [connect,{...connect,action:'verify'},personal,{...personal,kind:'onsite'}])assert.equal((await admin(route,body)).status,403)
  assert.equal(calls.length,0)
})

test('리허설 기본값에서 연결 설정 요청은 외부 호출 전에 차단된다',async t=>{
  const {admin,calls}=await setup(t,{env:{KHUDDAK_ADMIN_CONNECTIONS:undefined}})
  assert.equal((await admin()).data.locked,true)
  for(const body of [connect,{...connect,action:'verify'},personal])assert.equal((await admin(route,body)).status,403)
  assert.equal(calls.length,0)
})
test('실서버 검증만 누르면 실제 응답 본문과 키를 보관하지 않고 원래 목록을 유지한다',async t=>{
  const {admin,employee,calls}=await setup(t)
  const probe={action:'verify',key:privateKey}
  assert.equal((await employee(route,probe)).status,403)
  const {data}=await admin(route,probe)
  assert.equal(data.check.verified,true)
  assert.equal(data.check.applied,false)
  assert.equal(data.erp.enabled,false)
  assert.deepEqual(calls.map(c=>c.target.pathname).sort(),['/expense-categories','/org-chart','/projects/search'])
  assert.ok(calls.every(c=>c.init.method==='GET'&&c.init.headers['X-API-Key']===privateKey))
  assert.doesNotMatch(JSON.stringify(data),/가상 사원|파랑팀|교통|모의 프로젝트/)
  assert.equal((await admin()).data.erp.report,undefined)
  assert.equal((await employee('/settings')).data.organization,'synthetic')
  assert.equal((await employee('/lookups/projects/search',{query:'모의'})).status,409)
  assert.equal(calls.length,3)
  await admin(route,connect)
  assert.equal((await admin(route,probe)).data.erp.enabled,true)
  await employee('/lookups/projects/search',{query:'모의'})
  assert.equal(calls.at(-1).init.headers['X-API-Key'],student)
})
