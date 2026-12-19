import type {ReactNode} from 'react'

// asset_list_nav_refined/code.html · open rows and the four circular shortcuts.
export function OpenRow({title,subtitle,value,status,tone,icon,action,selected,disabled,aria}:{
  title:string;subtitle:string;value:string;status:string;tone:number;icon:string;action:()=>void;selected?:boolean;disabled?:boolean;aria?:string
}){
  const tints=['bg-[#F7931A]/10 text-[#F7931A]','bg-[#627EEA]/10 text-[#627EEA]','bg-[#26A17B]/10 text-[#26A17B]','bg-[#00FFA3]/10 text-[#00C853]']
  return <button className="flex justify-between items-center h-[86px] w-full text-left kd-row" disabled={disabled} aria-label={aria} onClick={action} aria-pressed={selected}>
    <span className="flex items-center gap-element-gap">
      <span className={'w-12 h-12 shrink-0 rounded-full flex items-center justify-center '+tints[tone]}>
        <span className="material-symbols-outlined" aria-hidden="true">{icon}</span>
      </span>
      <span className="flex flex-col">
        <span title={title} className="text-[21px] leading-[26px] tracking-tight font-medium text-on-surface truncate">{title}</span>
        <span className="font-label-muted text-label-muted text-secondary truncate">{subtitle}</span>
      </span>
    </span>
    <span className="flex flex-col items-end shrink-0 pl-2">
      <span className="text-[21px] leading-[26px] tracking-tight font-medium text-on-surface">{value}</span>
      <span className={'font-label-muted text-label-muted '+['text-[#F7931A]','text-primary','text-[#00C853]','text-error'][tone]}>{status}</span>
    </span>
  </button>
}

export function Shortcut({icon,children,action,disabled}:{icon:string;children:ReactNode;action:()=>void;disabled?:boolean}){
  return <button disabled={disabled} className="snap-start shrink-0 flex flex-col items-center gap-2" onClick={action}>
    <span className="w-16 h-16 rounded-full bg-primary-container/5 flex items-center justify-center overflow-hidden">
      <span aria-hidden="true" className="material-symbols-outlined text-[#0000FF]">{icon}</span>
    </span>
    <span className="font-label-muted text-label-muted text-on-surface">{children}</span>
  </button>
}
