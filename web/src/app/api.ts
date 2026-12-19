import type {Scan,Line} from '../core/ledger'
import type {Evidence} from '../core/review'

export type Employee={employeeNo:string;name:string;department:string}
export type User=({role:'employee'}&Employee)|{role:'admin'}
export type Account={account:string;name:string;subAccounts:{subAccount:string;name:string}[]}
export type Project={id:string;name:string;active:boolean}
export type Companion={type:'internal';employeeNo:string;name?:string;department?:string}|{type:'external';name:string}
export type Draft=Evidence & {employeeNo:string;merchantName:string;purposeAccount:string|null;purposeSubAccount:string|null;projectId:string|null;companions:Companion[]}
export type Workflow={state:'submitted'|'returned'|'approved';reason:string|null;version:number;updatedAt:string|null}
export type Receipt=Draft&{id:string;employeeName:string;department:string;totalCompanions:number;expenseAmount:number|null;image?:{url:string;mime:string};workflow?:Workflow;duplicateState?:'none'|'suspect'|'confirmed';duplicateOf?:string|null;settlementEligible?:boolean;duplicateResolution?:'distinct'|'duplicate'|null}
export type Settings={reviewModel?:import('./Connections').Engine;profile?:string;organization:string;workbookAccounts:number;enswer?:boolean;provider:{enabled:boolean;source:string;model:string|null}}
export const stateNames={submitted:'제출 완료',returned:'보완 요청',approved:'승인 완료'} as const
export const stateName=(r:Receipt)=>stateNames[r.workflow?.state??'submitted']
export type Aggregate={count:number;totalAmount:number;expenseAmount:number;missingTotalCount:number;missingExpenseCount:number}
type AmountTotals=Omit<Aggregate,'count'>&{receiptCount:number}
export type Summary={total:AmountTotals; byEmployee:(Omit<Employee,'name'>&Aggregate&{employeeName:string})[];byDepartment:(Aggregate&{department:string})[]
  statusCounts?:Record<string,number>;settlement?:AmountTotals;byStatus?:Record<string,Aggregate>
  byProject?:(Aggregate&{projectId:string|null;projectName:string})[]
  participations?:(Aggregate&{employeeName:string;employeeNo:string;department:string})[]
}
export type Decision={ref:string;confirmed:boolean;stamp:string|null}
export const won=(n:number|null|undefined)=>n==null?'미확인':n.toLocaleString('ko-KR')+'원'
export function monthNow(){
  const date=new Date()
  return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0')].join('-')
}
export const reason=(e:unknown)=>e instanceof Error?e.message:'작업을 완료하지 못했습니다.'
export class ApiError extends Error{
  readonly code:string
  readonly duplicateOf?:string
  constructor(code:string,message:string,duplicateOf?:string){
    super(message)
    this.code=code
    this.duplicateOf=duplicateOf
  }
}
export const post=(body:unknown,method='POST'):RequestInit=>({method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
let view=''
export function clearView(){view=''}
export async function checked(path:string,init:RequestInit={}) {
  let response:Response
  const headers=new Headers(init.headers)
  const sent=view
  if(sent)headers.set('X-Khuddak-View',sent)
  try{response=await fetch('/api'+path,{...init,headers,signal:init.signal??AbortSignal.timeout(15000)})}
  catch(e){
    if(e instanceof DOMException&&e.name==='AbortError')throw new Error('요청을 중지했습니다. 완료된 내용은 남아 있습니다.')
    throw new Error('응답을 받지 못했습니다. 입력을 유지했습니다. 연결 상태를 확인하세요.')
  }
  if(sent!==view)throw new Error('이전 세션 응답을 폐기했습니다.')
  if(!response.ok){
    const details=await response.json().catch(()=>null)
    if(details?.error?.code==='SESSION_CHANGED'){
      clearView()
      window.dispatchEvent(new Event('khuddak:changed'))
    }
    if(response.status===401&&path!=='/session')window.dispatchEvent(new Event('khuddak:expired'))
    const ownId=details?.error?.details?.duplicateOf
    throw new ApiError(details?.error?.code??'REQUEST',details?.error?.message??'요청을 처리하지 못했습니다. 다시 확인하세요.',
      typeof ownId==='string'&&/^[a-z0-9-]+$/i.test(ownId)?ownId:undefined)
  }
  if(path==='/session'&&init.method==='DELETE')clearView()
  if(path==='/session'&&response.headers.has('x-khuddak-view'))view=response.headers.get('x-khuddak-view')!
  return response
}
export async function api<T>(path:string,init:RequestInit={}):Promise<T>{
  const response=await checked(path,init)
  if(response.status===204)return undefined as T
  try{return await response.json()}
  catch{throw new Error('응답 내용이 비어 있습니다. 기존 입력을 유지했습니다.')}
}
export async function readERP(file:File){
  const form=new FormData()
  form.set('file',file,'ledger.xlsx')
  const data=await api<{ledger:{rows:Line[];issues:unknown[]}}>('/erp/xlsx/preview',{method:'POST',body:form})
  return data.ledger
}
export function fileType(file:File){
  return file.name.split('.').pop()?.toLowerCase()??''
}
export function voucherOf(name:string){
  return name.match(/\[([^\[\]\/\\]{1,64})\]/)?.[1]?.trim()??null
}
export async function recognize(file:File,signal:AbortSignal,progress:(s:string)=>void,add:(r:Scan)=>void) {
  if(file.size>40*1024*1024)throw new Error('한 파일은 40MB 이하로 선택하세요.')
  const response=await checked('/vision?format='+encodeURIComponent(fileType(file)),{method:'POST',body:file,signal})
  if(!response.body)throw new Error('비어 있는 인식 응답입니다. 직접 입력할 수 있습니다.')
  const reader=response.body.pipeThrough(new TextDecoderStream()).getReader()
  let pending='',finished=false
  try{
    while(true){
      const {value,done}=await reader.read()
      if(done)break
      pending+=value
      const rows=pending.split('\n')
      pending=rows.pop()!
      for(const row of rows){
        if(!row.trim())continue
        const event=JSON.parse(row)
        if(event.type==='progress')progress(event.location)
        if(event.type==='error')throw new Error(event.message)
        if(event.type==='receipt')add({...event.receipt,voucherNo:voucherOf(file.name),file:file.name})
        if(event.type==='done')finished=true
      }
    }
    if(!finished)throw new Error('인식이 중단됐습니다. 완료된 항목은 유지했습니다.')
  }finally{reader.releaseLock()}
}
export async function readPhoto(file:File){
  if(!/^image\/(png|jpeg|webp)$/.test(file.type))throw new Error('JPG, PNG 또는 WebP 사진을 선택하세요.')
  if(file.size<=5*1024*1024&&['jpg','jpeg','png','webp'].includes(fileType(file)))return file
  if(file.size>40*1024*1024)throw new Error('40MB 이하 사진을 선택하세요.')
  const bitmap=await createImageBitmap(file)
  const factor=Math.min(1,2200/Math.max(bitmap.width,bitmap.height))
  const canvas=document.createElement('canvas')
  canvas.width=Math.round(bitmap.width*factor)
  canvas.height=Math.round(bitmap.height*factor)
  const ctx=canvas.getContext('2d')!
  ctx.fillStyle='white'
  ctx.fillRect(0,0,canvas.width,canvas.height)
  ctx.drawImage(bitmap,0,0,canvas.width,canvas.height)
  bitmap.close()
  const image=await new Promise<Blob|null>(r=>canvas.toBlob(r,'image/jpeg',.87))
  if(!image||image.size>5*1024*1024)throw new Error('사진 크기를 5MB 이하로 줄여 주세요.')
  return new File([image],'receipt.jpg',{type:'image/jpeg'})
}
export async function demoPhoto(){
  const canvas=document.createElement('canvas')
  canvas.width=720;canvas.height=860
  const ctx=canvas.getContext('2d')!
  ctx.fillStyle='white';ctx.fillRect(0,0,720,860)
  ctx.fillStyle='#172637';ctx.font='bold 40px "Malgun Gothic", sans-serif'
  ctx.fillText('가상편의점',48,82)
  ctx.font='32px "Malgun Gothic", sans-serif'
  ctx.fillText('합성 영수증',460,82)
  ctx.font='36px "Malgun Gothic", sans-serif'
  const entries=[['사업자번호','123-45-67890'],['거래일자',monthNow()+'-19'],['승인번호','00001234'],
    ['과세물품가액','10,000원'],['면세금액','5,000원'],['부가세','1,000원'],['합계','16,000원']]
  entries.forEach(([a,b],i)=>{
    const y=190+i*90
    ctx.textAlign='left';ctx.fillText(a,48,y);ctx.textAlign='right';ctx.fillText(b,665,y)
  })
  const blob=await new Promise<Blob>(resolve=>canvas.toBlob(b=>resolve(b!),'image/png'))
  return new File([blob],'sample.png',{type:'image/png'})
}
