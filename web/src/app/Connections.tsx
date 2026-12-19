import {useEffect,useRef,useState} from 'react'
import {api,ApiError,post,reason} from './api'
import {Alert,Icon} from './common'
import './connections.css'

const labels={organization:'조직도',projects:'프로젝트 검색',accounts:'비용 계정과 세목'}
const names={none:'로컬 OCR만 사용',ollama:'내 PC의 Ollama',openai:'개인 OpenAI API',deepseek:'개인 DeepSeek API',onsite:'사내 LLM'}
export type Engine=keyof typeof names
type Report=Record<keyof typeof labels,{ok:boolean;ms:number;http?:number;count?:number;message?:string}>
type View={locked:boolean;submission:boolean;erp:{enabled:boolean;preset:boolean;report?:Report};ai:{kind:Engine;model:string|null;local:boolean;onsiteReady:boolean};check?:{report:Report;applied:boolean;verified:boolean}}
const route='/admin/connections'
const password={type:'password',autoComplete:'new-password',autoCapitalize:'none',spellCheck:false,maxLength:1024} as const
export function Connections({changed}:{changed:(kind:Engine)=>void}){
  const [state,set]=useState<View>()
  const [busy,wait]=useState('')
  const [kind,choose]=useState<Engine>('none')
  const [model,modelName]=useState('')
  const [consent,agree]=useState(false)
  const [error,fail]=useState('')
  const [notice,inform]=useState('')
  const [retry,reload]=useState(0)
  const erpKey=useRef<HTMLInputElement>(null),aiKey=useRef<HTMLInputElement>(null)
  const address=useRef<HTMLInputElement>(null),query=useRef<HTMLInputElement>(null)
  function wipe(){
    for(const el of [erpKey.current,aiKey.current])if(el)el.value=''
    agree(false)
  }
  function select(value:Engine,data?:View){
    if(aiKey.current)aiKey.current.value=''
    choose(value);agree(false)
    modelName(data?.ai.kind===value?data.ai.model??'':value==='onsite'?'qwen3.5:27b':'')
  }
  useEffect(()=>{
    let valid=true
    fail('')
    api<View>(route).then(x=>{if(valid){set(x);select(x.ai.kind,x);changed(x.ai.kind)}}).catch(e=>{if(valid)fail(reason(e))})
    window.addEventListener('khuddak:expired',wipe)
    window.addEventListener('pagehide',wipe)
    return ()=>{valid=false;window.removeEventListener('khuddak:expired',wipe);window.removeEventListener('pagehide',wipe)}
  },[retry])
  async function send(action:'verify'|'connect'|'disconnect'|'model',reset=false){
    if(busy)return
    const body=action==='connect'||action==='verify'?{action,address:address.current?.value.trim(),key:erpKey.current?.value,query:query.current?.value}
      :action==='model'?reset?{action,kind:'none'}:{action,kind,model:model.trim(),key:aiKey.current?.value,approved:consent}:{action}
    if(action==='model'){if(aiKey.current)aiKey.current.value='';agree(false)}
    else if(erpKey.current)erpKey.current.value=''
    fail('');inform('');wait(action)
    try{
      const next=await api<View>(route,{...post(body),signal:AbortSignal.timeout(96000)})
      changed(next.ai.kind);set(next)
      if(action==='model')select(next.ai.kind,next)
      if(action==='verify'&&next.check?.verified){
        inform('세 항목의 응답을 확인했어요. 이번 키와 조회 결과는 보관하지 않고 기존 설정을 유지합니다.')
      }else if(next.check&&!next.check.verified)fail('세 항목 중 일부를 확인하지 못해 이전 설정을 유지합니다. 아래 검사 결과를 확인하세요.')
      else inform(action==='disconnect'?'ERP 키를 지우고 합성 목록으로 전환했어요.':action==='connect'?'ERP를 연결했어요. 사원은 사용 정보 화면을 다시 열어 주세요.':
        next.ai.kind==='none'?'추가 모델을 해제했어요.':next.ai.kind==='onsite'?'사내 키를 적용했어요. 전표 대조에서 한 건씩 요청하세요.':'합성 예시에 응답한 모델을 적용했어요.')
    }catch(e){
      fail(e instanceof ApiError?reason(e):'응답을 받지 못했습니다. 연결 설정을 다시 열어 적용 상태를 확인하세요.')
    }finally{wait('')}
  }
  if(!state)return error?<div className="actions"><Alert>{error}</Alert><button className="btn" onClick={()=>reload(n=>n+1)}>다시 시도</button></div>:<p role="status">연결 설정을 불러오는 중입니다.</p>
  if(state.submission)return <Alert>제출 서버는 합성 목록과 로컬 OCR만 사용합니다. 실제 키는 팀 노트북에서 설정하세요.</Alert>
  if(state.locked)return <section className="panel block">
    <h2>연결 설정이 꺼져 있어요</h2>
    <p>기본 실행과 리허설에서는 외부 연결을 차단합니다. ERP를 검증할 때는 팀 노트북에서 전용 실행 파일을 열어 주세요.</p>
    <code>deploy/erp-check.cmd</code>
    <small>이미 웹을 빌드했다면 서버를 종료한 뒤 아래 명령으로 다시 시작할 수 있어요.</small>
    <code>node integration/start.ts --connections</code>
  </section>
  const {erp,ai}=state
  const report=state.check?.report??erp.report
  const paid=kind==='openai'||kind==='deepseek'
  return <div className="connections block">
    <div className="conn-help"><Icon name="admin"/><p>관리자만 설정할 수 있어요. 입력한 키는 서버 메모리에서만 사용하며, 서버를 재시작하면 다시 입력해야 해요.</p></div>
    <Alert>{error}</Alert><Alert ok>{notice}</Alert>
    <div className="conn-grid">
      <section className="panel block">
        <div className="section-title"><h2>ERP 조회</h2><span className="conn-state" data-on={erp.enabled}>{erp.enabled?'실제 ERP 사용 중':'합성 목록 사용 중'}</span></div>
        <p>학생용 키 하나로 세 목록을 연결합니다. 주최 측이 제공한 주소와 키를 사용하세요.</p>
        <fieldset disabled={!!busy}>
          {!erp.preset&&<label>ERP 기본 주소<input ref={address} type="url" autoComplete="off" placeholder="주최 측 HTTPS 주소 또는 문서 링크" maxLength={300}/></label>}
          <label>학생용 API 키<input {...password} ref={erpKey} placeholder={erp.enabled?'교체할 때 새 키 입력':'X-API-Key 값만 입력'}/></label>
          <label>프로젝트 확인용 검색어<input ref={query} defaultValue="테스트" autoComplete="off" maxLength={50}/></label>
          <small>버튼을 누르면 세 항목을 한 번씩 조회합니다. ‘실서버 검증만’은 설정을 바꾸지 않습니다. 프로젝트 검색 결과는 0건이어도 정상입니다.</small>
          <div className="conn-list" aria-live="polite">
            {(Object.keys(labels) as (keyof typeof labels)[]).map(id=>{
              const item=report?.[id]
              return <div key={id}><span>{labels[id]}</span><span className="conn-result" data-ok={item?.ok}>
                {busy==='connect'||busy==='verify'?'확인 중':!item?'검사 전':<>{item.ok?'정상 '+item.count+'건':item.message}
                  <small>{item.http?'HTTP '+item.http+' / ':''}{item.ms}ms</small></>}
              </span></div>
            })}
          </div>
          <div className="actions">
            <button className="btn primary" onClick={()=>send('verify')}>{busy==='verify'?'검증 중…':'실서버 검증만'}</button>
            <button className="btn" onClick={()=>send('connect')}>{busy==='connect'?'연결 확인 중…':'연결 테스트 후 적용'}</button>
            {erp.enabled&&<button className="btn danger" onClick={()=>send('disconnect')}>연결 해제</button>}
          </div>
        </fieldset>
      </section>
      <section className="panel block">
        <div className="section-title"><h2>AI 금액 재검토</h2><span className="conn-state" data-on={ai.kind!=='none'}>{names[ai.kind]}</span></div>
        <p>영수증은 항상 로컬 OCR로 읽습니다. 금액을 한 번 더 확인하고 싶을 때 모델 하나를 선택하세요.</p>
        <fieldset disabled={!!busy}>
          <label>검토 방식<select value={kind} onChange={e=>{select(e.target.value as Engine,state);inform('');fail('')}}>
            <option value="none">{names.none}</option>
            {ai.local&&(['ollama','openai','deepseek'] as const).map(k=><option key={k} value={k}>{names[k]}</option>)}
            {(ai.onsiteReady||ai.kind==='onsite')&&<option value="onsite">{names.onsite}</option>}
          </select></label>
          {kind!=='none'&&<>
            <label>모델 이름<input value={model} readOnly={kind==='onsite'} autoComplete="off" maxLength={100} placeholder={kind==='ollama'?'설치한 모델의 정확한 이름':'사용할 모델 ID'} onChange={e=>{modelName(e.target.value);agree(false)}}/></label>
            {kind!=='ollama'&&<label>{paid?'개인 API 키':'사내 LLM 키'}<input {...password} ref={aiKey} onInput={()=>agree(false)} placeholder="ERP 키와 별도로 발급받은 키"/></label>}
            <label className="check"><input type="checkbox" checked={consent} onChange={e=>agree(e.target.checked)}/>
              {paid?'개인 API로 합성 예시 1건을 보냅니다. 요금이 발생할 수 있습니다.':kind==='onsite'?'최종 평가 중이며 사내 Wi-Fi에 연결했습니다.':'서버 PC에서 실행 중인 Ollama로 합성 예시 1건을 보냅니다.'}</label>
          </>}
          {kind==='none'?<div className="conn-info"><strong>추가 키 없이 사용 가능</strong><p>사진 인식, 전표 대조, 월별 집계는 기본 기능입니다.</p></div>:
            <small>{paid?'전표 대조의 합성 예시에서만 쓸 수 있습니다. 실제 영수증, 직원 정보와 ERP 원본은 보내지 않습니다.':kind==='onsite'?'키를 적용할 때 모델을 호출하지 않습니다. 평가 때 비식별 금액만 한 건씩 보냅니다.':'Ollama는 서버 PC의 기본 포트 11434를 사용합니다. 키가 필요하지 않습니다.'}</small>}
          <div className="actions">
            {kind!=='none'&&<button className="btn primary" disabled={!consent||!model.trim()} onClick={()=>send('model')}>{busy==='model'?'처리 중…':kind==='onsite'?'사내 키 적용':'모델 테스트 후 적용'}</button>}
            {ai.kind!=='none'&&<button className="btn danger" onClick={()=>send('model',true)}>모델 해제</button>}
          </div>
        </fieldset>
        {!ai.onsiteReady&&<small className="conn-foot">사내 LLM은 팀 노트북에서 최종 평가 모드와 사내 서버 주소를 설정하면 선택할 수 있어요.</small>}
      </section>
    </div>
  </div>
}
