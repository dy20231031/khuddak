import { won, type Evidence } from './review.ts'

export type Line = {
  sourceRow: number
  kind: 'expense'|'vat'|'payable'|'other'
  voucherNo: string|null
  lineNo: string|null
  debit: number|null
  managementAmount2: number|null
  vendorName: string|null
  businessNoNormalized: string|null
  paymentDate: string|null
}
export type Scan = Evidence & {
  merchantName: string|null
  city?: string|null
  voucherNo?: string|null
  location: string
  preview?: string
  position?: number
  originalFile?: File
  snippets?: Partial<Record<'total'|'taxableSupply'|'exempt'|'vat',string>>
  file?: string
  fingerprint?: string
  warning?: string
  corrected?: boolean
  checkedAgainstOriginal?: boolean
  source?: string
  selectedId?: string
  original?: Evidence & {merchantName:string|null;city?:string|null}
  employee?: Evidence & {merchantName:string}
}
export type Transaction = Evidence & {
  id: string
  voucherNo: string
  merchantName: string|null
  expense: number|null
  cost: Line|null
  costs: Line[]
  tax: Line|null
  uncertain: boolean
  taxReference?: true
}
export type Status = '일치'|'불일치'|'확인 필요'
export const compareLabels = {
  paidOn:'결제일',merchantName:'거래처',total:'결제금액',taxableSupply:'과세 공급가액',vat:'부가세'
}
export type Key = keyof typeof compareLabels
const keys = Object.keys(compareLabels) as Key[]
const normalized = (s?: string|null) => s?.normalize('NFKC').toLowerCase()
  .replace(/\(주\)|주식회사|유한회사|㈜/g,'').replace(/[^\p{L}\p{N}]/gu,'') ?? ''
const biz = (s?: string|null) => {
  const digits = (s??'').replace(/[\s-]/g,'')
  return /^\d{10}$/.test(digits) ? digits : ''
}
function names(a?:string|null,b?:string|null) {
  const x = normalized(a), y = normalized(b)
  if (!x || !y) return 0
  if (x===y) return 2
  if (Math.min(x.length,y.length)>=3 && (x.includes(y)||y.includes(x))) return 1
  return 0
}
function vendorMatches(a:Line,b:Line) {
  if(a.businessNoNormalized && b.businessNoNormalized) return a.businessNoNormalized===b.businessNoNormalized
  return names(a.vendorName,b.vendorName)===2
}

function transaction(cost:Line|null, tax:Line|null, uncertain=false, costs=cost?[cost]:[]):Transaction {
  const line = (tax || cost)!
  const expense = costs.length && costs.every(c=>won(c.debit)!==null)
    ? won(costs.reduce((n,c)=>n+c.debit!,0)) : null
  const vat = won(tax?.debit)
  const sum = expense===null||vat===null ? null : won(expense+vat)
  return {
    id: [line.voucherNo,costs.map(c=>c.sourceRow).join('+')||'-',tax?.sourceRow??'-'].join('/'),
    voucherNo:line.voucherNo!, merchantName:line.vendorName || cost?.vendorName || null,
    businessNo:line.businessNoNormalized||cost?.businessNoNormalized||null,
    approvalNo:null, exempt:null, paidOn:tax?.paymentDate??null, total:sum,
    vat, expense, taxableSupply:won(tax?.managementAmount2), cost, costs, tax,
    uncertain:uncertain || !cost || expense===null || !!tax && vat===null
  }
}

