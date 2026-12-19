import {useRef,useState} from 'react'
import type {Evidence} from '../core/review'
import {won} from './api'

const keys=['total','taxableSupply','exempt','vat'] as const
type Key=typeof keys[number]
const names={total:'총액',taxableSupply:'과세',exempt:'면세',vat:'부가세'}
type Values=Pick<Evidence,Key>
const blank:Values={total:null,taxableSupply:null,exempt:null,vat:null}

// buy_amount_value_nav_refined_3 · whole won, with a clear key in place of the decimal.
export function BuroKeypad({value,save}:{value:Values;save:(p:Values)=>void}){
  const modal=useRef<HTMLDialogElement>(null)
  const [active,choose]=useState<Key>('total')
  const [draft,set]=useState<Values>(blank)
  const [replace,fresh]=useState(true)
  function select(k:Key){choose(k);fresh(true)}
  function show(){
    const {total,taxableSupply,exempt,vat}=value
    set({total,taxableSupply,exempt,vat})
    select('total')
    modal.current?.showModal()
  }
  function type(key:string){
    const current=String(draft[active]??'')
    const next=key==='C'?'':key==='Backspace'?current.slice(0,-1):(replace?'':current)+key
    if(next.length>14)return
    set({...draft,[active]:next===''?null:Number(next)})
    fresh(false)
  }
  const digits=String(draft[active]??'0')
  const expense=draft.total!==null&&draft.vat!==null&&draft.total>=draft.vat?draft.total-draft.vat:null
  return <div className="buro">
    <button type="button" className="text-primary font-button-label text-button-label flex items-center gap-2" onClick={show}>
      <span aria-hidden="true" className="material-symbols-outlined">dialpad</span>금액 키패드</button>
    <dialog className="amount-pad" ref={modal} aria-label="금액 키패드" onKeyDown={e=>{
      if(/^[0-9]$/.test(e.key)||e.key==='Backspace'){e.preventDefault();type(e.key)}
    }}>
      <header className="flex items-center h-[52px] px-page-margin sticky top-0 bg-[#FDFCFB] z-10">
        <button type="button" aria-label="입력 취소" className="flex items-center justify-center text-black hover:opacity-70" onClick={()=>modal.current?.close()}>
          <span className="material-symbols-outlined text-[20px]">arrow_back</span></button>
      </header>
      <div className="px-page-margin mt-element-gap">
        <div className="flex p-1 bg-[#F4F5F6] rounded-full mx-auto w-full">
          {keys.map(k=><button type="button" key={k} aria-pressed={active===k} onClick={()=>select(k)}
            className={'flex-1 py-2 rounded-full font-button-label text-button-label text-center '+(active===k?'bg-[#1c1b1b] text-on-primary shadow-sm':'text-on-surface-variant')}>{names[k]}</button>)}
        </div>
      </div>
      <div className="flex flex-col px-page-margin pt-section-gap">
        <div className="flex flex-col items-center justify-center min-h-[200px]">
          <div className="flex items-baseline justify-center relative figure" style={{fontSize:'min(84px,'+(75/(digits.length*.62+1.3))+'vw,'+(350/(digits.length*.62+1.3))+'px)'}}>
            <span aria-live="polite" className="leading-none tracking-tighter">{draft[active]??'—'}</span>
            <span className="leading-none tracking-tighter text-outline ml-4 font-normal">원</span>
          </div>
          <div className="mt-4 flex items-center gap-2 text-primary">
            <span className="material-symbols-outlined text-[16px]">swap_vert</span>
            <span className="font-body-main font-medium">비용처리액 {won(expense)}</span>
          </div>
        </div>
        <div className="mt-section-gap details">
          {keys.filter(k=>k!==active).map(k=><button type="button" key={k} className="flex items-center gap-4 py-row-padding w-full" onClick={()=>select(k)}>
            <span className="w-12 h-12 rounded-full bg-[#F4F5F6] flex items-center justify-center shrink-0">₩</span>
            <span className="flex-1 text-left font-body-main text-on-surface font-medium">{names[k]}</span>
            <span>{won(draft[k])}</span><span className="material-symbols-outlined text-[20px] text-on-surface-variant">chevron_right</span>
          </button>)}
        </div>
        <button type="button" className="mt-8 w-full bg-[#0000FF] text-white py-4 rounded-full font-button-label text-button-label shadow-sm hover:opacity-90 transition-opacity text-center"
          onClick={()=>{save(draft);modal.current?.close()}}>금액 적용</button>
        <div className="grid grid-cols-3 gap-y-6 gap-x-4 mt-8 pb-12">
          {['1','2','3','4','5','6','7','8','9','C','0','Backspace'].map(k=><button key={k} type="button"
            aria-label={k==='Backspace'?'한 자리 지우기':k==='C'?'금액 지우기':k}
            className="py-4 text-[38px] font-medium text-[#1c1b1b] hover:opacity-70 transition-opacity text-center"
            onClick={()=>type(k)}>{k==='Backspace'?<span className="material-symbols-outlined text-[38px]">backspace</span>:k}</button>)}
        </div>
      </div>
    </dialog>
  </div>
}
