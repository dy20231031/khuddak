import {useEffect,useState,type ReactNode} from 'react'
import {type Evidence,won as validWon} from '../core/review'
import {checked,reason,won} from './api'
import {checkAmounts} from '../../../integration/settlement.ts'
import './settlement.css'

const glyphs={
  receipt:'receipt_long',employee:'person',admin:'verified_user',next:'arrow_forward',back:'arrow_back',file:'description',
  upload:'upload',download:'download',plus:'add',close:'close',check:'check',warning:'warning',logout:'logout',
  scan:'document_scanner',empty:'inbox',list:'list',clock:'schedule',reset:'refresh',camera:'photo_camera'
}
export function Icon({name,size=20}:{name:keyof typeof glyphs;size?:number}){
  return <span className="material-symbols-outlined symbol" aria-hidden="true" style={{fontSize:size}} data-icon={glyphs[name]}/>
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
export function Exports({month,department,employeeNo,query,scope}:{month:string;department?:string;employeeNo?:string;query?:string;scope?:string}){
  const [error,fail]=useState('')
  const [pending,wait]=useState('')
  const parameters=new URLSearchParams(query??{month})
  if(scope)parameters.set('scope',scope)
  if(department)parameters.set('department',department)
  if(employeeNo)parameters.set('employeeNo',employeeNo)
  useEffect(()=>fail(''),[month,employeeNo,department,query,scope])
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
      link.download=[name,parameters.get('month')??[parameters.get('from'),parameters.get('to')].join('_'),scope].filter(Boolean).join('-')+'.xlsx'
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
