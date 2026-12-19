import {useEffect,useRef} from 'react'
import {won,type Draft} from './api'
import {amounts,Icon} from './common'
import './photo-choice.css'

const labels={merchantName:'거래처',businessNo:'사업자등록번호',paidOn:'결제일',approvalNo:'승인번호',...amounts}
type Field=keyof typeof labels
export type PhotoRead=Pick<Draft,Field>
const fields=Object.keys(labels) as Field[]
const present=(v:PhotoRead[Field])=>v!=null&&v!==''

export function hasReceiptInput(draft:Draft){
  return fields.some(k=>present(draft[k]))||!!(draft.projectId||draft.purposeAccount||draft.purposeSubAccount||draft.companions.length)
}

export function PhotoChoice({draft,onChoose,onCancel}:{
  draft:Draft;onChoose:(choice:'same'|'new')=>void;onCancel:()=>void
}){
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    const box=dialog.current!
    box.showModal()
    return ()=>box.close()
  },[])
  const current=[draft.merchantName.trim(),draft.total==null?'':won(draft.total)].filter(Boolean).join(' · ')
  return <dialog className="photo-choice" ref={dialog} aria-labelledby="photo-choice-title"
    onCancel={event=>{event.preventDefault();onCancel()}}>
    <h2 id="photo-choice-title">새 사진은 어떤 영수증인가요?</h2>
    {current&&<p>기존 입력 · {current}</p>}
    <button type="button" className="btn" aria-label="같은 영수증 재촬영" aria-describedby="keep-input" onClick={()=>onChoose('same')}>
      <Icon name="camera"/><span>같은 영수증 재촬영<small id="keep-input">입력한 내용을 유지합니다. 사진을 판독하면 빈칸만 채웁니다.</small></span>
    </button>
    <button type="button" className="btn" aria-label="새로운 영수증 등록" aria-describedby="clear-input" onClick={()=>onChoose('new')}>
      <Icon name="receipt"/><span>새로운 영수증 등록<small id="clear-input">이전 입력을 모두 지우고 새로 시작합니다.</small></span>
    </button>
    <button type="button" className="link" autoFocus onClick={onCancel}>취소</button>
  </dialog>
}

function normalized(key:Field,value:PhotoRead[Field]){
  if(typeof value!=='string')return value
  return key==='businessNo'?value.replace(/[\s-]/g,''):value.trim()
}
const display=(value:PhotoRead[Field])=>typeof value==='number'?won(value):value
export function PhotoReview({draft,read}:{draft:Draft;read:PhotoRead}){
  const changes=fields.filter(k=>present(read[k])&&present(draft[k])&&normalized(k,read[k])!==normalized(k,draft[k]))
  if(!changes.length)return null
  return <section className="notice photo-review" role="alert">
    <strong>새 판독과 다른 항목을 원본에서 다시 확인하세요.</strong>
    {changes.map(k=><div key={k}><b>{labels[k]}</b>
      <span>입력 {display(draft[k])}</span><span>판독 {display(read[k])}</span>
    </div>)}
  </section>
}
