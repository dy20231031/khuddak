import {useEffect,useState} from 'react'
import {api,reason,won,stateNames,type Workflow} from './api'
import {Alert,Flag,Icon} from './common'
import './finance.css'

type Entry={id:string;paidOn:string;merchantName:string;projectName:string;total:number|null;
  workflow:Pick<Workflow,'state'>;participationRole:'participant';settlementLabel:string}

export function Participation({month,refresh}:{month:string;refresh:number}){
  const [report,set]=useState<{month:string;entries:Entry[]}>()
  const [error,fail]=useState('')
  const [attempt,retry]=useState(0)
  useEffect(()=>{
    const cancel=new AbortController()
    fail('');set(undefined)
    api<{items:Entry[]}>('/receipts?month='+month+'&participant=me',{
      signal:AbortSignal.any([cancel.signal,AbortSignal.timeout(15000)])
    }).then(data=>{
      if(cancel.signal.aborted)return
      const entries=data.items.filter(r=>r.participationRole==='participant')
      set({month,entries:Array.from(new Map(entries.map(e=>[e.id,e])).values())})
    }).catch(e=>{if(!cancel.signal.aborted)fail(reason(e))})
    return ()=>cancel.abort()
  },[month,attempt,refresh])
  const entries=report?.month===month?report.entries:undefined
  return <section className="panel block participation" aria-label="동반 참여 내역">
    <div className="section-title">
      <h2>동반 참여 {entries?entries.length+'건':''}</h2>
      <button className="link" onClick={()=>retry(n=>n+1)}><Icon name="reset"/>참여 내역 갱신</button>
    </div>
    <p className="hint">다른 사원이 결제한 거래입니다. 내 직접 결제 합계와 엑셀에는 포함되지 않습니다.</p>
    {error?<Alert>{error}</Alert>:!entries?<p role="status">참여 내역을 불러오는 중입니다.</p>:
      !entries.length?<p className="empty">이달에 동반자로 참여한 내역이 없습니다.</p>:
      entries.map(entry=><article className="finance-line" key={entry.id}>
        <div><strong>{entry.merchantName}</strong><small>{entry.paidOn} · {entry.projectName}</small></div>
        <div><strong>{won(entry.total)}</strong><Flag value={entry.settlementLabel.startsWith('중복')||entry.settlementLabel==='정산 제외'?entry.settlementLabel:stateNames[entry.workflow.state]}/></div>
      </article>)}
  </section>
}
