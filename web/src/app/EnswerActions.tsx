type LauncherProps={open:boolean;minimized:boolean;onToggle:()=>void}
type ToolbarProps={onReset:()=>void;onMinimize:()=>void;onClose:()=>void}

export function EnswerLauncher({open,minimized,onToggle}:LauncherProps){
  const label='엔서 '+(open?'최소화':minimized?'복원':'열기')
  return <button className="ed-button" type="button" aria-controls="enswer-window" aria-expanded={open}
    title={label} aria-label={label} onClick={onToggle}>
    <svg width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"
      viewBox="0 0 28 28" aria-hidden="true">
      {open?<path d="m6 10 8 8 8-8"/>:<>
        <path d="M4 8a5 5 0 0 1 5-5h10a5 5 0 0 1 5 5v8a5 5 0 0 1-5 5h-7l-6 4v-5a5 5 0 0 1-2-4Z"/>
        <path d="M10 9h8m-8 5h5"/>
      </>}
    </svg>
    {!open&&<span>엔서</span>}
  </button>
}
export function EnswerToolbar({onReset,onMinimize,onClose}:ToolbarProps){
  return <header className="ed-toolbar">
    <div><strong>ENSWER</strong><small>엔서 · 규칙 기반</small></div>
    <button type="button" className="ed-new" onClick={onReset}>새 대화</button>
    <button type="button" aria-label="최소화" title="최소화" onClick={onMinimize}>
      <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M3 14h14" stroke="currentColor" strokeWidth="2"/></svg>
    </button>
    <button type="button" aria-label="닫기" title="닫기" onClick={onClose}>
      <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="m4 4 12 12M4 16 16 4" stroke="currentColor" strokeWidth="1.9"/></svg>
    </button>
  </header>
}
