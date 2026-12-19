import {useEffect,useMemo,useRef,useState} from 'react'
import {reconcile,type Finding,type Line,type Scan,type Status} from '../core/ledger'
import {api,checked,monthNow,post,readERP,reason,recognize,voucherOf,won,type Decision,type Receipt,type Settings,type Summary} from './api'
import {Alert,amounts,Exports,Flag,Icon,InfoFields,Month} from './common'
import {compareRows,demo,evidence,fingerprint} from './compare'
import {Inbox} from './Inbox'
import {OriginalViewer} from './OriginalViewer'

const states:Status[]=['불일치','확인 필요','일치']
const empty:Scan={merchantName:null,businessNo:null,paidOn:null,approvalNo:null,total:null,taxableSupply:null,exempt:null,vat:null,source:'직접 입력',location:'직접 입력'}
type Filter=Status|'전체'|'검토 완료'|'미검토'
type Upload={file:File;registered?:Receipt}
function identityText(s:Finding){
  return s.scan?.merchantName||s.row?.merchantName||'거래처 미확인'
}
function tables(f:Finding){
  return [...(f.row?.costs??[]),...(f.row?.tax?[f.row.tax]:[])].map(r=>r.lineNo||r.sourceRow).join(' + ')
}
function queryText(f:Finding){
  return [identityText(f),f.scan?.file,f.scan?.location,f.row?.voucherNo,f.scan?.voucherNo,tables(f),...f.reasons].join(' ').toLowerCase()
}

function Monthly({month,setMonth}:{month:string;setMonth:(s:string)=>void}){
  const [summary,set]=useState<Summary>()
  const [error,fail]=useState('')
  const [department,filter]=useState('')
  const [refresh,reload]=useState(0)
  useEffect(()=>{
    let live=true
    set(undefined);fail('')
    const p=new URLSearchParams({month})
    if(department)p.set('department',department)
    api<Summary>('/summary?'+p).then(x=>{if(live)set(x)}).catch(e=>{if(live)fail(reason(e))})
    return ()=>{live=false}
  },[month,department,refresh])
  return <section className="block">
    <div className="section-title"><h2>월별 경비 집계</h2><div className="actions">
      <Month month={month} set={m=>{filter('');setMonth(m)}}/><button className="link" onClick={()=>reload(x=>x+1)}><Icon name="reset"/>새로고침</button>
      <Exports month={month} department={department}/></div></div>
    <Alert>{error}</Alert>
    {summary&&<>
      <div className="metrics panel"><div><small>등록 내역</small><strong>{summary.total.receiptCount}건</strong></div>
        <div><small>결제 합계</small><strong>{won(summary.total.totalAmount)}</strong></div>
        <div><small>비용처리 합계</small><strong>{won(summary.total.expenseAmount)}</strong></div></div>
      <small>총액 미확인 {summary.total.missingTotalCount}건 · 비용 미확인 {summary.total.missingExpenseCount}건은 해당 합계에서 제외합니다.</small>
      <section className="panel block">
        <div className="section-title"><h2>부서별</h2>{department&&<button className="link" onClick={()=>filter('')}>전체 부서 보기</button>}</div>
        <div className="table-scroll"><table><thead><tr><th>부서 선택</th><th>건수</th><th>결제 합계</th><th>비용처리 합계</th></tr></thead>
          <tbody>{summary.byDepartment.map(d=><tr key={d.department}><td><button className="link" onClick={()=>filter(d.department)}>{d.department}</button></td>
            <td>{d.count}건</td><td>{won(d.totalAmount)}</td><td>{won(d.expenseAmount)}</td></tr>)}</tbody></table></div>
        {!summary.byDepartment.length&&<p className="hint">선택한 월에 등록된 내역이 없습니다.</p>}
      </section>
      <section className="panel block"><h2>사원별</h2><div className="table-scroll"><table>
        <thead><tr><th>이름 · 사번</th><th>소속</th><th>건수</th><th>총액</th><th>비용처리 금액</th></tr></thead>
        <tbody>{summary.byEmployee.map(d=><tr key={d.employeeNo}><td>{d.employeeName} · {d.employeeNo}</td><td>{d.department}</td>
          <td>{d.count}건</td><td>{won(d.totalAmount)}</td><td>{won(d.expenseAmount)}</td></tr>)}</tbody></table></div></section>
    </>}
  </section>
}

