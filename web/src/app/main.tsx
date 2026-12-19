import {BuroHome} from './BuroHome'
import {useEffect,useState,type FormEvent} from 'react'
import {createRoot} from 'react-dom/client'
import {api,post,reason,clearView,type Settings,type User} from './api'
import {Alert,Icon} from './common'
import {EmployeeApp} from './EmployeeApp'
import {allowEmployeeLogout,clearEmployeeDraft} from './DraftGuard'
import {AdminApp} from './AdminApp'
import {EnswerDock} from './EnswerDock'
import './app.css'
import './stitch.css'
import './buro.css'
import './buro-utilities.css'

function Login({enter}:{enter:(u:User)=>void}){
  const [role,choose]=useState<User['role']|null>(null)
  const [number,setNumber]=useState('')
  const [code,setCode]=useState('')
  const [error,setError]=useState('')
  const [pending,busy]=useState(false)
  async function submit(e:FormEvent){
    e.preventDefault()
    if(!role||pending)return
    setError('');busy(true)
    try{
      const {user}=await api<{user:User}>('/session',post({role,employeeNo:number,code}))
      enter(user)
    }catch(e){setError(reason(e))}finally{busy(false)}
  }
  return <main className="entry-page">
    {!role?<BuroHome guest enter={choose}/>:<form className="panel login block" onSubmit={submit}>
      <button type="button" className="link back" onClick={()=>{choose(null);setCode('');setError('')}}><Icon name="back"/>업무 선택</button>
      <h1>{role==='admin'?'관리자':'사원'} 로그인</h1>
      {role==='employee'&&<label>사번<input name="employee" autoFocus required placeholder="사번 입력" autoComplete="username" value={number} onChange={e=>setNumber(e.target.value)}/></label>}
      <label>{role==='employee'?'사원':'관리자'} 접근 코드<input name="code" autoFocus={role==='admin'} type="password" required autoComplete="current-password" value={code} placeholder="발급받은 코드 입력" onChange={e=>setCode(e.target.value)}/></label>
      <Alert>{error}</Alert>
      <button type="submit" className="btn primary" disabled={pending}>{pending?'확인 중…':'로그인'}<Icon name="next"/></button>
      <small>시연용 사원과 프로젝트를 사용합니다. 계정별 접근 코드는 운영자에게 발급받으세요.</small>
    </form>}
  </main>
}

function Renew({user,resume,clear}:{user:User;resume:()=>void;clear:()=>void}){
  const [code,input]=useState('')
  const [error,fail]=useState('')
  const [pending,setPending]=useState(false)
  async function submit(e:FormEvent){
    e.preventDefault()
    if(pending)return
    setPending(true);fail('')
    try{
      const response=await api<{user:User}>('/session',post({role:user.role,code,
        ...(user.role==='employee'?{employeeNo:user.employeeNo}:{})}))
      if(response.user.role!==user.role||(user.role==='employee'&&
        (response.user.role!=='employee'||response.user.employeeNo!==user.employeeNo))){clear();return}
      resume()
    }catch(e){fail(reason(e));input('')}
    finally{setPending(false)}
  }
  return <main className="entry-page">
    <form className="panel login block" onSubmit={submit}>
      <h1>다시 로그인</h1>
      <p>연결된 세션이 만료됐습니다. 이전 계정의 접근 코드를 입력하면 작성 중인 내용으로 돌아갑니다.</p>
      <label>기존 계정 접근 코드<input type="password" autoFocus required autoComplete="current-password"
        value={code} onChange={e=>input(e.target.value)}/></label>
      <Alert>{error}</Alert>
      <button className="btn primary" type="submit" disabled={pending}>이어서 작성</button>
      <button className="link" type="button" disabled={pending} onClick={()=>{
        if(confirm('저장하지 않은 입력을 지우고 처음으로 돌아갈까요?'))clear()
      }}>입력 지우고 처음으로</button>
    </form>
  </main>
}

