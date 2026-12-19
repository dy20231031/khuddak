import childProcess,{type ChildProcessByStdio} from 'node:child_process'
import {existsSync} from 'node:fs'
import type {IncomingMessage,ServerResponse} from 'node:http'
import {join,resolve} from 'node:path'
import type {Readable,Writable} from 'node:stream'
import {ValidationError} from '../server/src/domain.ts'
import {readBody} from '../server/src/multipart.ts'

const root=resolve(import.meta.dirname,'..')
const venv=join(root,'.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python')
const script=join(root,'vision','preview.py')
const unavailable=()=>new ValidationError(503,'PREVIEW_START','원본 미리보기를 실행할 수 없습니다. 로컬 환경을 확인하세요.')
const damaged=()=>new ValidationError(422,'PREVIEW_DOCUMENT','선택한 원본을 열 수 없습니다. 파일과 위치를 확인하세요.')
let busy=false

async function render(res:ServerResponse,bytes:Buffer,format:string,position:number,env:NodeJS.ProcessEnv){
  if(!existsSync(script))throw unavailable()
  const executable=env.KHUDDAK_PYTHON||(existsSync(venv)?venv:'python')
  const childEnv:NodeJS.ProcessEnv={PYTHONUTF8:'1',PYTHONDONTWRITEBYTECODE:'1',PYTHONNOUSERSITE:'1'}
  for(const key of ['PATH','SystemRoot','WINDIR','SYSTEMDRIVE']){
    if(env[key])childEnv[key]=env[key]
  }
  if(env.KHUDDAK_OCR_LIB)childEnv.PYTHONPATH=env.KHUDDAK_OCR_LIB
  let child:ChildProcessByStdio<Writable,Readable,null>
  try{
    child=childProcess.spawn(executable,[script,format,String(position)],{
      cwd:root,windowsHide:true,shell:false,env:childEnv,stdio:['pipe','pipe','ignore']
    })
  }catch{throw unavailable()}

  return new Promise<Buffer|null>((resolveImage,reject)=>{
    let finished=false,length=0
    const chunks:Buffer[]=[]
    function finish(error?:ValidationError,image:Buffer|null=null){
      if(finished)return
      finished=true
      clearTimeout(timer)
      res.off('close',cancel)
      if(error)reject(error)
      else resolveImage(image)
    }
    function stop(error?:ValidationError){
      if(finished)return
      finish(error)
      if(child.exitCode===null)child.kill()
    }
    function cancel(){stop()}
    const timer=setTimeout(()=>stop(new ValidationError(504,'PREVIEW_TIMEOUT',
      '원본을 여는 시간이 길어져 중단했습니다. 기존 대조를 계속할 수 있습니다.')),20_000)
    res.once('close',cancel)
    child.once('error',()=>finish(unavailable()))
    child.stdin.on('error',()=>{}) // An early exit or abort can close the pipe before the upload finishes.
    child.stdout.once('error',()=>stop(unavailable()))
    child.stdout.on('data',(data:Buffer)=>{
      if(finished)return
      length+=data.length
      if(length>12*1024*1024){stop(damaged());return}
      chunks.push(data)
    })
    child.once('close',code=>{
      if(finished)return
      if(code!==0){finish(code===2?damaged():unavailable());return}
      const image=Buffer.concat(chunks)
      if(image.length<5||image[0]!==0xff||image[1]!==0xd8||image[2]!==0xff||
         image.at(-2)!==0xff||image.at(-1)!==0xd9){finish(damaged());return}
      finish(undefined,image)
    })
    child.stdin.end(bytes)
  })
}

// The integrated route checks the administrator's session before calling this helper.
export async function previewDocument(req:IncomingMessage,res:ServerResponse,format:string,position:number,env:NodeJS.ProcessEnv){
  res.setHeader('Cache-Control','no-store')
  if(req.method!=='POST')throw new ValidationError(405,'METHOD','POST 요청이 필요합니다.')
  if(!['pdf','pptx','xlsx'].includes(format))throw new ValidationError(415,'FORMAT','PDF, PPTX, XLSX만 미리 볼 수 있습니다.')
  if(!Number.isInteger(position)||position<1||position>(format==='pdf'?100:180))
    throw new ValidationError(422,'POSITION','원본 위치를 확인하세요.')
  if(busy)throw new ValidationError(429,'BUSY','다른 원본을 여는 중입니다. 잠시 뒤 다시 시도하세요.')
  busy=true
  try{
    let bytes:Buffer
    try{bytes=await readBody(req,40*1024*1024)}
    catch(error){
      if(error instanceof ValidationError)throw error
      if(res.destroyed||req.aborted)return
      throw new ValidationError(400,'PREVIEW_UPLOAD','원본 전송을 완료하지 못했습니다.')
    }
    if(res.destroyed||res.writableEnded)return
    if(!bytes.length)throw new ValidationError(422,'EMPTY','빈 파일입니다.')
    const image=await render(res,bytes,format,position,env)
    if(!image||res.destroyed||res.writableEnded)return
    res.writeHead(200,{'Content-Type':'image/jpeg','Content-Length':image.length,'X-Content-Type-Options':'nosniff'})
    res.end(image)
  }finally{busy=false}
}
