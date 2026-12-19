// Isolate the browser bundle, credentials and database from a running rehearsal.
import {execFileSync,spawn} from 'node:child_process'
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs'
import {homedir,tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {launch} from './runtime.ts'

if(process.env.KHUDDAK_PROFILE==='submission')throw new Error('제출 환경에서는 실행할 수 없습니다.')
const root=resolve(import.meta.dirname,'..')
const assets=mkdtempSync(join(tmpdir(),'khuddak-erp-web-'))
const dataDir=join(process.env.LOCALAPPDATA||homedir(),'Khuddak','erp-check')
const clean:NodeJS.ProcessEnv={}
for(const [key,value] of Object.entries(process.env)){
  if(!/^KHUDDAK_/i.test(key))clean[key]=value
}
try{
  execFileSync(process.execPath,['node_modules/vite/bin/vite.js','build','--outDir',assets,'--logLevel','error'],{
    cwd:join(root,'web'),env:clean,stdio:'inherit'
  })
  mkdirSync(dataDir,{recursive:true,mode:0o700})
  const service=await launch({...clean,KHUDDAK_PROFILE:'local',KHUDDAK_BIND:'127.0.0.1',KHUDDAK_PORT:'0',
    KHUDDAK_DATA_DIR:dataDir,KHUDDAK_ADMIN_CONNECTIONS:'1'},assets)
  console.log('ERP 검증용 후딱  '+service.origin)
  console.log('관리자 접근 코드 파일  '+join(dataDir,'access.json'))
  console.log('관리자 로그인 후 연결 설정에서 실서버 검증만 선택하세요. 종료는 Ctrl+C입니다.')
  if(process.platform==='win32'){
    const browser=spawn('rundll32.exe',['url.dll,FileProtocolHandler',service.origin],{stdio:'ignore',windowsHide:true})
    browser.on('error',()=>console.log('위 주소를 브라우저에서 직접 열어 주세요.'))
    browser.unref()
  }
  for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,async()=>{
    await service.close()
    rmSync(assets,{force:true,recursive:true})
  })
}catch(error){
  rmSync(assets,{force:true,recursive:true})
  throw error
}
