import {useEffect,useRef,useState} from 'react'
import {isSettlementEligibleReceipt,isSettledReceipt,classifyReceiptStatus} from '../../../server/src/settlement-scope.ts'
import {won,type Receipt,type Summary,type Project,type Employee} from './api'
import {Inbox} from './Inbox'
import './finance.css'

export type PersonMode='employeeNo'|'participant'|'member'
export type Extra={status:string;projectId:string;from:string;to:string;mode:PersonMode}
export const initialExtra:Extra={status:'',projectId:'',from:'',to:'',mode:'employeeNo'}
export const states=[['','전체 상태'],['approved','승인 완료'],['pending','승인 대기'],['returned','보완 요청'],
  ['suspect','중복 의심'],['confirmed','중복 확정'],['missingAmount','금액 미확인'],['unsettled','미정산']]
export const exportChoices=[['current','현재 조회 조건'],['approved','승인 완료만'],['unsettled','미정산만'],['all','전체 등록 내역']]
export const projectKey=(id:string|null)=>id??'__unassigned__'
export const moneyOf=(rows:Receipt[],key:'total'|'expenseAmount'='total')=>{
  const known=rows.flatMap(r=>r[key]==null?[]:[r[key] as number])
  return rows.length&&!known.length?'미확인':won(known.reduce((s,n)=>s+n,0))
}
export function queryOf(month:string,department:string,person:string,extra:Extra){
  const q=new URLSearchParams()
  if(!extra.from&&!extra.to)q.set('month',month)
  if(extra.from)q.set('from',extra.from)
  if(extra.to)q.set('to',extra.to)
  if(department)q.set('department',department)
  if(person)q.set(extra.mode,person)
  if(extra.status)q.set('status',extra.status)
  if(extra.projectId)q.set('projectId',extra.projectId)
  return q.toString()
}
export function SearchFilters({extra,patch,person,choose,projects,staff}:{
  extra:Extra;patch:(changes:Partial<Extra>)=>void;person:string;choose:(no:string)=>void
  projects:Project[];staff:Employee[]
}){
  const [project,search]=useState('')
  const [member,find]=useState('')
  const term=(x:string)=>x.trim().toLowerCase().replace(/\s+/g,'')
  const results=projects.filter(p=>term(p.name+p.id).includes(term(project)))
  const people=staff.filter(p=>term(p.name+p.employeeNo+p.department).includes(term(member)))
  return <div className="block">
    <div className="finance-filter">
      <label>프로젝트 검색<input type="search" placeholder="프로젝트명 또는 코드" value={project}
        onChange={e=>search(e.target.value)} onKeyDown={e=>{
          if(e.key==='Enter'&&results.length===1){patch({projectId:results[0].id});search('')}
        }}/></label>
      <label>프로젝트별 조회<select value={extra.projectId} onChange={e=>{patch({projectId:e.target.value});search('')}}>
        <option value="">전체 프로젝트</option><option value="__unassigned__">프로젝트 미지정</option>
        {projects.filter(p=>p.id===extra.projectId||results.includes(p)).map(p=><option key={p.id} value={p.id}>{p.name} · {p.id}</option>)}
      </select></label>
      <label>팀원 검색<input type="search" placeholder="사원명 또는 사번" value={member} onChange={e=>find(e.target.value)}
        onKeyDown={e=>{if(e.key==='Enter'&&people.length===1){choose(people[0].employeeNo);find('')}}}/></label>
      <label>팀원 조회 범위<select value={extra.mode} onChange={e=>patch({mode:e.target.value as PersonMode})}>
        <option value="employeeNo">직접 결제만</option><option value="participant">동반 참여만</option>
        <option value="member">직접 결제와 동반 참여</option>
      </select></label>
      <label>정산 상태<select value={extra.status} onChange={e=>patch({status:e.target.value})}>
        {states.map(([k,label])=><option key={k} value={k}>{label}</option>)}
      </select></label>
      <label>시작일<input type="date" value={extra.from} onChange={e=>patch({from:e.target.value})}/></label>
      <label>종료일<input type="date" value={extra.to} onChange={e=>patch({to:e.target.value})}/></label>
    </div>
    {project.trim()&&<div className="finance-links">{results.slice(0,12).map(p=><button key={p.id} onClick={()=>{patch({projectId:p.id});search('')}}>{p.name} · {p.id}</button>)}{!results.length&&<small>일치하는 프로젝트가 없습니다.</small>}</div>}
    {member.trim()&&<div className="finance-links">{people.slice(0,12).map(p=><button key={p.employeeNo} onClick={()=>{choose(p.employeeNo);find('')}}>{p.name} · {p.employeeNo}</button>)}{!people.length&&<small>일치하는 팀원이 없습니다.</small>}</div>}
    {(extra.from||extra.to)&&<small>지정한 기간의 결제일을 조회합니다. 조회 월을 바꾸면 원래 월 단위로 돌아갑니다.</small>}
    {!person&&extra.mode!=='employeeNo'&&<small>팀원을 먼저 선택하면 해당 사원의 참여 범위를 적용합니다.</small>}
  </div>
}

