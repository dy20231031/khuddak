import type {IncomingMessage,ServerResponse} from 'node:http'
import {normalizeEmployeeNo,ValidationError} from '../server/src/domain.ts'
import type {LookupCatalog} from '../server/src/lookup.ts'
import type {SqliteStore} from '../server/src/store.ts'
import type {EnswerContext,EnswerDataAccess,EnswerErpSummary,EnswerScope} from '../server/src/enswer/index.ts'
import {jsonBody,reply,type Identity} from './session.ts'

type Thread={context?:EnswerContext; touched:number; pending:boolean}
const fields=['total','matched','mismatch','needsReview','confirmed','unreviewed'] as const
const invalid=()=>new ValidationError(422,'ENSWER_INPUT','질문 또는 대화 정보를 확인하세요.')
const owns=(body:object,key:string)=>Object.prototype.hasOwnProperty.call(body,key)

// ERP reconciliation is performed in the administrator's browser. Use only the
// current counts in this response. Never save them as ledger or approval data.
function readSummary(raw:unknown):EnswerErpSummary|null{
  if(raw==null)return null
  if(typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==fields.length)throw invalid()
  const summary=raw as Required<EnswerErpSummary>
  if(fields.some(k=>!owns(raw,k)||!Number.isSafeInteger(summary[k])||summary[k]<0||summary[k]>1_000_000) ||
    summary.total!==summary.matched+summary.mismatch+summary.needsReview ||
    summary.total!==summary.confirmed+summary.unreviewed)throw invalid()
  return summary.total?summary:null
}

export function enswerData(user:Identity,store:SqliteStore,lookup:LookupCatalog,erp:EnswerErpSummary|null):EnswerDataAccess {
  const own=user.role==='employee'?normalizeEmployeeNo(user.employeeNo):null
  return {
    listReceipts(filters={}){
      const employeeNo=filters.employeeNo?normalizeEmployeeNo(filters.employeeNo):null
      if(own&&employeeNo&&own!==employeeNo)return []
      const rows=store.listReceipts({month:filters.month??null,employeeNo:own??employeeNo,department:filters.department??null})
      return rows.filter(r=>(!own||r.employeeNormalized===own)&&r.duplicateState!=='suspect'&&r.settlementEligible!==false).map(r=>({
        id:r.id,employeeNo:r.employeeNo,employeeName:r.employeeName,department:r.department,
        paidOn:r.paidOn,projectId:r.projectId,projectName:r.projectId?lookup.findProject(r.projectId)?.name??r.projectId:'프로젝트 미지정',
        purposeAccount:r.purposeAccount,settlementEligible:r.settlementEligible,
        duplicateState:r.duplicateState,duplicateResolution:r.duplicateResolution,
        total:r.total,taxableSupply:r.taxableSupply,exempt:r.exempt,vat:r.vat,expenseAmount:r.expenseAmount,
        workflow:{state:r.workflow.state}
      }))
    },
    listEmployees(){
      return (user.role==='employee'?[user]:lookup.listEmployees()).map(({employeeNo,name,department})=>({employeeNo,name,department}))
    },
    listProjects(){
      return lookup.listProjects().filter(p=>p.active).map(({id,name})=>({id,name}))
    },
    erpSummary:()=>user.role==='admin'?erp:null
  }
}

export function enswerEndpoint(enabled:boolean,lookup:LookupCatalog,scope:(req:IncomingMessage)=>Identity){
  // Each login creates a fresh identity object. A logout or expiry releases all
  // of that session's contexts. No question text, raw receipts or messages here.
  const sessions=new WeakMap<Identity,Map<string,Thread>>()
  return async function answer(req:IncomingMessage,res:ServerResponse,store:SqliteStore){
    const user=scope(req)
    if(!enabled)throw new ValidationError(404,'ENSWER_OFF','엔서가 꺼져 있습니다.')
    if(req.method!=='POST'&&req.method!=='DELETE')throw new ValidationError(405,'METHOD','지원하지 않는 요청입니다.')
    const body=await jsonBody(req,4096)
    if(scope(req)!==user)throw new ValidationError(401,'AUTH','다시 로그인하세요.')
    if(Object.keys(body).some(k=>!['conversation','question','erp'].includes(k)))throw invalid()
    const id=body.conversation??'default'
    if(typeof id!=='string'||(id!=='default'&&!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)))throw invalid()
    if(user.role!=='admin'&&owns(body,'erp'))throw new ValidationError(403,'ADMIN','관리자 대조 결과는 사원에게 제공하지 않습니다.')
    const threads=sessions.get(user)??new Map<string,Thread>()
    if(req.method==='DELETE'){
      threads.delete(id)
      return reply(res,{cleared:true})
    }
    const question=typeof body.question==='string'?body.question.trim():''
    if(!question||Array.from(question).length>500)throw invalid()
    const erp=readSummary(body.erp)
    const now=Date.now()
    for(const [key,value] of threads)if(now-value.touched>30*60*1000)threads.delete(key)
    if(threads.get(id)?.pending)throw new ValidationError(409,'ENSWER_BUSY','이전 질문의 답변을 기다려 주세요.')
    if(!threads.has(id)&&threads.size>=8){
      const next=[...threads].find(([,t])=>!t.pending)
      if(!next)throw new ValidationError(429,'ENSWER_BUSY','잠시 후 다시 질문해 주세요.')
      threads.delete(next[0])
    }
    const thread:Thread={context:threads.get(id)?.context,touched:now,pending:true}
    threads.delete(id)
    threads.set(id,thread)
    sessions.set(user,threads)
    try{
      const role:EnswerScope=user.role==='admin'?{role:'admin'}:{role:'employee',employeeNo:user.employeeNo}
      const {askEnswer}=await import('../server/src/enswer/index.ts')
      scope(req)
      const result=await askEnswer({question,scope:role,data:enswerData(user,store,lookup,erp),context:thread.context})
      if(scope(req)!==user||threads.get(id)!==thread)throw new ValidationError(409,'ENSWER_RESET','새 대화에서 질문해 주세요.')
      if(result.context&&result.kind!=='error')thread.context=result.context
      const {kind,intent,answer,suggestions,cards,tables}=result
      return reply(res,{kind,intent,answer,suggestions,cards,tables,
        ...(user.role==='admin'&&erp&&result.facts&&typeof result.facts==='object'&&'erp' in result.facts?{facts:{erp}}:{})})
    }catch(e){
      if(e instanceof ValidationError)throw e
      throw new ValidationError(503,'ENSWER_UNAVAILABLE','엔서에 연결하지 못했습니다. 다른 업무는 계속할 수 있습니다.')
    }finally{
      thread.pending=false
    }
  }
}