type PanelProps={status:Status;rows:ReturnType<typeof compareRows>;reasons:string[];confirmed:boolean;busy:boolean;onConfirm:()=>void}
function ComparePanel({status,rows,reasons,confirmed,busy,onConfirm}:PanelProps){
  return <section className="compare block">
    <div className="section-title"><h3>항목별 대조</h3>
      <button className={confirmed?'btn':'btn primary'} disabled={busy} onClick={onConfirm}><Icon name="check"/>{confirmed?'검토 취소':'검토 완료'}</button></div>
    <small>차액은 ERP에서 영수증을 뺀 값입니다.</small>
    <div className="table-scroll"><table><thead><tr><th>항목</th><th>영수증</th><th>ERP</th><th>차액</th><th>전표행</th></tr></thead>
      <tbody>{rows.map(r=><tr key={r.label} className={r.equal===false?'different':r.equal===null?'absent':''}>
        <th>{r.label}<small>{r.equal===null?'미확인':r.equal?'일치':'다름'}</small></th>
        <td>{r.receipt}</td><td>{r.erp}</td><td>{r.delta}</td><td>{r.line}</td>
      </tr>)}</tbody></table></div>
    <div className="explanation"><Flag value={status}/><div>{reasons.map(r=><p key={r}>{r}</p>)}
      {rows.filter(r=>r.suggestion).map(r=><b key={r.label}>{r.label} 권장값 {r.suggestion}</b>)}</div></div>
    <small>검토 이력만 남기며 ERP에 직접 쓰지 않습니다.</small>
  </section>
}

function Onsite({finding:f}:{finding:Finding}){
  const [agree,setAgree]=useState(false)
  const [busy,wait]=useState(false)
  const [note,say]=useState('')
  async function check(){
    if(!f.scan||!f.row||busy||!agree)return
    const money=({total,vat,exempt,taxableSupply}:Scan|NonNullable<Finding['row']>)=>({total,vat,exempt,taxableSupply})
    wait(true);say('현장 응답 대기 중 · 다른 항목의 검토를 계속할 수 있습니다.')
    try{
      const input={manual:true,anonymous:true,receipt:money(f.scan),erp:money(f.row)}
      const result=await api<{source:string;status:string;inspect:(keyof typeof amounts)[]}>('/onsite/check',{...post(input),signal:AbortSignal.timeout(95000)})
      say(result.source+' · '+(result.status==='balanced'?'금액 일치':result.status==='missing'?'항목 확인 필요':'금액 차이')+' '+result.inspect.map(k=>amounts[k]).join(', '))
    }catch(e){say(reason(e))}finally{wait(false);setAgree(false)}
  }
  return <div className="onsite block">
    <h3>최종 평가용 금액 재검토</h3>
    <label className="check"><input type="checkbox" checked={agree} onChange={e=>setAgree(e.target.checked)}/>사내 Wi-Fi 연결과 비식별 금액 한 건 전송을 확인했습니다.</label>
    <button className="btn" disabled={!agree||busy} onClick={check}>사내 LLM으로 한 건 확인</button>
    {note&&<small role="status">{note}</small>}
  </div>
}

