import {ValidationError} from '../server/src/domain.ts'
import {provider,reviewAmounts} from './provider.ts'
import {secret} from './erp-catalog.ts'

const endpoints={
  ollama:'http://127.0.0.1:11434/v1',
  openai:'https://api.openai.com/v1',
  deepseek:'https://api.deepseek.com/v1',
}
type Engine=keyof typeof endpoints
type Model={kind:Engine;model:string;token?:string}
type Onsite=ReturnType<typeof provider>
const sample={total:16000,taxableSupply:10000,vat:1000,exempt:5000}
// Personal API requests use these server-owned fixtures only, even with a modified client.
function example(index:unknown){
  if(index===0)return {receipt:sample,erp:sample}
  if(index===1)return {receipt:sample,erp:{...sample,taxableSupply:15000}}
  if(index===2)return {receipt:{total:5500,vat:null,taxableSupply:5000,exempt:0},erp:{total:5500,vat:500,taxableSupply:5000,exempt:0}}
  throw new ValidationError(422,'SAMPLE','합성 예시를 선택하세요.')
}
export function modelSettings(env:NodeJS.ProcessEnv,send:typeof fetch|undefined,initial:Onsite){
  const evaluation=env.KHUDDAK_PROFILE==='evaluation'&&env.KHUDDAK_FINAL_EVALUATION==='1'
  const local=(!env.KHUDDAK_PROFILE||env.KHUDDAK_PROFILE==='local')&&env.KHUDDAK_FINAL_EVALUATION!=='1'
  const onsiteReady=evaluation&&!!env.KHUDDAK_LLM_BASE_URL
  let onsite:Onsite|undefined=initial.describe().enabled?initial:undefined
  let model:Model|undefined
  let busy=false
  let cooldown=0
  function describe(){
    return {kind:onsite?'onsite':model?.kind??'none',model:onsite?'qwen3.5:27b':model?.model??null,local,onsiteReady}
  }
  async function exclusive<T>(run:()=>Promise<T>){
    if(busy||Date.now()<cooldown)throw new ValidationError(429,'BUSY','처리 중입니다. 잠시 후 다시 시도하세요.')
    busy=true
    try{return await run()}finally{busy=false}
  }
  async function request(selected:Model,data:Parameters<typeof reviewAmounts>[1]){
    try{
      return await reviewAmounts({send:send??fetch,base:endpoints[selected.kind],model:selected.model,token:selected.token},data)
    }catch(e){
      if(e instanceof ValidationError)throw e
      cooldown=Date.now()+10000
      throw new ValidationError(502,'AI_CHECK','키, 모델 이름과 서버 실행 상태를 확인하세요. 10초 후 다시 시도할 수 있습니다.')
    }
  }
  function apply(input:Record<string,unknown>,authorize:()=>void){
    return exclusive(async()=>{
      if(input.kind==='none'){onsite=undefined;model=undefined;return}
      if(input.kind==='onsite'&&onsiteReady){
        if(input.approved!==true)throw new ValidationError(422,'CONSENT','최종 평가 환경을 확인하세요.')
        onsite=provider({send,env:{...env,KHUDDAK_LLM_MODEL:'qwen3.5:27b',KHUDDAK_LLM_PROVIDER:'onsite',KHUDDAK_LLM_API_KEY:secret(input.key)}})
        model=undefined
        return // No connection probe on the event network.
      }
      if(!local||typeof input.kind!=='string'||!Object.hasOwn(endpoints,input.kind))
        throw new ValidationError(403,'MODE','이 환경에서는 선택한 모델을 사용할 수 없습니다.')
      const kind=input.kind as Engine
      if(typeof input.model!=='string'||input.model===input.key||/^sk-/i.test(input.model)||!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,99}$/.test(input.model))
        throw new ValidationError(422,'MODEL','모델 이름을 확인하세요.')
      if(input.approved!==true)throw new ValidationError(422,'CONSENT','합성 예시 1건의 전송을 확인하세요.')
      const candidate={kind,model:input.model,token:kind==='ollama'?undefined:secret(input.key)}
      await request(candidate,example(0))
      authorize()
      model=candidate
      onsite=undefined
    })
  }
  function check(input:Parameters<Onsite['check']>[0]&{kind?:unknown;sample?:unknown},onsiteOnly=false){
    return exclusive(async()=>{
      if(onsite&&onsiteOnly)return onsite.check(input)
      if(onsiteOnly||!model||input.kind!==model.kind)
        throw new ValidationError(403,'DISABLED','설정을 다시 확인하세요.')
      if(input.manual!==true||input.anonymous!==true)
        throw new ValidationError(422,'CONSENT','한 건 전송에 동의해 주세요.')
      const local=model.kind==='ollama'
      const result=await request(model,local?input:example(input.sample))
      return {...result,source:local?'PC 로컬 LLM':'개인 API 합성 예시'}
    })
  }
  return {describe,apply,check,company:()=>onsite?.describe()}
}
