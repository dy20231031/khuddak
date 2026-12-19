import {useEffect,useState,type FormEvent} from 'react'
import {createRoot} from 'react-dom/client'
import {api,post,reason,clearView,type Settings,type User} from './api'
import {Alert,Brand,Icon} from './common'
import {EmployeeApp} from './EmployeeApp'
import {allowEmployeeLogout,clearEmployeeDraft} from './DraftGuard'
import {AdminApp} from './AdminApp'
import {EnswerDock} from './EnswerDock'
import './app.css'

function RoleArt({admin}:{admin:boolean}){
  return <svg className="role-art" viewBox="0 0 184 125" aria-hidden="true">
    {admin?<g strokeLinejoin="round" strokeLinecap="round">
      <rect x="16" y="21" width="137" height="90" fill="#C9DDFB" stroke="#003B90" strokeWidth="2.5" rx="8"/>
      <rect x="24" y="29" width="121" height="73" fill="#F5F8FE" rx="3"/>
      <path fill="#003B90" d="M24 31q0-2 3-2h115q3 0 3 3v11H24z"/>
      <path d="M33 53h102m-102 14h102M33 81h102M33 94h102M64 53v41M99 53v41" stroke="#98B4DE" strokeWidth="1.5"/>
      <path d="M70 74h20m-20 13h12" stroke="#2C64B1" strokeWidth="4"/>
      <path d="M9 112h151l-9 7H18Z" fill="#003B90" stroke="#003B90" strokeWidth="2.5"/>
      <path d="M139 66l29 11v18q-4 17-29 26-25-9-29-26V77Z" fill="#E3F6F3" stroke="#116D65" strokeWidth="3"/>
      <path d="m128 92 8 8 15-17" fill="none" stroke="#116D65" strokeWidth="5"/>
    </g>:<g strokeLinejoin="round" strokeLinecap="round">
      <g transform="rotate(-11 78 68)"><path d="M36 8h79v107l-10-6-10 6-10-6-10 6-10-6-10 6-10-6-9 6Z" fill="#F5F8FE" stroke="#003B90" strokeWidth="2.7"/>
        <path d="M49 23h37m-37 10h20" stroke="#003B90" strokeWidth="5"/>
        <path d="M49 49h52M49 61h32m11 0h9M49 73h26m17 0h9M49 85h52" stroke="#9AB7E4" strokeWidth="3"/>
      </g>
      <rect x="87" y="51" width="74" height="67" rx="10" fill="#C9DDFB" stroke="#003B90" strokeWidth="2.8"/>
      <path d="M101 77V65h13m20 0h13v12m0 16v12h-13m-20 0h-13V93" fill="none" stroke="#003B90" strokeWidth="3"/>
      <path d="M94 85h61" fill="none" stroke="#116D65" strokeWidth="4"/>
    </g>}
  </svg>
}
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
    <header className="appbar"><Brand/><small>영수증 관리</small></header>
    {!role?<section className="choose-role">
      <h1>어떤 업무를 시작할까요?</h1>
      <p>담당 업무를 선택하고 로그인하세요.</p>
      <div className="choices">
        {(['employee','admin'] as const).map(r=><button key={r} className="panel choice" onClick={()=>choose(r)}>
          <RoleArt admin={r==='admin'}/>
          <b>{r==='employee'?'사원':'관리자'}</b>
          <span>{r==='employee'?'영수증을 등록하고 내 월별 사용 내역을 확인합니다.':'영수증과 ERP 전표를 대조하고 검토 결과를 관리합니다.'}</span>
          <strong>{r==='employee'?'내 영수증':'전표 검토'}<Icon name="next"/></strong>
        </button>)}
      </div>
      <small className="privacy"><Icon name="admin" size={16}/>영수증은 후딱 서버에서 판독합니다.</small>
    </section>:<form className="panel login block" onSubmit={submit}>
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
  return <main className="entry-page"><header className="appbar"><Brand/></header>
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
    <header className="appbar"><Brand/><div className="splitter"/><strong>{user.role==='employee'?'사원':'관리자'}</strong>
      <div className="right"><small>{user.role==='employee'?user.name+' · '+user.department:'재무 검토'} · 합성 사원</small>
      <button className="link" onClick={logout}><Icon name="logout" size={18}/>로그아웃</button></div>
    </header>
    <main className="page">
      {warning&&<div className="actions"><Alert>{warning}</Alert><button className="link" onClick={()=>warn('')}>알림 닫기</button></div>}
      {settings.profile==='submission'&&<Alert>합성 자료 전용 · 실제 영수증과 개인정보를 업로드하지 마세요.</Alert>}
      {user.role==='employee'?<EmployeeApp user={user} settings={settings}/>:<AdminApp settings={settings} locked={expired}/>}
      {user.role==='employee'&&settings.enswer&&!expired&&<EnswerDock role="employee"/>}
    </main>
  </div></>
}
createRoot(document.getElementById('root')!).render(<App/>)
