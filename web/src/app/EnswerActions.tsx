type LauncherProps={open:boolean;minimized:boolean;onToggle:()=>void}
type ToolbarProps={onReset:()=>void;onMinimize:()=>void;onClose:()=>void}

export function EnswerLauncher({open,minimized,onToggle}:LauncherProps){
  const label='엔서 '+(open?'최소화':minimized?'복원':'열기')
  return <button className="ed-button" type="button" aria-controls="enswer-window" aria-expanded={open}
    title={label} aria-label={label} onClick={onToggle}>
    <span className="material-symbols-outlined" aria-hidden="true">{open?'expand_more':'chat'}</span>
    {!open&&<span>엔서</span>}
  </button>
}
export function EnswerToolbar({onReset,onMinimize,onClose}:ToolbarProps){
  return <header className="ed-toolbar">
    <div><strong>엔서</strong><small>규칙 기반 조회</small></div>
    <button type="button" className="ed-new" onClick={onReset}>새 대화</button>
    <button type="button" aria-label="최소화" title="최소화" onClick={onMinimize}>
      <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M3 14h14" stroke="currentColor" strokeWidth="2"/></svg>
    </button>
    <button type="button" aria-label="닫기" title="닫기" onClick={onClose}>
      <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="m4 4 12 12M4 16 16 4" stroke="currentColor" strokeWidth="1.9"/></svg>
    </button>
  </header>
}
