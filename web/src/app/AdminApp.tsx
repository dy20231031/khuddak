import {OpenRow} from './BuroList'
import {Proof} from './Proof'
import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {reconcile,type Finding,type Line,type Scan,type Status} from '../core/ledger'
import {afterCorrection,defaultQuery,reviewOrders,reviewPositions,reviewStates,type ReviewQuery} from '../core/review-list'
import './review-list.css'
import {api,monthNow,post,readERP,reason,won,type Decision,type Receipt,type Settings} from './api'
import {acceptedFiles,BatchRecovery,readBatch,upload,type Upload} from './BatchRecovery'
import {Alert,amounts,Flag,Icon,InfoFields,Month} from './common'
import {Connections,type Engine} from './Connections'
import {Monthly} from './Monthly'
import {compareRows,demo,evidenceNote,fingerprint,revisedScan} from './compare'
import {Inbox} from './Inbox'
import {EnswerDock} from './EnswerDock'
import {OriginalViewer} from './OriginalViewer'

const states:Status[]=['불일치','확인 필요','일치']
const empty:Scan={merchantName:null,businessNo:null,paidOn:null,approvalNo:null,total:null,taxableSupply:null,exempt:null,vat:null,source:'직접 입력',location:'직접 입력'}
type Filter=Status|'전체'|'검토 완료'|'미검토'
type Editor=Scan&{pending?:true}
function hasEntry(s:Scan){
  return [s.merchantName,s.businessNo,s.paidOn,s.approvalNo].some(value=>value?.trim())||
    [s.total,s.vat,s.taxableSupply,s.exempt].some(value=>value!=null&&Number.isSafeInteger(value)&&value>=0)
}
function identityText(s:Finding){
  return s.scan?.merchantName||s.row?.merchantName||'거래처 미확인'
}
function tables(f:Finding){
  return [...(f.row?.costs??[]),...(f.row?.tax?[f.row.tax]:[])].map(r=>r.lineNo||r.sourceRow).join(' + ')
}


type PanelProps={status:Status;rows:ReturnType<typeof compareRows>;reasons:string[];basis?:string;confirmed:boolean;busy:boolean;onConfirm:()=>void}
function ComparePanel({status,rows,reasons,basis,confirmed,busy,onConfirm}:PanelProps){
  return <section className="compare block">
    <div className="section-title"><h3>항목별 대조</h3>
      <button className={confirmed?'btn':'btn primary'} disabled={busy} onClick={onConfirm}><Icon name="check"/>{confirmed?'검토 취소':'검토 완료'}</button></div>
    <small>차액은 ERP에서 영수증을 뺀 값입니다.</small>
    <div className="table-scroll"><table aria-label="항목별 대조"><thead><tr>
      {['항목','영수증','ERP','차액','전표행'].map(label=><th scope="col" key={label}>{label}</th>)}
    </tr></thead>
      <tbody>{rows.map(r=><tr key={r.label} className={r.equal===false?'different':r.equal===null?'absent':''}>
        <th scope="row">{r.label}<small>{r.equal===null?'미확인':r.equal?'일치':'다름'}</small></th>
        <td data-label="영수증">{r.receipt.replace(/^(\d{4})-(\d{2})-(\d{2})$/,'$1.$2.$3')}</td><td data-label="ERP">{r.erp.replace(/^(\d{4})-(\d{2})-(\d{2})$/,'$1.$2.$3')}</td>
        <td data-label="차액">{r.delta}</td><td data-label="전표행" className="source-line">{r.line.split(' + ').map((line,i)=><span key={i}>{i>0&&' + '}<span className="line-id">{line}</span></span>)}</td>
      </tr>)}</tbody></table></div>
    <div className="explanation"><Flag value={status}/><div>{reasons.map(r=><p key={r}>{r}</p>)}
      {basis&&<small>{basis}</small>}
      {rows.filter(r=>r.suggestion).map(r=><div key={r.label}>
        <span>현재 ERP {r.label} {r.erp}</span>
        <b>{r.label} 권장값 {r.suggestion}</b>
      </div>)}</div></div>
    <small>검토 이력만 남기며 ERP에 직접 쓰지 않습니다.</small>
  </section>
}

