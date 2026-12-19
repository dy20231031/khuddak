import {createHash} from 'node:crypto'
import {ValidationError} from '../server/src/domain.ts'
import {createCatalogTransport} from '../server/src/catalog-transport.ts'
import type {Account, Employee, LookupCatalog, Project} from '../server/src/lookup.ts'

type Row=Record<string,unknown>
type Check={ok:boolean;http?:number;ms:number;count?:number;message?:string}
type Report={organization:Check;projects:Check;accounts:Check}
const digest=(text:string)=>createHash('sha256').update(text).digest('hex')
// Pin the organizer's origin without publishing its address. Only the operator can rotate it.
const eventOrigin='18b8cb60c64a6ed14bac1256064765f1d13f1e1b8023038475d6a95b9ef0f18d'
function origin(input:unknown,approved?:string){
  if(typeof input==='string' && /^https:\/\/[^/?#@\\\s]+(?:\/docs)?\/?$/.test(input.trim())){
    try{
      const address=new URL(input.trim()).origin
      if(approved ? address===approved.replace(/\/$/,'') : digest(address)===eventOrigin)return address
    }catch{}
  }
  throw new ValidationError(422,'ORIGIN_INVALID','주최 측이 지정한 ERP 기본 주소를 확인하세요.')
}
export function secret(value:unknown){
  if(typeof value!=='string'||!/^[!-~]{1,1024}$/.test(value.trim()))
    throw new ValidationError(422,'KEY_INVALID','키 값만 입력하세요. 헤더 이름과 공백은 제외하세요.')
  return value.trim()
}
function invalid():never{throw new Error('SCHEMA')}
function row(value:unknown):Row{
  if(!value||typeof value!=='object'||Array.isArray(value))invalid()
  return value as Row
}
function first(item:Row,fields:string[]){
  for(const field of fields)if(Object.hasOwn(item,field)&&item[field]!=null)return item[field]
}
function list(input:unknown,fields:string[],depth=0):unknown[]{
  if(Array.isArray(input))return input
  if(depth>3)invalid()
  return list(first(row(input),fields),fields,depth+1)
}
function label(input:unknown,max=150){
  if(typeof input!=='string'&&!Number.isSafeInteger(input))invalid()
  const text=String(input).trim()
  if(!text||text.length>max||/[\x00-\x1f]/.test(text))invalid()
  return text
}
function unique<T>(items:T[],id:(x:T)=>string){
  if(new Set(items.map(id)).size!==items.length)invalid()
  return items
}
export function employees(input:unknown):Employee[]{
  const result:Employee[]=[]
  const staffFields=['employees','members','staff','employee_names','employeeNames','people','직원']
  const groupFields=['children','departments','sub_departments','subDepartments','sub_depts','teams','하위부서']
  function visit(value:unknown,path:string[],depth:number){
    if(depth>24)invalid()
    if(Array.isArray(value)){for(const child of value)visit(child,path,depth+1);return}
    const item=row(value)
    const name=first(item,['department_name','departmentName','dept_name','deptName','DeptName','department','dept','name','부서명'])
    const next=name==null?path:[...path,label(name)]
    const members=first(item,staffFields)
    const children=first(item,[...groupFields,'org_chart','orgChart','tree','data','items','organization','root'])
    if(members==null&&children==null)invalid()
    if(members!=null){
      if(!Array.isArray(members)||!next.length)invalid()
      for(const member of members){
        const person=typeof member==='string'?{name:member}:row(member)
        // The organizer's /org-chart returns DeptName/children and employees:[{EmpName}].
        const name=label(first(person,['name','employee_name','employeeName','EmpName','이름']))
        const department=next.join(' / ')
        const ref=first(person,['employeeNo','employee_no','id','emp_no'])
        // Directory IDs are only for selecting companions. Never provision login identities.
        const id=digest(JSON.stringify([next,name,ref==null?null:label(ref)]))
        result.push({employeeNo:'DIR-'+id.slice(0,24),name,department})
      }
    }
    if(children!=null)visit(children,next,depth+1)
  }
  visit(input,[],0)
  if(!result.length)invalid()
  return unique(result,e=>e.employeeNo)
}
export function projects(input:unknown):Project[]{
  const items=list(input,['projects','items','results','data'])
  if(items.length>10)invalid()
  return unique(items.map(value=>{
    const p=row(value)
    const id=label(first(p,['PJTNo','pjtNo','PJT_NO','project_no','projectNo','project_number','projectNumber','project_id','projectId','project_code','projectCode','project_num','prj_no','number','code','id','프로젝트번호']),64)
    const name=label(first(p,['PJTName','pjtName','PJT_NAME','project_name','projectName','prj_name','name','title','프로젝트명']))
    // The organizer's /projects/search returns ISComplete as "0"/"1".
    const complete=first(p,['ISComplete','isComplete','is_complete','completed','complete'])
    const active=complete==null
      ? p.active!==false && p.is_active!==false && p.isActive!==false
      : !['1','y','yes','true','complete','completed','done','완료'].includes(String(complete).trim().toLowerCase())
    return {id,name,active}
  }),p=>p.id)
}
export function accounts(input:unknown):Account[]{
  const items=list(input,['expense_categories','expenseCategories','accounts','categories','items','results','data'])
  if(!items.length)invalid()
  return unique(items.map(value=>{
    const a=row(value)
    const name=label(first(a,['account_name','accountName','category_name','categoryName','name','category','account','계정명','계정과목']))
    const account=label(first(a,['account_code','accountCode','category_code','code','id','account'])??name,64)
    const subs=first(a,['sub_accounts','subAccounts','subaccounts','sub_categories','subcategories','subCategories','details','detail_accounts','sub_items','subitems','children','items','세부계정','계정세목'])
    if(!Array.isArray(subs))invalid()
    const subAccounts=unique(subs.map(value=>{
      const s=typeof value==='string'?{name:value}:row(value)
      const name=label(first(s,['sub_account_name','subAccountName','subcategory_name','name','sub_account','subAccount','세목명']))
      return {name,subAccount:label(first(s,['sub_account_code','subAccountCode','code','id','subAccount','sub_account'])??name,64)}
    }),s=>s.subAccount)
    return {name,account,subAccounts}
  }),a=>a.account)
}
type Active={api:ReturnType<typeof createCatalogTransport>;staff:Employee[];accounts:Account[];projects:Map<string,Project>;report:Report}
export function erpCatalog(base:LookupCatalog,env:NodeJS.ProcessEnv,send:typeof fetch){
  let active:Active|undefined
  let busy=false
  const lookup:LookupCatalog={
    ...base,
    get source(){return active?'erp':base.source},
    listEmployees(q){
      if(!active)return base.listEmployees(q)
      const term=q?.trim().toLowerCase()
      if(!term)return []
      return active.staff.filter(p=>(p.name+' '+p.department).toLowerCase().includes(term)).slice(0,10)
    },
    findEmployee(no){return base.findEmployee(no)??active?.staff.find(e=>e.employeeNo===no)??null},
    listProjects(q){return active?[...active.projects.values()]:base.listProjects(q)},
    findProject(id){return active?active.projects.get(id)??null:base.findProject(id)},
    listAccounts(){return active?.accounts??base.listAccounts()},
    hasAccount(code,sub){
      return active?active.accounts.some(a=>a.account===code&&a.subAccounts.some(s=>s.subAccount===sub)):base.hasAccount(code,sub)
    },
    confirmedExpenseCategory(code){
      if(!active)return base.confirmedExpenseCategory?.(code)??null
      const name=active.accounts.find(a=>a.account===code)?.name
      const match=base.listAccounts().filter(a=>a.name===name)
      return match.length===1?base.confirmedExpenseCategory?.(match[0].account)??null:null
    },
  }
  async function connect(input:Row,authorize:()=>void,verifyOnly=false){
    if(busy)throw new ValidationError(409,'BUSY','ERP 연결을 확인하고 있습니다.')
    const baseUrl=origin(env.KHUDDAK_ERP_BASE_URL||input.address,env.KHUDDAK_ERP_BASE_URL)
    const apiKey=secret(input.key)
    const query=typeof input.query==='string'&&input.query.trim()?input.query.trim():'테스트'
    if(query.includes(apiKey))throw new ValidationError(422,'QUERY','검색어에서 키 값을 지워 주세요.')
    if([...query].length<2||[...query].length>50)throw new ValidationError(422,'QUERY','검색어를 2~50자로 입력하세요.')
    const statuses=new Map<string,number>()
    const api=createCatalogTransport({baseUrl,apiKey,send:async(url,init)=>{
      const response=await send(url,init)
      statuses.set(new URL(String(url)).pathname,response.status)
      return response
    }})
    async function probe<T>(path:string,read:()=>Promise<unknown>,parse:(data:unknown)=>T[]):Promise<[Check,T[]|null]>{
      const start=Date.now()
      let http:number|undefined
      try{
        const data=await read()
        http=statuses.get(path)
        const items=parse(data)
        return [{ok:true,ms:Date.now()-start,http,count:items.length},items]
      }catch(error){
        const e=error as {status?:number;code?:string}
        http=http??e.status??statuses.get(path)
        const message=http===401||http===403?'키 또는 권한 확인':http&&http>=200&&http<300?'응답 형식 확인':e.code==='TIMEOUT'?'응답 시간 초과':'연결 확인 필요'
        return [{ok:false,http,ms:Date.now()-start,message},null]
      }
    }
    busy=true
    try{
      const [[organization,staff],[projectCheck,found],[accountCheck,categories]]=await Promise.all([
        probe('/org-chart',api.organization,employees),
        probe('/projects/search',()=>api.projects(query,1),projects),
        probe('/expense-categories',api.categories,accounts)
      ])
      authorize()
      const report={organization,projects:projectCheck,accounts:accountCheck}
      // A probe never replaces an active catalog or retains its candidate credentials.
      if(verifyOnly||!staff||!found||!categories)
        return {report,applied:false,verified:!!(staff&&found&&categories)}
      active={staff,api,accounts:categories,projects:new Map(found.filter(p=>p.active).map(p=>[p.id,p])),report}
      return {report,applied:true,verified:true}
    }finally{busy=false}
  }
  async function search(query:string,authorize:()=>void){
    const session=active
    if(!session)throw new ValidationError(409,'OFFLINE','ERP 연결이 해제되었습니다. 목록을 다시 여세요.')
    if([...query.trim()].length<2||[...query.trim()].length>50)throw new ValidationError(422,'QUERY','검색어를 2~50자로 입력하세요.')
    let values:Project[]
    try{values=projects(await session.api.projects(query,10)).filter(p=>p.active)}
    catch{throw new ValidationError(502,'PROJECTS','ERP 프로젝트 조회에 실패했습니다. 관리자에게 연결 확인을 요청하세요.')}
    authorize()
    if(active!==session)throw new ValidationError(409,'CHANGED','ERP 설정이 변경되었습니다. 다시 조회하세요.')
    for(const item of values)session.projects.set(item.id,item)
    return values
  }
  return {lookup,connect,search,describe:()=>({enabled:!!active,preset:!!env.KHUDDAK_ERP_BASE_URL,report:active?.report}),
    clear(){if(busy)throw new ValidationError(409,'BUSY','검사가 끝난 후 해제하세요.');active=undefined}}
}
