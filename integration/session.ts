import {randomBytes, timingSafeEqual} from 'node:crypto'
import {existsSync, readFileSync, writeFileSync} from 'node:fs'
import type {IncomingMessage,ServerResponse} from 'node:http'
import {TLSSocket} from 'node:tls'
import {join} from 'node:path'
import type {LookupCatalog, Employee} from '../server/src/lookup.ts'
import {normalizeEmployeeNo, ValidationError} from '../server/src/domain.ts'
import {readBody} from '../server/src/multipart.ts'

type Identity={role:'admin'}|({role:'employee'} & Employee)
export type Codes={admin:string; employees:Record<string,string>}
type Entry={user:Identity; expires:number}
const duration=8*60*60
const code=()=>randomBytes(6).toString('hex')
export function accessCodes(dir:string,lookup:LookupCatalog): Codes {
  const file=join(dir,'access.json')
  if(!existsSync(file)) {
    const entries=lookup.listEmployees().map(e=>[e.employeeNo,code()])
    writeFileSync(file,JSON.stringify({admin:code(),employees:Object.fromEntries(entries)},null,2),
      {mode:0o600,flag:'wx'})
  }
  return JSON.parse(readFileSync(file,'utf8'))
}

function matches(given:unknown,expected?:string){
  if(!expected || typeof given!=='string'||!given)return false
  const a=Buffer.from(given.trim()),b=Buffer.from(expected)
  return a.length===b.length && timingSafeEqual(a,b)
}
export function reply(res:ServerResponse,body:unknown,status=200) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'})
  res.end(JSON.stringify(body))
  return true
}
export async function jsonBody(req:IncomingMessage, limit=16*1024) {
  if(!req.headers['content-type']?.startsWith('application/json'))throw new ValidationError(415,'TYPE','JSON 요청이 필요합니다.')
  const bytes=await readBody(req,limit)
  try {
    const value=JSON.parse(bytes.toString('utf8'))
    if(value && typeof value==='object'&&!Array.isArray(value))return value
  } catch {}
  throw new ValidationError(400,'BODY','요청 내용을 확인하세요.')
}

export function sessions(codes:Codes,lookup:LookupCatalog) {
  const records=new Map<string,Entry>()
  const attempts=new Map<string,number[]>()
  const id=(req:IncomingMessage)=>/(?:^|;\s*)kd_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie??'')?.[1]??''
  const cookie=(req:IncomingMessage,token:string,life:number)=>
    'kd_session='+token+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+life+
    (req.socket instanceof TLSSocket ? '; Secure' : '')
  const current=(req:IncomingMessage)=>{
    const entry=records.get(id(req))
    if(!entry || entry.expires<Date.now())return null
    return entry.user
  }
  const scope=(req:IncomingMessage)=>{
    const user=current(req)
    if(!user) throw new ValidationError(401,'AUTH','접근 코드를 확인하고 다시 로그인하세요.')
    return user
  }
  async function handle(req:IncomingMessage,res:ServerResponse) {
    if(req.method==='GET')return reply(res,{user:current(req)})
    if(req.method==='DELETE'){
      records.delete(id(req))
      res.setHeader('Set-Cookie',cookie(req,'',0))
      return reply(res,{user:null})
    }
    if(req.method!=='POST')throw new ValidationError(405,'METHOD','지원하지 않는 요청입니다.')
    const input=await jsonBody(req)
    const remote=req.socket.remoteAddress??'local'
    const now=Date.now()
    const recent=(attempts.get(remote)??[]).filter(t=>t>now-30_000)
    if(recent.length>=10) throw new ValidationError(429,'WAIT','잠시 후 다시 시도하세요.')
    const employee=typeof input.employeeNo==='string' && normalizeEmployeeNo(input.employeeNo)
      ?lookup.findEmployee(input.employeeNo):null
    let user:Identity|null=null
    if(input.role==='admin'&&matches(input.code,codes.admin))user={role:'admin'}
    if(input.role==='employee'&&employee&&matches(input.code,codes.employees[employee.employeeNo])){
      user={role:'employee',...employee}
    }
    if(!user){
      attempts.set(remote,[...recent,now])
      throw new ValidationError(401,'LOGIN','사번 또는 접근 코드를 확인하세요.')
    }
    attempts.delete(remote)
    for(const [key,entry] of records)if(entry.expires<=now)records.delete(key)
    const token=randomBytes(32).toString('hex')
    records.delete(id(req))
    records.set(token,{user,expires:now+duration*1000})
    res.setHeader('Set-Cookie',cookie(req,token,duration))
    return reply(res,{user})
  }
  return {scope,handle}
}