function Recheck({finding:f,kind}:{finding:Finding;kind:Engine}){
  const onsite=kind==='onsite'
  const personal=kind==='openai'||kind==='deepseek'
  const label=onsite?'사내 LLM':personal?'개인 API':'PC 로컬 LLM'
  const [agree,setAgree]=useState(false)
  const [busy,wait]=useState(false)
  const [note,say]=useState('')
  async function check(){
    if(!f.scan||!f.row||busy||!agree)return
    const money=({total,vat,exempt,taxableSupply}:Scan|NonNullable<Finding['row']>)=>({total,vat,exempt,taxableSupply})
    wait(true);say('응답을 기다리고 있습니다. 다른 항목도 검토할 수 있습니다.')
    try{
      const input={kind,manual:true,anonymous:true,...(personal?{sample:Number(f.scan.fingerprint?.slice(5))}:{receipt:money(f.scan),erp:money(f.row)})}
      const result=await api<{source:string;status:string;inspect:(keyof typeof amounts)[]}>(onsite?'/onsite/check':'/admin/review',{...post(input),signal:AbortSignal.timeout(95000)})
      say(result.source+' · '+(result.status==='balanced'?'금액 일치':result.status==='missing'?'항목 확인 필요':'금액 차이')+' '+result.inspect.map(k=>amounts[k]).join(', '))
    }catch(e){say(reason(e))}finally{wait(false);setAgree(false)}
  }
  return <div className="onsite block">
    <h3>{label} 금액 재검토</h3>
    <label className="check"><input type="checkbox" checked={agree} onChange={e=>setAgree(e.target.checked)}/>{onsite?'사내 Wi-Fi 연결과 비식별 금액 한 건 전송을 확인했습니다.':personal?'수정 전 합성 예시 한 건을 전송합니다. 요금이 발생할 수 있습니다.':'로컬 모델에 금액 한 건을 보냅니다.'}</label>
    <button className="btn" disabled={!agree||busy} onClick={check}>{label}{personal?'로':'으로'} 한 건 확인</button>
    {note&&<small role="status">{note}</small>}
  </div>
}

