import {test} from 'node:test'
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import {EventEmitter} from 'node:events'
import {PassThrough,Readable} from 'node:stream'
import {previewDocument} from '../integration/preview.ts'

const input=Buffer.from('synthetic document')
const jpeg=Buffer.from([0xff,0xd8,0xff,0xe0,0x00,0x02,0xff,0xd9])
const request=(body=input)=>Object.assign(Readable.from([body]),{method:'POST',headers:{}})
function response(){
  return Object.assign(new EventEmitter(),{
    headers:{},
    setHeader(key,value){this.headers[key]=value},
    writeHead(status,headers){this.status=status;Object.assign(this.headers,headers)},
    end(data){this.image=data;this.writableEnded=true}
  })
}
const env={KHUDDAK_PYTHON:'synthetic-python',KHUDDAK_OCR_LIB:'/local/lib',
  KHUDDAK_LLM_API_KEY:'do-not-pass',OTHER_SECRET:'secret',PYTHONPATH:'unrelated'}
function preview(req=request(),res=response(),format='pptx',position=2){
  return previewDocument(req,res,format,position,env)
}
function worker(t,action){
  return t.mock.method(childProcess,'spawn',()=>{
    const child=Object.assign(new EventEmitter(),{
      stdin:new PassThrough(),stdout:new PassThrough(),exitCode:null,
      kill(){this.killed=true;this.emit('close',null)}
    })
    child.stdin.once('finish',()=>action(child))
    return child
  })
}
function sent(child){
  child.stdout.write(jpeg.subarray(0,3))
  child.stdout.write(jpeg.subarray(3))
  child.emit('close',0)
}

test('미리보기 | 1개 원본을 stdin으로만 전달하고 JPEG와 no-store를 반환',async t=>{
  let body
  const launch=worker(t,child=>{body=child.stdin.read();sent(child)})
  const res=response()
  await preview(request(),res)
  assert.equal(launch.mock.callCount(),1)
  const [exe,args,options]=launch.mock.calls[0].arguments
  assert.equal(exe,'synthetic-python')
  assert.match(args[0],/preview\.py$/)
  assert.deepEqual(args.slice(1),['pptx','2'])
  assert.deepEqual(options.stdio,['pipe','pipe','ignore'])
  assert.equal(options.shell,false)
  assert.deepEqual(options.env,{PYTHONUTF8:'1',PYTHONDONTWRITEBYTECODE:'1',PYTHONNOUSERSITE:'1',PYTHONPATH:'/local/lib'})
  assert.deepEqual(body,input)
  assert.equal(res.status,200)
  assert.equal(res.headers['Cache-Control'],'no-store')
  assert.equal(res.headers['Content-Type'],'image/jpeg')
  assert.equal(res.headers['Content-Length'],jpeg.length)
  assert.equal(res.headers['X-Content-Type-Options'],'nosniff')
  assert.deepEqual(res.image,jpeg)
})

test('미리보기 | 잘못된 요청과 40MiB 초과는 실행 전 거절',async t=>{
  const launch=worker(t,sent)
  for(const [format,position,status] of [['jpeg',1,415],['pdf',101,422],['pdf',0,422],
    ['xlsx',NaN,422],['pptx',1.2,422],['pptx',181,422]]){
    const res=response()
    await assert.rejects(preview(request(),res,format,position),{status})
    assert.equal(res.headers['Cache-Control'],'no-store')
  }
  await assert.rejects(preview(Object.assign(request(),{method:'GET'})),{status:405})
  await assert.rejects(preview(request(Buffer.alloc(0))),{status:422,code:'EMPTY'})
  const large=request()
  large.headers['content-length']=String(40*1024*1024+1)
  await assert.rejects(preview(large),{status:413})
  const chunks=Array(41).fill(Buffer.alloc(1024*1024))
  const stream=Object.assign(Readable.from(chunks),{method:'POST',headers:{}})
  await assert.rejects(preview(stream),{status:413})
  assert.equal(launch.mock.callCount(),0)
})

test('미리보기 | 시작 실패, 손상·빈 출력과 과도한 출력을 안전하게 거절하고 다음 작업을 허용',async t=>{
  const tasks=[
    child=>child.emit('error',new Error('private-path')),
    child=>child.emit('close',3),
    child=>child.emit('close',2),
    child=>child.emit('close',0),
    child=>{child.stdout.write('private-document');child.emit('close',0)},
    child=>child.stdout.write(Buffer.alloc(12*1024*1024+1)),
    sent
  ]
  const launch=worker(t,child=>tasks.shift()(child))
  launch.mock.mockImplementationOnce(()=>{throw new Error('private-path')})
  await assert.rejects(preview(),{status:503,code:'PREVIEW_START'})
  for(const status of [503,503,422,422,422,422]){
    const res=response()
    await assert.rejects(preview(request(),res),error=>{
      assert.equal(error.status,status)
      assert.doesNotMatch(error.message,/private/)
      return true
    })
    assert.equal(res.image,undefined)
  }
  await preview()
  assert.equal(tasks.length,0)
})

for(const reason of ['응답 연결 종료','처리 제한 시간 초과']){
  test('미리보기 | '+reason+' 시 프로세스를 중지하고 동시 실행 제한 해제',async t=>{
    t.mock.timers.enable({apis:['setTimeout']})
    const started=Promise.withResolvers()
    const launch=worker(t,child=>launch.mock.callCount()===1?started.resolve(child):sent(child))
    const res=response()
    const pending=preview(request(),res,'pdf',1)
    const child=await started.promise
    await assert.rejects(preview(),{status:429,code:'BUSY'})
    assert.equal(launch.mock.callCount(),1)
    if(reason==='응답 연결 종료'){
      res.emit('close')
      await pending
    }else{
      t.mock.timers.tick(20_001)
      await assert.rejects(pending,{status:504,code:'PREVIEW_TIMEOUT'})
    }
    assert.equal(child.killed,true)
    assert.equal(res.image,undefined)
    assert.equal(res.listenerCount('close'),0)
    await preview()
    assert.equal(launch.mock.callCount(),2)
  })
}

test('미리보기 | 업로드가 중단되면 렌더러를 시작하지 않음',async t=>{
  const launch=worker(t,sent)
  const interrupted=Object.assign(new PassThrough(),{method:'POST',headers:{},aborted:true})
  const task=preview(interrupted)
  interrupted.destroy(new Error('private-upload'))
  await task
  assert.equal(launch.mock.callCount(),0)
  await preview()
  assert.equal(launch.mock.callCount(),1)
})
