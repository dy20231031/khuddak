import type {Finding,Status} from './ledger.ts'

export const reviewOrders=['기본 순서','ERP 불일치 우선','미검토 우선','차액 큰 순',
  '결제일 최신순','결제일 오래된 순','결제금액 높은 순','결제금액 낮은 순'] as const
export const reviewStates=['전체','미검토','검토 완료'] as const
export type ReviewQuery={
  order:typeof reviewOrders[number]
  status:'전체'|Status
  review:typeof reviewStates[number]
  search:string
  from:string
  to:string
}
export const defaultQuery:ReviewQuery={order:'기본 순서',status:'전체',review:'전체',search:'',from:'',to:''}

function paymentDay({scan,row}:Finding){
  const day=scan?.paidOn||row?.paidOn
  if(!day||!/^\d{4}-\d\d-\d\d$/.test(day))return null
  const date=new Date(day)
  return Number.isFinite(date.valueOf())&&date.toISOString().slice(0,10)===day?day:null
}
const normalize=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/[-,\s]/g,'')
const queryTerms=(s:string)=>s.trim().split(/\s+/).map(normalize).filter(Boolean)
function includesTerms(f:Finding,terms:string[]){
  const {scan,row}=f
  const lines=[...(row?.costs??[]),...(row?.tax?[row.tax]:[])]
  const text=[scan?.merchantName,row?.merchantName,scan?.file,scan?.location,scan?.city,
    scan?.businessNo,row?.businessNo,scan?.approvalNo,scan?.voucherNo,row?.voucherNo,
    scan?.paidOn,row?.paidOn,scan?.total,row?.total,...lines.map(l=>l.lineNo||l.sourceRow),
    ...f.reasons].map(value=>normalize(String(value??''))).join(' ')
  return terms.every(term=>text.includes(term))
}

function sortValue(f:Finding,order:ReviewQuery['order'],confirmed?:boolean){
  switch(order){
    case 'ERP 불일치 우선':return {'불일치':0,'확인 필요':1,'일치':2}[f.status]
    case '미검토 우선':return confirmed==null?null:Number(confirmed)
    case '차액 큰 순':{
      // 합계와 세부 항목의 차액을 더하면 같은 차액을 두 번 셀 수 있다.
      const deltas=f.fields.flatMap(field=>field.delta==null?[]:[Math.abs(field.delta)])
      return deltas.length?-Math.max(...deltas):null
    }
    case '결제일 최신순':
    case '결제일 오래된 순':{
      const day=paymentDay(f)
      return day?Date.parse(day)*(order==='결제일 최신순'?-1:1):null
    }
    case '결제금액 높은 순':
    case '결제금액 낮은 순':{
      const amount=f.scan?f.scan.total:f.row?.total
      return amount==null?null:amount*(order==='결제금액 높은 순'?-1:1)
    }
    default:return 0
  }
}

// 원래 인덱스를 보존해야 선택한 증빙과 검토 이력의 참조가 섞이지 않는다.
export function reviewPositions(findings:Finding[],checked:(index:number)=>boolean|undefined,q:ReviewQuery){
  const terms=queryTerms(q.search)
  const matches:{index:number;value:number|null}[]=[]
  findings.forEach((f,index)=>{
    if(q.status!=='전체'&&q.status!==f.status)return
    const confirmed=checked(index)
    if(q.review!=='전체'&&confirmed!==(q.review==='검토 완료'))return
    if(q.from||q.to){
      const date=paymentDay(f)
      if(!date||date<q.from||(q.to&&date>q.to))return
    }
    if(terms.length&&!includesTerms(f,terms))return
    matches.push({index,value:sortValue(f,q.order,confirmed)})
  })
  if(q.order!=='기본 순서')matches.sort((a,b)=>{
    if(a.value===b.value)return a.index-b.index
    if(a.value==null)return 1
    if(b.value==null)return -1
    return a.value-b.value
  })
  return matches.map(m=>m.index)
}

// 판독값 변경으로 거래가 사라지지 않게, 수정한 거래를 가리는 조건만 해제한다.
export function afterCorrection(f:Finding,q:ReviewQuery){
  const day=paymentDay(f)
  const next={...q}
  if(q.status!==f.status)next.status='전체'
  if(q.review==='검토 완료')next.review='전체'
  if(q.from&&(!day||day<q.from))next.from=''
  if(q.to&&(!day||day>q.to))next.to=''
  if(q.search&&!includesTerms(f,queryTerms(q.search)))next.search=''
  return next
}