export function AdminApp({settings,locked=false}:{settings:Settings;locked?:boolean}){
  const [tab,view]=useState<'compare'|'summary'|'inbox'|'connections'>('compare')
  const [engine,setEngine]=useState<Engine>(settings.reviewModel??(settings.provider.enabled?'onsite':'none'))
  const personal=engine==='openai'||engine==='deepseek'
  const [month,setMonth]=useState(monthNow)
  const [scans,setScans]=useState<Scan[]>([])
  const [jobs,setJobs]=useState<Upload[]>([])
  const [lines,setLines]=useState<Line[]>([])
  const [ledgerName,labelLedger]=useState('')
  const [coverage,cover]=useState(false)
  const [group,setGroup]=useState('')
  const [query,setQuery]=useState(defaultQuery)
  const [preferred,select]=useState<number|null>(null)
  const queue=useRef<HTMLDivElement>(null),queueTop=useRef(0)
  const revised=useRef<number|null>(null)
  const [editing,edit]=useState<Editor|null>(null)
  const [progress,report]=useState('')
  const [loading,load]=useState(false)
  const [error,fail]=useState('')
  const [busy,lock]=useState(false)
  const [decisions,decide]=useState<Record<string,Decision>>({})
  const [refs,identify]=useState<string[]>([])
  const [reload,requery]=useState(0)
  const [demoMode,markDemo]=useState(false)
  const [expanded,expand]=useState(true)
  const [elapsed,time]=useState(0)
  const first=useRef<HTMLInputElement>(null),second=useRef<HTMLInputElement>(null)
  const cancel=useRef<AbortController|null>(null)
  const detail=useRef<HTMLElement>(null)
  const findings=useMemo(()=>reconcile(scans,lines,coverage),[scans,lines,coverage])
  const vouchers=useMemo(()=>Array.from(new Set(lines.flatMap(l=>l.voucherNo?[l.voucherNo]:[]))).sort(),[lines])
  const positions=useMemo(()=>reviewPositions(findings,i=>decisions[refs[i]]?.confirmed,query),[findings,refs,decisions,query])
  const selected=preferred!=null&&positions.includes(preferred)?preferred:positions[0]??-1
  const activeFilters=[query.status!=='전체'&&query.status,query.review!=='전체'&&query.review,
    query.from&&query.from+'부터',query.to&&query.to+'까지',query.search.trim()&&'검색어 적용'].filter(Boolean)
  const f=findings[selected]
  const ref=refs[selected]
  const current=decisions[ref]
  const canReview=!!f&&!editing&&!loading&&!busy&&!locked&&!!current&&(f.scan?hasEntry(f.scan):!!f.row)
  const count=(k:Filter,i:number)=>{
    if(k==='검토 완료')return !!decisions[refs[i]]?.confirmed
    if(k==='미검토')return decisions[refs[i]]?.confirmed===false
    return k==='전체'||findings[i]?.status===k
  }
  const mode=demoMode?'합성 예시 · 모의 판독':'로컬 OCR'
  const unresolved=jobs.some(j=>j.state==='failed'||j.state==='stopped'||j.state==='waiting')
  const comparison=useMemo(()=>{
    if(!settings.enswer||loading||busy||editing||!lines.length||!scans.length||
       !findings.length||refs.length!==findings.length||refs.some(ref=>!decisions[ref]))return
    const total=findings.length
    const confirmed=refs.filter(ref=>decisions[ref].confirmed).length
    const matched=findings.filter(f=>f.status==='일치').length
    const mismatch=findings.filter(f=>f.status==='불일치').length
    const source=demoMode?mode:scans.some(s=>s.corrected||s.source==='직접 입력')?'직접 입력·보완 포함':mode
    return {source:unresolved||jobs.some(j=>j.state==='partial')?source+' · 판독된 자료만 집계':source,
      counts:{total,matched,mismatch,needsReview:total-matched-mismatch,confirmed,unreviewed:total-confirmed}}
  },[settings.enswer,loading,busy,editing,lines,scans,findings,refs,decisions,demoMode,mode,unresolved,jobs])
  const isActive=!!(scans.length||lines.length||jobs.length)
  const fileCount=demoMode?new Set(scans.map(s=>s.file)).size:jobs.length
  const partialCount=jobs.filter(j=>j.state==='partial').length
  const recoveryDisabled=loading||busy||!!editing||locked
  useLayoutEffect(()=>{if(queue.current)queue.current.scrollTop=queueTop.current},[tab])
  useLayoutEffect(()=>{
    if(revised.current==null)return
    const updated=findings[revised.current]
    revised.current=null
    if(updated)setQuery(prev=>afterCorrection(updated,prev))
  },[findings])
  const editingNow=!!editing
  useEffect(()=>{
    if(!editingNow)return
    function warn(e:BeforeUnloadEvent){e.preventDefault();e.returnValue=true}
    function preventReplacement(e:DragEvent){
      if(e.dataTransfer?.types.includes('Files'))e.preventDefault()
    }
    window.addEventListener('beforeunload',warn)
    window.addEventListener('dragover',preventReplacement)
    window.addEventListener('drop',preventReplacement)
    return ()=>{
      window.removeEventListener('beforeunload',warn)
      window.removeEventListener('dragover',preventReplacement)
      window.removeEventListener('drop',preventReplacement)
    }
  },[editingNow])
  useEffect(()=>()=>cancel.current?.abort(),[])
  useEffect(()=>{if(locked)cancel.current?.abort()},[locked])
  useEffect(()=>{
    let active=true
    identify([])
    if(!findings.length||loading)return
    void (async()=>{
      const ids=await Promise.all(findings.map(fingerprint))
      const records:Decision[]=[]
      for(let i=0;i<ids.length;i+=500){
        const {items}=await api<{items:Decision[]}>('/reviews/query',post({refs:ids.slice(i,i+500)}))
        records.push(...items)
      }
      if(active){identify(ids);decide(Object.fromEntries(records.map(r=>[r.ref,r])))}
    })().catch(e=>{if(active)fail(reason(e))})
    return ()=>{active=false}
  },[findings,loading,reload])
  function updateQuery(change:Partial<ReviewQuery>){
    setQuery(prev=>({...prev,...change}));select(null)
    queueTop.current=0
    if(queue.current)queue.current.scrollTop=0
  }
  function resetFocus(){
    updateQuery(defaultQuery);edit(null);fail('');identify([])
  }
  function clear(){
    if(recoveryDisabled)return
    if(isActive&&!confirm('현재 대조 목록을 닫을까요? 저장한 검토 기록은 유지됩니다.'))return
    resetFocus();setScans([]);setJobs([]);setLines([]);markDemo(false);labelLedger('');cover(false);setGroup('');time(0);expand(true);report('')
  }
  function example(){
    if(recoveryDisabled)return
    const data=demo()
    resetFocus();markDemo(true);setScans(data.scans);setLines(data.lines)
    labelLedger('합성 전표.xlsx');cover(false);expand(false);time(0)
  }
  async function ledger(file?:File){
    if(!file||recoveryDisabled||cancel.current)return
    load(true);fail('');report('전표를 확인하고 있습니다.')
    try{
      const result=await readERP(file)
      if(!result.rows.length)throw new Error('원장에 전표행이 없습니다.')
      resetFocus();setLines(result.rows);labelLedger(file.name);cover(false);setGroup('')
      if(result.issues?.length)fail('전표에서 확인이 필요한 항목 '+result.issues.length+'건이 발견됐습니다.')
      if(scans.length){
        // Source row numbers can be reused by a replacement workbook.
        setScans(prev=>prev.map(s=>s.selectedId?{...s,selectedId:undefined}:s))
        expand(false)
      }
    }catch(e){fail(reason(e))}finally{load(false);report('')}
  }
  async function run(files?:Upload[]){
    if(recoveryDisabled||cancel.current||files?.length===0)return
    const stop=new AbortController()
    cancel.current=stop
    const started=performance.now()
    resetFocus();load(true);cover(false)
    const notices:string[]=[]
    try{
      if(!files){
        report('등록 사진을 불러오고 있습니다.')
        const {items}=await api<{items:Receipt[]}>('/receipts?month='+month,{signal:stop.signal})
        const photos=items.filter(r=>r.image)
        if(!photos.length)throw new Error('해당 월에 사진을 첨부한 영수증이 없습니다.')
        if(photos.length>60)notices.push('한 번에 최근 60건까지 읽습니다. 원본 파일로 추가할 수 있습니다.')
        files=photos.slice(0,60).map(r=>upload(r,group,vouchers))
      }
      const key=(s:Scan)=>JSON.stringify([s.file,s.location,s.fingerprint])
      const taken=new Set(scans.map(key))
      const {added,duplicates}=await readBatch(jobs,files,stop.signal,setJobs,report,scan=>{
        const id=key(scan)
        if(taken.has(id))return false
        taken.add(id)
        setScans(prev=>[...prev,scan])
        return true
      })
      if(duplicates)notices.push('이미 추가한 원본 '+duplicates+'개는 건너뛰었습니다.')
      if(added&&lines.length)expand(false)
    }catch(e){if(!stop.signal.aborted)notices.push(reason(e))}
    finally{
      if(stop.signal.aborted)notices.push('인식을 중단했습니다. 완료된 항목은 유지했습니다.')
      if(notices.length)fail(notices.join(' '))
      cancel.current=null
      time(Math.round((performance.now()-started)/100)/10)
      load(false);report('')
    }
  }
  function addFiles(files:FileList|null){
    if(recoveryDisabled)return
    void run(Array.from(files??[],file=>upload(file,group,vouchers)))
  }
  function dismiss(job:Upload){
    if(recoveryDisabled)return
    setJobs(prev=>job.seen.length?prev.map(j=>j.id===job.id?{...j,state:'partial'}:j):prev.filter(j=>j.id!==job.id))
  }
  async function confirmFinding(){
    if(!ref||!canReview||!current)return
    lock(true);fail('')
    const next=!current.confirmed
    try{
      const result=await api<Decision>('/reviews',post({ref,confirmed:next,previous:current.stamp}))
      decide(prev=>({...prev,[ref]:result}))
      const at=positions.indexOf(selected)
      const more=[...positions.slice(at+1),...positions.slice(0,at)]
        .find(i=>refs[i]!==ref&&(!next||decisions[refs[i]]?.confirmed===false))
      if(more!==undefined&&(next||query.review!=='전체'))select(more)
      else{
        select(selected)
        if(query.review!=='전체')setQuery(prev=>({...prev,review:'전체'}))
      }
    }catch(e){fail(reason(e));requery(x=>x+1)}finally{lock(false)}
  }
  function changeSource({pending,...newValue}:Editor){
    if(!hasEntry(newValue)||locked)return
    const original=pending?null:f?.scan
    const index=original?scans.indexOf(original):-1
    const value=original?revisedScan(original,newValue):newValue
    if(index<0){setScans(prev=>[...prev,value]);select(scans.length);expand(false);setQuery(defaultQuery)}
    else{revised.current=index;setScans(prev=>prev.map((s,i)=>i===index?value:s));select(selected)}
    edit(null);identify([])
  }
  function addManual(){
    if(recoveryDisabled)return
    edit({...empty,pending:true,location:'직접 입력 '+(scans.length+1),file:'수동 증빙',
      voucherNo:group||(vouchers.length===1?vouchers[0]:null)})
    requestAnimationFrame(()=>detail.current?.scrollIntoView({block:'start'}))
  }
  function chooseFilter(next:Filter){
    if(next==='미검토')updateQuery({review:query.review==='미검토'?'전체':'미검토'})
    else if(next==='검토 완료')updateQuery({review:'검토 완료'})
    else updateQuery({status:next,review:next==='전체'?'전체':query.review})
  }
  function chooseRow(index:number){
    if(editing||busy)return
    select(index)
    if(window.innerWidth<900)requestAnimationFrame(()=>detail.current?.scrollIntoView({block:'start'}))
  }
  const source=f?.scan
  const linked=f?.candidates.find(c=>c.row===f.row)
  const correction=editing&&<div className="correction block">
    <small>입력 중에는 대조 자료를 바꿀 수 없습니다. 다시 대조하거나 취소한 뒤 교체하세요.</small>
    <div className="field-grid"><label>연결 전표<select value={editing.voucherNo??''} onChange={e=>edit({...editing,voucherNo:e.target.value||null,selectedId:undefined})}>
      <option value="">전체에서 검색</option>{vouchers.map(v=><option key={v}>{v}</option>)}</select></label>
      <label>원본 위치<input value={editing.location} onChange={e=>edit({...editing,location:e.target.value,checkedAgainstOriginal:false})}/></label></div>
    <InfoFields value={editing} admin change={d=>edit({...editing,...d,selectedId:undefined,checkedAgainstOriginal:false})}/>
    {editing.source!=='직접 입력'&&<label className="check">
      <input type="checkbox" checked={!!editing.checkedAgainstOriginal}
        onChange={e=>edit({...editing,checkedAgainstOriginal:e.target.checked})}/>
      원본의 거래처·결제일·금액을 직접 확인했습니다.
    </label>}
    {!hasEntry(editing)&&<small>거래처, 사업자등록번호, 결제일, 승인번호, 금액 중 한 가지 이상 입력하세요.</small>}
    <div className="actions">
      <button className="btn" onClick={()=>edit(null)}>취소</button>
      <button className="btn primary" disabled={!hasEntry(editing)} onClick={()=>changeSource(editing)}>보완 후 다시 대조</button>
    </div>
  </div>
  return <>
    {settings.enswer&&!locked&&tab!=='connections'&&<EnswerDock role="admin" comparison={comparison}/>}
    <div className="headline">
      <div><h1>재무 검토</h1><p>{tab==='connections'?'ERP와 AI 연결 설정':mode+' / '+(engine==='onsite'?'사내 LLM 수동 검토 가능':engine==='ollama'?'PC 로컬 LLM':personal?'개인 API는 합성 예시 전용':'추가 모델 꺼짐')}</p></div>
      <div className="segmented">
        <button aria-pressed={tab==='compare'} onClick={()=>view('compare')}>전표 대조</button>
        <button aria-pressed={tab==='inbox'} onClick={()=>view('inbox')}>사원 제출함</button>
        <button aria-pressed={tab==='summary'} onClick={()=>view('summary')}>월별 집계</button>
        <button aria-pressed={tab==='connections'} onClick={()=>view('connections')}>연결 설정</button>
      </div>
    </div>
    {tab==='connections'?<Connections changed={setEngine}/>:tab==='summary'?<Monthly month={month} setMonth={setMonth}/>:tab==='inbox'?<Inbox month={month} setMonth={setMonth}/>:<>
      <section className="panel import block">
        <div className="section-title">
          <div className="actions"><h2>대조 자료</h2><Flag value={mode}/></div>
          <div className="actions">
            {!isActive&&<button className="btn" disabled={recoveryDisabled} onClick={example}>합성 예시로 체험</button>}
            {isActive&&<button className="link" disabled={recoveryDisabled} onClick={clear}><Icon name="reset"/>새 대조</button>}
            {isActive&&!demoMode&&<button className="btn" disabled={!!editing} onClick={()=>expand(x=>!x)}>{expanded?'입력 접기':'자료 추가'}</button>}
          </div>
        </div>
        {expanded&&!demoMode&&<>
          <div className="upload-grid">
            <input hidden type="file" disabled={recoveryDisabled} aria-label="ERP 엑셀 선택" accept=".xlsx" ref={first} onChange={e=>{void ledger(e.target.files?.[0]);e.target.value=''}}/>
            <input hidden type="file" disabled={recoveryDisabled} multiple aria-label="원본 문서 선택" accept={acceptedFiles} ref={second}
              onChange={e=>{addFiles(e.target.files);e.target.value=''}}/>
            <button className="drop" disabled={recoveryDisabled} onClick={()=>first.current?.click()}
              onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();if(!loading)void ledger(e.dataTransfer.files[0])}}>
              <Icon name="file" size={30}/><span><b>{ledgerName||'1. ERP 전표 선택'}</b><small>{lines.length?lines.length+'행 · '+vouchers.length+'개 전표':'XLSX · 수정 전 원장'}</small></span><Icon name="upload"/></button>
            <button className="drop" disabled={recoveryDisabled} onClick={()=>second.current?.click()}
              onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();addFiles(e.dataTransfer.files)}}>
              <Icon name="scan" size={30}/><span><b>2. 영수증 원본 일괄 선택</b><small>PDF, PPTX, XLSX, 사진 · 파일당 40MB</small></span><Icon name="upload"/></button>
          </div>
          <div className="actions">
            <label className="month"><span>대상 전표</span><select value={group} disabled={recoveryDisabled} onChange={e=>setGroup(e.target.value)}>
              <option value="">파일명 대괄호로 연결</option>{vouchers.map(v=><option key={v}>{v}</option>)}</select></label>
            <Month month={month} set={setMonth}/>
            <button className="btn" disabled={recoveryDisabled} onClick={()=>void run()}>등록 사진 가져오기</button>
            <button className="link" disabled={recoveryDisabled} onClick={addManual}><Icon name="plus"/>직접 입력</button>
          </div>
        </>}
        {isActive&&<div className="actions"><small>{ledgerName||'ERP 미선택'} · {lines.length}행 · 원본 파일 {fileCount}개 · 영수증 후보 {scans.length}건
          {partialCount>0&&' · 일부만 반영한 원본 '+partialCount+'개'}{elapsed>0&&' · 직전 분석 '+elapsed+'초'}</small>
          {!demoMode&&<label className="check"><input type="checkbox" disabled={recoveryDisabled||unresolved} checked={coverage} onChange={e=>{cover(e.target.checked);resetFocus()}}/>대상 전표의 증빙을 모두 올림</label>}</div>}
        {!loading&&unresolved&&<small>증빙 누락 판정은 보류 중입니다. 남은 파일을 다시 읽거나 해당 전표와 무관한 파일을 제외한 후 전체 증빙을 확인하세요.</small>}
        {loading&&<div className="actions"><span role="status" className="progress">{progress}</span>
          {cancel.current&&<button className="btn" onClick={()=>cancel.current?.abort()}>중단</button>}</div>}
        <BatchRecovery jobs={jobs} disabled={recoveryDisabled} run={run} dismiss={dismiss}/>
      </section>
      <Alert>{error}</Alert>
      {!isActive&&!loading&&!editing?<div className="empty panel"><Icon name="list" size={40}/><b>전표와 증빙을 올리면 대조 결과가 표시됩니다.</b>
        <small>다른 사진과 함께 찍힌 영수증도 원본 위치별로 나눠서 확인할 수 있습니다.</small></div>:<>
        <div className="metrics panel filters">
          {(['전체',...states,'검토 완료'] as Filter[]).map(k=><button key={k} data-status={k}
            aria-pressed={k==='검토 완료'?query.review===k:query.status===k&&(k!=='전체'||query.review==='전체')}
            disabled={!!editing||busy} onClick={()=>chooseFilter(k)}><small>{k}</small><strong>{findings.filter((_,i)=>count(k,i)).length}건</strong></button>)}
        </div>
        <section className="panel review-tools" aria-label="거래 목록 조건">
          <div className="review-options">
            <label>정렬<select aria-label="대조 정렬" disabled={!!editing||busy} value={query.order}
              onChange={e=>updateQuery({order:e.target.value as ReviewQuery['order']})}>
              {reviewOrders.map(order=><option key={order}>{order}</option>)}</select></label>
            <label>검토 상태<select aria-label="검토 상태" disabled={!!editing||busy} value={query.review}
              onChange={e=>updateQuery({review:e.target.value as ReviewQuery['review']})}>
              {reviewStates.map(state=><option key={state}>{state}</option>)}</select></label>
            <label>결제일 시작<input type="date" disabled={!!editing||busy} value={query.from} onChange={e=>updateQuery({from:e.target.value})}/></label>
            <label>결제일 종료<input type="date" disabled={!!editing||busy} value={query.to} onChange={e=>updateQuery({to:e.target.value})}/></label>
            <button className="btn" disabled={!!editing||busy} onClick={()=>updateQuery(defaultQuery)}><Icon name="reset"/>필터 초기화</button>
          </div>
          <div className="review-summary" role="status">
            <strong>검색 결과 {positions.length}건 / 전체 {findings.length}건</strong>
            <span>{activeFilters.length?activeFilters.join(' · '):'전체 거래'}</span>
            {query.to&&query.from>query.to&&<b>종료일을 시작일 이후로 지정하세요.</b>}
            {query.order==='차액 큰 순'&&<span>결제금액·과세 공급가액·부가세 중 절댓값이 가장 큰 차액을 기준으로 정렬합니다.</span>}
          </div>
        </section>
        <div className="review-grid">
          <aside className="panel block queue">
            <div className="section-title"><h2>거래 목록</h2><button className="link" disabled={!!editing||busy} aria-pressed={query.review==='미검토'} onClick={()=>chooseFilter('미검토')}>미검토만</button></div>
            <input type="search" disabled={!!editing||busy} value={query.search} aria-label="거래 목록 검색" placeholder="거래처, 전표행, 누락, 중복" onChange={e=>updateQuery({search:e.target.value})}/>
            <div className="buro queue-items" ref={queue} onScroll={e=>{queueTop.current=e.currentTarget.scrollTop}}>{!positions.length?<small>조건에 맞는 거래가 없습니다.</small>:positions.map(i=>{
              const a=findings[i]
              return <OpenRow key={i} disabled={!!editing||busy} selected={selected===i&&!editing?.pending} action={()=>chooseRow(i)}
                icon="receipt_long" title={identityText(a)} value={won(a.scan?a.scan.total:a.row?.total)}
                subtitle={[(a.scan?.paidOn||a.row?.paidOn)?.replaceAll('-','.')||'날짜 미확인',a.scan?.location||tables(a)].filter(Boolean).join(' · ')}
                tone={a.status==='불일치'?3:a.status==='일치'?2:0}
                status={(decisions[refs[i]]?.confirmed?'검토 완료 · ':'')+a.status}/>
            })}</div>
          </aside>

          <section className="panel block detail" ref={detail}>
            {editing?.pending?<><h2>영수증 직접 입력</h2><small>다시 대조하면 거래 목록에 추가됩니다.</small>{correction}</>:f?<>
              <div className="section-title"><h2>{identityText(f)}</h2>
                <div className="actions"><Flag value={f.status}/>{current?.confirmed&&<Flag value="검토 완료"/>}
                  <button className="link" disabled={busy||loading||!!editing} onClick={()=>requery(v=>v+1)}><Icon name="reset"/>기록 조회</button></div></div>
              <div className="audit"><div className="evidence"><div className="sources">
                <div><small>영수증 원본</small><strong>{source?.file||'원본 미연결'}</strong>
                  <p>{source?.location}</p>
                  {source&&<small>{source.source}{source.corrected?' · 직접 보완':''}{source.checkedAgainstOriginal?' · 관리자 원본 확인':''}</small>}</div>
                <div><small>ERP 전표</small><strong>{f.row?.voucherNo||source?.voucherNo||'전표 미연결'}</strong>
                  <p>{tables(f)||'행 미연결'}</p><small>비용 {won(f.row?.expense)} · 부가세 {won(f.row?.vat)}</small></div>
              </div>
              {source&&<>
                <Proof scan={source}/>
                {linked&&<small>{source.selectedId?'관리자 선택':linked.provisional?'검토 후보':'연결 근거'} · {linked.signs.join(' · ')||'자동 연결 근거 없음'}</small>}
                <div className="actions"><small>사업자 {source.businessNo||'미확인'} · {source.city||'지역 미확인'} · 면세 {won(source.exempt)}</small>
                  {source.originalFile&&<OriginalViewer key={[source.file,source.position,source.fingerprint].join('-')}
                    file={source.originalFile} position={source.position} title={source.file+' · '+source.location}
                    comparison={compareRows(f)} voucher={f.row?.voucherNo??undefined}/>}
                  {!editing&&<button className="link" disabled={loading||busy} onClick={()=>edit(source)}>판독값 보완</button>}</div>
                {!!Object.keys(source.snippets??{}).length&&<div className="proof">{Object.entries(amounts).map(([k,label])=>{
                  const url=source.snippets?.[k as keyof typeof amounts]
                  return url?<figure key={k}><figcaption>{label}</figcaption><OriginalViewer title={label} thumbnail={label+' 원본 부분'} src={url}/></figure>:null
                })}</div>}
                {source.employee&&<small>사원 입력 · {source.employee.merchantName} · 총액 {won(source.employee.total)} · 부가세 {won(source.employee.vat)}</small>}
                {source.original&&<details><summary>보완 전 판독값</summary><p>{source.original.merchantName} · {source.original.paidOn} · 총액 {won(source.original.total)} · 과세 {won(source.original.taxableSupply)} · 면세 {won(source.original.exempt)} · 부가세 {won(source.original.vat)}</p></details>}
                {correction}
                {(f.candidates.length>1||!f.row)&&!!f.candidates.length&&<details open={!f.row}>
                  <summary>연결 후보 {f.candidates.length}건</summary>{f.candidates.map(c=><div className="candidate" key={c.row.id}>
                    <span>{c.row.merchantName||'거래처 미확인'} · {c.row.paidOn||'결제일 미확인'} · {won(c.row.total)}
                      <small>{c.row.voucherNo} · {c.row.tax?.lineNo??c.row.cost?.lineNo??'행 미확인'}</small>
                      <small>과세 {won(c.row.taxableSupply)} · 부가세 {won(c.row.vat)}</small>
                      <small>연결 단서 · {c.signs.join(', ')||'없음'}{c.conflict?' · 사업자번호 다름':''}</small>
                    </span>
                    <button className="btn" disabled={busy||loading||!!editing} onClick={()=>{
                      revised.current=selected
                      setScans(prev=>prev.map(s=>s===source?{...source,selectedId:c.row.id}:s));select(selected);identify([])
                    }}>이 거래 선택</button></div>)}</details>}
              </>}
              </div>
              <ComparePanel status={f.status} rows={compareRows(f)} reasons={f.reasons} basis={evidenceNote(f)}
                confirmed={!!current?.confirmed} busy={!canReview} onConfirm={confirmFinding}/>
              {source&&!hasEntry(source)&&<small>영수증을 보완한 뒤 검토를 완료하세요.</small>}</div>
              {current?.stamp&&<small>마지막 확인 변경 · {new Date(current.stamp).toLocaleString('ko-KR')}</small>}
              {engine!=='none'&&f.scan&&f.row&&
                (personal?demoMode&&/^demo-[012]$/.test(f.scan.fingerprint??''):engine==='ollama'||!demoMode)&&
                <Recheck key={ref+engine} finding={f} kind={engine}/>}
            </>:<div className="empty">목록에서 검토할 거래를 선택하세요.</div>}
          </section>
        </div>
      </>}
    </>}
  </>
}
