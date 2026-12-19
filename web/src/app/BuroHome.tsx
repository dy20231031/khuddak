import {useRef,useState} from 'react'
import {monthNow,won,type Employee,type Receipt} from './api'
import {Exports} from './common'

type HomeProps={guest:true;enter:(role:'employee'|'admin')=>void}|{
  guest:false;user:Employee;logout:()=>void;mobile:boolean;month:string;loading:boolean
  rows:Receipt[];pending:Receipt[];start:()=>void;manual:()=>void;album:()=>void
  history:(filter:string,focus?:boolean)=>void;select:(id:string)=>void
}
type Sheet='menu'|'account'|'alerts'|'help'|'export'|'search'
const sheets={menu:'업무 메뉴',account:'내 계정',alerts:'알림',help:'이용 안내',export:'엑셀 내보내기',search:'업무 검색'}
const intervals=[[1,'1일'],[3,'3일'],[7,'1주'],[14,'2주'],[21,'3주'],[0,'전체']] as const
function sum(rows:Receipt[],field:'expenseAmount'|'total'){
  const values=rows.flatMap(r=>r[field]===null?[]:[r[field]])
  return rows.length&&!values.length?null:values.reduce((a,b)=>a+b,0)
}

function series(rows:Receipt[],month:string,range:number){
  const [year,m]=month.split('-').map(Number)
  const end=Math.max(month===monthNow()?new Date().getDate():new Date(year,m,0).getDate(),
    ...rows.map(r=>Number(r.paidOn?.slice(-2)??0)))
  const start=range?Math.max(1,end-range+1):1
  const groups=new Map<number,Receipt[]>()
  for(const row of rows){
    if(!row.paidOn)continue
    const d=Number(row.paidOn.slice(-2))
    if(!groups.has(d))groups.set(d,[])
    groups.get(d)!.push(row)
  }
  const days=Array.from({length:end-start+1},(_,i)=>{
    const group=groups.get(i+start)??[]
    const total=sum(group,'total')
    return {total,label:(i+start)+'일 · '+group.length+'건 · '+won(total)+(group.some(r=>r.total===null)&&total!==null?' (미확인 제외)':'')}
  })
  const peak=Math.max(1,...days.map(d=>d.total??0))
  const step=400/days.length
  const y=days.map(d=>178-(d.total??0)*166/peak)
  let line='M0 '+y[0]
  for(let i=0;i<days.length;i++){
    const x=(i+.5)*step
    line+=i?' C'+(x-step/2)+' '+y[i-1]+' '+(x-step/2)+' '+y[i]+' '+x+' '+y[i]:' L'+x+' '+y[i]
  }
  return {line:line+' L400 '+y.at(-1),days}
}

