import {spawn} from 'node:child_process'
import {existsSync} from 'node:fs'
import {join, resolve} from 'node:path'
import type {IncomingMessage, ServerResponse} from 'node:http'
import {readBody} from '../server/src/multipart.ts'
import {ValidationError} from '../server/src/domain.ts'
import {recognition} from './recognition.ts'

const root = resolve(import.meta.dirname,'..')
const windows = process.platform==='win32'
const venv = join(root,'.venv',windows?'Scripts/python.exe':'bin/python')
const formats = new Set(['pdf','pptx','xlsx','png','jpeg','jpg','webp'])
const limit = 40*1024*1024

export function visionEndpoint(env:NodeJS.ProcessEnv=process.env) {
  const adapter=recognition(env)
  let busy=false
  return async function vision(req:IncomingMessage,res:ServerResponse,format:string) {
    if(!formats.has(format)) throw new ValidationError(415,'FORMAT','지원하지 않는 문서 형식입니다.')
    if(busy) throw new ValidationError(429,'BUSY','다른 원본을 분석 중입니다. 잠시 뒤 다시 시도하세요.')
    busy=true
    try {
      const bytes=await readBody(req,limit)
      if(!bytes.length) throw new ValidationError(422,'EMPTY','빈 파일입니다.')
      const executable=env.KHUDDAK_PYTHON || (existsSync(venv)?venv:'python')
      // Pass only the interpreter environment. Private server settings are not worker inputs.
      const childEnv:NodeJS.ProcessEnv={PYTHONUTF8:'1',PYTHONDONTWRITEBYTECODE:'1',OMP_NUM_THREADS:'2'}
      for (const key of ['PATH','SystemRoot','WINDIR','USERPROFILE','HOME','TEMP','TMP','LOCALAPPDATA','LANG','SYSTEMDRIVE']) {
        if(env[key]) childEnv[key]=env[key]
      }
      if(env.KHUDDAK_OCR_LIB) childEnv.PYTHONPATH=env.KHUDDAK_OCR_LIB
      const child=spawn(executable,[join(root,'vision','worker.py'),format],{
        cwd:root, windowsHide:true, shell:false, env:childEnv, stdio:['pipe','pipe','ignore']
      })
      res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','X-Accel-Buffering':'no'})
      res.write(JSON.stringify({type:'progress',location:'한국어 모델 준비 중',count:0})+'\n')
      await new Promise<void>(resolveRequest=>{
        let ended=false, pending='', complete=false
        const stop=()=>{if(child.exitCode===null)child.kill()}
        const finish=(message?:string)=>{
          if(ended) return
          ended=true
          clearTimeout(timer)
          if(!res.destroyed && !res.writableEnded) {
            if(message&&!complete) res.write(JSON.stringify({type:'error',message})+'\n')
            res.end()
          }
          resolveRequest()
        }
        const tooSlow=()=>{stop();finish('분석 시간이 길어져 중단했습니다. 완료된 결과는 보존했습니다.')}
        const timer=setTimeout(tooSlow,120_000)
        res.once('close',()=>{if(!ended){stop();finish()}})
        child.once('error',()=>finish('로컬 인식기를 시작하지 못했습니다. 환경 설정을 확인하세요.'))
        child.once('close',()=>finish('인식이 중단됐습니다. 이미 읽은 내역을 확인하고 수동으로 보완하세요.'))
        child.stdin.on('error',()=>{}) // the process exit/close path reports failures
        child.stdout.setEncoding('utf8')
        child.stdout.on('data',(data:string)=>{
          if(ended)return
          pending+=data
          if(pending.length>2*1024*1024){stop();finish('인식 결과 크기를 초과했습니다.');return}
          const lines=pending.split('\n')
          pending=lines.pop()!
          for(const line of lines) {
            if(complete)break
            try {
              const event=JSON.parse(line)
              if(!['receipt','progress','error','done'].includes(event.type))continue
              if(event.type==='receipt')event.receipt=adapter.local(event.receipt)
              timer.refresh()
              res.write(JSON.stringify(event)+'\n')
              if(event.type==='done'||event.type==='error')complete=true
            } catch { /* Do not expose unstructured library output. */ }
          }
        })
        child.stdin.end(bytes)
      })
    } finally { busy=false }
  }
}