type SummaryProps={summary:Summary;items:Receipt[];apply:(status:string)=>void;selected:string}
export function Totals({summary,items,apply,selected}:SummaryProps){
  const groups=summary.byStatus
  if(!groups||!summary.settlement||!summary.statusCounts)return null
  const n=summary.statusCounts
  const show=(id:string,label:string,count:number,labelAmount:string,tone='')=>
    <button className={tone} aria-pressed={selected===id} onClick={()=>apply(id===selected?'':id)}>
      <small>{label} · {count}건</small><strong>{labelAmount}</strong>
    </button>
  function group(id:string,label:string,key:string,tone=''){
    const g=groups![key]
    return show(id,label,g.count,g.count>0&&g.missingTotalCount===g.count?'미확인':won(g.totalAmount),tone)
  }
  return <section className="block" aria-label="상태별 정산">
    <div className="finance-heading"><h3>승인과 정산</h3><small>현재 조회 조건 · 상태를 누르면 명세가 바뀝니다.</small></div>
    <div className="finance-grid">
      {show('approved','실제 정산 대상',summary.settlement.receiptCount,won(summary.settlement.totalAmount),'payable')}
      {show('','전체 등록',n.all,moneyOf(items))}
      {group('pending','승인 대기','submitted')}
      {group('returned','보완 요청','returned','exception')}
      {group('suspect','중복 의심','duplicate_suspect','exception')}
      {group('confirmed','중복 확정','duplicate_confirmed')}
      {show('missingAmount','금액 미확인',n.missingAmount,'원본 확인')}
      {show('unsettled','미정산',n.unsettled,moneyOf(items.filter(r=>!isSettledReceipt(r))))}
    </div>
    <p className="finance-hint">승인 완료 {n.approved}건 중 정산 대상의 비용처리액은 {won(summary.settlement.expenseAmount)}입니다. 전체 등록과 미정산에는 중복 검토 건도 표시합니다. 미확인 금액은 더하지 않습니다.</p>
  </section>
}

const names=(r:Receipt)=>[r.employeeName+' ('+r.employeeNo+')',...r.companions.flatMap(c=>c.type==='internal'?[(c.name||'사원')+' ('+c.employeeNo+')']:[])]
const unique=<T,>(items:T[])=>Array.from(new Set(items))
export function Groups({items,summary,project,person,selected}:{
  items:Receipt[];summary:Summary;project:(id:string)=>void;person:(no:string,mode:PersonMode)=>void;selected:string
}){
  const allowed=items.filter(isSettlementEligibleReceipt)
  const payers=new Map<string,{no:string;name:string}>()
  for(const r of allowed){
    payers.set(r.employeeNo,{name:r.employeeName,no:r.employeeNo})
    for(const c of r.companions)if(c.type==='internal')payers.set(c.employeeNo,{no:c.employeeNo,name:c.name??c.employeeNo})
  }
  const rows=Array.from(payers.values()).filter(p=>!selected||selected===p.no)
  return <>
    <details className="finance-fold" open={!!selected||undefined}>
      <summary>팀원별 직접 결제와 동반 참여 · {rows.length}명</summary>
      <div className="finance-groups">{rows.map(p=>{
        const own=allowed.filter(r=>r.employeeNo===p.no)
        const joined=allowed.filter(r=>r.companions.some(c=>c.type==='internal'&&c.employeeNo===p.no))
        return <article className="finance-tile" key={p.no}>
          <b>{p.name} · {p.no}</b>
          <button className="link" onClick={()=>person(p.no,'employeeNo')}>직접 결제 {own.length}건 · {moneyOf(own)}</button>
          <button className="link" onClick={()=>person(p.no,'participant')}>동반 참여 {joined.length}건</button>
          <small>승인 {moneyOf(own.filter(isSettledReceipt))} · 대기 {moneyOf(own.filter(r=>classifyReceiptStatus(r)==='submitted'))} · 보완 {own.filter(r=>r.workflow?.state==='returned').length}건</small>
        </article>
      })}</div>
    </details>
    <details className="finance-fold">
      <summary>프로젝트별 지출과 참여 사원 · {summary.byProject?.length??0}개</summary>
      <div className="finance-groups">{summary.byProject?.map(p=>{
        const all=allowed.filter(r=>r.projectId===p.projectId)
        return <article className="finance-tile" key={projectKey(p.projectId)}>
          <button className="link" onClick={()=>project(projectKey(p.projectId))}>{p.projectName} · {p.count}건</button>
          <strong>결제 {moneyOf(all)} · 비용 {moneyOf(all,'expenseAmount')}</strong>
          <small>승인 {moneyOf(all.filter(isSettledReceipt))} · 대기 {moneyOf(all.filter(r=>classifyReceiptStatus(r)==='submitted'))}</small>
          <small>참여 사원 · {unique(all.flatMap(names)).join(', ')}</small>
        </article>
      })}</div>
    </details>
  </>
}

export function ReceiptReview({row,close}:{row:Receipt;close:(changed:boolean)=>void}){
  const dialog=useRef<HTMLDialogElement>(null)
  const changed=useRef(false)
  useEffect(()=>{const el=dialog.current;el?.showModal();return ()=>{el?.close()}},[])
  return <dialog className="finance-detail" ref={dialog} aria-label="영수증 상세 검수"
    onCancel={e=>{e.preventDefault();close(changed.current)}}>
    <div className="finance-heading"><h2>영수증 상세</h2><button className="btn" onClick={()=>close(changed.current)}>명세로 돌아가기</button></div>
    <Inbox month={row.paidOn!.slice(0,7)} setMonth={()=>{}} target={row.id} onChange={()=>{changed.current=true}}/>
  </dialog>
}
