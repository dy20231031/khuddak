/// <reference types="vite/client" />
import {Component,lazy,Suspense,useEffect,useRef,useState,type ReactNode,type ComponentType} from 'react'
import {api,post,type User} from './api'
import {EnswerLauncher,EnswerToolbar} from './EnswerActions'
import './enswer-dock.css'

type InternalChat={role:User['role'];sendQuestion:(question:string)=>Promise<ChatReply>}
const components=import.meta.glob<{EnswerChat:ComponentType<InternalChat>}>('../enswer/index.tsx')
const Chat=lazy(async()=>{
  const load=components['../enswer/index.tsx']
  if(!load)throw new Error('엔서 화면 모듈이 없습니다.')
  return {default:(await load()).EnswerChat}
})
export type ErpCounts={
  total:number;matched:number;mismatch:number;needsReview:number
  confirmed:number;unreviewed:number
}
export type Comparison={counts:ErpCounts;source:string}
type ChatReply={
  kind:'answer'|'clarify'|'empty'|'error';answer:string;suggestions?:string[]
  intent?:string;facts?:{erp?:ErpCounts}
}
type Props={role:User['role'];comparison?:Comparison}

class AssistantBoundary extends Component<{children:ReactNode},{failed:boolean}>{
  state={failed:false}
  static getDerivedStateFromError(){return {failed:true}}
  render(){
    return this.state.failed?<p className="ed-notice" role="alert">엔서 화면을 열지 못했습니다. 창을 닫고 기존 업무를 계속할 수 있습니다.</p>:this.props.children
  }
}

export function EnswerDock({role,comparison}:Props){
  const [state,display]=useState<'closed'|'open'|'minimized'>('closed')
  const [conversation,setConversation]=useState('')
  const panel=useRef<HTMLElement>(null)
  const launcher=useRef<HTMLDivElement>(null)
  const previous=useRef<AbortController|null>(null)
  const erp=useRef(comparison)
  erp.current=comparison
  const open=state==='open'
  const mounted=state!=='closed'
  useEffect(()=>()=>previous.current?.abort(),[])
  useEffect(()=>{
    if(!open)return
    panel.current?.focus({preventScroll:true})
    const escape=(e:KeyboardEvent)=>{
      if(e.key==='Escape'&&!e.defaultPrevented&&!document.querySelector('dialog[open]'))minimize()
    }
    document.addEventListener('keydown',escape)
    return ()=>document.removeEventListener('keydown',escape)
  },[open,conversation])
  function minimize(){
    display('minimized')
    launcher.current?.querySelector('button')?.focus({preventScroll:true})
  }
  function restart(close=false){
    previous.current?.abort()
    previous.current=null
    // A fresh UUID breaks the reference even if the old DELETE is interrupted.
    if(conversation)void api('/enswer/ask',post({conversation},'DELETE')).catch(()=>{})
    setConversation(close?'':crypto.randomUUID())
    display(close?'closed':'open')
    if(close)launcher.current?.querySelector('button')?.focus({preventScroll:true})
  }
  function toggle(){
    if(open)minimize()
    else if(mounted)display('open')
    else restart()
  }
  async function sendQuestion(question:string){
    const snapshot=role==='admin'?erp.current:undefined
    const task=new AbortController()
    previous.current=task
    const timer=setTimeout(()=>task.abort(),15_000)
    try{
      const result=await api<ChatReply>('/enswer/ask',{
        ...post({question,conversation,...(snapshot?{erp:snapshot.counts}:{})}),signal:task.signal
      })
      if(task.signal.aborted||previous.current!==task)throw new Error('대화를 새로 시작했습니다.')
      if(role==='admin'&&(result.facts?.erp||result.intent?.includes('erp'))&&snapshot){
        if(snapshot!==erp.current)return {kind:'clarify' as const,answer:'대조 결과가 바뀌었습니다. 현재 자료로 다시 질문해 주세요.'}
        return {...result,answer:snapshot.source+' · 현재 대조 목록 기준\n'+result.answer}
      }
      return result
    }finally{
      clearTimeout(timer)
      if(previous.current===task)previous.current=null
    }
  }
  return <aside className="ed-dock" aria-label="엔서 업무 도우미">
    {mounted&&<section ref={panel} id="enswer-window" className="ed-window" role="dialog"
        aria-label="엔서 대화" tabIndex={-1} hidden={!open}>
      <EnswerToolbar onClose={()=>restart(true)} onMinimize={minimize} onReset={()=>restart()}/>
      <div className="ed-body">
        <AssistantBoundary key={conversation}>
          <Suspense fallback={<p className="ed-notice" role="status">엔서를 여는 중입니다.</p>}>
            <Chat role={role} sendQuestion={sendQuestion}/>
          </Suspense>
        </AssistantBoundary>
      </div>
    </section>}
    <div className="ed-launch" ref={launcher}>
      <EnswerLauncher open={open} minimized={state==='minimized'} onToggle={toggle}/>
    </div>
  </aside>
}
