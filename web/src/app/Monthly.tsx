import {useEffect,useRef,useState} from 'react'
import {api,monthNow,reason,stateName,won,type Aggregate,type Receipt,type Summary,type Employee,type Project} from './api'
import {initialExtra,queryOf,exportChoices,SearchFilters,Totals,Groups,ReceiptReview,type PersonMode,type Extra} from './FinanceViews'
import {Alert,Exports,Flag,Icon,Month} from './common'
import './monthly.css'
import {isSettlementEligibleReceipt} from '../../../server/src/settlement-scope.ts'

type Scope={department:string;employeeNo:string;reveal:boolean;extra:Extra}
type Data={summary:Summary;items:Receipt[]}
type Report={month:string;scope:Scope}&({data:Data;error?:never}|{error:string;data?:never})
type Options={month:string;people:Summary['byEmployee'];teams:Summary['byDepartment']}

function amount(total:number,missing:number,count:number){
  return count>0&&missing===count?'미확인':won(total)
}

// The two responses can straddle an edit made on another device.
function consistent({total}:Summary,items:Receipt[]){
  return items.length===total.receiptCount&&
    items.reduce((sum,row)=>sum+(row.total??0),0)===total.totalAmount&&
    items.reduce((sum,row)=>sum+(row.expenseAmount??0),0)===total.expenseAmount&&
    items.filter(row=>row.total===null).length===total.missingTotalCount&&
    items.filter(row=>row.expenseAmount===null).length===total.missingExpenseCount
}

function GroupAmounts({row}:{row:Aggregate}){
  return <>
    <td className="num" data-label="건수">{row.count}건</td>
    {([['결제 합계',row.totalAmount,row.missingTotalCount],['비용처리 합계',row.expenseAmount,row.missingExpenseCount]] as const)
      .map(([label,total,missing])=><td key={label} className="num" data-label={label}>
        {amount(total,missing,row.count)}
        {missing>0&&missing<row.count&&<small>미확인 {missing}건 제외</small>}
      </td>)}
  </>
}