// Start the session request while the supplied mark is on screen.
const intro=document.getElementById('brand-intro')
const root=document.getElementById('root')!
const introReady=intro?.querySelector('img')?.decode().then(()=>
  new Promise<void>(resolve=>setTimeout(resolve,1200))
).catch(()=>{})

function App(){
  const [user,setUser]=useState<User|null>()
  const [settings,configure]=useState<Settings>()
  const [error,setError]=useState('')
  const [tries,retry]=useState(0)
  const [expired,lock]=useState(false)
  const [warning,warn]=useState('')
  function clear(){
    clearEmployeeDraft()
    clearView()
    setUser(null);configure(undefined);setError('');lock(false);warn('')
  }
  useEffect(()=>{
    window.addEventListener('khuddak:changed',clear)
    return ()=>window.removeEventListener('khuddak:changed',clear)
  },[])
  useEffect(()=>{
    let live=true
    api<{user:User|null}>('/session').then(x=>{if(live)setUser(x.user)}).catch(e=>setError(reason(e)))
    return ()=>{live=false}
  },[tries])
  useEffect(()=>{
    if(!user)return
    if(user.role==='admin')clearEmployeeDraft()
    let live=true
    const expire=()=>{
      if(!live)return
      for(const d of document.querySelectorAll('dialog[open]'))d.dispatchEvent(new Event('cancel',{cancelable:true}))
      lock(true)
    }
    window.addEventListener('khuddak:expired',expire)
    api<Settings>('/settings').then(x=>{if(live)configure(x)}).catch(e=>{if(live)setError(reason(e))})
    const check=()=>{void api<{user:User|null}>('/session').then(r=>{
      if(!live)return
      if(!r.user){expire();return}
      if(JSON.stringify(r.user)!==JSON.stringify(user))clear()
    }).catch(()=>{})}
    window.addEventListener('focus',check)
    return ()=>{live=false;window.removeEventListener('focus',check);window.removeEventListener('khuddak:expired',expire)}
  },[user,tries])
  const ready=!!error||user===null||!!settings
  useEffect(()=>{
    if(!ready||!root.hidden)return
    let live=true
    void Promise.resolve(introReady).then(()=>{
      if(!live)return
      root.hidden=false
      intro?.remove()
    })
    return ()=>{live=false}
  },[ready])
  async function logout(){
    if(!allowEmployeeLogout())return
    try{
      await api('/session',{method:'DELETE'})
      clear()
    }catch(e){warn('로그아웃을 확인할 수 없습니다. 네트워크 연결 후 다시 시도하세요.')}
  }
  if(error)return <main className="login block"><Alert>{error}</Alert><button className="btn" onClick={()=>{setError('');retry(n=>n+1)}}>다시 연결</button></main>
  if(user===null)return <Login enter={setUser}/>
  if(!user||!settings)return <main className="login" role="status">업무 화면을 준비하고 있습니다.</main>
  return <>
  {expired&&<Renew user={user} resume={()=>{lock(false);warn('로그인했습니다. 입력 내용을 확인하고 이전 작업을 다시 실행하세요.')}} clear={clear}/>}
  <div className="workspace" hidden={expired} inert={expired}>
    <header className="appbar"><strong>{user.role==='employee'?user.name+' · '+user.department:'관리자'}</strong>
      <div className="right"><small>{user.role==='admin'?'재무 검토 · ':''}합성 예시</small>
      <button className="link" onClick={logout}><Icon name="logout" size={18}/>로그아웃</button></div>
    </header>
    <main className="page">
      {warning&&<div className="actions"><Alert>{warning}</Alert><button className="link" onClick={()=>warn('')}>알림 닫기</button></div>}
      {settings.profile==='submission'&&<Alert>합성 자료 전용 · 실제 영수증과 개인정보를 업로드하지 마세요.</Alert>}
      {user.role==='employee'?<EmployeeApp user={user} settings={settings} logout={logout}/>:<AdminApp settings={settings} locked={expired}/>}
      {user.role==='employee'&&settings.enswer&&!expired&&<EnswerDock role="employee"/>}
    </main>
  </div></>
}
createRoot(root).render(<App/>)