// market_home_chart_fixed_5/code.html. The two exported paths are used only
// on the signed-out example. Signed-in paths use the current employee's rows.
export function BuroHome(props:HomeProps){
  const guest=props.guest
  const rows=guest?[]:props.rows.filter(r=>r.duplicateState!=='suspect')
  const excluded=guest?0:props.rows.length-rows.length
  const pending=guest?[]:props.pending
  const loading=!guest&&props.loading
  const month=guest?'':props.month
  const total=guest?16000:sum(rows,'total')
  const expense=guest?15000:sum(rows,'expenseAmount')
  const missing=rows.some(r=>r.total===null||r.expenseAmount===null)
  const [range,setRange]=useState(0)
  const [hidden,hide]=useState(false)
  const [picked,pick]=useState<number>()
  const [sheet,setSheet]=useState<Sheet>('menu')
  const [term,find]=useState('')
  const dialog=useRef<HTMLDialogElement>(null)
  const scroll=useRef<HTMLDivElement>(null)
  const open=(next:Sheet)=>{find('');setSheet(next);dialog.current?.showModal()}
  const history=()=>guest?props.enter('employee'):props.history('전체')
  const search=()=>guest?open('search'):props.history('전체',true)
  const {days,line}=guest?{days:[],line:''}:series(rows,month,range)
  const width=range?400*range/30:400
  const sampleBox=[400-width,0,width,185].join(' ')
  const items=guest?[
    {label:'영수증 등록',aria:'영수증 등록과 내역 관리',value:'사원',icon:'receipt_long',action:history},
    {label:'전표 대조',aria:'전표 대조와 검수',value:'관리자',icon:'account_balance',action:()=>props.enter('admin')}
  ]:[
    {label:'확인할 영수증',aria:'확인할 영수증',value:loading?'…':pending.length+'건',icon:'receipt_long',action:()=>props.history('확인할 영수증')},
    {label:'전체 내역',aria:'전체 내역 보기',value:loading?'…':(rows.length+excluded)+'건',icon:'account_balance_wallet',action:history}
  ]
  const returned=pending.find(r=>r.workflow?.state==='returned')
  const info=guest?{title:'어떤 업무를 시작할까요?',detail:'사원은 영수증을 등록하고 관리자는 전표와 대조합니다.',action:'이용 안내',click:()=>open('help')}
    :returned?{title:returned.merchantName,detail:returned.workflow?.reason,action:'보완 요청 보기',click:()=>props.select(returned.id)}
    :{title:'월별 내역 내보내기',detail:props.user.name+' · '+props.user.department+' · '+month.replace('-','.') ,action:'엑셀 선택',click:()=>open('export')}
  return <div className="buro market">
    <div ref={scroll} className="buro-canvas">
    {!guest&&<h1 className="sr-only">내 영수증</h1>}
    <header className="flex justify-between items-center px-page-margin py-3 w-full sticky top-0 bg-[#FDFCFB] z-50 h-[56px]">
<div className="flex items-center w-full justify-between">
<button aria-label="업무 메뉴" onClick={()=>open("menu")} className="text-on-surface hover:opacity-80 transition-opacity w-10 h-10 flex items-center justify-start">
<span aria-hidden="true" className="material-symbols-outlined text-[24px]">apps</span>
</button>
<div className="flex-1 flex justify-center px-2">
<button aria-label="내역 검색 열기" onClick={search} className="bg-surface-container-low rounded-full h-10 px-4 flex items-center justify-start gap-2 w-full max-w-[220px]">
<span aria-hidden="true" className="material-symbols-outlined text-[18px] text-on-surface-variant">search</span>
<span className="font-label-muted text-[15px] text-on-surface-variant/60">검색</span>
</button>
</div>
<div className="flex items-center gap-2">
<button aria-label={guest?"도움말":"앨범에서 선택"} onClick={guest?()=>open("help"):props.album} className="text-on-surface hover:opacity-80 transition-opacity w-10 h-10 flex items-center justify-center">
<span aria-hidden="true" className="material-symbols-outlined text-[24px]">{guest?"help_outline":"photo_library"}</span>
</button>
<button aria-label="알림" onClick={()=>open("alerts")} className="text-on-surface hover:opacity-80 transition-opacity relative w-10 h-10 flex items-center justify-end">
<span aria-hidden="true" className="material-symbols-outlined text-[24px]">notifications</span>
{pending.length>0&&<div className="absolute top-2 right-1 w-2 h-2 bg-primary rounded-full border border-background"></div>}
</button>
</div>
</div>
</header>

<div className="flex flex-col gap-section-gap px-page-margin mt-2">

<section className="flex flex-col items-start justify-center text-left">
<div className="flex items-center gap-2 text-on-surface-variant mb-1">
<span className="font-label-muted text-[14px]">{guest?'합성 예시 · 결제금액':Number(month.slice(-2))+'월 결제 합계 · '+rows.length+'건'}</span>
<button aria-label="요약 금액 가리기" aria-pressed={hidden} onClick={()=>hide(!hidden)} className="text-on-surface-variant">
<span aria-hidden="true" className="material-symbols-outlined text-[16px]">{hidden?"visibility_off":"visibility"}</span>
</button>
</div>
<h1 className="text-[44px] font-[600] tracking-tight leading-none text-on-surface mb-2">{hidden?'••••••':loading?'…':won(total)}</h1>
<div className="flex items-center gap-1 text-[#0000FF]">
<span aria-hidden="true" className="material-symbols-outlined text-[16px]">north_east</span>
<span className="font-label-muted font-medium">{hidden?'••••••':loading?'…':'비용처리액 '+won(expense)}</span>
{missing&&!hidden&&!loading&&<small className="summary-unknown">미확인 제외 · 결제 {rows.filter(r=>r.total==null).length}건 · 비용 {rows.filter(r=>r.expenseAmount==null).length}건</small>}
{!!excluded&&!hidden&&!loading&&<small className="summary-unknown">중복 검토 {excluded}건 합계 제외</small>}
</div>
</section>


<section className="w-full relative overflow-hidden h-[185px] flex flex-col justify-end">
<svg className="h-full absolute bottom-0 left-0 w-full" preserveAspectRatio="none" viewBox={guest?sampleBox:"0 0 400 185"} aria-label={guest?"합성 예시 곡선":"일별 결제액 추이"} role="img">
<defs>
<pattern height="8" id="dotPattern" patternUnits="userSpaceOnUse" width="8" x="0" y="0">
<circle cx="2" cy="2" fill="#0000FF" fillOpacity="0.15" r="1"></circle>
</pattern>
</defs>
<path d={guest?"M0,185 L0,120 C20,130 30,140 50,110 C70,80 80,100 100,70 C120,40 130,90 150,60 C170,30 180,50 200,20 C220,-10 240,40 260,10 C280,-20 300,30 320,10 C340,-10 360,40 380,20 C390,10 400,30 400,30 L400,185 Z":line+' L400 185 L0 185 Z'} fill="url(#dotPattern)"></path>
<path d={guest?"M0,120 C20,130 30,140 50,110 C70,80 80,100 100,70 C120,40 130,90 150,60 C170,30 180,50 200,20 C220,-10 240,40 260,10 C280,-20 300,30 320,10 C340,-10 360,40 380,20 C390,10 400,30 400,30":line} fill="none" stroke="#0000FF" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5"></path>
</svg>
{!guest&&<div className="absolute inset-0 flex plot">{days.map((day,i)=><button key={i} className="flex-1" aria-label={hidden?'금액 가림':day.label} title={hidden?'':day.label} aria-pressed={picked===i} onClick={()=>pick(i===picked?undefined:i)}/>)}</div>}
{!guest&&<span className="relative self-end bg-background text-[13px] pointer-events-none" aria-live="polite">{hidden||loading?null:days[picked??-1]?.label}</span>}
</section>


<section className="flex justify-between items-center px-2 -mt-4">
{intervals.map(([n,label])=><button key={n} aria-pressed={range===n} onClick={()=>{setRange(n);pick(undefined)}} className={range===n?'font-label-muted text-[14px] font-medium text-[#0000FF] bg-[#F4F6FF] px-4 py-2 rounded-full':'font-label-muted text-[14px] text-on-surface-variant/70 px-4 py-2 rounded-full hover:bg-surface-variant transition-colors'}>{label}</button>)}
</section>

<section className="flex flex-col gap-1">
{items.map(item=><button key={item.label} onClick={item.action} aria-label={item.aria} className="flex items-center justify-between h-[67px] cursor-pointer group">
<div className="flex items-center gap-4">
<div className="w-12 h-12 rounded-full bg-[#F4F5F6] flex items-center justify-center text-on-surface">
<span aria-hidden="true" className="material-symbols-outlined text-[24px]">{item.icon}</span>
</div>
<div>
<h3 className="font-body-main text-[16px] font-medium text-on-surface group-hover:text-primary transition-colors">{item.label}</h3>
</div>
</div>
<div className="flex items-center gap-2">
<span className="font-body-main text-[16px] font-medium text-on-surface">{item.value}</span>
<span aria-hidden="true" className="material-symbols-outlined text-on-surface-variant/50 text-[24px]">chevron_right</span>
</div>
</button>)}
</section>

<section className="bg-[#F4F5F6] rounded-[24px] p-6 flex flex-col items-start relative overflow-hidden">
<h3 className="font-screen-title text-[20px] font-semibold text-on-surface mb-1">{info.title}</h3>
<p className="font-body-main text-[15px] text-on-surface-variant/80 mb-4">{info.detail}</p>
<button onClick={info.click} className="font-button-label text-[15px] font-semibold text-[#0000FF] flex items-center gap-1 group">
                {info.action}
                <span aria-hidden="true" className="material-symbols-outlined text-[18px] group-hover:translate-x-1 transition-transform">arrow_forward</span>
</button>
</section>
</div>


<div className="quick fixed bottom-safe-area-bottom left-0 right-0 px-page-margin z-40 flex gap-4 pointer-events-none mb-16">
<button onClick={guest?()=>props.enter("employee"):props.start} className="flex-1 bg-primary text-on-primary font-button-label text-[16px] font-semibold py-4 rounded-full shadow-[0_8px_24px_rgba(0,0,255,0.2)] pointer-events-auto active:scale-95 transition-transform flex items-center justify-center gap-2">
            {guest?'사원 로그인':props.mobile?'영수증 촬영하기':'영수증 등록'}
        </button>
<button onClick={guest?()=>props.enter("admin"):props.manual} className="flex-1 font-button-label text-[16px] font-semibold py-4 rounded-full pointer-events-auto active:scale-95 transition-transform flex items-center justify-center gap-2 bg-primary text-on-primary shadow-[0_8px_24px_rgba(0,0,255,0.2)]">
            {guest?'관리자 로그인':'직접 입력'}
        </button>
</div>

<nav className="fixed bottom-6 left-0 right-0 z-50 flex justify-center items-center px-page-margin">
<div className="w-full rounded-full bg-white/80 backdrop-blur-xl border border-black/5 shadow-[0_8px_32px_rgba(0,0,0,0.08)] flex items-center justify-around py-1.5 px-2">
<button aria-label="홈" aria-current="page" onClick={()=>scroll.current?.scrollTo(0,0)} className="flex items-center justify-center text-[#1c1b1b] rounded-full w-12 h-12 transition-all duration-300 ease-in-out active:scale-90">
<span aria-hidden="true" className="material-symbols-outlined text-[26px]" data-weight="fill">home_max</span>
</button>
<button aria-label="월별 내역" onClick={history} className="flex items-center justify-center text-on-surface-variant/60 w-12 h-12 hover:text-[#1c1b1b] transition-all duration-300 ease-in-out active:scale-90">
<span aria-hidden="true" className="material-symbols-outlined text-[26px]">account_balance_wallet</span>
</button>
<button aria-label="엑셀 내보내기" onClick={()=>open("export")} className="flex items-center justify-center text-on-surface-variant/60 w-12 h-12 hover:text-[#1c1b1b] transition-all duration-300 ease-in-out active:scale-90">
<span aria-hidden="true" className="material-symbols-outlined text-[26px]">swap_horiz</span>
</button>
<button aria-label="내 계정" onClick={()=>open("account")} className="flex items-center justify-center text-on-surface-variant/60 w-12 h-12 hover:text-[#1c1b1b] transition-all duration-300 ease-in-out active:scale-90">
<span aria-hidden="true" className="material-symbols-outlined text-[26px]">person</span>
</button>
</div>
</nav>

    </div>
    <dialog ref={dialog} aria-label={sheets[sheet]} onClick={e=>{if(e.target===e.currentTarget)dialog.current?.close()}}>
      <div className="flex flex-col gap-4 p-6">
        <div className="flex justify-between items-center">
          <h2 className="text-[22px] font-semibold">{sheets[sheet]}</h2>
          <button className="w-10 h-10 rounded-full bg-surface-container-low flex items-center justify-center" aria-label="닫기" onClick={()=>dialog.current?.close()}><span className="material-symbols-outlined">close</span></button>
        </div>
        {sheet==='help'&&<p>{guest?'합성 예시입니다. 사원은 사번과 접근 코드로, 관리자는 관리자 접근 코드로 로그인하세요.':'사원과 프로젝트는 합성 목록입니다.'}</p>}
        {sheet==='alerts'&&!guest&&(!pending.length?<p>확인할 영수증이 없습니다.</p>:pending.map(r=>
          <button key={r.id} className="text-left py-2" onClick={()=>props.select(r.id)}>{r.merchantName} · {won(r.total)}<br/><small>{r.workflow?.reason||'입력 내역을 확인해 주세요.'}</small></button>))}
        {sheet==='alerts'&&guest&&<p>로그인하면 보완 요청을 확인할 수 있습니다.</p>}
        {sheet==='export'&&(!guest?<Exports month={month}/>:<p>로그인하면 본인 내역을 엑셀로 받을 수 있습니다.</p>)}
        {sheet==='account'&&!guest&&<><p>{props.user.name} · {props.user.department} · {props.user.employeeNo}</p><button className="btn" onClick={props.logout}>로그아웃</button></>}
        {sheet==='search'&&<input autoFocus type="search" aria-label="업무 검색" placeholder="업무 검색" value={term} onChange={e=>find(e.target.value)}/>}
        {(guest||sheet==='menu')&&items.filter(i=>(i.label+i.value).includes(term.trim())).map(i=>
          <button key={i.label} className="flex justify-between py-2" onClick={()=>{dialog.current?.close();i.action()}}>{i.label}<span className="text-primary">{i.value}</span></button>)}
        {sheet==='search'&&!items.some(i=>(i.label+i.value).includes(term.trim()))&&<p>검색 결과가 없습니다.</p>}
        {sheet==='menu'&&!guest&&<><button onClick={()=>{dialog.current?.close();props.album()}}>앨범에서 선택</button><button onClick={props.logout}>로그아웃</button></>}
      </div>
    </dialog>
  </div>
}