export function Monthly({month,setMonth,initialStatus=''}:{month:string;setMonth:(s:string)=>void;initialStatus?:string}){
  const [scope,setScope]=useState<Scope>({department:'',employeeNo:'',reveal:false,extra:{...initialExtra,status:initialStatus}})
  const {department,employeeNo,extra}=scope
  const [projects,setProjects]=useState<Project[]>([])
  const [directory,setDirectory]=useState<Employee[]>([])
  const [exportScope,chooseExport]=useState('current')
  const [inspecting,inspect]=useState<Receipt>()
  const [resetIndex,reset]=useState(0)
  const query=queryOf(month,department,employeeNo,extra)
  const period=extra.from||extra.to?(extra.from||'처음')+' ~ '+(extra.to||'현재'):month
  const invalid=!!(extra.from&&extra.to&&extra.from>extra.to)
  useEffect(()=>{
    api<{items:Project[]}>('/lookups/projects').then(v=>setProjects(v.items)).catch(()=>{})
    api<{items:Employee[]}>('/lookups/employees').then(v=>setDirectory(v.items)).catch(()=>{})
  },[])
  const [options,setOptions]=useState<Options>()
  const [report,setReport]=useState<Report>()
  const details=useRef<HTMLHeadingElement>(null)
  // A new selection always has a new identity, including A → B → A and manual refresh.
  const current=report?.month===month&&report.scope===scope?report:undefined
  const catalog=options?.month===month?options:undefined
  const employees=new Map(directory.map(p=>[p.employeeNo,p]))
  for(const p of [...catalog?.people??[],...current?.data?.summary.participations??[]]){
    employees.set(p.employeeNo,{employeeNo:p.employeeNo,name:p.employeeName,department:p.department})
  }
  // Keep the selected person visible when switching from participant to payer across departments.
  const people=Array.from(employees.values()).filter(p=>p.employeeNo===employeeNo||extra.mode!=='employeeNo'||!department||p.department===department)
  const departments=Array.from(new Set([...(catalog?.teams??[]).map(d=>d.department),...directory.map(d=>d.department)]))
  const choices=new Map(projects.map(p=>[p.id,p]))
  for(const p of current?.data?.summary.byProject??[])if(p.projectId&&!choices.has(p.projectId)){
    choices.set(p.projectId,{id:p.projectId,name:p.projectName,active:true})
  }
  const data=current?.data
  const total=data?.summary.total
  function select(team='',person='',reveal=false){
    setScope({department:team,employeeNo:person,reveal,extra})
  }
  function patch(changes:Partial<Extra>){
    setScope({...scope,reveal:false,extra:{...extra,...changes}})
  }
  function choosePerson(no:string,mode:PersonMode){
    setScope({...scope,employeeNo:no,reveal:true,extra:{...extra,mode}})
  }
  function changeMonth(value:string){
    if(value!==month)setOptions(undefined)
    setMonth(value)
    setScope({department:'',employeeNo:'',reveal:false,extra:initialExtra})
    chooseExport('current');reset(i=>i+1)
  }

  useEffect(()=>{
    const controller=new AbortController()
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(15_000)])
    if(invalid){setReport({month,scope,error:'시작일은 종료일보다 늦을 수 없습니다.'});return}
    Promise.all([
      api<Summary>('/summary?'+query,{signal}),
      api<{items:Receipt[]}>('/receipts?'+query,{signal})
    ]).then(([summary,{items}])=>{
      if(controller.signal.aborted)return
      if(!consistent(summary,items.filter(isSettlementEligibleReceipt))||summary.statusCounts&&items.length!==summary.statusCounts.all)throw new Error('조회 중에 등록 내역이 바뀌었습니다. 새로고침해 주세요.')
      if(!scope.department&&!scope.employeeNo&&!extra.status&&!extra.projectId){
        setOptions({month,people:summary.byEmployee,teams:summary.byDepartment})
      }
      setReport({month,scope,data:{summary,items}})
    }).catch(e=>{if(!controller.signal.aborted)setReport({month,scope,error:reason(e)})})
    return ()=>controller.abort()
  },[month,scope])

  useEffect(()=>{
    if(data&&scope.reveal)details.current?.focus()
  },[data,scope])

  return <section className="monthly block" aria-labelledby="monthly-title">
    <div className="section-title">
      <div className="actions"><h2 id="monthly-title">월별 경비 집계</h2>
        <button className="link" onClick={()=>select(department,employeeNo)}><Icon name="reset"/>새로고침</button>
      </div>
      <div className="finance-exports">
        <label>엑셀 다운로드 범위<select value={exportScope} onChange={e=>chooseExport(e.target.value)}>
          {exportChoices.map(([id,label])=><option key={id} value={id}>{label}</option>)}
        </select></label>
        {current?.data&&!invalid&&<Exports month={month} query={exportScope==='current'?query:queryOf(month,department,employeeNo,{...extra,status:''})} scope={exportScope}/>}
      </div>
    </div>
    <div className="panel monthly-tools">
      <Month month={month} set={changeMonth}/>
      <label>부서<select aria-label="부서" value={department} onChange={e=>select(e.target.value)}>
        <option value="">전체 부서</option>
        {departments.map(d=><option key={d}>{d}</option>)}
      </select></label>
      <label>사원<select aria-label="사원" value={employeeNo} onChange={e=>select(department,e.target.value)}>
        <option value="">전체 사원</option>
        {people.map(p=><option key={p.employeeNo} value={p.employeeNo}>{p.name} ({p.employeeNo})</option>)}
      </select></label>
      <button className="btn" title="이번 달 전체 부서와 사원으로 초기화" onClick={()=>changeMonth(monthNow())}>필터 초기화</button>
    </div>
    <SearchFilters key={resetIndex} extra={extra} patch={patch} person={employeeNo}
      choose={no=>choosePerson(no,extra.mode)} projects={Array.from(choices.values())} staff={people}/>
    <small className="finance-hint">조회 기간 {period} · 결제자 부서 기준 · 엑셀 {exportChoices.find(([k])=>k===exportScope)?.[1]}
      {exportScope==='approved'?' · 승인 완료된 정산 대상만 내보냅니다.':' · 정산용 파일은 승인 완료만 선택하세요.'}</small>
    {!current&&<p role="status" className="progress">집계와 영수증 명세를 불러오고 있습니다.</p>}
    <Alert>{current?.error}</Alert>
    {data&&total&&<>
      <Totals summary={data.summary} items={data.items} selected={extra.status} apply={status=>patch({status})}/>
      {data.items.length>total.receiptCount&&<div className="review-partial">전체 등록 {data.items.length}건 · 중복 검토 {data.items.length-total.receiptCount}건을 합계에서 제외했습니다.</div>}
      <div className="metrics panel" aria-label="조회 결과">
        <div><small>등록 내역</small><strong>{total.receiptCount}건</strong></div>
        <div><small>결제 합계</small><strong>{amount(total.totalAmount,total.missingTotalCount,total.receiptCount)}</strong></div>
        <div><small>비용처리 합계</small><strong>{amount(total.expenseAmount,total.missingExpenseCount,total.receiptCount)}</strong></div>
      </div>
      {(total.missingTotalCount>0||total.missingExpenseCount>0)&&<p className="monthly-missing">
        <Icon name="warning" size={18}/>총액 미확인 {total.missingTotalCount}건 · 비용 미확인 {total.missingExpenseCount}건은 해당 합계에서 제외합니다.
      </p>}
      <Groups items={data.items} summary={data.summary} person={choosePerson} selected={employeeNo} project={projectId=>patch({projectId})}/>
      {total.receiptCount>0&&<div className="monthly-groups">
        <section className="panel block">
          <div className="section-title"><h2>부서별</h2>
            {department&&<button className="link" onClick={()=>select()}>전체 부서 보기</button>}
          </div>
          <div className="table-scroll"><table aria-label="부서별 집계">
            <thead><tr><th>부서 선택</th><th className="num">건수</th><th className="num">결제 합계</th><th className="num">비용처리 합계</th></tr></thead>
            <tbody>{data.summary.byDepartment.map(d=><tr key={d.department}>
              <td><button className="link" onClick={()=>select(d.department,'',true)}>{d.department}<Icon name="next" size={16}/></button></td>
              <GroupAmounts row={d}/>
            </tr>)}</tbody>
          </table></div>
        </section>
        <section className="panel block">
          <div className="section-title"><h2>사원별</h2>
            {employeeNo&&<button className="link" onClick={()=>select(department)}>전체 사원 보기</button>}
          </div>
          <div className="table-scroll"><table aria-label="사원별 집계">
            <thead><tr><th>이름 · 사번</th><th>소속</th><th className="num">건수</th><th className="num">총액</th><th className="num">비용처리 금액</th></tr></thead>
            <tbody>{data.summary.byEmployee.map(p=><tr key={p.employeeNo}>
              <td><button className="link" onClick={()=>choosePerson(p.employeeNo,'employeeNo')}>{p.employeeName} · {p.employeeNo}<Icon name="next" size={16}/></button></td>
              <td data-label="소속">{p.department}</td><GroupAmounts row={p}/>
            </tr>)}</tbody>
          </table></div>
        </section>
      </div>}
      <section className="panel block monthly-details">
        <div className="section-title">
          <h2 ref={details} tabIndex={-1}>영수증 명세</h2>
          <small>{[period,department,people.find(p=>p.employeeNo===employeeNo)?.name,employeeNo,data.items.length+'건'].filter(Boolean).join(' · ')}</small>
        </div>
        {!data.items.length?<p className="hint">{department||employeeNo?'조건에 맞는 영수증이 없습니다.':'선택한 월에 등록된 내역이 없습니다.'}</p>:
          <div className="table-scroll"><table aria-label="영수증 명세">
            <thead><tr><th>거래처</th><th>결제일</th><th>사원</th><th>부서</th>
              <th className="num">총액</th><th className="num">비용처리 금액</th><th>상태</th></tr></thead>
            <tbody>{data.items.map(r=><tr key={r.id}>
              <td><button className="link" onClick={()=>inspect(r)}>{r.merchantName}</button></td><td data-label="결제일">{r.paidOn}</td>
              <td data-label="사원">{r.employeeName}<small>{r.employeeNo} · 동반 {r.totalCompanions}명</small>
                <small>{r.projectId?choices.get(r.projectId)?.name??r.projectId:'프로젝트 미지정'}</small></td><td data-label="부서">{r.department}</td>
              <td data-label="총액" className="num">{won(r.total)}</td>
              <td data-label="비용처리 금액" className="num">{won(r.expenseAmount)}</td>
              <td data-label="상태"><Flag value={r.duplicateState==='suspect'?(r.duplicateResolution==='duplicate'?'중복 확정':'중복 의심'):stateName(r)}/></td>
            </tr>)}</tbody>
          </table></div>}
      </section>
    </>}
    {inspecting&&<ReceiptReview row={inspecting} close={changed=>{
      inspect(undefined)
      if(changed)setScope({...scope,reveal:false})
    }}/>}
  </section>
}