// 행의 위치는 보조 근거다. 전표 전체의 합계나 비용행의 세목을 공급가액으로 사용하지 않는다.
export function transactions(rows:Line[], scans:Scan[]=[]):Transaction[] {
  const groups = new Map<string,Line[]>()
  for(const r of rows) if(r.voucherNo && (r.kind==='expense'||r.kind==='vat')) {
    const group=groups.get(r.voucherNo)??[]
    group.push(r)
    groups.set(r.voucherNo,group)
  }
  const result:Transaction[]=[]
  for(const lines of groups.values()) {
    const expenses=lines.filter(r=>r.kind==='expense')
    const taxes=lines.filter(r=>r.kind==='vat')
    const options=taxes.map(tax=>{
      const choices=expenses.filter(cost=>vendorMatches(cost,tax)).map(cost=>{
        const supply=won(tax.managementAmount2), debit=won(cost.debit)
        const amount=supply!==null && debit!==null && supply===debit
        const adjacent=tax.sourceRow===cost.sourceRow+1
        const score=(amount?6:0)+(adjacent?4:0)+(names(cost.vendorName,tax.vendorName)===2?2:0)
        return {cost,score,amount,adjacent}
      }).sort((a,b)=>b.score-a.score)
      return {tax,choices,margin:(choices[0]?.score??0)-(choices[1]?.score??0)}
    })
    const used=new Set<Line>()
    const unresolved=new Set<Line>()
    // 공급가액은 검증 대상이다. 비용 연결에는 원본 총액에서 세액을 뺀 값을 쓴다.
    // 먼저 전체 후보를 계산해야 앞선 거래가 비용행을 선점해 가짜 유일 후보가 생기지 않는다.
    const reserved=new Set<Line>()
    const proposals=new Map<Line,Line[]>()
    const claims=new Map<Line,number>()
    for(const {tax,choices} of options) {
      if(choices.length<2 || !tax.paymentDate || won(tax.debit)===null) continue
      const sources=scans.filter(s=>s.voucherNo===tax.voucherNo && s.paidOn===tax.paymentDate &&
        s.vat===tax.debit && (biz(s.businessNo)&&biz(tax.businessNoNormalized)
          ? biz(s.businessNo)===biz(tax.businessNoNormalized)
          : names(s.merchantName,tax.vendorName)===2))
      if(!sources.length) continue
      const source=sources[0]
      const candidates=choices.map(c=>c.cost).sort((a,b)=>a.sourceRow-b.sourceRow)
      const uniqueTax=taxes.filter(t=>vendorMatches(t,tax)&&t.paymentDate===tax.paymentDate&&t.debit===tax.debit).length===1
      const match=uniqueTax && sources.length===1 && source.location?.trim() &&
        (!source.warning||source.checkedAgainstOriginal) && won(source.total)!==null
        ? uniqueCosts(candidates,source.total!-tax.debit!) : null
      if(!match) {
        unresolved.add(tax)
        for(const c of candidates) unresolved.add(c)
        continue
      }
      proposals.set(tax,match)
      for(const c of match) claims.set(c,(claims.get(c)??0)+1)
    }
    for(const [tax,match] of proposals) {
      if(match.some(c=>claims.get(c)!==1)) {
        unresolved.add(tax)
        for(const c of match) unresolved.add(c)
        continue
      }
      reserved.add(tax)
      for(const c of match) used.add(c)
      result.push(transaction(match[0],tax,false,match))
    }
    for(const {tax,choices} of options.sort((a,b)=>b.margin-a.margin)) {
      if(reserved.has(tax)) continue
      const free=choices.filter(c=>!used.has(c.cost))
      const first=free[0]
      if(free.length>1 && taxes.filter(t=>vendorMatches(tax,t)).length===1) {
        const costs=free.map(c=>c.cost).sort((a,b)=>a.sourceRow-b.sourceRow)
        for(const cost of costs) unresolved.add(cost)
      }
      if(!first||first.score===free[1]?.score || (free.length>1&&!first.amount&&!first.adjacent)) {
        result.push(transaction(null,tax,true))
        continue
      }
      used.add(first.cost)
      // 같은 사업자의 반복 결제에서 위치만으로 결정된 짝은 사용자가 확인한다.
      const repeated=choices.length>1 && (!first.amount || unresolved.has(first.cost) ||
        choices.some(c=>c!==first && c.amount && c.cost.debit===first.cost.debit))
      result.push(transaction(first.cost,tax,unresolved.has(tax) || repeated || first!==choices[0]))
    }
    for(const cost of expenses) if(!used.has(cost)) result.push(transaction(cost,null,unresolved.has(cost)))
  }
  return result.sort((a,b)=>(a.cost??a.tax)!.sourceRow-(b.cost??b.tax)!.sourceRow)
}
// 합계만 맞는 복수 조합과 과도한 탐색은 사람이 확인한다. 잔액을 인식값으로 쓰지 않는다.
function uniqueCosts(costs:Line[], target:number):Line[]|null {
  if(costs.length>14 || target<0 || costs.some(c=>won(c.debit)===null)) return null
  const hits:Line[][]=[]
  const visit=(i:number, remaining:number, selected:Line[])=>{
    if(remaining<0 || hits.length>1) return
    if(i===costs.length) {
      if(!remaining && selected.length) hits.push(selected)
      return
    }
    visit(i+1,remaining,selected)
    visit(i+1,remaining-costs[i].debit!,[...selected,costs[i]])
  }
  visit(0,target,[])
  return hits.length===1 ? hits[0] : null
}
export function fieldsFor(scan:Scan|null,row:Transaction|null) {
  return keys.map(key=>{
    const left=scan?.[key]??null
    const right=row?.[key]??null
    const delta=typeof left==='number' && typeof right==='number' ? right-left : null
    const equal=left===null||right===null||left===''||right==='' ? null
      : key==='merchantName'? names(scan?.merchantName,row?.merchantName)===2 : left===right
    const line=key==='total'&&row?.taxReference ? null
      : key==='total' ? [...(row?.costs??[]).map(c=>c.lineNo),row?.tax?.lineNo].filter(Boolean).join(' + ')
      : row?.tax?.lineNo || row?.cost?.lineNo
    return {key,left,right,delta,equal,line}
  })
}

