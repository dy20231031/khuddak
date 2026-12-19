import {existsSync,mkdirSync,readFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {createApp} from '../server/src/app.ts'
import {createSyntheticLookup,type LookupCatalog} from '../server/src/lookup.ts'
import {normalizeEmployeeNo,ValidationError} from '../server/src/domain.ts'
import {accessCodes,jsonBody,reply,sessions,type Codes} from './session.ts'
import {visionEndpoint} from './vision.ts'
import {previewDocument} from './preview.ts'
import {erpCatalog} from './erp-catalog.ts'
import {modelSettings} from './model-settings.ts'
import {recognition} from './recognition.ts'
import {confirmations} from './confirmation.ts'
import {enswerEndpoint} from './enswer.ts'
import {decideReceipt} from './workflow.ts'

const root=resolve(import.meta.dirname,'..')
const types:Record<string,string>={html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',
  css:'text/css; charset=utf-8',svg:'image/svg+xml',woff2:'font/woff2',png:'image/png'}

export function createService(options:{dataDir:string;lookup?:LookupCatalog;codes?:Codes;env?:NodeJS.ProcessEnv;
    send?:typeof fetch;assets?:string;workbookAccounts?:number}) {
  const {dataDir}=options
  const env=options.env??process.env
  mkdirSync(dataDir,{recursive:true,mode:0o700})
  const base=options.lookup??createSyntheticLookup()
  const auth=sessions(options.codes??accessCodes(dataDir,base),base)
  const erp=erpCatalog(base,env,options.send??fetch)
  const {lookup}=erp
  const enswer=env.KHUDDAK_ENSWER==='1'
  const ask=enswerEndpoint(enswer,base,auth.scope)
  const reviews=confirmations(dataDir)
  const ai=recognition(env,undefined,options.send)
  const models=modelSettings(env,options.send,ai)
  const submission=env.KHUDDAK_PROFILE==='submission'
  const locked=submission||env.KHUDDAK_ADMIN_CONNECTIONS!=='1'
  const connections=()=>({erp:erp.describe(),ai:models.describe(),locked,submission})
  const vision=visionEndpoint(env,ai)
  const assets=options.assets??join(root,'web','dist')
  const app=createApp({dataDir,lookup,scope:auth.scope,extension:async(req,res,url,store)=>{
    const path=url.pathname
    const host=req.headers.host??''
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
    if(!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host) && host!==env.KHUDDAK_ALLOWED_HOST)
      throw new ValidationError(403,'HOST','등록되지 않은 호스트입니다.')
    const landing=req.method==='GET'&&(path==='/'||path==='/index.html')&&req.headers['sec-fetch-mode']==='navigate'
    if((!landing&&req.headers['sec-fetch-site']==='cross-site')||(req.headers.origin&&
        !['http://'+host,'https://'+host].includes(req.headers.origin)))
      throw new ValidationError(403,'ORIGIN','같은 출처의 화면에서 요청하세요.')
    if(!path.startsWith('/api/')){
      const file=path==='/'||path==='/index.html'?'index.html':path.slice(1)
      const type=types[file.split('.').pop()!]
      if(req.method!=='GET'||!type||!(file==='index.html'||/^assets\/[a-zA-Z0-9._-]+\.(js|css|svg|woff2|png)$/.test(file))||
         !existsSync(join(assets,file)))throw new ValidationError(404,'ASSET','화면을 찾을 수 없습니다. 웹 빌드를 확인하세요.')
      res.writeHead(200,{'Content-Type':type})
      res.end(readFileSync(join(assets,file)))
      return true
    }
    if(path==='/api/session')return auth.handle(req,res)
    if(path==='/api/health'&&req.method==='GET')return reply(res,{status:'ok',service:'khuddak'})
    const user=auth.scope(req)
    const admin=()=>{
      if(auth.scope(req).role!=='admin')throw new ValidationError(403,'ADMIN','관리자 권한이 필요합니다.')
    }
    if(path==='/api/settings'&&req.method==='GET'){
      const current=models.company()
      const provider=current?{...current,externalEnabled:ai.externalEnabled}:{
        enabled:false,model:null,source:'로컬 OCR',recognition:'LOCAL_OCR',configured:'LOCAL_OCR',externalEnabled:ai.externalEnabled}
      return reply(res,{provider,workbookAccounts:options.workbookAccounts??0,organization:lookup.source,
        profile:env.KHUDDAK_PROFILE??'local',enswer,...(user.role==='admin'?{reviewModel:models.describe().kind}:{})})
    }
    if(path==='/api/admin/connections'){
      admin()
      if(req.method==='GET')return reply(res,connections())
      if(req.method!=='POST')throw new ValidationError(405,'METHOD','지원하지 않는 요청입니다.')
      if(locked)throw new ValidationError(403,'PROFILE','이 실행 환경에서는 연결 설정을 변경할 수 없습니다.')
      const body=await jsonBody(req,4096)
      admin()
      if(body.action==='connect'||body.action==='verify'){
        const check=await erp.connect(body,admin,body.action==='verify')
        return reply(res,{...connections(),check})
      }
      if(body.action==='disconnect')erp.clear()
      else if(body.action==='model')await models.apply(body,admin)
      else throw new ValidationError(422,'ACTION','설정 항목을 확인하세요.')
      return reply(res,connections())
    }
    if(path==='/api/admin/review'&&req.method==='POST'){
      admin()
      const body=await jsonBody(req)
      admin()
      return reply(res,await models.check(body))
    }
    if(path==='/api/lookups/projects/search'&&req.method==='POST'){
      const body=await jsonBody(req,1024)
      auth.scope(req)
      return reply(res,{items:await erp.search(typeof body.query==='string'?body.query:'',()=>auth.scope(req))})
    }
    if(path==='/api/lookups/employees/search'&&req.method==='POST'){
      const body=await jsonBody(req,1024)
      auth.scope(req)
      const query=typeof body.query==='string'?body.query.trim():''
      return reply(res,{items:query?lookup.listEmployees(query).slice(0,10):[]})
    }
    if(path==='/api/lookups/projects'&&req.method==='GET')
      return reply(res,{source:lookup.source,items:lookup.source==='erp'&&user.role!=='admin'?[]:lookup.listProjects(url.searchParams.get('q')??undefined)})
    if(path==='/api/enswer/ask')return ask(req,res,store)
    const history=/^\/api\/receipts\/([^/]+)\/workflow$/.exec(path)
    if(history){
      if(req.method!=='GET')throw new ValidationError(405,'METHOD','검수 이력은 조회만 할 수 있습니다.')
      const record=store.getReceipt(history[1])
      if(!record||(user.role==='employee'&&record.employeeNormalized!==normalizeEmployeeNo(user.employeeNo)))
        throw new ValidationError(404,'NOT_FOUND','영수증을 찾을 수 없습니다.')
      return reply(res,{items:store.listReceiptWorkflow(record.id)})
    }
    const resolveCopy=/^\/api\/receipts\/([^/]+)\/duplicate-resolution$/.exec(path)
    if(resolveCopy){
      if(user.role!=='admin')throw new ValidationError(403,'ADMIN','관리자 권한이 필요합니다.')
      if(req.method!=='POST')throw new ValidationError(405,'METHOD','지원하지 않는 요청입니다.')
      const body=await jsonBody(req,1024)
      if(auth.scope(req).role!=='admin')throw new ValidationError(403,'ADMIN','관리자 권한이 필요합니다.')
      const {version,resolution}=body
      if(typeof version!=='number'||!Number.isSafeInteger(version)||version<1||
          (resolution!=='distinct'&&resolution!=='duplicate')||
          Object.keys(body).some(k=>k!=='version'&&k!=='resolution')){
        throw new ValidationError(422,'INVALID_RESOLUTION','최신 버전과 중복 판정이 필요합니다.')
      }
      const current=store.getReceipt(resolveCopy[1])
      if(!current)throw new ValidationError(404,'NOT_FOUND','영수증을 찾을 수 없습니다.')
      if(current.workflow.version!==version||current.duplicateState!=='suspect'||current.duplicateResolution){
        throw new ValidationError(409,'STALE_RECEIPT','변경된 내역을 다시 조회하세요.')
      }
      const receipt=store.resolveDuplicateSuspect(current.id,resolution,version)
      if(!receipt)throw new ValidationError(404,'NOT_FOUND','영수증을 찾을 수 없습니다.')
      return reply(res,{receipt})
    }
    const decision=/^\/api\/receipts\/([^/]+)\/decision$/.exec(path)
    if(decision){
      if(user.role!=='admin')throw new ValidationError(403,'ADMIN','관리자 권한이 필요합니다.')
      if(req.method!=='POST')throw new ValidationError(405,'METHOD','지원하지 않는 요청입니다.')
      const body=await jsonBody(req)
      // Revalidate the session after receiving a potentially delayed request body.
      if(auth.scope(req).role!=='admin')throw new ValidationError(403,'ADMIN','관리자 권한이 필요합니다.')
      return reply(res,{receipt:decideReceipt(store,decision[1],body)})
    }
    if(path==='/api/preview'){
      if(user.role!=='admin')throw new ValidationError(403,'ADMIN','관리자 권한이 필요합니다.')
      const position=url.searchParams.get('position')??''
      await previewDocument(req,res,url.searchParams.get('format')??'',/^[1-9][0-9]{0,2}$/.test(position)?Number(position):0,env)
      return true
    }
    if(path==='/api/vision'&&req.method==='POST'){
      const fmt=url.searchParams.get('format')??''
      if(user.role==='employee'&&!['png','jpg','jpeg','webp'].includes(fmt))throw new ValidationError(403,'IMAGE','사진만 등록할 수 있습니다.')
      await vision(req,res,fmt)
      return true
    }
    if(path.startsWith('/api/reviews')||path.startsWith('/api/onsite')){
      if(user.role!=='admin')throw new ValidationError(403,'ADMIN','관리자 권한이 필요합니다.')
      if(path==='/api/onsite/check'&&req.method==='POST'){
        const body=await jsonBody(req)
        admin()
        return reply(res,await models.check(body,true))
      }
      if(path==='/api/reviews/query'&&req.method==='POST'){
        const {refs}=await jsonBody(req,80*1024)
        if(!Array.isArray(refs)||refs.length>1000)throw new ValidationError(422,'REFS','한 번에 1,000건까지 조회하세요.')
        return reply(res,{items:refs.map(reviews.read)})
      }
      if(path==='/api/reviews'&&req.method==='POST'){
        const {ref,confirmed,previous}=await jsonBody(req)
        return reply(res,reviews.update(ref,confirmed,previous))
      }
    }
    return false
  }})
  return {...app,async close(){await app.close();reviews.close()}}
}
