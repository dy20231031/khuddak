import {compareLabels,type Finding,type Scan,type Line} from '../core/ledger.ts'
import {won} from './api.ts'

export function demo() {
  const scans:Scan[]=[],lines:Line[]=[]
  for(const [i,merchantName] of ['가상편의점','모래문구','한빛카페'].entries()){
    const voucherNo='DEMO-01', businessNo=['123-45-67890','111-22-33333','000-00-00000'][i]
    const row={voucherNo,vendorName:merchantName,businessNoNormalized:businessNo.replaceAll('-',''),paymentDate:null,managementAmount2:null}
    const paidOn='2026-12-'+(19+i)
    const total=i===2?5500:16000
    scans.push({voucherNo,businessNo,merchantName,paidOn,total,taxableSupply:i===2?5000:10000,exempt:i===2?0:5000,
      vat:i===2?null:1000,approvalNo:'0000100'+i,city:'서울시',source:'합성 예시 · 모의 판독',
      location:'슬라이드 '+(i+1)+' · 사진 1',file:'[DEMO-01] 합성 영수증.pptx',fingerprint:'demo-'+i})
    lines.push({...row,sourceRow:i*2+2,lineNo:'D-00'+(i*2+1),kind:'expense',debit:i===2?5000:15000},
      {...row,sourceRow:i*2+3,lineNo:'D-00'+(i*2+2),kind:'vat',debit:i===2?500:1000,paymentDate:paidOn,
        managementAmount2:[10000,15000,5000][i]})
  }
  return {lines,scans}
}

export function evidence(s:Scan){
  const {merchantName,paidOn,businessNo,approvalNo,city,total,vat,taxableSupply,exempt}=s
  return {merchantName,paidOn,businessNo,approvalNo,city,total,vat,taxableSupply,exempt}
}
export function compareRows(f:Finding){
  const format=(n:string|number|null)=>n===null||n===''?'미확인':typeof n==='number'?won(n):n
  return f.fields.map(item=>({
    label:compareLabels[item.key],receipt:format(item.left),erp:format(item.right),equal:item.equal,
    delta:item.delta===null?'—':(item.delta>0?'+':'')+won(item.delta),line:item.line||'—',
    suggestion:f.recommendations.some(x=>x.key===item.key)?format(item.left):undefined
  }))
}
export async function fingerprint(f:Finding) {
  const s=f.scan
  const input=[s?.fingerprint,s?.file,s?.location,s?.source,s?.voucherNo,s?.selectedId,s?.corrected,
    s?evidence(s):null,s?.original,f.row?.id,f.row?.businessNo,f.fields,f.status,f.reasons]
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(input)))
  return Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('')
}