// Editing a location or choosing an ERP row does not verify the digits on the receipt.
// All differences, including one won, remain visible even when a recommendation is withheld.
function paymentEvidence(s:Scan,row:Transaction,tx:Transaction[]){
  if(!s.location?.trim()||!s.voucherNo||s.voucherNo!==row.voucherNo||!s.paidOn||row.uncertain||
    s.paidOn!==row.paidOn||s.total==null||s.total!==row.total||s.vat==null||s.vat!==row.vat||
    !s.snippets?.total||!s.snippets.taxableSupply||!s.snippets.vat)return false
  if(s.original&&!s.checkedAgainstOriginal&&
    (s.original.total!==s.total||s.original.vat!==s.vat||s.original.taxableSupply!==s.taxableSupply))return false
  return !tx.some(r=>r!==row&&r.voucherNo===row.voucherNo&&r.paidOn===s.paidOn&&r.total===s.total&&r.vat===s.vat)
}
function amountEvidence(s:Scan,row:Transaction|null,fields:ReturnType<typeof fieldsFor>,paymentProof:boolean){
  const {total,taxableSupply,exempt,vat}=s
  const parts=[taxableSupply,exempt,vat]
  if([total,...parts].some(v=>v!=null&&won(v)===null))return '원본의 금액이 올바른 원 단위 숫자인지 확인하세요.'
  const complete=total!=null&&parts.every(v=>v!=null)
  const known=parts.reduce<number>((n,v)=>v==null?n:n+v,0)
  if(total!=null&&(known>total||complete&&known!==total)){
    const gap=Math.abs(known-total).toLocaleString('ko-KR')
    return '영수증 세부 금액의 합이 총액보다 '+gap+'원 '+(known>total?'많습니다.':'적습니다.')+' 원본 숫자를 확인하세요.'
  }
  if(!row)return
  const changes=fields.filter(f=>f.equal===false&&f.delta!==null)
  if(!changes.length)return
  // A receipt may lack an exempt line. Only the printed supply can then be recommended,
  // never an inferred exempt amount. The ERP must have used the entire expense as supply.
  const printedSupply=paymentProof&&exempt==null&&taxableSupply!=null&&row.expense!=null&&
    taxableSupply<row.expense&&row.taxableSupply===row.expense
  if(!complete&&!printedSupply)return '총액·과세·면세·부가세를 모두 검산할 수 없어 수정 권장을 보류합니다. 원본을 확인하세요.'
  const sameVendor=biz(s.businessNo)&&biz(s.businessNo)===biz(row.businessNo)||names(s.merchantName,row.merchantName)===2
  if((!sameVendor&&!paymentProof)||!s.paidOn||s.paidOn!==row.paidOn)
    return '거래처 또는 사업자번호와 결제일을 확인한 뒤 금액을 대조하세요.'
  if(row.total===null||row.vat===null||row.taxableSupply===null)
    return '전표의 총액·과세·부가세를 모두 비교할 수 없어 수정 권장을 보류합니다.'
  if(s.checkedAgainstOriginal||s.source==='직접 입력')return
  if((s.source||s.fingerprint||s.originalFile)&&!s.location?.trim())return '판독한 영수증의 원본 위치를 확인하세요.'
  if(changes.some(f=>f.key==='vat'||(f.key==='total'&&(s.fingerprint||s.originalFile||s.source))))
    return '결제금액 또는 부가세가 전표와 다릅니다. 판독값만으로 수정을 권장할 수 없어 원본 숫자 확인이 필요합니다.'
  if(s.employee&&s.employee.taxableSupply!=null&&s.employee.taxableSupply!==taxableSupply)
    return '사원 입력과 판독한 과세 공급가액이 다릅니다. 원본에서 금액을 확인하세요.'
}

