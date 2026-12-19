import {ValidationError} from '../server/src/domain.ts'

const keys=['total','taxableSupply','exempt','vat'] as const
type Key=typeof keys[number]
type Amounts=Record<Key,number|null>
type Output={status:'balanced'|'inconsistent'|'missing';inspect:Key[]}
type Options={env?:NodeJS.ProcessEnv;send?:typeof fetch;now?:()=>number}

function amounts(input:Record<string,unknown>):Amounts {
  if(!input||typeof input!=='object'||Array.isArray(input))throw new ValidationError(422,'AMOUNT','금액을 확인하세요.')
  const clean={} as Amounts
  for(const key of keys) {
    const n=input[key]
    if(n!==null && (typeof n!=='number'||!Number.isSafeInteger(n)||n<0||n>999999999))
      throw new ValidationError(422,'AMOUNT','비식별 원화 금액만 입력하세요.')
    clean[key]=n as number|null
  }
  return clean
}
function readResult(content:string):Output {
  const value=JSON.parse(content.trim().replace(/^```(?:json)?\s*|\s*```$/g,''))
  if(!value||!['balanced','inconsistent','missing'].includes(value.status)||!Array.isArray(value.inspect))throw new Error()
  // qwen3.5:27b may return rich objects such as {key:'total',receipt:16000,erp:16000}
  // despite the string-array schema. Accept both forms without trusting unknown keys.
  const entries=value.inspect.map((item:unknown)=>{
    if(typeof item==='string')return keys.includes(item as Key)?{key:item as Key}:null
    if(!item||typeof item!=='object'||Array.isArray(item))return null
    const record=item as Record<string,unknown>
    if(typeof record.key!=='string'||!keys.includes(record.key as Key))return null
    return {key:record.key as Key,receipt:record.receipt,erp:record.erp}
  })
  if(entries.some((entry:unknown)=>entry===null))throw new Error()
  const inspect=entries as {key:Key;receipt?:unknown;erp?:unknown}[]
  const changed=inspect.filter(item=>
    typeof item.receipt==='number'&&typeof item.erp==='number'&&item.receipt!==item.erp).map(item=>item.key)
  const keysToCheck=value.status==='inconsistent'&&changed.length?changed:inspect.map(item=>item.key)
  return {status:value.status,inspect:[...new Set<Key>(keysToCheck)]}
}

export function provider(options:Options={}) {
  const env=options.env??process.env
  const send=options.send??fetch
  const now=options.now??Date.now
  const model=env.KHUDDAK_LLM_MODEL??'qwen3.5:27b'
  const base=env.KHUDDAK_LLM_BASE_URL?.replace(/\/+$/,'')
  const token=env.KHUDDAK_LLM_API_KEY
  const enabled=(!env.KHUDDAK_PROFILE||env.KHUDDAK_PROFILE==='evaluation') && env.KHUDDAK_LLM_PROVIDER==='onsite'&&env.KHUDDAK_FINAL_EVALUATION==='1'
    &&model==='qwen3.5:27b'&&!!base&&!!token
  let inFlight=false,cooldown=0
  function describe(){
    return {enabled,model:enabled?model:null,source:enabled?'현장 LLM':'로컬 OCR',
      recognition:'LOCAL_OCR', configured:enabled?'COMPANY_LLM':'LOCAL_OCR'}
  }
  async function check(input:{manual?:boolean;anonymous?:boolean;receipt:Amounts;erp:Amounts}){
    if(!enabled)throw new ValidationError(403,'DISABLED','현장 LLM은 최종 평가용 설정에서만 사용할 수 있습니다.')
    if(input.manual!==true||input.anonymous!==true)
      throw new ValidationError(422,'CONSENT','비식별 금액 한 건을 직접 확인해 주세요.')
    if(inFlight||now()<cooldown)throw new ValidationError(429,'BUSY','처리 중이거나 연결 대기 중입니다. 잠시 뒤 확인하세요.')
    const checked={receipt:amounts(input.receipt),erp:amounts(input.erp)}
    inFlight=true
    try {
      const result=await reviewAmounts({send,base:base!,model,token,onsite:true},checked)
      return {...result,source:options.send?'모의 응답':'사내 LLM',model,provider:'COMPANY_LLM',mock:!!options.send}
    }catch{
      cooldown=now()+10_000
      throw new ValidationError(503,'ON_SITE_UNAVAILABLE','현장 응답을 받지 못했습니다. 입력과 기존 대조를 유지합니다. 직접 검토하거나 10초 후 다시 요청하세요.')
    }finally{inFlight=false}
  }
  return {describe,check}
}

async function limitedText(response:Response){
  const reader=response.body?.getReader()
  if(!reader)throw new Error()
  let size=0
  const parts:Uint8Array[]=[]
  while(true){
    const {done,value}=await reader.read()
    if(done)break
    size+=value.byteLength
    if(size>256*1024){await reader.cancel();throw new Error()}
    parts.push(value)
  }
  return Buffer.concat(parts).toString('utf8')
}

// Restrict all review requests to the four validated numeric fields on each side.
export async function reviewAmounts({send,base,model,token,onsite}:{
  send:typeof fetch;base:string;model:string;token?:string;onsite?:boolean
},input:{receipt:Amounts;erp:Amounts}){
  const data={receipt:amounts(input.receipt),erp:amounts(input.erp)}
  const payload={
    model,...(onsite?{reasoning_effort:'none'}:{}),temperature:0,max_tokens:300,
    messages:[
      {role:'system',content:'원화 영수증을 검수하세요. 금액을 추측하지 마세요. 총액=과세공급가액+면세+부가세입니다. ERP 면세 공란은 무시하세요. 양쪽 확인된 값이 다르거나 영수증 합계가 틀리면 inconsistent, 판단 자료가 부족하면 missing, 그 외 balanced. JSON 객체 하나만 답하세요. status는 balanced, inconsistent, missing 중 하나. inspect는 확인할 금액 키 total, taxableSupply, exempt, vat의 배열입니다.'},
      {role:'user',content:JSON.stringify(data)}
    ]
  }
  const response=await send(base+'/chat/completions',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(90_000),
    headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},
    body:JSON.stringify(payload)
  })
  if(!response.ok||response.redirected){
    await response.body?.cancel()
    throw new Error()
  }
  const responseText=await limitedText(response)
  const answer=JSON.parse(responseText)
  return readResult(answer.choices[0].message.content)
}
