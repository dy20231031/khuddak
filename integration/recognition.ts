import {provider} from './provider.ts'
import {ValidationError} from '../server/src/domain.ts'

export type Provider = 'LOCAL_OCR' | 'EXTERNAL_API' | 'COMPANY_LLM'
type Fields = Record<string,unknown>
// The runtime image contains only compiled frontend assets. No web source import here.
const won = (v:unknown)=>typeof v==='number' && Number.isSafeInteger(v) && v>=0 ? v : null
const text = (v:unknown)=>typeof v==='string' && v.trim() ? v.trim() : null

// Only receipt observations cross this boundary. Never infer unread fields from ledger data.
export function observation(provider:Provider, data:Fields) {
  const total=won(data.total), vat=won(data.vat)
  const values={
    businessNo:text(data.businessNo), merchantName:text(data.merchantName),
    paidOn:text(data.paidOn), approvalNo:text(data.approvalNo), total,
    taxableSupply:won(data.taxableSupply), exempt:won(data.exempt), vat, city:text(data.city),
  }
  const missing=Object.entries(values).filter(([,v])=>v===null).map(([k])=>k)
  const warning=text(data.warning)
  return {...values,provider,expenseAmount:total!==null && vat!==null && total>=vat ? total-vat : null,
    location:text(data.location),file:text(data.file),missing,
    reasons:[...(warning?[warning]:[]),...missing.map(k=>k+' 미인식')],
    warning,source:provider==='LOCAL_OCR'?'로컬 OCR':provider==='COMPANY_LLM'?'사내 LLM':'외부 API',
    ...(provider==='LOCAL_OCR'?{fingerprint:data.fingerprint,snippets:data.snippets,position:won(data.position)}:{})}
}

// Optional connector only for explicitly approved synthetic data. No network default or retry.
export function recognition(env:NodeJS.ProcessEnv,external?:(image:Uint8Array)=>Promise<Fields>, send?:typeof fetch){
  const onsite=provider({env,send})
  const externalEnabled=!!external && env.KHUDDAK_EXTERNAL_SCOPE==='synthetic' &&
    env.KHUDDAK_EXTERNAL_APPROVED==='1' && env.KHUDDAK_PROFILE!=='evaluation' && env.KHUDDAK_FINAL_EVALUATION!=='1'
  return {
    describe:()=>({...onsite.describe(),externalEnabled}),
    check:onsite.check,
    local:(data:Fields)=>observation('LOCAL_OCR',data),
    externalEnabled,
    async synthetic(image:Uint8Array) {
      if(!externalEnabled || !external) throw new ValidationError(403,'DISABLED','외부 분석이 승인되지 않았습니다.')
      return observation('EXTERNAL_API',await external(image))
    },
  }
}
