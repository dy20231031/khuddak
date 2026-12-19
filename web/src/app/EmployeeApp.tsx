import {BuroKeypad} from './BuroKeypad'
import {BuroHome} from './BuroHome'
import {Participation} from './Participation'
import {normalizeEmployeeNo} from '../../../server/src/normalize.ts'
import {checkSettlement} from '../../../integration/settlement.ts'
import {OpenRow,Shortcut} from './BuroList'
import {useEffect,useRef,useState} from 'react'
import {CaptureScreen,type EmployeeReceipt} from '../ui'
import {api,ApiError,demoPhoto,monthNow,post,readPhoto,reason,recognize,won,stateNames,
  type Account,type Draft,type Employee,type Project,type Receipt,type Settings} from './api'
import {Alert,Exports,Flag,Icon,InfoFields,Month,unbalanced,useObjectURL} from './common'
import type {Scan} from '../core/ledger'
import {WorkflowLog} from './WorkflowLog'
import {OriginalViewer} from './OriginalViewer'
import {PhotoChoice,PhotoReview,hasReceiptInput,type PhotoRead} from './PhotoChoice'
import {useDraftGuard} from './DraftGuard'
import './employee-month.css'

type Stage='home'|'history'|'photo'|'amount'|'usage'
type PhotoAction='scan'|'manual'
const blank=(employeeNo:string):Draft=>({employeeNo,merchantName:'',businessNo:null,paidOn:null,approvalNo:null,
  total:null,taxableSupply:null,exempt:null,vat:null,projectId:null,purposeAccount:null,purposeSubAccount:null,companions:[]})
const needsCheck=(r:Receipt)=>r.workflow?.state==='returned'||r.workflow?.state!=='approved'&&
  (r.duplicateState==='suspect'||checkSettlement(r).blocked||r.taxableSupply==null||r.exempt==null||!r.approvalNo)
const filters={all:'전체 상태',pending:'확인할 영수증',returned:stateNames.returned,check:'확인 필요',submitted:stateNames.submitted,approved:stateNames.approved} as const
type Filter=keyof typeof filters
const statusOf=(r:Receipt)=>r.workflow?.state==='returned'?'returned':needsCheck(r)?'check':r.workflow?.state??'submitted'
const returnedFirst=(a:Receipt,b:Receipt)=>Number(b.workflow?.state==='returned')-Number(a.workflow?.state==='returned')
const card=(r:Receipt):EmployeeReceipt=>({id:r.id,merchant:r.merchantName,paidOn:r.paidOn,total:r.total,
  reason:r.workflow?.state==='returned'?r.workflow.reason:null,status:filters[statusOf(r)]})