export function AdminApp({settings}:{settings:Settings}){
  const [tab,view]=useState<'compare'|'summary'|'inbox'>('compare')
  const [month,setMonth]=useState(monthNow)
  const [scans,setScans]=useState<Scan[]>([])
  const [lines,setLines]=useState<Line[]>([])
  const [ledgerName,labelLedger]=useState('')
  const [coverage,cover]=useState(false)
  const [group,setGroup]=useState('')
  const [filter,show]=useState<Filter>('전체')
  const [search,find]=useState('')
  const [selected,select]=useState(0)
  const [editing,edit]=useState<Scan|null>(null)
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
  const f=findings[selected]
  const ref=refs[selected]
  const current=decisions[ref]
  const count=(k:Filter,i:number)=>{
    if(k==='검토 완료')return !!decisions[refs[i]]?.confirmed
    if(k==='미검토')return !decisions[refs[i]]?.confirmed
    return k==='전체'||findings[i]?.status===k
  }
  const visible=(k:Filter)=>findings.map((_,i)=>i).filter(i=>count(k,i)&&queryText(findings[i]).includes(search.toLowerCase()))
  const positions=visible(filter)
  const mode=demoMode?'합성 예시 · 모의 판독':'로컬 OCR'
  const isActive=!!(scans.length||lines.length)
  useEffect(()=>()=>cancel.current?.abort(),[])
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
  function resetFocus(){
    show('전체');select(0);find('');edit(null);fail('');identify([])
  }
  function clear(){
    if(isActive&&!confirm('현재 대조 목록을 닫을까요? 저장한 검토 기록은 유지됩니다.'))return
    resetFocus();setScans([]);setLines([]);markDemo(false);labelLedger('');cover(false);setGroup('');time(0);expand(true);report('')
  }
  function example(){
    const data=demo()
    resetFocus();markDemo(true);setScans(data.scans);setLines(data.lines)
    labelLedger('합성 전표.xlsx');cover(false);expand(false);time(0)
  }
  async function ledger(file?:File){
    if(!file||loading)return
    load(true);fail('');report('전표를 확인하고 있습니다.')
    try{
      const result=await readERP(file)
      if(!result.rows.length)throw new Error('원장에 전표행이 없습니다.')
      resetFocus();setLines(result.rows);labelLedger(file.name);cover(false);setGroup('')
      if(result.issues?.length)fail('전표에서 확인이 필요한 항목 '+result.issues.length+'건이 발견됐습니다.')
      if(scans.length)expand(false)
    }catch(e){fail(reason(e))}finally{load(false);report('')}
  }
  async function run(files:Upload[],controller?:AbortController){
    if(!files.length)return
    const stop=controller??new AbortController()
    cancel.current=stop
    const started=performance.now()
    const errors:string[]=[]
    const taken=new Set(scans.map(s=>[s.file,s.location,s.fingerprint].join('|')))
    resetFocus();load(true);cover(false)
    let added=0
    for(let index=0;index<files.length;index++){
      if(stop.signal.aborted)break
      const {file,registered}=files[index]
      const label=(index+1)+' / '+files.length+' · '+file.name
      report(label)
      try{
        await recognize(file,stop.signal,location=>report(label+' · '+location),r=>{
          const key=[r.file,r.location,r.fingerprint].join('|')
          if(taken.has(key))return
          taken.add(key)
          added++
          const source=registered?'사원 등록 사진 · 로컬 OCR':r.source
          const voucherNo=group||voucherOf(file.name)||(vouchers.length===1?vouchers[0]:null)
          setScans(prev=>[...prev,{...r,source,voucherNo,originalFile:file,employee:registered?{...evidence({...registered,location:''}),merchantName:registered.merchantName}:undefined}])
        })
      }catch(e){if(!stop.signal.aborted)errors.push(file.name+' · '+reason(e))}
    }
    if(stop.signal.aborted)errors.push('인식을 중단했습니다. 완료된 항목은 유지했습니다.')
    if(!added&&!errors.length)errors.push('같은 위치의 동일한 사진이 이미 있습니다.')
    if(errors.length)fail(errors.join(' / '))
    time(Math.round((performance.now()-started)/100)/10)
    report('');load(false)
    if(added&&lines.length)expand(false)
  }

  async function registered(){
    const stop=new AbortController()
    cancel.current=stop
    load(true);report('등록 사진을 불러오고 있습니다.');fail('')
    try{
      const {items}=await api<{items:Receipt[]}>('/receipts?month='+month,{signal:stop.signal})
      const photos=items.filter(r=>r.image)
      if(!photos.length)throw new Error('해당 월에 사진을 첨부한 영수증이 없습니다.')
      const files:Upload[]=[]
      for(const r of photos.slice(0,60)){
        const blob=await (await checked('/receipts/'+r.id+'/image',{signal:stop.signal})).blob()
        const name='등록-'+r.id.slice(0,8)+'.'+(blob.type.split('/')[1]||'png')
        files.push({file:new File([blob],name,{type:blob.type}),registered:r})
      }
      await run(files,stop)
      if(photos.length>60)fail('한 번에 최근 60건까지 읽습니다. 원본 파일로 추가할 수 있습니다.')
    }catch(e){fail(reason(e))}finally{load(false);report('')}
  }
  async function confirmFinding(){
    if(!ref||busy||!current)return
    lock(true);fail('')
    const next=!current.confirmed
    try{
      const result=await api<Decision>('/reviews',post({ref,confirmed:next,previous:current.stamp}))
      decide(prev=>({...prev,[ref]:result}))
      const more=positions.filter(i=>i!==selected&&(!next||!decisions[refs[i]]?.confirmed))
      if(next&&more.length)select(more.find(i=>i>selected)??more[0])
      else if(filter==='검토 완료'||filter==='미검토'){show('전체')}
    }catch(e){fail(reason(e));requery(x=>x+1)}finally{lock(false)}
  }
  function changeSource(newValue:Scan){
    const original=f?.scan
    const index=original?scans.indexOf(original):-1
    const value={...newValue,corrected:true,original:original?.original??(original?evidence(original):undefined)}
    if(index<0){setScans(prev=>[...prev,value]);select(scans.length)}
    else setScans(prev=>prev.map((s,i)=>i===index?value:s))
    show('전체');find('');edit(null);identify([])
  }
  function addManual(){
    const s={...empty,location:'직접 입력 '+(scans.length+1),file:'수동 증빙',voucherNo:group||vouchers[0]||null}
    resetFocus();setScans(prev=>[...prev,s]);select(scans.length);edit(s);expand(false)
  }
  function chooseFilter(next:Filter){
    show(next);select(visible(next)[0]??-1);edit(null)
  }
  function chooseRow(index:number){
    select(index);edit(null)
    if(window.innerWidth<900)requestAnimationFrame(()=>detail.current?.scrollIntoView({block:'start'}))
  }
  const source=f?.scan
  return <>
    <div className="headline">
      <div><h1>재무 검토</h1><p>{mode} · {settings.provider.enabled?'사내 LLM 수동 검토 가능':'사내 LLM 꺼짐'}</p></div>
      <div className="segmented">
        <button aria-pressed={tab==='compare'} onClick={()=>view('compare')}>전표 대조</button>
        <button aria-pressed={tab==='inbox'} onClick={()=>view('inbox')}>사원 제출함</button>
        <button aria-pressed={tab==='summary'} onClick={()=>view('summary')}>월별 집계</button>
      </div>
    </div>
    {tab==='summary'?<Monthly month={month} setMonth={setMonth}/>:tab==='inbox'?<Inbox month={month} setMonth={setMonth}/>:<>
      <section className="panel import block">
        <div className="section-title">
          <div className="actions"><h2>대조 자료</h2><Flag value={mode}/></div>
          <div className="actions">
            {!isActive&&<button className="btn" disabled={loading} onClick={example}>합성 예시로 체험</button>}
            {isActive&&<button className="link" disabled={loading||busy} onClick={clear}><Icon name="reset"/>새 대조</button>}
            {isActive&&!demoMode&&<button className="btn" onClick={()=>expand(x=>!x)}>{expanded?'입력 접기':'자료 추가'}</button>}
          </div>
        </div>
        {expanded&&!demoMode&&<>
          <div className="upload-grid">
            <input hidden type="file" aria-label="ERP 엑셀 선택" accept=".xlsx" ref={first} onChange={e=>{void ledger(e.target.files?.[0]);e.target.value=''}}/>
            <input hidden type="file" multiple aria-label="원본 문서 선택" accept=".pdf,.pptx,.xlsx,.png,.jpg,.jpeg,.webp" ref={second}
              onChange={e=>{void run(Array.from(e.target.files??[]).map(file=>({file})));e.target.value=''}}/>
            <button className="drop" disabled={loading||busy} onClick={()=>first.current?.click()}
              onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();if(!loading)void ledger(e.dataTransfer.files[0])}}>
              <Icon name="file" size={30}/><span><b>{ledgerName||'1. ERP 전표 선택'}</b><small>{lines.length?lines.length+'행 · '+vouchers.length+'개 전표':'XLSX · 수정 전 원장'}</small></span><Icon name="upload"/></button>
            <button className="drop" disabled={loading||busy} onClick={()=>second.current?.click()}
              onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();if(!loading)void run(Array.from(e.dataTransfer.files).map(file=>({file})))}}>
              <Icon name="scan" size={30}/><span><b>2. 영수증 원본 일괄 선택</b><small>PDF, PPTX, XLSX, 사진 · 파일당 40MB</small></span><Icon name="upload"/></button>
          </div>
          <div className="actions">
            <label className="month"><span>대상 전표</span><select value={group} disabled={loading} onChange={e=>setGroup(e.target.value)}>
              <option value="">파일명 대괄호로 연결</option>{vouchers.map(v=><option key={v}>{v}</option>)}</select></label>
            <Month month={month} set={setMonth}/>
            <button className="btn" disabled={loading||busy} onClick={registered}>등록 사진 가져오기</button>
            <button className="link" disabled={loading||busy} onClick={addManual}><Icon name="plus"/>직접 입력</button>
          </div>
        </>}
        {isActive&&<div className="actions"><small>{ledgerName||'ERP 미선택'} · {lines.length}행 · 영수증 후보 {scans.length}건 {elapsed>0&&' · 직전 분석 '+elapsed+'초'}</small>
          {!demoMode&&<label className="check"><input type="checkbox" disabled={loading||busy} checked={coverage} onChange={e=>{cover(e.target.checked);resetFocus()}}/>대상 전표의 증빙을 모두 올림</label>}</div>}
        {loading&&<div className="actions"><span role="status" className="progress">{progress}</span><button className="btn" onClick={()=>cancel.current?.abort()}>중단</button></div>}
      </section>
      <Alert>{error}</Alert>
      {!isActive&&!loading?<div className="empty panel"><Icon name="list" size={40}/><b>전표와 증빙을 올리면 대조 결과가 표시됩니다.</b>
        <small>다른 사진과 함께 찍힌 영수증도 원본 위치별로 나눠서 확인할 수 있습니다.</small></div>:<>
        <div className="metrics panel filters">
          {(['전체',...states,'검토 완료'] as Filter[]).map(k=><button key={k} data-status={k} aria-pressed={filter===k}
            onClick={()=>chooseFilter(k)}><small>{k}</small><strong>{findings.filter((_,i)=>count(k,i)).length}건</strong></button>)}
        </div>
        <div className="review-grid">
          <aside className="panel block queue">
            <div className="section-title"><h2>거래 목록</h2><button className="link" onClick={()=>chooseFilter('미검토')}>미검토만</button></div>
            <input type="search" value={search} aria-label="거래 목록 검색" placeholder="거래처, 전표행, 누락, 중복" onChange={e=>{const s=e.target.value;find(s);edit(null);select(findings.findIndex((r,i)=>count(filter,i)&&queryText(r).includes(s.toLowerCase())))}}/>
            <div className="queue-items">{!positions.length?<small>조건에 맞는 거래가 없습니다.</small>:positions.map(i=>{
              const a=findings[i]
              return <button key={i} className="queue-item" aria-pressed={selected===i} onClick={()=>chooseRow(i)}>
                <span><b>{identityText(a)}</b><Flag value={a.status}/></span>
                <span><small>{a.scan?.paidOn||a.row?.paidOn||'날짜 미확인'}</small><strong>{won(a.scan?a.scan.total:a.row?.total)}</strong></span>
                <small>{decisions[refs[i]]?.confirmed?'검토 완료 · ':''}{a.scan?.location||tables(a)}</small>
              </button>
            })}</div>
          </aside>

          <section className="panel block detail" ref={detail}>
            {f?<>
              <div className="section-title"><h2>{identityText(f)}</h2>
                <div className="actions"><Flag value={f.status}/>{current?.confirmed&&<Flag value="검토 완료"/>}
                  <button className="link" disabled={busy||loading} onClick={()=>requery(v=>v+1)}><Icon name="reset"/>기록 조회</button></div></div>
              <div className="sources">
                <div><small>영수증 원본</small><strong>{source?.file||'원본 미연결'}</strong>
                  <p>{source?.location}</p>
                  {source&&<small>{source.source}{source.corrected?' · 직접 보완':''}</small>}</div>
                <div><small>ERP 전표</small><strong>{f.row?.voucherNo||source?.voucherNo||'전표 미연결'}</strong>
                  <p>{tables(f)||'행 미연결'}</p><small>비용 {won(f.row?.expense)} · 부가세 {won(f.row?.vat)}</small></div>
              </div>
              {source&&<>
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
                {source.original&&<details><summary>보완 전 판독값</summary><p>{source.original.merchantName} · {source.original.paidOn} · 총액 {won(source.original.total)} · 과세 {won(source.original.taxableSupply)} · 부가세 {won(source.original.vat)}</p></details>}
                {editing&&<div className="correction block">
                  <div className="field-grid"><label>연결 전표<select value={editing.voucherNo??''} onChange={e=>edit({...editing,voucherNo:e.target.value||null,selectedId:undefined})}>
                    <option value="">전체에서 검색</option>{vouchers.map(v=><option key={v}>{v}</option>)}</select></label>
                    <label>원본 위치<input value={editing.location} onChange={e=>edit({...editing,location:e.target.value})}/></label></div>
                  <InfoFields value={editing} admin change={d=>edit({...editing,...d,selectedId:undefined})}/>
                  <div className="actions"><button className="btn" onClick={()=>edit(null)}>취소</button><button className="btn primary" onClick={()=>changeSource(editing)}>보완 후 다시 대조</button></div>
                </div>}
                {(f.candidates.length>1||!f.row)&&!!f.candidates.length&&<details open={!f.row}>
                  <summary>연결 후보 {f.candidates.length}건</summary>{f.candidates.map(c=><div className="candidate" key={c.row.id}>
                    <span>{c.row.merchantName} · {c.row.paidOn} · {won(c.row.total)}<small>{c.row.voucherNo} · {c.row.tax?.lineNo??c.row.cost?.lineNo} · {c.signs.join(', ')}</small></span>
                    <button className="btn" disabled={busy||loading||!!editing} onClick={()=>{
                      setScans(prev=>prev.map(s=>s===source?{...source,selectedId:c.row.id}:s));show('전체');identify([])
                    }}>이 거래 선택</button></div>)}</details>}
              </>}
              <ComparePanel status={f.status} rows={compareRows(f)} reasons={f.reasons}
                confirmed={!!current?.confirmed} busy={busy||loading||!current||!!editing} onConfirm={confirmFinding}/>
              {current?.stamp&&<small>마지막 확인 변경 · {new Date(current.stamp).toLocaleString('ko-KR')}</small>}
              {settings.provider.enabled&&!demoMode&&f.scan&&f.row&&<Onsite key={ref} finding={f}/>}
            </>:<div className="empty">목록에서 검토할 거래를 선택하세요.</div>}
          </section>
        </div>
      </>}
    </>}
  </>
}
