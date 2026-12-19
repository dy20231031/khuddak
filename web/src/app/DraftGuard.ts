import {useLayoutEffect,useState} from 'react'
import {api,reason,type Draft,type Receipt,type User} from './api'
import {hasReceiptInput} from './PhotoChoice'

// One temporary slot per tab. Never serialize a session, receipt, File, image
// URL, OCR response, search result, employee display name or approval checkbox.
const slot='khuddak.receipt-draft.v1'
const lifetime=8*60*60*1000
const logoutEvent='khuddak:confirm-logout'
type RequestKey=ReturnType<typeof crypto.randomUUID>
type Snapshot={
  at:number
  draft:Draft
  external:string
  hadPhoto:boolean
  key:RequestKey
  edit:{id:string;version?:number}|null
}
type Options={
  employeeNo:string
  editing?:Receipt
  draft:Draft
  external:string
  hadPhoto:boolean
  key:RequestKey
  restore:(saved:Snapshot,row?:Receipt)=>void
}

export function clearEmployeeDraft(){
  try{sessionStorage.removeItem(slot)}catch{/* Storage can be disabled by browser policy. */}
}
export function allowEmployeeLogout(){
  return window.dispatchEvent(new Event(logoutEvent,{cancelable:true}))
}

function formOnly(d:Draft):Draft{
  return {employeeNo:d.employeeNo,merchantName:d.merchantName,businessNo:d.businessNo??null,
    approvalNo:d.approvalNo??null,paidOn:d.paidOn??null,total:d.total??null,vat:d.vat??null,
    taxableSupply:d.taxableSupply??null,exempt:d.exempt??null,projectId:d.projectId??null,
    purposeAccount:d.purposeAccount??null,purposeSubAccount:d.purposeSubAccount??null,
    companions:d.companions.map(c=>c.type==='internal'?{type:c.type,employeeNo:c.employeeNo}:{type:c.type,name:c.name})}
}

function recover(owner:string):Snapshot|null{
  try{
    const raw=sessionStorage.getItem(slot)
    if(!raw)return null
    const s:Snapshot=JSON.parse(raw)
    const d=s.draft
    const age=Date.now()-s.at
    if(!Number.isSafeInteger(s.at)||age<0||age>lifetime||d.employeeNo!==owner||
      typeof d.merchantName!=='string'||typeof s.external!=='string'||typeof s.hadPhoto!=='boolean'||
      typeof s.key!=='string'||!/^[\da-f-]{36}$/i.test(s.key)||
      [d.businessNo,d.approvalNo,d.paidOn,d.projectId,d.purposeAccount,d.purposeSubAccount].some(v=>v!==null&&typeof v!=='string')||
      [d.total,d.taxableSupply,d.exempt,d.vat].some(v=>v!==null&&(!Number.isSafeInteger(v)||v<0))||
      !Array.isArray(d.companions)||d.companions.some(c=>c.type==='internal'?typeof c.employeeNo!=='string':
        c.type!=='external'||typeof c.name!=='string')||
      (s.edit!==null&&(!s.edit.id||typeof s.edit.id!=='string'||!Number.isSafeInteger(s.edit.version)))){
      clearEmployeeDraft()
      return null
    }
    return {...s,draft:formOnly(d)}
  }catch{clearEmployeeDraft();return null}
}

export function useDraftGuard({employeeNo,editing,draft,external,hadPhoto,key,restore}:Options){
  const [saved,setSaved]=useState(()=>recover(employeeNo))
  const [failed,fail]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const dirty=editing?.workflow?.state!=='approved'&&(
    !!external||hadPhoto||(editing?JSON.stringify(formOnly(editing))!==JSON.stringify(formOnly(draft)):hasReceiptInput(draft)))
  useLayoutEffect(()=>{
    if(saved)return
    if(!dirty){clearEmployeeDraft();fail(false);return}
    const data:Snapshot={at:Date.now(),draft:formOnly(draft),external,hadPhoto,key,
      edit:editing?{id:editing.id,version:editing.workflow?.version}:null}
    try{sessionStorage.setItem(slot,JSON.stringify(data));fail(false)}
    catch{clearEmployeeDraft();fail(true)}
  },[dirty,saved,draft,external,hadPhoto,key,editing])

  useLayoutEffect(()=>{
    if(!dirty&&!saved)return
    const leave=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue=true}
    const logout=(event:Event)=>{
      if(!confirm('로그아웃하면 이 탭에서 작성 중인 내용과 임시저장이 지워집니다. 로그아웃할까요?'))event.preventDefault()
    }
    if(dirty)window.addEventListener('beforeunload',leave)
    window.addEventListener(logoutEvent,logout)
    return ()=>{
      window.removeEventListener('beforeunload',leave)
      window.removeEventListener(logoutEvent,logout)
    }
  },[dirty,saved])

  async function resume(){
    if(!saved||busy)return
    setBusy(true);setError('')
    try{
      // A different tab may have replaced the shared login since the prompt opened.
      const {user}=await api<{user:User|null}>('/session')
      if(!user){window.dispatchEvent(new Event('khuddak:expired'));return}
      if(user.role!=='employee'||user.employeeNo!==employeeNo||saved.draft.employeeNo!==employeeNo){
        window.dispatchEvent(new Event('khuddak:changed'))
        return
      }
      if(Date.now()-saved.at>lifetime){clearEmployeeDraft();setSaved(null);return}
      let row:Receipt|undefined
      if(saved.edit){
        const {receipt}=await api<{receipt:Receipt}>('/receipts/'+encodeURIComponent(saved.edit.id))
        if(receipt.employeeNo!==employeeNo||receipt.id!==saved.edit.id||receipt.workflow?.state==='approved'||
          receipt.workflow?.version!==saved.edit.version){
          throw new Error('기존 영수증이 변경되어 임시 입력을 적용할 수 없습니다. 최신 내역을 확인하세요.')
        }
        row=receipt
      }
      restore(saved,row)
      setSaved(null)
    }catch(e){setError(reason(e))}
    finally{setBusy(false)}
  }
  function discard(){
    if(busy||!confirm('임시저장한 내용을 지울까요?'))return
    clearEmployeeDraft();setSaved(null);setError('')
  }
  return {pending:!!saved,hadPhoto:saved?.hadPhoto,failed,busy,error,resume,discard,
    allowDiscard:()=>!dirty||confirm('저장하지 않은 입력과 임시저장을 지우고 나갈까요?')}
}
