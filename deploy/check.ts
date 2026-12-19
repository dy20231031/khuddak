import {request as http} from 'node:http'
import {request as https} from 'node:https'
import {readFileSync} from 'node:fs'
import {isIP} from 'node:net'
import {checkServerIdentity} from 'node:tls'
import {fileURLToPath} from 'node:url'
import {resolve} from 'node:path'
import {configuration} from './runtime.ts'

export async function check(env:NodeJS.ProcessEnv=process.env) {
  const {bind,port,publicOrigin}=configuration(env)
  const hostname=bind==='0.0.0.0'?'127.0.0.1':bind==='::'?'::1':bind
  const name=publicOrigin?.hostname.replace(/^\[|\]$/g,'')
  const ca=publicOrigin&&env.KHUDDAK_TLS_CA?readFileSync(env.KHUDDAK_TLS_CA):undefined
  async function read(path:string, status=200){
    return new Promise<string>((resolve,reject)=>{
      const send=publicOrigin?https:http
      const req=send({
        hostname,port,method:'GET',path,
        headers:{Host:publicOrigin?.host??'127.0.0.1:'+port},
        ...(publicOrigin ? {
          ca,servername:name&&!isIP(name)?name:'',rejectUnauthorized:true,
          checkServerIdentity:(_host,cert)=>checkServerIdentity(name!,cert),
        } : {}),
        agent:false,signal:AbortSignal.timeout(5000),
      },res=>{
        let data=''
        res.setEncoding('utf8')
        res.on('data',(chunk:string)=>{data+=chunk})
        res.on('error',reject)
        res.on('end',()=>{
          if(res.statusCode!==status)return reject(new Error('상태 검사 실패 '+path+' HTTP '+res.statusCode))
          resolve(data)
        })
      })
      req.on('error',reject)
      req.end()
    })
  }
  const health=JSON.parse(await read('/api/health'))
  if(health.status!=='ok'||health.service!=='khuddak')throw new Error('인증 통합 서버가 아닙니다.')
  if(JSON.parse(await read('/api/session')).user!==null)throw new Error('초기 세션을 확인하세요.')
  await read('/api/receipts',401)
  const html=await read('/')
  const assets=[...html.matchAll(/(?:src|href)="(\/assets\/[\w.-]+\.(?:js|css))"/g)].map(m=>m[1])
  if(!assets.some(name=>name.endsWith('.js')))throw new Error('웹 실행 파일을 확인하세요.')
  for(const name of assets)if(!(await read(name)).length)throw new Error('비어 있는 웹 파일입니다.')
  return {secure:!!publicOrigin,assets:assets.length}
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const result=await check()
  console.log('정상 · '+(result.secure?'HTTPS':'로컬 HTTP')+' · 세션 보호 · 웹 파일 '+result.assets+'개')
}
