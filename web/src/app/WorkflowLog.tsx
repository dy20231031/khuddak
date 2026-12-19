import {useEffect,useState} from 'react'
import {api,reason,stateNames,type Receipt,type Workflow} from './api'
import {Alert} from './common'

function eventName(entry:Workflow,before?:Workflow) {
  if(entry.state!=='submitted'||!before)return stateNames[entry.state]
  return before.state==='returned'?'보완 후 재제출':'사원 수정'
}

function Log({id,version}:{id:string;version:number}){
  const [expanded,open]=useState(false)
  const [events,show]=useState<Workflow[]>()
  const [problem,fail]=useState('')
  const [attempt,retry]=useState(0)
  useEffect(()=>{
    if(!expanded)return
    let live=true
    fail('')
    api<{items:Workflow[]}>('/receipts/'+encodeURIComponent(id)+'/workflow')
      .then(r=>{if(live)show(r.items)})
      .catch(e=>{if(live){show(undefined);fail(reason(e))}})
    return ()=>{live=false}
  },[expanded,id,version,attempt])
  return <details className="workflow-log" onToggle={e=>open(e.currentTarget.open)}>
    <summary>제출·검수 이력</summary>
    {problem?<><Alert>{problem}</Alert><button type="button" className="link" onClick={()=>retry(n=>n+1)}>이력 다시 조회</button></>:
      !events?<small role="status">이력을 불러오고 있습니다.</small>:<>
        {events.at(-1)?.version!==version&&<Alert>다른 기기에서 내역이 변경됐습니다. 최신 내역을 다시 확인해 주세요.</Alert>}
        <ol>{events.map((event,i)=><li key={event.version}>
          <div><b>{eventName(event,events[i-1])}</b>{event.updatedAt&&<time dateTime={event.updatedAt}>
            {new Date(event.updatedAt).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'})}</time>}</div>
          {event.reason&&<p>{event.reason}</p>}
        </li>)}</ol>
      </>}
  </details>
}

export function WorkflowLog({receipt}:{receipt:Receipt}){
  if(!receipt.workflow)return null
  return <Log key={receipt.id} id={receipt.id} version={receipt.workflow.version}/>
}
