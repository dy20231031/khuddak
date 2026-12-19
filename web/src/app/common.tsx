import {useEffect,useState,type ReactNode} from 'react'
import {type Evidence,won as validWon} from '../core/review'
import {checked,reason,won} from './api'
import {checkAmounts} from '../../../integration/settlement.ts'
import './settlement.css'

const glyphs={
  receipt:'M5 3h14v18l-3.5-2-3.5 2-3.5-2L5 21ZM9 8h6M9 12h4',
  employee:'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-8 9v-2c0-4 4-5 8-5s8 1 8 5v2',
  admin:'M12 2 3 6v5c0 5 4 9 9 11 5-2 9-6 9-11V6ZM8 12l3 3 5-6',
  next:'M5 12h14m-6-6 6 6-6 6',
  back:'M19 12H5m6-6-6 6 6 6',
  file:'M5 3h9l5 5v13H5ZM14 3v6h5M9 13h6M9 17h4',
  upload:'M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5',
  download:'M12 3v13m-5-5 5 5 5-5M4 16v5h16v-5',
  plus:'M4 12h16M12 4v16',close:'M6 6l12 12M18 6 6 18',check:'m5 12 4 4 10-10',
  warning:'M12 4 2 21h20ZM12 10v5m0 3v.2',
  logout:'M10 4H4v16h6M9 12h12m-5-5 5 5-5 5',
  scan:'M3 8V3h5m8 0h5v5M3 16v5h5m8 0h5v-5M3 12h18M8 8h8M8 16h5',
  empty:'M3 13l4-9h10l4 9v7H3Zm0 0h6l1 3h4l1-3h6',
  list:'M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11',
  clock:'M12 3a9 9 0 1 1 0 18 9 9 0 1 1 0-18Zm0 5v5l3 2',
  reset:'M3 11a9 9 0 1 1 3 8M3 4v7h7',
  camera:'M3 7h4l2-3h6l2 3h4v13H3ZM16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z'
}
export function Icon({name,size=20}:{name:keyof typeof glyphs;size?:number}){
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={glyphs[name]}/></svg>
}
export function Brand(){
  return <div className="brand"><svg aria-hidden="true" width="38" height="38" viewBox="0 0 38 38"><rect width="38" height="38" rx="10" fill="#003B90"/><path fill="#fff" d="M10 7h18v24l-4.5-2.5L19 31l-4.5-2.5L10 31z"/><path fill="none" stroke="#003B90" strokeWidth="2.6" strokeLinejoin="round" strokeLinecap="round" d="m14 18 3.5 3.5 6.5-7"/></svg><span>후딱</span></div>
}
export function Alert({children,ok=false}:{children:ReactNode;ok?:boolean}){
  if(!children)return null
  return <div className={ok?'notice ok':'notice'} role={ok?'status':'alert'}><Icon name={ok?'check':'warning'}/><span>{children}</span></div>
}
export function Flag({value}:{value:string}){
  return <span className={'flag '+(['일치','등록 완료','검토 완료','승인 완료'].includes(value)?'good':value==='불일치'?'bad':['확인 필요','보완 요청'].includes(value)?'wait':'info')}>{value}</span>
}
export function useObjectURL(file?:File){
  const [url,set]=useState('')
  useEffect(()=>{
    if(!file){set('');return}
    const url=URL.createObjectURL(file)
    set(url)
    return ()=>URL.revokeObjectURL(url)
  },[file])
  return url
}
export function costs(r:Evidence){
  return r.total!==null&&r.vat!==null&&r.vat<=r.total?r.total-r.vat:null
}
export function unbalanced(r:Evidence) {
  return checkAmounts(r).conflict
}
export const amounts={total:'총 결제금액',taxableSupply:'과세 공급가액',exempt:'면세 금액',vat:'부가세'}
export function InfoFields({value,change,admin=false}:{value:Evidence&{merchantName:string|null;city?:string|null};
  change:(patch:Partial<Evidence & {merchantName:string;city:string|null}>)=>void;admin?:boolean}){
  const check=checkAmounts(value)
  return <>
    <div className="field-grid">
      <label>거래처<input autoComplete="off" value={value.merchantName??''} maxLength={200} onChange={e=>change({merchantName:e.target.value})} placeholder="가맹점명"/></label>
      <label>사업자등록번호<input maxLength={14} inputMode="numeric" value={value.businessNo??''} onChange={e=>change({businessNo:e.target.value})} placeholder="000-00-00000"/></label>
      <label>결제일<input type="date" value={value.paidOn??''} onChange={e=>change({paidOn:e.target.value||null})}/></label>
      <label>승인번호<input value={value.approvalNo??''} maxLength={64} onChange={e=>change({approvalNo:e.target.value||null})} placeholder="앞자리 0 포함"/></label>
      {admin&&<label>소재지<input value={value.city??''} onChange={e=>change({city:e.target.value||null})} placeholder="시 단위"/></label>}
    </div>
    <div className="field-grid money">
      {Object.entries(amounts).map(([name,label])=>{
        const key=name as keyof typeof amounts
        const bad=check.conflict&&value[key]!=null||(!admin&&value[key]==null&&(key==='vat'||key==='total'))
        return <label key={key} className={bad?'amount-error':undefined}>{label}<div className="unit-input"><input inputMode="numeric" aria-invalid={bad} aria-label={label} maxLength={14} placeholder="미확인" value={value[key]??''} onChange={e=>{
          const s=e.target.value.replace(/[\s,원]/g,'')
          if(!s||/^\d+$/.test(s)&&validWon(Number(s))!==null)change({[key]:s===''?null:Number(s)})
        }}/><span>원</span></div></label>
      })}
    </div>
    <div className="expense"><span>비용처리 금액 <small>총액 − 부가세</small></span><b>{won(costs(value))}</b></div>
    {check.error&&<p className="settlement-error" role="alert">{check.error} · 영수증에서 과세·면세·부가세를 다시 확인하세요.</p>}
    {!admin&&check.issues.filter(x=>x!==check.error).map(x=><p className="settlement-error" key={x}>{x} · 원본이 0원이면 0을 입력하세요.</p>)}
  </>
}
export function Month({month,set}:{month:string;set:(m:string)=>void}){
  return <label className="month"><span>조회 월</span><input type="month" value={month} onChange={e=>{if(e.target.value)set(e.target.value)}}/></label>
}
export function Exports({month,department,employeeNo}:{month:string;department?:string;employeeNo?:string}){
  const [error,fail]=useState('')
  const [pending,wait]=useState('')
  const parameters=new URLSearchParams({month})
  if(department)parameters.set('department',department)
  if(employeeNo)parameters.set('employeeNo',employeeNo)
  useEffect(()=>fail(''),[month,employeeNo,department])
  async function download(name:string){
    if(pending)return
    wait(name);fail('')
    try{
      const response=await checked('/exports/'+name+'.xlsx?'+parameters)
      const data=await response.blob()
      if(!data.type.includes('spreadsheetml.sheet')||await data.slice(0,2).text()!=='PK'){
        throw new Error('엑셀 파일이 완성되지 않았습니다.')
      }
      const url=URL.createObjectURL(data)
      const link=document.createElement('a')
      link.download=name+'-'+month+'.xlsx'
      link.href=url
      document.body.append(link)
      link.click()
      link.remove()
      window.setTimeout(()=>URL.revokeObjectURL(url),30000)
    }catch(e){fail(reason(e)+' 조회 조건을 유지했습니다. 다시 다운로드해 주세요.')}
    finally{wait('')}
  }
  return <>
    <div className="actions" aria-busy={!!pending}>
      {(['receipts','receipts-mobile-draft'] as const).map((name,i)=><a key={name}
        className={i?'btn primary':'btn'} href={'/api/exports/'+name+'.xlsx?'+parameters} download
        aria-disabled={!!pending} onClick={e=>{e.preventDefault();void download(name)}}>
        <Icon name="download"/>{pending===name?'준비 중…':i?'ERP 양식 26열':'내역 엑셀'}
      </a>)}
    </div>
    <Alert>{error}</Alert>
  </>
}
