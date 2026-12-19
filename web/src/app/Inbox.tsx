import {OpenRow} from './BuroList'
import {useEffect,useRef,useState} from 'react'
import {api,post,reason,stateNames,stateName,won,type Account,type Project,type Receipt,type Workflow} from './api'
import {Alert,Flag,Icon,Month} from './common'
import {WorkflowLog} from './WorkflowLog'
import {OriginalViewer} from './OriginalViewer'
import {checkSettlement,reviewNotice} from '../../../integration/settlement.ts'
import {matchesSettlementStatus} from '../../../server/src/settlement-scope.ts'
import './finance.css'

export type InboxFilter=Workflow['state']|'all'|'suspect'|'confirmed'|'missingAmount'|'resubmitted'|'first'
const byText=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/[\s-]+/g,'')
export function submittedAgain(r:Receipt){
  return matchesSettlementStatus(r,'submitted')&&(r.workflow?.version??1)>1
}
function includesState(r:Receipt,filter:InboxFilter){
  if(filter==='resubmitted')return submittedAgain(r)
  if(filter==='first')return matchesSettlementStatus(r,'submitted')&&!submittedAgain(r)
  return matchesSettlementStatus(r,filter)
}
const fresh={project:'',account:'',from:'',to:'',sort:'default',mode:'member'}
export function Inbox({month,setMonth,target,onChange,initialFilter='all'}:{
  month:string;setMonth:(value:string)=>void;target?:string;onChange?:()=>void;initialFilter?:InboxFilter
}){
  const [records,setRecords]=useState<Receipt[]>([])
  const [lookups,list]=useState<{accounts:Account[];projects:Project[]}>({accounts:[],projects:[]})
  const [message,inform]=useState(''),[error,alert]=useState('')
  const [readError,readFailed]=useState('')
  const [loading,load]=useState(true),[busy,lock]=useState(false)
  const [filter,setFilter]=useState<InboxFilter>(initialFilter)
  const [criteria,change]=useState(fresh)
  const {project,account:category,from,to,sort,mode}=criteria
  const apply=(changes:Partial<typeof fresh>)=>change(prev=>({...prev,...changes}))
  const [query,search]=useState(''),[department,setDepartment]=useState('')
  const [chosen,pick]=useState(''),[note,write]=useState('')
  const [refresh,reload]=useState(0)
  const [version,keep]=useState<number>()
  const generation=useRef(0)
  const visible=records.filter(r=>{
    if(department&&r.department!==department||!includesState(r,filter))return false
    if(project&&(r.projectId??'__unassigned__')!==project||category&&r.purposeAccount!==category)return false
    if(from&&(!r.paidOn||r.paidOn<from)||to&&(!r.paidOn||r.paidOn>to))return false
    const terms=[r.employeeNo,r.employeeName,r.department,r.merchantName,r.approvalNo,
      r.projectId,lookups.projects.find(p=>p.id===r.projectId)?.name]
    const joined=r.companions.flatMap(c=>c.type==='internal'?[c.employeeNo,c.name,c.department]:[c.name])
    const fields=mode==='payer'?terms:mode==='companion'?joined:terms.concat(joined)
    return !query.trim()||fields.some(value=>value&&byText(value).includes(byText(query)))
  })
  if(sort!=='default')visible.sort((a,b)=>{
    if(sort==='high'||sort==='low'){
      if(a.total==null||b.total==null)return Number(a.total==null)-Number(b.total==null)
      return (a.total-b.total)*(sort==='high'?-1:1)
    }
    if(sort==='old'||sort==='new')return (a.paidOn??'').localeCompare(b.paidOn??'')*(sort==='old'?1:-1)
    return Number(matchesSettlementStatus(b,sort))-Number(matchesSettlementStatus(a,sort))
  })
  const count=[query.trim(),department,filter!=='all',project,category,from,to,sort!=='default',mode!=='member'].filter(Boolean).length
  const row=target?records.find(r=>r.id===target):visible.find(r=>r.id===chosen)??visible[0]
  const state=row?.workflow?.state
  const check=row&&checkSettlement(row)
  const [verified,verify]=useState('')
  const revision=row?.id+'@'+row?.workflow?.version
  const canApprove=!!check&&!check.blocked&&row.duplicateState!=='suspect'&&(!check.needsReview||verified===revision)
  const account=lookups.accounts.find(a=>a.account===row?.purposeAccount)
  useEffect(()=>{
    Promise.all([api<{items:Account[]}>('/lookups/accounts'),api<{items:Project[]}>('/lookups/projects')])
      .then(([a,p])=>list({accounts:a.items,projects:p.items})).catch(()=>alert('계정과 프로젝트 명칭을 조회하지 못했습니다.'))
  },[])
  useEffect(()=>{
    let active=true
    readFailed('')
    if(from&&to&&from>to){load(false);return}
    const read=async()=>{
      if(document.hidden)return
      const key=++generation.current
      try{
        const period=new URLSearchParams()
        if(!from&&!to)period.set('month',month)
        if(from)period.set('from',from)
        if(to)period.set('to',to)
        const result=await api<{items:Receipt[]}>('/receipts?'+period.toString())
        if(active&&key===generation.current){setRecords(result.items);readFailed('')}
      }catch(e){if(active&&key===generation.current)readFailed(reason(e))}
      finally{if(active)load(false)}
    }
    void read()
    const timer=setInterval(read,12000)
    window.addEventListener('focus',read)
    return ()=>{active=false;clearInterval(timer);window.removeEventListener('focus',read)}
  },[month,refresh,from,to])
  useEffect(()=>{write('');keep(undefined);verify('')},[row?.id])
  function sync(){
    alert('');inform('');reload(n=>n+1)
  }
  async function resolveCopy(resolution:'distinct'|'duplicate'){
    if(!row?.workflow||busy||row.duplicateState!=='suspect')return
    if(!confirm(resolution==='distinct'?'원본과 거래 내역을 대조해 별도 결제로 확인했나요? 승인 단계는 따로 진행됩니다.':'중복 영수증으로 확정하고 정산에서 제외할까요?'))return
    lock(true);alert('');inform('');generation.current++
    try{
      const {receipt}=await api<{receipt:Receipt}>('/receipts/'+row.id+'/duplicate-resolution',post({resolution,version:row.workflow.version}))
      generation.current++
      setRecords(value=>value.map(r=>r.id===receipt.id?receipt:r))
      inform(resolution==='distinct'?'별도 거래로 확인했습니다. 승인 여부를 검토하세요.':'중복 확정으로 정산에서 제외했습니다.')
      onChange?.()
      verify('');keep(undefined)
    }catch(e){alert(reason(e));reload(x=>x+1)}
    finally{lock(false)}
  }
  async function act(action:'approve'|'return'){
    if(!row?.workflow||busy)return
    if(action==='approve'&&!canApprove)return
    if(action==='return'&&!note.trim()){alert('보완할 내용을 작성해 주세요.');return}
    lock(true);alert('');inform('');generation.current++
    try{
      const {receipt}=await api<{receipt:Receipt}>('/receipts/'+row.id+'/decision',post({
        action,version:version??row.workflow.version,...(action==='return'?{reason:note.trim()}:check?.needsReview?{amountsReviewed:true}:{})
      }))
      generation.current++
      setRecords(value=>value.map(r=>r.id===receipt.id?receipt:r))
      inform(action==='return'?'사원에게 보완을 요청했습니다.':'영수증을 승인했습니다.')
      onChange?.()
      write('');keep(undefined)
    }catch(e){alert(reason(e));reload(x=>x+1)}
    finally{lock(false)}
  }
  return <section className="block">
    {!target&&<>
    <div className="section-title">
      <h2>사원 제출 내역</h2><div className="actions"><Month month={month} set={value=>{
        setMonth(value);setRecords([]);change(fresh);setDepartment('');search('');pick('');load(true);sync()
      }}/><button className="link" disabled={busy} onClick={sync}><Icon name="reset"/>다시 조회</button></div>
    </div>
    <div className="panel inbox-tools">
      <input type="search" placeholder="이름, 사번, 거래처, 승인번호, 프로젝트" aria-label="사원 제출 내역 검색" value={query} onChange={e=>search(e.target.value)}/>
      <select aria-label="소속 부서" value={department} onChange={e=>setDepartment(e.target.value)}>
        <option value="">전체 부서</option>{Array.from(new Set(records.map(r=>r.department))).map(d=><option key={d}>{d}</option>)}
      </select>
      <select aria-label="승인 상태" value={filter} onChange={e=>setFilter(e.target.value as typeof filter)}>
        <option value="all">전체 상태</option>{Object.entries({...stateNames,suspect:'중복 의심',confirmed:'중복 확정',missingAmount:'금액 미확인',first:'신규 제출',resubmitted:'수정 후 제출'}).map(([key,label])=><option value={key} key={key}>{label} · {records.filter(r=>includesState(r,key as InboxFilter)).length}건</option>)}
      </select>
    </div>
    <div className="finance-filter">
      <label>검색 대상<select value={mode} onChange={e=>apply({mode:e.target.value})}>
        <option value="member">결제자와 동반자 포함</option><option value="payer">결제자 기준</option><option value="companion">동반자만</option>
      </select></label>
      <label>제출함 정렬<select value={sort} onChange={e=>apply({sort:e.target.value})}>
        {Object.entries({default:'기본 순서',new:'최신순',old:'오래된 순',high:'결제금액 높은 순',low:'결제금액 낮은 순',submitted:'승인 대기 우선',returned:'보완 요청 우선',suspect:'중복 의심 우선'}).map(([k,label])=><option value={k} key={k}>{label}</option>)}
      </select></label>
      <label>프로젝트<select value={project} onChange={e=>apply({project:e.target.value})}><option value="">전체 프로젝트</option>
        <option value="__unassigned__">프로젝트 미지정</option>{lookups.projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
      </select></label>
      <label>계정과목<select value={category} onChange={e=>apply({account:e.target.value})}><option value="">전체 계정과목</option>
        {lookups.accounts.map(a=><option key={a.account} value={a.account}>{a.name}</option>)}
      </select></label>
      <label>시작일<input type="date" value={from} onChange={e=>{setRecords([]);apply({from:e.target.value})}}/></label>
      <label>종료일<input type="date" value={to} onChange={e=>{setRecords([]);apply({to:e.target.value})}}/></label>
    </div>
    <div className="finance-heading">
      <small>{from||to?(from||'처음')+' ~ '+(to||'현재'):month} · 적용 조건 {count}개 · 결과 {visible.length}건</small>
      <button className="link" onClick={()=>{if(from||to)setRecords([]);change(fresh);setFilter('all');setDepartment('');search('');pick('');sync()}}>필터 초기화</button>
    </div>
    {from&&to&&from>to&&<Alert>시작일은 종료일보다 늦을 수 없습니다.</Alert>}
    </>}
    <Alert>{readError}</Alert><Alert>{error}</Alert><Alert ok>{message}</Alert>
    {!row?<div className="panel empty"><Icon name="empty"/>{loading?'제출 내역을 조회하고 있습니다.':'조건에 맞는 제출 내역이 없습니다.'}</div>:<div className="review-grid">
      {!target&&<section className="panel queue block"><h3>제출 내역 {visible.length}건</h3>
        <div className="buro queue-items">
          {visible.map(r=><OpenRow key={r.id} disabled={busy} selected={row.id===r.id}
            title={r.merchantName} subtitle={r.employeeName+' · '+(r.paidOn?.replaceAll('-','.')??'—')+' · '+r.department}
            value={won(r.total)} status={r.duplicateResolution==='duplicate'?'중복 확정':r.duplicateState==='suspect'?'중복 의심':checkSettlement(r).blocked?'검산·보완 필요':stateName(r)} icon="receipt_long"
            tone={checkSettlement(r).blocked?0:r.workflow?.state==='approved'?2:r.workflow?.state==='returned'?0:1}
            action={()=>{pick(r.id);inform('');alert('')}}/>)}
        </div>
      </section>}
      <section className="panel block">
        <div className="section-title"><h2>{row.merchantName}</h2><Flag value={stateName(row)}/></div>
        {row.duplicateState==='suspect'&&<div role="alert" className="review-partial">
          {row.duplicateResolution==='duplicate'?<b>중복 확정 · 정산 제외</b>:<>
            <b>중복 의심 · 정산 제외</b><p>승인번호, 결제일, 금액과 원본을 대조하세요. 근거가 부족하면 사원에게 보완을 요청하세요.</p>
            {records.filter(r=>r.id!==row.id&&(r.id===row.duplicateOf||r.businessNo===row.businessNo&&(
              row.approvalNo&&r.approvalNo===row.approvalNo||r.paidOn===row.paidOn&&row.total===r.total))).map(r=>
              <p key={r.id}>비교 거래 · {r.employeeName} · {r.paidOn} · {r.approvalNo??'승인번호 미확인'} · {won(r.total)}</p>)}
            <div className="actions"><button className="btn" disabled={busy} onClick={()=>resolveCopy('distinct')}>별도 거래 확인</button>
              <button className="btn" disabled={busy} onClick={()=>resolveCopy('duplicate')}>중복 확정</button></div></>}
        </div>}
        {row.duplicateResolution==='distinct'&&<p className="hint">관리자가 별도 거래로 확인했습니다.</p>}
        <div className="sources"><div><small>제출자</small><strong>{row.employeeName} · {row.employeeNo}</strong>{row.department}</div>
          <div><small>결제일 · 승인번호</small><strong>{row.paidOn} · {row.approvalNo??'미확인'}</strong>사업자 {row.businessNo}</div></div>
        <dl className="receipt-data">
          {[
            ['총액',won(row.total)],['비용처리 금액',won(row.expenseAmount)],['과세 공급가액',won(row.taxableSupply)],
            ['면세 금액',won(row.exempt)],['부가세',won(row.vat)],['동반 인원',row.totalCompanions+'명'],
            ['계정과목',account?.name??row.purposeAccount],['계정세목',account?.subAccounts.find(s=>s.subAccount===row.purposeSubAccount)?.name??row.purposeSubAccount],
            ['프로젝트',lookups.projects.find(p=>p.id===row.projectId)?.name??row.projectId]
          ].map(([title,value],i)=><div key={title} className={check?.conflict&&i<5||value==null||value==='미확인'&&[0,4].includes(i)?'amount-error':undefined}><dt>{title}</dt><dd>{value??'미선택'}</dd></div>)}
        </dl>
        {row.companions.length>0&&<ul className="participant-list" aria-label="동반자 명단">
          {row.companions.map((c,i)=><li key={i}>{c.type==='internal'?<>
            <small>내부</small><b>{c.name||'사원'} · {c.employeeNo}</b><small>{c.department}</small>
          </>:<><small>외부</small><b>{c.name}</b></>}</li>)}
        </ul>}
        {row.workflow?.updatedAt&&<small>최근 변경 · {new Date(row.workflow.updatedAt).toLocaleString('ko-KR')}</small>}
        {check?.blocked&&<div role="alert" className="settlement-error"><b>승인 불가 · 사원에게 보완을 요청하세요.</b>
          {check.issues.map(x=><p key={x}>{x}</p>)}
          {state!=='returned'&&<button className="link" onClick={()=>{write(check.issues.join(' / ')+' · 원본과 사용 정보를 확인해 주세요.');keep(row.workflow?.version)}}>보완 사유에 넣기</button>}
        </div>}
        {row.image&&<details key={row.id}><summary>첨부 사진 보기</summary><OriginalViewer src={row.image.url} title={row.merchantName+' · '+row.paidOn}/><img className="inbox-photo" alt="사원 제출 사진" loading="lazy" src={row.image.url}/></details>}
        {state==='returned'?<><Alert>보완 요청 · {row.workflow?.reason}</Alert><small>사원이 다시 제출하면 승인할 수 있습니다.</small></>:<>
          {state==='submitted'&&check?.needsReview&&<div className="review-partial">
            <p>{reviewNotice}</p>
            <label className="check"><input type="checkbox" checked={verified===revision} onChange={e=>verify(e.target.checked?revision:'')}/>구성 미표시 원본의 총액과 부가세를 직접 확인했습니다.</label>
          </div>}
          <label>보완 사유<textarea value={note} maxLength={300} placeholder="사원이 수정할 내용만 적어 주세요." onChange={e=>{
            if(!note)keep(row.workflow?.version)
            if(!e.target.value)keep(undefined)
            write(e.target.value)
          }}/></label>
          {version&&version!==row.workflow?.version&&<Alert>입력 중에 사원이 내역을 변경했습니다. 최신 금액과 사유를 다시 확인하세요.</Alert>}
          <div className="actions between">
            <button className="btn" disabled={busy||!note.trim()||!!version&&version!==row.workflow?.version} onClick={()=>act('return')}>보완 요청 보내기</button>
            {version&&version!==row.workflow?.version&&<button className="btn" onClick={()=>keep(row.workflow?.version)}>변경 내역 확인</button>}
            {state==='submitted'&&<button className="btn primary" disabled={!canApprove||busy||!!note.trim()} onClick={()=>act('approve')}><Icon name="check"/>영수증 승인</button>}
          </div>
        </>}
        <WorkflowLog receipt={row}/>
      </section>
    </div>}
  </section>
}