function candidate(s:Scan,r:Transaction) {
  const business=biz(s.businessNo)
  const firm=!!business && business===biz(r.businessNo)
  const conflict=!!business&&!!biz(r.businessNo)&&!firm
  const merchant=names(s.merchantName,r.merchantName)
  const date=!!s.paidOn && s.paidOn===r.paidOn
  const total=won(s.total)!==null && s.total===r.total
  const vat=won(s.vat)!==null && s.vat===r.vat
  const supply=won(s.taxableSupply)!==null && s.taxableSupply===r.taxableSupply
  const signs=[firm?'사업자번호':'',merchant===2?'거래처':merchant?'유사 상호':'',date?'결제일':'',total?'총액':'',vat?'부가세':'',supply?'과세 공급가액':''].filter(Boolean)
  const evidence=Number(firm||merchant===2)+Number(date)+Number(total)
  const strong=!conflict&&(!!s.voucherNo && evidence>=2 || evidence===3) && (firm||merchant===2||!!s.voucherNo&&date&&total&&vat)
  // The VAT line is unreadable. Two original number regions can locate a candidate
  // for a reviewer but cannot supply the missing VAT or make the comparison pass.
  const printed=!strong&&!conflict&&!!s.voucherNo&&date&&total&&supply&&
    s.vat==null&&s.total!>0&&s.taxableSupply!>0&&s.taxableSupply!<=s.total!&&
    !!s.location?.trim()&&!!s.snippets?.total&&!!s.snippets.taxableSupply&&!s.warning&&
    (!s.original||s.original.total===s.total&&s.original.taxableSupply===s.taxableSupply)
  const score=Number(firm)*7+merchant*2+Number(date)*5+Number(total)*5+Number(vat)*2+Number(supply)
  return {row:r,score,signs,strong,firm,merchant,conflict,printed,provisional:printed&&!r.uncertain,date,total}
}

// 비용행이 여러 건이라도 원본 과세액과 전표 부가세의 합을 원본 총액과 대조할 수 있다.
// 그 근거로 특정할 수 있는 것은 부가세행뿐이다. 원본에 없는 세액은 채우지 않는다.
const taxReferenceId=(r:Transaction)=>[r.voucherNo,'tax',r.tax?.sourceRow].join('/')
function canReferenceTax(s:Scan,ranked:ReturnType<typeof candidate>[],scans:Scan[]) {
  const top=ranked[0],row=top?.row
  if(!top?.printed||!row.uncertain||!row.tax||!row.cost||row.vat==null||row.vat<=0||
    row.expense!==row.taxableSupply||s.taxableSupply==null||s.taxableSupply+row.vat!==s.total||
    s.businessNo||s.merchantName||!s.fingerprint?.trim()||s.employee||s.original||s.corrected||
    (s.selectedId&&s.selectedId!==taxReferenceId(row))||(s.exempt!=null&&s.exempt!==0))return false
  // 비용이 연결되지 않아 총액을 모르는 다른 부가세행도 경합 후보에 포함한다.
  if(ranked.some(c=>c!==top&&c.date&&(c.total||c.row.taxableSupply===s.taxableSupply)))return false
  return !scans.some(other=>other!==s&&(!other.voucherNo||other.voucherNo===s.voucherNo)&&
    other.paidOn===s.paidOn&&(other.total===s.total||other.taxableSupply===s.taxableSupply))
}

// Detect two or three authorizations with the same merchant and day. Count combinations
// without selecting a particular split or using a payment more than once.
function possibleSplit(s:Scan, ranked:ReturnType<typeof candidate>[]) {
  if (!s.voucherNo || !s.paidOn || won(s.total)===null || won(s.vat)===null) return []
  const related=ranked.filter(c=>!c.conflict&&c.row.paidOn===s.paidOn && (c.firm || c.merchant===2) &&
    c.row.total!==null && c.row.total>0 && c.row.total<s.total! && c.row.vat!==null)
  if(related.length<2)return []
  const pair=(total:number,vat:number)=>total+'/'+vat
  const keys=related.map(c=>pair(c.row.total!,c.row.vat!))
  const counts=new Map<string,number>()
  for(const k of keys)counts.set(k,(counts.get(k)??0)+1)
  const thirds=new Set<string>()
  const hits=new Set<typeof related[number]>()
  for(let i=0;i<related.length;i++) for(let j=i+1;j<related.length;j++) {
    const a=related[i].row, b=related[j].row
    const left=s.total!-a.total!-b.total!,vat=s.vat!-a.vat!-b.vat!
    if(left<0||vat<0)continue
    if(left!==0||vat!==0){
      const key=pair(left,vat)
      if((counts.get(key)??0)<=Number(keys[i]===key)+Number(keys[j]===key))continue
      thirds.add(key)
    }
    hits.add(related[i]);hits.add(related[j])
  }
  return related.filter((c,i)=>hits.has(c)||thirds.has(keys[i]))
}

