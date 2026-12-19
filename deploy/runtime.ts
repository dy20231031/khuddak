import {existsSync, mkdirSync, readFileSync} from 'node:fs'
import {createServer, type Server as SecureServer} from 'node:https'
import {isIP,type Socket} from 'node:net'
import {homedir} from 'node:os'
import {isAbsolute, join, resolve} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {createService} from '../integration/app.ts'
import {withWorkbookAccounts} from '../server/src/account-catalog.ts'
import {createSyntheticLookup} from '../server/src/lookup.ts'

export function configuration(env:NodeJS.ProcessEnv) {
  const profile=env.KHUDDAK_PROFILE||'local'
  if(!['local','submission','evaluation'].includes(profile))throw new Error('KHUDDAK_PROFILE 값을 확인하세요.')
  const bind=env.KHUDDAK_BIND||'127.0.0.1'
  if(!isIP(bind))throw new Error('KHUDDAK_BIND에는 IP 주소를 입력하세요.')
  const port=Number(env.KHUDDAK_PORT??8787)
  if(!Number.isInteger(port)||port<0||port>65535)throw new Error('KHUDDAK_PORT 값을 확인하세요.')
  const address=env.KHUDDAK_PUBLIC_ORIGIN
  let publicOrigin:URL|undefined
  if(address){
    try{publicOrigin=new URL(address)}catch{throw new Error('공통 HTTPS 주소를 확인하세요.')}
    if(publicOrigin.protocol!=='https:' || publicOrigin.pathname!=='/' || publicOrigin.username ||
       publicOrigin.password || publicOrigin.search || publicOrigin.hash || !port){
      throw new Error('KHUDDAK_PUBLIC_ORIGIN은 포트를 포함할 수 있는 순수 HTTPS 주소여야 합니다.')
    }
    if(!env.KHUDDAK_TLS_CERT||!env.KHUDDAK_TLS_KEY)throw new Error('공유 실행에는 TLS 인증서와 개인키 파일이 필요합니다.')
  }else if(profile==='submission'||bind!=='127.0.0.1'||env.KHUDDAK_TLS_CERT||env.KHUDDAK_TLS_KEY){
    throw new Error('공유 실행에는 KHUDDAK_PUBLIC_ORIGIN과 HTTPS 설정이 필요합니다.')
  }
  if(profile==='submission'&&!isAbsolute(env.KHUDDAK_DATA_DIR||'')){
    throw new Error('제출 모드에는 전용 영속 볼륨의 절대 경로가 필요합니다.')
  }
  if(profile==='submission'&&env.KHUDDAK_ACCOUNTS_XLSX){
    throw new Error('제출 모드에서는 외부 계정표를 불러오지 않습니다.')
  }
  const dataDir=resolve(env.KHUDDAK_DATA_DIR||join(env.LOCALAPPDATA||homedir(),'Khuddak',profile))
  return {profile,bind,port,dataDir,publicOrigin}
}

// A dedicated SQLite lock survives application crashes without leaving a stale PID file.
function claimDirectory(directory:string, profile:string) {
  mkdirSync(directory,{recursive:true,mode:0o700})
  const file=join(directory,'instance.sqlite')
  if(profile==='submission'&&!existsSync(file) &&
      ['access.json','khuddak.sqlite','review.sqlite','uploads'].some(name=>existsSync(join(directory,name)))){
    throw new Error('제출 서버에는 비어 있는 전용 볼륨을 선택하세요.')
  }
  const db=new DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout=0; CREATE TABLE IF NOT EXISTS deployment (id INTEGER PRIMARY KEY, profile TEXT NOT NULL)')
    db.prepare('INSERT OR IGNORE INTO deployment(id,profile) VALUES(1,?)').run(profile)
    if(db.prepare('SELECT profile FROM deployment WHERE id=1').get()?.profile!==profile)
      throw new Error('다른 실행 환경에서 사용하던 저장소입니다. 별도 폴더를 지정하세요.')
    db.exec('BEGIN IMMEDIATE')
    return ()=>db.close()
  } catch(error) {
    db.close()
    if(error instanceof Error&&error.message.includes('locked'))
      throw new Error('이미 실행 중인 저장소입니다. 같은 볼륨에는 한 대만 실행하세요.')
    throw error
  }
}

