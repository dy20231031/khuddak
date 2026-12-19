import {useRef,useState} from 'react'
import type {Scan} from '../core/ledger'
import {ApiError,checked,reason,recognize,voucherOf,type Receipt} from './api'
import {evidence} from './compare'
import './batch-recovery.css'

export const acceptedFiles='.pdf,.pptx,.xlsx,.png,.jpg,.jpeg,.webp'
export type Upload={
  id:string
  input:File|Receipt
  name:string
  voucherNo:string|null
  state:'waiting'|'done'|'failed'|'stopped'|'partial'
  message:string
  originals:string[]
  seen:string[]
}

export function upload(input:File|Receipt,group:string,vouchers:string[]):Upload{
  const name=input instanceof File?input.name:'등록-'+input.id.slice(0,8)+'.'+(input.image?.mime.split('/')[1]||'png')
  return {id:crypto.randomUUID(),input,name,voucherNo:group||voucherOf(name)||(vouchers.length===1?vouchers[0]:null),
    state:'waiting',message:'',originals:[],seen:[]}
}

async function fileKey(input:File|Receipt){
  if(!(input instanceof File))return 'registered:'+input.id
  if(input.size>40*1024*1024)throw new Error('한 파일은 40MB 이하로 선택하세요.')
  const hash=await crypto.subtle.digest('SHA-256',await input.arrayBuffer())
  // A different file name may carry a different voucher. The ledger still
  // needs both scans to flag a repeated image in independent documents.
  return JSON.stringify([input.name,...new Uint8Array(hash)])
}

export async function readBatch(existing:Upload[],selected:Upload[],signal:AbortSignal,
    update:(jobs:Upload[])=>void,progress:(text:string)=>void,add:(scan:Scan)=>boolean){
  const previous=new Map(existing.map(job=>[job.id,job]))
  const jobs=new Map(previous)
  const owners=new Map(existing.flatMap(job=>job.originals.map(key=>[key,job.id] as const)))
  for(const job of selected)jobs.set(job.id,{...job,state:'waiting',message:''})
  const publish=()=>update([...jobs.values()])
  publish()
  let added=0,duplicates=0
  function skipDuplicate(id:string){
    const old=previous.get(id)
    if(old)jobs.set(id,old)
    else jobs.delete(id)
    duplicates++
  }
  for(const [index,job] of selected.entries()){
    if(signal.aborted)break
    const label=(index+1)+' / '+selected.length+' · '+job.name
    progress(label)
    const seen=new Set(job.seen),originals=new Set(job.originals)
    let received=0
    try{
      const key=await fileKey(job.input)
      if(signal.aborted)break
      if(owners.has(key)&&owners.get(key)!==job.id){
        skipDuplicate(job.id)
        continue
      }
      owners.set(key,job.id)
      originals.add(key)
      let employee:Receipt|undefined,file:File
      if(job.input instanceof File)file=job.input
      else{
        employee=job.input
        const blob=await (await checked('/receipts/'+employee.id+'/image',{signal})).blob()
        file=new File([blob],job.name,{type:blob.type})
      }
      if(signal.aborted)break
      await recognize(file,signal,location=>{
        if(!signal.aborted)progress(label+' · '+location)
      },scan=>{
        if(signal.aborted)return
        received++
        // Keep the original OCR identity even after the reviewer edits a
        // location or a replacement document has a different name.
        const part=JSON.stringify([scan.location,scan.fingerprint])
        if(seen.has(part))return
        const accepted=add({...scan,voucherNo:job.voucherNo,originalFile:file,
          source:employee?'사원 등록 사진 · 로컬 OCR':scan.source,
          employee:employee?{...evidence({...employee,location:''}),merchantName:employee.merchantName}:undefined})
        if(accepted){seen.add(part);added++}
      })
      if(!received)throw new Error('거래 후보가 없습니다. 원본을 확인해 주세요.')
      if(!seen.size&&!signal.aborted){
        skipDuplicate(job.id)
        continue
      }
      jobs.set(job.id,{...job,state:signal.aborted?'stopped':'done',message:'',seen:[...seen],originals:[...originals]})
    }catch(e){
      jobs.set(job.id,{...job,state:signal.aborted?'stopped':'failed',message:signal.aborted?'':reason(e),
        seen:[...seen],originals:[...originals]})
      if(e instanceof ApiError&&['AUTH','SESSION_CHANGED'].includes(e.code))break
    }
    publish()
  }
  for(const [id,job] of jobs)if(job.state==='waiting')jobs.set(id,{...job,state:'stopped'})
  publish()
  return {added,duplicates}
}

type Props={jobs:Upload[];disabled:boolean;run:(jobs:Upload[])=>void;dismiss:(job:Upload)=>void}
function Replace({job,disabled,run}:Pick<Props,'disabled'|'run'>&{job:Upload}){
  const ref=useRef<HTMLInputElement>(null)
  return <>
    <button className="btn" disabled={disabled} onClick={()=>ref.current?.click()}>파일 교체</button>
    <input ref={ref} hidden type="file" accept={acceptedFiles} aria-label={job.name+' 교체 파일'}
      onChange={e=>{
        const input=e.target.files?.[0]
        e.target.value=''
        if(input)run([{...job,input,name:input.name,voucherNo:job.voucherNo||voucherOf(input.name)}])
      }}/>
  </>
}

export function BatchRecovery({jobs,disabled,run,dismiss}:Props){
  const [checkedIds,select]=useState<string[]>([])
  const retry=jobs.filter(job=>job.state==='failed'||job.state==='stopped')
  const chosen=retry.filter(job=>checkedIds.includes(job.id))
  if(!retry.length)return null
  return <section className="batch-recovery" aria-label="원본별 재처리">
    <div className="section-title">
      <h3 aria-live="polite">다시 확인할 원본 {retry.length}개</h3>
      {retry.length>1&&<button type="button" className="btn" disabled={disabled||!chosen.length}
        onClick={()=>{select([]);run(chosen)}}>선택한 파일 다시 시도 ({chosen.length})</button>}
    </div>
    <p>이미 읽은 후보는 유지됩니다. 제외하면 이 목록에서만 사라집니다.</p>
    <ul>{retry.map(job=><li key={job.id} aria-label={job.name}>
      <div>
        <label className="check">{retry.length>1&&<input type="checkbox" disabled={disabled}
          checked={checkedIds.includes(job.id)} onChange={e=>select(e.target.checked?
            [...checkedIds,job.id]:checkedIds.filter(id=>id!==job.id))}/>}<b>{job.name}</b></label>
        <small>{job.state==='stopped'?'중단됨':'실패'} · 후보 {job.seen.length}건 유지{job.message&&' · '+job.message}</small>
      </div>
      <div className="actions">
        <button className="btn" disabled={disabled} onClick={()=>run([job])}>다시 시도</button>
        <Replace job={job} disabled={disabled} run={run}/>
        <button className="link" disabled={disabled} onClick={()=>dismiss(job)}>제외</button>
      </div>
    </li>)}</ul>
  </section>
}
