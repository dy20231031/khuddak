import {useEffect,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import {checked,fileType,reason} from './api'
import {Alert,Icon} from './common'
import type {compareRows} from './compare'
import './original.css'

type Props={
  title:string
  thumbnail?:string
  src?:string
  file?:File
  position?:number
  comparison?:ReturnType<typeof compareRows>
  voucher?:string
}
const sizes=[75,100,125,150,200,250,300]
export function OriginalViewer({title,thumbnail,src,file,position,comparison,voucher}:Props){
  const dialog=useRef<HTMLDialogElement>(null)
  const [visible,set]=useState(false)
  const [attempt,retry]=useState(0)
  const [url,display]=useState('')
  const [error,fail]=useState('')
  const [scale,zoom]=useState(1)
  const [turn,rotate]=useState(0)
  const scroller=useRef<HTMLDivElement>(null)
  useEffect(()=>{
    if(!visible)return
    const box=dialog.current!
    box.showModal()
    const abort=new AbortController()
    let temp=''
    async function load(){
      display('');fail('');zoom(1);rotate(0)
      if(src){display(src);return}
      if(!file)throw new Error('현재 화면에서 열 수 있는 원본이 없습니다.')
      const fmt=fileType(file)
      let blob:Blob=file
      if(['pdf','pptx','xlsx'].includes(fmt)){
        if(!position)throw new Error('원본 위치를 찾지 못했습니다. 문서를 다시 선택해 주세요.')
        const response=await checked('/preview?format='+fmt+'&position='+position,{
          method:'POST',body:file,signal:AbortSignal.any([abort.signal,AbortSignal.timeout(35000)])
        })
        blob=await response.blob()
      }else if(!['jpg','jpeg','webp','png'].includes(fmt))throw new Error('지원하지 않는 원본입니다.')
      if(abort.signal.aborted)return
      temp=URL.createObjectURL(blob)
      display(temp)
    }
    void load().catch(e=>{if(!abort.signal.aborted)fail(reason(e))})
    return ()=>{abort.abort();if(temp)URL.revokeObjectURL(temp)}
  },[visible,file,position,src,attempt])
  function close(){
    dialog.current?.close()
    set(false);display('');fail('')
  }
  return <>
    <button type="button" className={thumbnail?'zoom-photo':'link'} onClick={()=>set(true)}
      aria-label={thumbnail?(thumbnail==='영수증 원본'?'원본 확대':thumbnail+' 확대'):'원본 확대'}>
      {thumbnail?<img src={src} alt={thumbnail}/>:<><Icon name="scan" size={18}/>원본 확대</>}
    </button>
    {visible&&createPortal(<dialog className="proof-modal" ref={dialog} aria-label="원본 크게 보기"
        onCancel={e=>{e.preventDefault();close()}}>
      <div className="proof-heading">
        <div><h2>{title}</h2><small>원본에는 민감한 정보가 포함될 수 있습니다.</small></div>
        <button type="button" className="btn" onClick={close} autoFocus><Icon name="close"/>닫기</button>
      </div>
      <div className={'proof-body'+(comparison?' split':'')}>
        <section className="proof-viewer">
          <div className="proof-tools">
            <button className="btn" type="button" aria-label="축소" disabled={scale===0} onClick={()=>zoom(n=>n-1)}>−</button>
            <button className="link" type="button" aria-label="기본 배율" onClick={()=>{zoom(1);rotate(0);scroller.current?.scrollTo(0,0)}}>{sizes[scale]}%</button>
            <button className="btn" type="button" aria-label="확대" disabled={scale===sizes.length-1} onClick={()=>zoom(n=>n+1)}>+</button>
            <button className="btn" type="button" onClick={()=>rotate(n=>(n+90)%360)}><Icon name="reset" size={16}/>회전</button>
          </div>
          <div className="proof-scroll" ref={scroller} tabIndex={0}>
            {error?<><Alert>{error}</Alert><button className="link" onClick={()=>retry(n=>n+1)}>원본 다시 열기</button></>:
              !url?<p role="status">원본을 불러오고 있습니다.</p>:
              <RotatedImage url={url} width={sizes[scale]} turn={turn} onError={()=>fail('선택한 자료에서 사진을 열 수 없습니다.')}/>}
          </div>
        </section>
        {comparison&&<section className="proof-ledger">
          <h3>{voucher?'ERP 전표 '+voucher:'전표 미연결'}</h3>
          <small>차액은 ERP에서 영수증을 뺀 금액입니다.</small>
          {comparison.map(row=><div className="proof-line" key={row.label} data-result={row.equal===false?'diff':row.equal===null?'empty':'same'}>
            <div><b>{row.label}</b><strong>{row.equal===null?'미확인':row.equal?'일치':'다름 · '+row.delta}</strong></div>
            <div><span>영수증</span><b>{row.receipt}</b></div>
            <div><span>ERP</span><b>{row.erp}</b></div>
            <small>근거 행 {row.line}</small>
          </div>)}
        </section>}
      </div>
    </dialog>,document.body)}
  </>
}

function RotatedImage({url,width,turn,onError}:{url:string;width:number;turn:number;onError:()=>void}){
  const [ratio,setRatio]=useState(1)
  const swapped=turn%180!==0
  return <div className="proof-canvas" style={{width:width+'%',aspectRatio:String(swapped?1/ratio:ratio)}}>
    <img src={url} alt="확대한 영수증 원본" onError={onError}
      onLoad={e=>setRatio(e.currentTarget.naturalWidth/e.currentTarget.naturalHeight)}
      style={{width:(swapped?ratio*100:100)+'%',transform:'translate(-50%,-50%) rotate('+turn+'deg)'}}/>
  </div>
}