export async function launch(env:NodeJS.ProcessEnv=process.env, assets=resolve(import.meta.dirname,'../web/dist')) {
  const {profile,bind,port,dataDir,publicOrigin}=configuration(env)
  if(!existsSync(join(assets,'index.html')))throw new Error('web에서 pnpm build를 먼저 실행하세요.')
  const envForApp:NodeJS.ProcessEnv={...env,KHUDDAK_PROFILE:profile,KHUDDAK_ALLOWED_HOST:publicOrigin?.host}
  if(profile!=='evaluation'){
    for(const name of Object.keys(envForApp))if(/^KHUDDAK_(LLM_|FINAL_EVALUATION)/i.test(name))delete envForApp[name]
  }
  const base=createSyntheticLookup()
  const workbook=env.KHUDDAK_ACCOUNTS_XLSX
  const lookup=workbook?withWorkbookAccounts(base,readFileSync(workbook==='-'?0:workbook)):base
  const workbookAccounts=lookup.listAccounts().length-base.listAccounts().length
  let tls:SecureServer|undefined
  // Browser preconnects can stop before TLS/HTTP and escape closeIdleConnections.
  // Drain actual requests (including uploads) before releasing idle TCP sockets.
  const sockets=new Set<Socket>()
  let pending=0,draining=false
  function drainIdle(){
    if(draining&&!pending)for(const socket of sockets)socket.destroy()
  }
  if(publicOrigin) {
    tls=createServer({
      cert:readFileSync(env.KHUDDAK_TLS_CERT!),
      key:readFileSync(env.KHUDDAK_TLS_KEY!),
      minVersion:'TLSv1.2',
      headersTimeout:66_000,
      keepAliveTimeout:65_000,
    })
    tls.on('connection',socket=>{
      sockets.add(socket)
      socket.once('close',()=>sockets.delete(socket))
    })
    tls.on('request',(_req,res)=>{
      pending++
      res.once('close',()=>{pending--;drainIdle()})
    })
  }
  const release=claimDirectory(dataDir,profile)
  let service:ReturnType<typeof createService>|undefined
  let stopping:Promise<void>|undefined
  async function shutdown(){
    try{
      if(tls?.listening){
        const listener=tls
        await new Promise<void>(done=>{
          const grace=setTimeout(()=>{draining=true;drainIdle()},1000)
          grace.unref()
          listener.close(()=>{clearTimeout(grace);done()})
          listener.closeIdleConnections()
        })
      }
      await service?.close()
    }finally{release()}
  }
  const close=()=>stopping??=shutdown()
  try{
    const app=service=createService({dataDir,lookup,workbookAccounts,env:envForApp,assets})
    let origin:string
    if(tls&&publicOrigin){
      origin=publicOrigin.origin
      // Reuse only the integrated, authenticated request handler. Never open its HTTP port.
      tls.on('request',(req,res)=>{
        res.setHeader('Permissions-Policy','camera=(self), microphone=(), geolocation=()')
        if(req.headers.host!==publicOrigin.host ||
          (req.headers.origin!==undefined&&req.headers.origin!==publicOrigin.origin)){
          res.writeHead(403,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'})
          res.end(JSON.stringify({error:{code:'ORIGIN',message:'등록된 HTTPS 주소에서만 이용하세요.'}}))
          return
        }
        app.server.emit('request',req,res)
      })
      await new Promise<void>((resolve,reject)=>{
        tls!.once('error',reject)
        tls!.listen(port,bind,()=>{tls!.off('error',reject);resolve()})
      })
    }else{
      const assigned=await app.listen(port,'127.0.0.1')
      origin='http://127.0.0.1:'+assigned
    }
    return {origin,dataDir,profile,workbookAccounts,close}
  }catch(error){
    await close()
    throw error
  }
}