function monthlySum(rows:Receipt[],field:'total'|'expenseAmount'){
  let sum=0,missing=0
  for(const row of rows){
    const value=row[field]
    if(value==null)missing++
    else sum+=value
  }
  return {amount:missing>0&&missing===rows.length?null:sum,missing}
}
function toDraft(r:Receipt){
  const result=blank(r.employeeNo)
  for(const field of Object.keys(result) as (keyof Draft)[])Object.assign(result,{[field]:r[field]})
  return result
}
export function EmployeeApp({user,settings,logout}:{user:Employee;settings:Settings;logout:()=>void}){
  const [mobile,setMobile]=useState(()=>matchMedia('(max-width:760px)').matches)
  useEffect(()=>{
    const media=matchMedia('(max-width:760px)')
    const change=()=>setMobile(media.matches)
    media.addEventListener('change',change)
    return ()=>media.removeEventListener('change',change)
  },[])
  const [stage,setStage]=useState<Stage>('home')
  const [participating,switchList]=useState(false)
  const [month,setMonth]=useState(monthNow)
  const [rows,setRows]=useState<Receipt[]>([])
  const [loading,setLoading]=useState(true)
  const [refresh,reload]=useState(0)
  const [error,setError]=useState('')
  const [notice,inform]=useState('')
  const [query,search]=useState('')
  const [filter,filterBy]=useState<Filter>('all')
  const [loadError,failList]=useState('')
  const [people,setPeople]=useState<Employee[]>([])
  const [accounts,setAccounts]=useState<Account[]>([])
  const [live,setLive]=useState(settings.organization==='erp')
  const [projectQuery,setProjectQuery]=useState('')
  const [searching,setSearching]=useState(false)
  const [projectMessage,setProjectMessage]=useState('')
  const [projects,setProjects]=useState<Project[]>([])
  const [external,setExternal]=useState('')
  const [personQuery,findPeople]=useState('')
  const [draft,setDraft]=useState<Draft>(()=>blank(user.employeeNo))
  const [editing,edit]=useState<Receipt>()
  const [file,setFile]=useState<File>()
  const [reading,setReading]=useState(false)
  const [working,setWorking]=useState(false)
  const [approval,approve]=useState(false)
  const [remove,setRemove]=useState(false)
  const [conflict,setConflict]=useState(false)
  const [origin,setOrigin]=useState('')
  const camera=useRef<HTMLInputElement>(null),picker=useRef<HTMLInputElement>(null)
  const controller=useRef<AbortController|null>(null)
  const locked=useRef(false),key=useRef(crypto.randomUUID())
  const photoReturn=useRef<{stage:'amount'|'usage';file?:File;origin:string;approval:boolean;key:typeof key.current;error:string}|null>(null)
  const [photoAction,setPhotoAction]=useState<PhotoAction|null>(null)
  const [photoRead,setPhotoRead]=useState<PhotoRead|null>(null)
  const [missingPhoto,setMissingPhoto]=useState(false)
  const guard=useDraftGuard({employeeNo:user.employeeNo,draft,editing,external,
    hadPhoto:missingPhoto||!!file||!!photoReturn.current?.file,key:photoReturn.current?.key??key.current,
    restore(saved,row){
      reset(row)
      setDraft({...saved.draft,companions:saved.draft.companions.map(c=>c.type==='external'?c:
        {...c,name:people.find(p=>p.employeeNo===c.employeeNo)?.name??c.employeeNo})})
      setExternal(saved.external);setMissingPhoto(saved.hadPhoto);key.current=saved.key
      setOrigin('임시저장 복원');go('amount')
    }})
  const selection=useRef(0)
  const [preparing,prepare]=useState(false)
  const image=useObjectURL(file)
  const preview=image||editing?.image?.url
  const approved=editing?.workflow?.state==='approved'
  const returned=editing?.workflow?.state==='returned'
  const version=editing?.workflow?.version
  const versionHeaders:Record<string,string>=version?{'X-Receipt-Version':String(version)}:{}
  const pending=rows.filter(needsCheck).sort(returnedFirst)
  const requests=pending.filter(r=>r.workflow?.state==='returned').length
  const counted=rows.filter(r=>r.duplicateState!=='suspect')
  const payment=monthlySum(counted,'total'),expense=monthlySum(counted,'expenseAmount')
  const placeholder=loading?'…':loadError?'—':''
  const selectedAccount=accounts.find(a=>a.account===draft.purposeAccount)
  const sameNo=(a:string,b:string)=>normalizeEmployeeNo(a)===normalizeEmployeeNo(b)
  const normalizedGuest=(name:string)=>name.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase()
  const outside=draft.companions.flatMap(c=>c.type==='external'?[normalizedGuest(c.name)]:[])
  const repeatedGuest=!!external.trim()&&outside.includes(normalizedGuest(external))
  const available=people.filter(p=>!sameNo(p.employeeNo,user.employeeNo)&&!draft.companions.some(c=>c.type==='internal'&&sameNo(c.employeeNo,p.employeeNo))&&
    (p.employeeNo+p.name+p.department).toLowerCase().replace(/[\s-]/g,'').includes(personQuery.toLowerCase().replace(/[\s-]/g,'')))
  const amountCheck=checkSettlement(draft)
  const [paidRows,cachePaid]=useState<Receipt[]>([])
  const [blockedCopy,compareCopy]=useState<Receipt>()
  const paidMonth=draft.paidOn?.slice(0,7)
  const composing=stage==='usage'||stage==='amount'
  useEffect(()=>{
    cachePaid([])
    if(!composing||!paidMonth||paidMonth===month||!/^\d{4}-\d{2}$/.test(paidMonth))return
    let active=true
    api<{items:Receipt[]}>('/receipts?month='+paidMonth).then(({items})=>{if(active)cachePaid(items)})
      .catch(()=>{ /* DB duplicate enforcement still runs on every save. */ })
    return ()=>{active=false}
  },[composing,paidMonth,month,refresh])
  const duplicate=blockedCopy??(paidMonth===month?rows:paidRows).find(r=>r.id!==editing?.id&&draft.approvalNo?.trim()&&r.approvalNo===draft.approvalNo.trim()
    &&r.paidOn===draft.paidOn&&r.businessNo?.replace(/\D/g,'')===draft.businessNo?.replace(/\D/g,''))
  const comparison=duplicate&&!approved&&<div className="duplicate-compare" role="alert">
    <b>중복 확인 · 본인 등록 내역</b>
    <p>{duplicate.paidOn} · {duplicate.merchantName} · 승인번호 {duplicate.approvalNo??'미확인'}</p>
    <strong>기존 {won(duplicate.total)} · 입력 {won(draft.total)}</strong>
    <button className="link" type="button" disabled={working||reading} onClick={()=>{
      if(confirm('현재 입력 대신 기존 영수증을 열까요?')){reset(duplicate);changeMonth(duplicate.paidOn!.slice(0,7));go('amount')}
    }}>기존 영수증 열기</button>
  </div>
  useEffect(()=>{
    let active=true
    setLoading(true);failList('')
    api<{items:Receipt[]}>('/receipts?month='+month).then(r=>{if(active)setRows(r.items)})
      .catch(e=>{if(active){setRows([]);failList(reason(e))}}).finally(()=>{if(active)setLoading(false)})
    return ()=>{active=false}
  },[month,refresh])
  useEffect(()=>{
    if(stage!=='home'&&stage!=='history')return
    let active=true
    const refreshList=()=>{
      if(document.hidden)return
      api<{items:Receipt[]}>('/receipts?month='+month)
        .then(r=>{if(active){setRows(r.items);failList('')}})
        .catch(()=>{})
    }
    const timer=window.setInterval(refreshList,12000)
    window.addEventListener('focus',refreshList)
    return ()=>{active=false;window.clearInterval(timer);window.removeEventListener('focus',refreshList)}
  },[month,stage,refresh])
  useEffect(()=>{
    let active=true
    Promise.all([api<{items:Employee[]}>('/lookups/employees'),api<{items:Account[]}>('/lookups/accounts'),api<{items:Project[];source?:string}>('/lookups/projects')])
      .then(([p,a,r])=>{if(active){setLive(r.source==='erp');setPeople(p.items);setAccounts(a.items)
        setProjects(r.items.filter(v=>v.active));setProjectQuery('');setProjectMessage('')}})
      .catch(()=>{if(active)setError('선택 목록을 가져오지 못했습니다. 다시 조회해 주세요.')})
    return ()=>{active=false}
  },[refresh,stage==='usage'])
  useEffect(()=>()=>controller.current?.abort(),[])
  useEffect(()=>{
    if(!live||stage!=='usage')return
    setPeople([])
    if(!personQuery.trim())return
    let active=true
    const timer=window.setTimeout(()=>{
      api<{items:Employee[]}>('/lookups/employees/search',post({query:personQuery})).then(r=>{if(active)setPeople(r.items)})
        .catch(e=>{if(active)setError(reason(e))})
    },250)
    return ()=>{active=false;window.clearTimeout(timer)}
  },[personQuery,live,stage])
  async function searchProjects(){
    if(searching)return
    setSearching(true);setProjectMessage('')
    try{
      const r=await api<{items:Project[]}>('/lookups/projects/search',post({query:projectQuery.trim()}))
      setProjects(r.items)
      setProjectMessage(r.items.length?'검색 결과 '+r.items.length+'건입니다. 아래에서 선택하세요.':'검색 결과가 없습니다. 다른 이름이나 번호를 입력하세요.')
    }catch(e){setProjects([]);setProjectMessage(reason(e))}finally{setSearching(false)}
  }
  function go(to:Stage){
    if(to!=='history')switchList(false)
    if(to!=='photo'){selection.current++;prepare(false);photoReturn.current=null;setPhotoAction(null)}
    setStage(to);setError('');inform('');setRemove(false)
    document.querySelector('.workspace')?.scrollTo({top:0})
    window.scrollTo({top:0})
  }
  function reset(r?:Receipt){
    compareCopy(undefined)
    selection.current++;prepare(false);photoReturn.current=null
    setMissingPhoto(false)
    setPhotoAction(null);setPhotoRead(null);setProjectQuery('');setProjectMessage('')
    controller.current?.abort();controller.current=null;edit(r);setReading(false);setFile(undefined);setOrigin('')
    setDraft(r?toDraft(r):blank(user.employeeNo));setExternal('');findPeople('');approve(false);setConflict(false)
    key.current=crypto.randomUUID()
  }
  function start(){reset();go('photo')}
  function leaveEditor(){
    if(!guard.allowDiscard())return
    reset();go('history')
  }
  function changePhoto(){
    if(working||reading||editing||(stage!=='amount'&&stage!=='usage'))return
    photoReturn.current={stage,file,origin,approval,key:key.current,error}
    go('photo')
  }
  function leavePhoto(){
    const previous=photoReturn.current
    if(!previous){if(guard.allowDiscard()){reset();go('home')}return}
    controller.current?.abort();controller.current=null;setReading(false)
    setFile(previous.file);setOrigin(previous.origin);approve(previous.approval);key.current=previous.key
    go(previous.stage);setError(previous.error)
  }
  function clearFilters(){search('');filterBy('all')}
  function changeMonth(value:string){
    if(value===month)return
    setRows([]);setLoading(true);failList('');clearFilters()
    setMonth(value);inform('');setError('')
  }
  function select(id:string){
    const row=rows.find(r=>r.id===id)
    if(row){reset(row);go('amount')}
  }
  function patch(data:Partial<Draft>){
    compareCopy(undefined)
    setDraft(d=>({...d,...data}));key.current=crypto.randomUUID();setError('');approve(false)
  }
  async function choose(photo:File|Promise<File>){
    const request=++selection.current
    prepare(true)
    try{
      setError('')
      const next=await readPhoto(await photo)
      if(selection.current!==request)return
      controller.current?.abort()
      setFile(next);setOrigin('');approve(false);key.current=crypto.randomUUID()
    }catch(e){if(selection.current===request)setError(reason(e))}
    finally{if(selection.current===request)prepare(false)}
  }
  function acceptPhoto(action:PhotoAction,choice?:'same'|'new'){
    const previous=photoReturn.current
    // 같은 이름의 파일도 다른 영수증일 수 있다. 미리보기만 바꾼 동안은 원래 입력으로 돌아갈 수 있다.
    const changed=previous&&file&&file!==previous.file
    if(changed&&!reading&&!choice&&(hasReceiptInput(draft)||external||personQuery||projectQuery||previous.approval)){
      setPhotoAction(action)
      return
    }
    setPhotoAction(null)
    if(choice==='new'){
      // 이전 사진과 등록 키까지 비우고 지금 선택한 파일만 새 초안에 연결한다.
      reset()
      setFile(file)
    }
    if(action==='manual'){
      if(changed)setPhotoRead(null)
      manual()
    }else void analyze(!!previous&&choice!=='new')
  }
  async function analyze(retry=false){
    if(!file||reading)return
    const request=new AbortController()
    controller.current=request
    const found:Scan[]=[]
    setReading(true);setError('')
    const timeout=window.setTimeout(()=>request.abort(),60_000)
    try{
      await recognize(file,request.signal,()=>{},s=>found.push(s))
      if(request!==controller.current)return
      if(found.length!==1)throw new Error('한 장씩 선택하거나 직접 입력하세요.')
      const {businessNo,merchantName,paidOn,approvalNo,total,taxableSupply,exempt,vat,warning}=found[0]
      const read={businessNo,merchantName:merchantName??'',paidOn,approvalNo,total,taxableSupply,exempt,vat}
      // 재시도 때 사람이 입력한 0원·번호·날짜도 유지한다.
      if(retry){
        setDraft(prev=>({...prev,...Object.fromEntries(Object.entries(read).filter(([key])=>{
          const current=prev[key as keyof Draft]
          return current==null || current===''
        }))}))
        key.current=crypto.randomUUID();approve(false)
      }else patch(read)
      setPhotoRead(retry?read:null)
      setOrigin((file.name==='sample.png'?'합성 사진 · ':'')+'로컬 OCR 판독')
      go('amount')
      if(warning)setError(warning)
    }catch(e){
      if(request===controller.current){
        go('amount');setOrigin('직접 입력');setPhotoRead(null)
        setError(reason(e)+' 사진은 유지했습니다. 아래에서 입력을 계속하세요.')
      }
    }finally{
      window.clearTimeout(timeout)
      if(request===controller.current)setReading(false)
    }
  }
  function manual(){
    controller.current?.abort(); controller.current=null;setReading(false);setOrigin('직접 입력');go('amount')
  }
  function validate(){
    if(!draft.merchantName.trim())return '거래처를 입력하세요.'
    if(!/^\d{10}$/.test((draft.businessNo??'').replace(/[\s-]/g,'')))return '사업자등록번호를 숫자 10자리로 확인하세요.'
    if(!draft.paidOn)return '결제일을 선택하세요.'
    if(draft.vat!==null&&draft.total!==null&&draft.vat>draft.total)return '부가세가 총액보다 큽니다.'
    return ''
  }

  function failedChange(e:unknown){
    if(e instanceof ApiError&&e.code==='DUPLICATE_RECEIPT'){
      const submittedKey=key.current
      if(e.duplicateOf)api<{receipt:Receipt}>('/receipts/'+e.duplicateOf).then(({receipt})=>{
        if(key.current===submittedKey&&receipt.employeeNo===user.employeeNo)compareCopy(receipt)
      }).catch(()=>{})
      approve(false)
      setError('이미 등록된 영수증입니다. 저장하지 않았습니다. 입력한 정보와 사진을 확인해 주세요.')
      return
    }
    if(e instanceof ApiError&&['STALE_RECEIPT','RECEIPT_APPROVED'].includes(e.code))setConflict(true)
    setError(reason(e))
  }
  async function latest(){
    if(!editing||working||!confirm('현재 편집 중인 내용을 닫고 다른 기기에서 저장한 내용을 불러올까요?'))return
    setWorking(true)
    try{
      const {receipt}=await api<{receipt:Receipt}>('/receipts/'+editing.id)
      reset(receipt);setMonth(receipt.paidOn!.slice(0,7));go('amount');reload(x=>x+1)
    }catch(e){setError(reason(e))}
    finally{setWorking(false)}
  }
  async function save(){
    if(locked.current||reading)return
    if(validate()){go('amount');setError(validate());return}
    if(Boolean(draft.purposeAccount)!==Boolean(draft.purposeSubAccount)){setError('계정과목과 세목을 함께 선택하세요.');return}
    if(external.trim()){setError('외부 동반자를 추가하거나 입력을 지워 주세요.');return}
    if(new Set(outside).size!==outside.length){setError('이미 추가한 외부 동반자가 있습니다.');return}
    const inside=draft.companions.flatMap(c=>c.type==='internal'?[normalizeEmployeeNo(c.employeeNo)]:[])
    if(new Set([normalizeEmployeeNo(user.employeeNo),...inside]).size!==inside.length+1){
      setError('본인 또는 이미 추가한 사원은 동반자로 등록할 수 없습니다.');return
    }
    if(!approval){setError('영수증과 입력 내용을 확인하고 아래 확인란을 선택하세요.');return}
    const payload={...draft,companions:draft.companions.map(c=>c.type==='internal'?{type:c.type,employeeNo:c.employeeNo}:c)}
    locked.current=true;setWorking(true);setError('')
    try{
      let result:{receipt:Receipt}
      if(editing)result=await api('/receipts/'+editing.id,{...post(payload,'PATCH'),headers:{'Content-Type':'application/json',...versionHeaders}})
      else{
        const form=new FormData()
        form.set('metadata',JSON.stringify(payload))
        if(file)form.set('image',file,'receipt.'+file.name.split('.').pop())
        result=await api('/receipts',{method:'POST',headers:{'Idempotency-Key':key.current},body:form})
      }
      const message=returned?'보완한 영수증을 다시 제출했습니다.':editing?'변경한 내역을 저장했습니다.':'영수증을 등록했습니다.'
      setMonth(draft.paidOn!.slice(0,7));clearFilters();setLoading(true);reload(x=>x+1)
      reset();go('history');inform(message)
      if(result?.receipt?.duplicateState==='suspect')setError('중복 의심으로 정산에서 제외했습니다. 관리자 확인이 필요합니다.')
      else if(amountCheck.blocked)setError('보완할 항목이 있어 승인 전까지 정산되지 않습니다.')
    }catch(e){failedChange(e)}finally{locked.current=false;setWorking(false)}
  }
  async function erase(){
    if(locked.current||!editing)return
    locked.current=true;setWorking(true)
    try{
      await api('/receipts/'+editing.id,{method:'DELETE',headers:versionHeaders})
      reset();go('history');inform('영수증과 첨부 사진을 삭제했습니다.');reload(x=>x+1)
    }catch(e){failedChange(e)}finally{locked.current=false;setWorking(false)}
  }
  const term=query.trim().toLowerCase()
  const filtered=filter!=='all'||!!term
  const list=rows.filter(r=>(filter==='all'||(filter==='pending'?needsCheck(r):filter===statusOf(r)))&&
    [r.merchantName,r.approvalNo,r.paidOn,r.workflow?.reason].join(' ').toLowerCase().includes(term)).sort(returnedFirst)
  const fileInput=(mobile:boolean)=><input type="file" hidden ref={mobile?camera:picker}
    accept="image/jpeg,image/png,image/webp" capture={mobile?'environment':undefined}
    aria-label={mobile?'카메라로 촬영':'영수증 사진 첨부'}
    onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(!f)return
      if(stage==='home'){reset();go('photo')}
      void choose(f)
    }}/>
  if(guard.pending)return <section className="panel block" aria-label="영수증 임시저장">
    <h2>작성 중인 영수증이 있습니다.</h2>
    <p>이 탭에 임시저장한 내용을 불러와 원본과 다시 확인하세요.
      {guard.hadPhoto&&' 첨부 사진은 저장하지 않아 다시 선택해야 합니다.'}</p>
    <Alert>{guard.error}</Alert>
    <div className="actions">
      <button className="btn primary" disabled={guard.busy} onClick={guard.resume}>이어서 작성</button>
      <button className="btn" disabled={guard.busy} onClick={guard.discard}>임시저장 삭제</button>
    </div>
  </section>
  if(stage==='photo')return <div className="photo-page">
    {fileInput(false)}{fileInput(true)}
    <CaptureScreen preview={image?<img src={image} alt="첨부 영수증 미리보기"/>:<div className="shoot-tip">
      <Icon name="scan" size={54}/><span>한 장씩, 네 모서리가 보이게</span>
      <button type="button" onClick={()=>picker.current?.click()}><Icon name="upload"/>사진 파일 선택</button>
    </div>} onBack={leavePhoto} onShoot={()=>camera.current?.click()}
    onConfirm={file?()=>acceptPhoto('scan'):undefined} busy={reading||preparing} error={error}/>
    {photoReturn.current&&<p className="hint">이전을 누르면 사진 변경을 취소하고 기존 입력으로 돌아갑니다.</p>}
    {photoAction&&<PhotoChoice draft={draft} onChoose={choice=>acceptPhoto(photoAction,choice)} onCancel={leavePhoto}/>}
    <div className="capture-options actions">
      <button className="btn" disabled={reading||preparing} onClick={()=>picker.current?.click()}>{file?'다른 사진 선택':'앨범에서 선택'}</button>
      <button className="btn" disabled={preparing} onClick={()=>acceptPhoto('manual')}>{reading?'인식 중단 후 직접 입력':'직접 입력'}</button>
      {!file&&<button className="link" disabled={preparing} onClick={()=>void choose(demoPhoto())}>합성 사진 체험</button>}
    </div>
  </div>

  if(stage==='home'||stage==='history')return <>
    <Alert>{error||loadError}</Alert><Alert ok>{notice}</Alert>
    <div className={stage==='home'?'market-layout':'history'}>
    {stage==='home'&&<>
      {fileInput(false)}
      <BuroHome key={month} guest={false} user={user} logout={logout} mobile={mobile}
        month={month} rows={rows} pending={pending} loading={loading} select={select} start={start}
        album={()=>picker.current?.click()} manual={()=>{reset();manual()}}
        history={(state,focus)=>{switchList(false);filterBy(state==='확인할 영수증'?'pending':'all');search('');go('history')
          if(focus)requestAnimationFrame(()=>document.querySelector<HTMLInputElement>('.employee-filters input')?.focus())
        }}/>
    </>}
    {(!mobile||stage==='history')&&<div className="ledger employee-month">
      {stage==='history'&&<button className="link home-link" onClick={()=>go('home')}><Icon name="back"/>홈으로</button>}
      <div className="headline">
        {stage==='history'?<h1>내 영수증</h1>:<h2>{user.name} · {user.department}</h2>}
        <Month month={month} set={changeMonth}/>
      </div>
      {stage==='history'&&<div className="buro"><section className="flex justify-between gap-element-gap overflow-x-auto py-page-margin">
        <Shortcut icon="photo_camera" action={start}>영수증 등록</Shortcut>
        <Shortcut icon="edit_note" action={()=>{reset();manual()}}>직접 입력</Shortcut>
        <Shortcut icon="notification_important" action={()=>{switchList(false);filterBy('returned');search('')}}>보완 요청</Shortcut>
        <Shortcut icon="refresh" action={()=>{setError('');reload(i=>i+1)}}>다시 조회</Shortcut>
      </section></div>}
      <div className="finance-switch" role="group" aria-label="내역 구분">
        <button aria-pressed={!participating} onClick={()=>switchList(false)}>직접 결제</button>
        <button aria-pressed={participating} onClick={()=>switchList(true)}>동반 참여</button>
      </div>
      {participating?<Participation month={month} refresh={refresh}/>:<>
      <section className="metrics panel" aria-label="월 전체 합계" aria-busy={loading}>
        <div><small>등록 건수</small><strong>{placeholder||rows.length+'건'}</strong></div>
        <div><small>결제 합계</small><strong>{placeholder||won(payment.amount)}</strong>
          {!placeholder&&payment.missing>0&&<small className="employee-missing">미확인 {payment.missing}건 제외</small>}</div>
        <div><small>비용처리 합계</small><strong>{placeholder||won(expense.amount)}</strong>
          {!placeholder&&expense.missing>0&&<small className="employee-missing">미확인 {expense.missing}건 제외</small>}</div>
        <div><small>확인할 영수증</small><strong>{placeholder||pending.length+'건'}</strong>
          {!placeholder&&requests>0&&<button className="employee-returns" onClick={()=>{search('');filterBy('returned')}}>
            보완 요청 {requests}건 보기<Icon name="next" size={16}/></button>}</div>
      </section>
      <section className="panel block">
        <div className="section-title"><h2>월별 사용 내역</h2><Exports month={month}/></div>
        {rows.length>counted.length&&<p className="review-partial">중복 검토 {rows.length-counted.length}건은 결제·비용 합계에서 제외했습니다.</p>}
        <div className="employee-filters">
          <input aria-label="내역 검색" type="search" placeholder="거래처, 승인번호, 결제일, 보완 사유" value={query} onChange={e=>search(e.target.value)}/>
          <select aria-label="내역 상태" value={filter} onChange={e=>filterBy(e.target.value as Filter)}>
            {Object.entries(filters).map(([value,label])=><option key={value} value={value}>{label}</option>)}
          </select>
          {stage==='home'&&<button className="link" onClick={()=>{setError('');reload(i=>i+1)}}><Icon name="reset"/>다시 조회</button>}</div>
        {!placeholder&&filtered&&<div className="employee-scope">
          <p role="status">목록 {list.length}건 · 월 합계와 엑셀은 전체 {rows.length}건 기준입니다.</p>
          <button className="link" onClick={clearFilters}>필터 초기화</button></div>}
        {loading?<p role="status">불러오는 중…</p>:loadError?<p>월별 내역을 불러오지 못했습니다. 다시 조회해 주세요.</p>:!list.length?<div className="empty">
          <Icon name="empty" size={40}/><b>{rows.length?'검색 결과가 없습니다.':'이달에 등록된 영수증이 없습니다.'}</b>
          {!rows.length&&<button className="btn" onClick={start}><Icon name="camera"/>촬영 또는 파일 첨부</button>}</div>:<>
          {!mobile&&stage==='history'&&<div className="wide-table"><table><thead><tr><th>결제일</th><th>거래처</th><th>승인번호</th><th className="num">총액</th><th className="num">부가세</th><th className="num">비용처리 금액</th><th>사용 목적</th><th>프로젝트</th><th>상태</th><th>상세</th></tr></thead>
            <tbody>{list.map(r=><tr key={r.id}><td>{r.paidOn?.replaceAll('-','.')}</td><td><button className="link" onClick={()=>select(r.id)}>{r.merchantName}</button>{r.workflow?.state==='returned'&&<small className="return-reason">보완 사유 · {r.workflow.reason}</small>}</td><td>{r.approvalNo??'미확인'}</td>
              <td className="num">{won(r.total)}</td><td className="num">{won(r.vat)}</td><td className="num">{won(r.expenseAmount)}</td><td>{accounts.find(a=>a.account===r.purposeAccount)?.name??r.purposeAccount??'—'}</td>
              <td>{projects.find(p=>p.id===r.projectId)?.name??r.projectId??'—'}</td><td><Flag value={card(r).status}/></td>
              <td><button className="link" onClick={()=>select(r.id)}>{r.workflow?.state==='approved'?'보기':r.workflow?.state==='returned'?'보완':'수정'}</button></td></tr>)}</tbody></table></div>}
          {(mobile||stage==='home')&&<div className="buro open-list">
            {list.map(r=><OpenRow key={r.id} aria={mobile?undefined:r.merchantName} title={r.merchantName} subtitle={r.workflow?.state==='returned'?'보완 사유 · '+r.workflow.reason:r.paidOn?.replaceAll('-','.')||'—'}
              value={won(r.total)} status={card(r).status} icon="receipt_long" action={()=>select(r.id)}
              tone={r.workflow?.state==='approved'?2:needsCheck(r)?0:1}/>)}
          </div>}
        </>}
        {stage==='history'&&<p className="hint">비용구분은 원본 계정표와 전표에서 확인된 경우에만 표시합니다. 빈칸 사유는 매핑상태 시트에서 확인하세요.</p>}
      </section>
      </>}
    </div>}
    </div>
  </>

  return <div className="entry">
    <div className="headline"><div>
      <button disabled={working||reading} className="link back" onClick={()=>stage==='usage'?go('amount'):editing?leaveEditor():changePhoto()}><Icon name="back"/>이전</button>
      <h1>{approved?'승인된 영수증':returned?'영수증 보완':editing?'영수증 수정':'영수증 등록'}</h1></div>
      <button disabled={working||reading} className="btn" onClick={leaveEditor}>내역으로</button>
    </div>
    <div className="entry-grid">
      <aside className="panel original">
        <div className="section-title"><h2>첨부 사진</h2>{origin&&<Flag value={origin}/>}</div>
        {preview?<OriginalViewer src={preview} title="첨부 영수증" thumbnail="영수증 원본"/>:<div className="empty"><Icon name="file" size={36}/><span>첨부된 사진이 없습니다.</span></div>}
        {missingPhoto&&!file&&<Alert>원본 사진은 임시저장하지 않습니다. 같은 영수증 사진을 다시 첨부하세요.</Alert>}
        {!editing&&<button className="btn" disabled={reading||working} onClick={changePhoto}><Icon name="upload"/>{file?'사진 변경':missingPhoto?'사진 다시 첨부':'사진 첨부'}</button>}
        {missingPhoto&&!file&&<button className="link" onClick={()=>{key.current=crypto.randomUUID();setMissingPhoto(false)}}>사진 없이 계속</button>}
        {file&&!editing&&stage==='amount'&&origin==='직접 입력'&&<button type="button" className="btn" disabled={reading||working}
          onClick={()=>void analyze(true)}>{reading?'인식 중…':'빈칸만 로컬 OCR 재시도'}</button>}
        <div className="identity"><b>{user.name}</b><small>{user.department} · {user.employeeNo}</small></div>
      </aside>
      <section className="panel block">
        {returned&&<Alert>관리자 보완 요청 · {editing?.workflow?.reason}</Alert>}
        {approved&&<Alert ok>관리자가 승인했습니다. 금액과 사용 정보를 조회할 수 있습니다.</Alert>}
        {editing&&<WorkflowLog receipt={editing}/>}
        {guard.failed&&<Alert>이 탭에서는 임시저장을 사용할 수 없습니다. 등록할 때까지 창을 닫지 마세요.</Alert>}
        <div className="section-title"><h2>{stage==='amount'?'영수증 정보':'사용 목적과 동반자'}</h2><small>{stage==='amount'?'1 / 2':'2 / 2'}</small></div>
        <Alert>{error}</Alert>
        {conflict&&<button className="btn" disabled={working} onClick={latest}><Icon name="reset"/>최신 내역 다시 보기</button>}
        {stage==='amount'?<>
          {photoRead&&<PhotoReview draft={draft} read={photoRead}/>}
          {!approved&&<p className="hint">인식한 항목은 원본과 비교하세요. 빈칸은 미확인으로 저장됩니다.</p>}
          {!approved&&<BuroKeypad value={draft} save={patch}/>}
          <fieldset className="block form-section" disabled={approved}><InfoFields value={draft} change={patch}/></fieldset>
          {comparison}
          <div className="actions between">
            {editing&&!approved&&<button disabled={working||reading||conflict} className="btn danger" onClick={()=>setRemove(true)}>삭제</button>}
            <button className="btn primary" disabled={reading||working||(missingPhoto&&!file)} onClick={()=>validate()?setError(validate()):go('usage')}>{approved?'사용 정보 보기':'사용 정보 입력'}<Icon name="next"/></button>
          </div>
          {remove&&<div className="delete" role="alert"><strong>첨부 사진과 내역을 삭제할까요?</strong>
            <div className="actions"><button disabled={working||reading} className="btn" onClick={()=>setRemove(false)}>취소</button>
            <button disabled={working||reading||conflict} className="btn danger" onClick={erase}>영구 삭제</button></div></div>}
        </>:<>
          <div className="expense"><span>{draft.merchantName} · {draft.paidOn}</span><b>{won(draft.total)}</b></div>
          <fieldset className="block form-section" disabled={approved||working||reading}>
          <div className="field-grid">
            <label>계정과목<select aria-label="계정과목" value={draft.purposeAccount??''} onChange={e=>patch({purposeAccount:e.target.value||null,purposeSubAccount:null})}>
              <option value="">계정과목 선택</option>
              {draft.purposeAccount&&!selectedAccount&&<option disabled value={draft.purposeAccount}>{draft.purposeAccount} (기존 계정 확인 필요)</option>}
              {accounts.map(a=><option key={a.account} value={a.account}>{a.name}</option>)}</select></label>
            <label>계정세목<select aria-label="계정세목" disabled={!selectedAccount} value={draft.purposeSubAccount??''} onChange={e=>patch({purposeSubAccount:e.target.value||null})}>
              <option value="">세목 선택</option>
              {draft.purposeSubAccount&&!selectedAccount?.subAccounts.some(s=>s.subAccount===draft.purposeSubAccount)&&
               <option disabled value={draft.purposeSubAccount}>{draft.purposeSubAccount} (기존 세목 확인 필요)</option>}
              {selectedAccount?.subAccounts.map(s=><option key={s.subAccount} value={s.subAccount}>{s.name}</option>)}</select></label>
          </div>
          {live&&!approved&&<>
            <div className="inline"><label>프로젝트 검색<input type="search" value={projectQuery} onChange={e=>setProjectQuery(e.target.value)}
              onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing&&projectQuery.trim().length>=2){e.preventDefault();void searchProjects()}}}
              disabled={searching} placeholder="번호 또는 이름 2~50자" maxLength={50}/></label>
              <button type="button" className="btn" disabled={searching||projectQuery.trim().length<2} onClick={searchProjects}>{searching?'조회 중':'검색'}</button>
            </div>
            {projectMessage&&<small role="status">{projectMessage}</small>}
          </>}
          <label>프로젝트<select aria-label="프로젝트" value={draft.projectId??''} onChange={e=>patch({projectId:e.target.value||null})}>
              <option value="">프로젝트 선택</option>
              {draft.projectId&&!projects.some(p=>p.id===draft.projectId)&&<option value={draft.projectId}>{draft.projectId} (기존 선택)</option>}
              {projects.map(p=><option key={p.id} value={p.id}>{live?p.id+' / '+p.name:p.name}</option>)}</select></label>
          <small>{live?'ERP 계정, 프로젝트와 동반 사원을 조회합니다. 선택한 동반자 정보는 영수증에 저장됩니다.':(settings.workbookAccounts?'계정표 '+settings.workbookAccounts+'과목 / ':'')+'사원과 프로젝트는 합성 목록입니다.'}</small>
          <div className="section-title"><h3>동반 인원</h3><Flag value={'본인 제외 '+draft.companions.length+'명'}/></div>
          <label>내부 사원 검색<input type="search" value={personQuery} maxLength={60} placeholder={live?'이름 또는 부서':'이름, 사번 또는 부서'} onChange={e=>findPeople(e.target.value)}/></label>
          {personQuery&&<div className="suggestions">{available.length?available.map(p=><button key={p.employeeNo} className="link" onClick={()=>{
            patch({companions:[...draft.companions,{type:'internal',employeeNo:p.employeeNo,name:p.name}]});findPeople('')
          }}>{p.name} · {p.department}<Icon name="plus"/></button>):<small>추가할 사원이 없습니다.</small>}</div>}
          <div className="inline"><label>외부 동반자<input value={external} maxLength={100} placeholder="이름 입력" onChange={e=>setExternal(e.target.value)}/></label>
            <button disabled={!external.trim()||repeatedGuest} className="btn" onClick={()=>{patch({companions:[...draft.companions,{type:'external',name:external.trim()}]});setExternal('')}}>추가</button></div>
          {repeatedGuest&&<Alert>이미 추가한 외부 동반자입니다.</Alert>}
          <div className="actions">{draft.companions.map((c,i)=><button className="btn" key={i} onClick={()=>patch({companions:draft.companions.filter((_,j)=>j!==i)})}>
            {c.type==='internal'?'내부':'외부'} · {c.name}<Icon name="close" size={16}/></button>)}</div>
          {comparison}
          {amountCheck.blocked&&!approved&&<div className="settlement-error" role="alert"><b>보완 대상 · 현재 상태에서는 승인할 수 없습니다.</b>
            {amountCheck.issues.map(issue=><p key={issue}>{issue}</p>)}<p>원본을 확인해 수정하거나 보완 대상으로 저장하세요. 정산에서는 제외됩니다.</p></div>}
          {amountCheck.needsReview&&!approved&&<p className="review-partial">미표시 항목은 추정하지 않고 빈칸으로 유지합니다. 관리자 원본 확인 후 승인할 수 있습니다.</p>}
          </fieldset>
          {!approved&&<label className="check"><input type="checkbox" checked={approval} onChange={e=>approve(e.target.checked)}/>{amountCheck.blocked?'미확인 내용을 보완 대상으로 저장합니다.':'원본과 결제금액, 사용 정보를 확인했습니다.'}</label>}
          <div className="actions between"><button disabled={working||reading} className="btn" onClick={()=>go('amount')}>금액 확인</button>
            {!approved&&<button disabled={working||reading||!approval||conflict} className="btn primary" onClick={save}><Icon name="check"/>{working?'저장 결과 확인 중…':returned?'보완 후 재제출':editing?'수정 저장':'등록 완료'}</button>}</div>
        </>}
      </section>
    </div>
  </div>
}