export function reconcile(scans:Scan[], ledger:Line[], coverage=true) {
  const tx=transactions(ledger,scans)
  const vouchers=new Set(scans.map(s=>s.voucherNo).filter(Boolean))
  const considered=new Set<string>()
  const seen=new Map<string,number>()
  const claimed=new Map<string,number>()
  const picks=scans.map(s=>{
    if(s.fingerprint) seen.set(s.fingerprint,(seen.get(s.fingerprint)??0)+1)
    const ranked=tx.filter(r=>!s.voucherNo || r.voucherNo===s.voucherNo)
      .map(r=>candidate(s,r)).filter(c=>c.score>=4||c.row.id===s.selectedId)
      .sort((a,b)=>Number(a.conflict)-Number(b.conflict)||b.score-a.score)
    const top=ranked[0]
    const selected=ranked.find(c=>c.row.id===s.selectedId)
    const split=selected?[]:possibleSplit(s,ranked)
    if(split.length) {
      const alternatives=[...new Set([...split,...ranked.filter(c=>c.strong&&c.row.total===s.total)])]
      for(const c of alternatives) considered.add(c.row.id)
      return {s,pick:null,candidates:alternatives,ambiguous:true}
    }
    const plausible=selected?[selected]:ranked.filter(c=>c.strong && (top.score-c.score<3 ||
      // VAT and supply are under review. Neither should resolve otherwise identical payments.
      top.date&&top.total&&c.date&&c.total&&(top.firm&&c.firm||top.merchant===2&&c.merchant===2)))
    if(!selected&&!ranked.some(c=>c.strong)&&top?.provisional){
      // Never break a same-day same-total tie with the supply being checked.
      plausible.push(...ranked.filter(c=>c.date&&c.total))
    }
    for(const c of plausible) considered.add(c.row.id)
    const pick=selected??(plausible.length===1&&plausible[0]===top ? top : null)
    if(pick) claimed.set(pick.row.id,(claimed.get(pick.row.id)??0)+1)
    const display=selected?[selected,...ranked.filter(c=>c!==selected)]:ranked
    const taxOnly=!pick&&!plausible.length&&!ranked.some(c=>c.strong)&&canReferenceTax(s,ranked,scans)
    return {s,pick,candidates:[...new Set([...display.slice(0,4),...plausible])],ambiguous:plausible.length>1,taxOnly}
  })
  // 먼저 수동 선택과 기존 연결을 모두 반영해 원본 순서에 따라 다른 거래를 가로채지 않는다.
  for(const entry of picks){
    if(!entry.taxOnly||seen.get(entry.s.fingerprint!)!==1)continue
    const top=entry.candidates[0],id=top.row.id
    if(considered.has(id))continue
    // 후보를 다시 선택해도 특정 비용행을 선택한 것으로 바뀌지 않게 별도 ID를 사용한다.
    top.row={...transaction(null,top.row.tax,true),id:taxReferenceId(top.row),taxReference:true}
    top.total=false
    top.signs=['결제일','과세 공급가액','원본 과세액과 전표 부가세의 합이 영수증 총액과 일치']
    top.provisional=true
    entry.pick=top
    considered.add(id)
    claimed.set(top.row.id,1)
  }
  function assess(s:Scan|null, row:Transaction|null, candidates:ReturnType<typeof candidate>[], ambiguous=false) {
    const fields=fieldsFor(s,row)
    const paymentProof=!!(s&&row&&paymentEvidence(s,row,tx))
    const sameBusiness=!!(s&&row&&biz(s.businessNo)&&biz(s.businessNo)===biz(row.businessNo))
    // A printed store/branch name can differ from the legal merchant registered in ERP.
    // Keep the discrepancy visible but don't recommend overwriting a name based on OCR alone.
    const unverifiedName=!!(s && row && s.fingerprint && !s.checkedAgainstOriginal &&
      (s.original?s.original.merchantName===s.merchantName:!s.corrected) &&
      (sameBusiness||!biz(s.businessNo)||!biz(row.businessNo)) &&
      (!s.paidOn || !row.paidOn || s.paidOn===row.paidOn) && fields.some(f=>f.key==='merchantName' && f.equal===false))
    const changes=fields.filter(f=>f.equal===false && !(unverifiedName && f.key==='merchantName'))
    const reasons:string[]=[]
    const missing=fields.filter(f=>f.equal===null)
    const conflict=s&&row&&biz(s.businessNo)&&biz(row.businessNo)&&biz(s.businessNo)!==biz(row.businessNo)
    const duplicate=!!(s?.fingerprint && (seen.get(s.fingerprint)??0)>1 || row && (claimed.get(row.id)??0)>1)
    if(!s) reasons.push(row?.uncertain ? '분할 비용 또는 미연결 전표행입니다. 거래 구성을 확인하세요.' : '영수증 누락 의심 · 대응하는 원본을 찾지 못했습니다.')
    else {
      if(s.warning&&!s.checkedAgainstOriginal) reasons.push(s.warning)
      if(duplicate) reasons.push('중복 의심 · 같은 이미지나 한 거래에 원본이 여러 개 연결됩니다.')
      if(ambiguous) reasons.push('후보가 여러 건입니다. 전표행과 분할 결제 여부를 확인하세요.')
      else if(!row) reasons.push(!tx.length?'ERP 원장을 올려 주세요.':!s.paidOn&&s.total==null?'판독 불가 · 날짜와 금액을 확인하세요.':candidates.length?'거래를 특정하기 어렵습니다. 후보를 확인하세요.':'전표 누락 의심 · 해당 거래를 찾지 못했습니다.')
      if(conflict) reasons.push('사업자번호가 달라 같은 거래인지 확인해야 합니다.')
      if(!row&&candidates.some(c=>c.conflict))reasons.push('사업자번호가 다른 후보는 자동으로 연결하지 않습니다.')
      if(row?.taxReference)
        reasons.push('같은 전표에서 부가세행만 검토 후보로 표시했습니다. 원본 부가세와 대응하는 비용행을 확인하세요.')
      else if(row&&!s.selectedId&&candidates.some(c=>c.row===row&&c.provisional))
        reasons.push('결제일·총액이 같은 전표 거래 한 건에 과세 공급가액도 일치합니다. 부가세를 원본에서 확인하세요.')
      const amountIssue=amountEvidence(s,row,fields,paymentProof)
      if(amountIssue)reasons.push(amountIssue)
      if(row?.uncertain&&!row.taxReference) reasons.push('비용과 부가세 행의 연결 근거가 부족합니다.')
      if(row && !row.tax) reasons.push('부가세 행이 없습니다. 비용만 있는 거래인지 확인하세요.')
    }
    const uncertain=!!reasons.length || (unverifiedName && !changes.length)
    if(unverifiedName) reasons.push((sameBusiness?'사업자번호는 같지만 ':'')+'판독 상호가 다릅니다. 원본의 지점명과 전표의 등록 상호를 확인하세요.')
    const status:Status=uncertain?'확인 필요':changes.length?'불일치':missing.length?'확인 필요':'일치'
    if(s && row && missing.length) reasons.push(missing.map(f=>compareLabels[f.key]).join(', ')+' 값을 확인하세요.')
    if(status==='불일치') reasons.push(changes.map(f=>compareLabels[f.key]).join(', ')+' 값이 다릅니다.')
    if(status==='일치') reasons.push('결제일, 거래처와 세 가지 금액이 일치합니다.')
    return {scan:s,row,status,reasons,fields,candidates,duplicate,ambiguous,
      recommendations:status==='불일치'?changes:[]}
  }
  const out=picks.map(({s,pick,candidates,ambiguous})=>assess(s,pick?.row??null,candidates,ambiguous))
  // 영수증 파일이 지정한 전표 안에서만 반대 방향 누락을 찾는다.
  if(coverage) for(const row of tx) if(vouchers.has(row.voucherNo) && !considered.has(row.id)) out.push(assess(null,row,[]))
  return out
}
export type Finding = ReturnType<typeof reconcile>[number]
