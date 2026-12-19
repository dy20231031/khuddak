import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join,resolve} from 'node:path'

const script='deploy/package-source.py'
const root=resolve(import.meta.dirname,'..')
const python=process.env.KHUDDAK_PYTHON||(process.platform==='win32'?'python':'python3')
const payload='only-the-committed-source'
const marker='excluded-synthetic-marker'
const inspect=String.raw`
import hashlib,json,sys,zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    names=z.namelist()
    assert names==sorted(set(names)) and not z.comment
    assert all(p.startswith('khuddak/') and '..' not in p.split('/') for p in names)
    assert all(i.date_time==(1980,1,1,0,0,0) and not i.extra for i in z.infolist())
    m=json.loads(z.read('khuddak/SOURCE-MANIFEST.json'))
    bodies={k[8:]:z.read(k) for k in names if k!='khuddak/SOURCE-MANIFEST.json'}
    assert m['sha256']=={k:hashlib.sha256(v).hexdigest() for k,v in bodies.items()}
    print(json.dumps({'commit':m['commit'],'names':sorted(bodies),
                      'main':bodies['integration/start.ts'].decode()}))
`

test('소스 보관 | 격리 Git 저장소에서 포함 범위·재현성·변조·민감 정보 차단을 확인한다',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'khuddak-source-test-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const repo=join(dir,'project'),out=join(dir,'out'),again=join(dir,'repeat')
  for(const path of [repo,out,again])mkdirSync(path)
  const env={...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:join(dir,'empty-config'),GIT_ALLOW_PROTOCOL:'',
    GIT_TERMINAL_PROMPT:'0',GIT_AUTHOR_NAME:'QA',GIT_COMMITTER_NAME:'QA',
    GIT_AUTHOR_EMAIL:'qa@example.invalid',GIT_COMMITTER_EMAIL:'qa@example.invalid'}
  for(const key of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_OBJECT_DIRECTORY','GIT_COMMON_DIR'])delete env[key]
  function run(cmd,args,status=0){
    const p=spawnSync(cmd,args,{env,cwd:repo,windowsHide:true,encoding:'utf8',timeout:30_000})
    assert.equal(p.status,status,p.error?.message||p.stderr)
    assert.ok(!p.stderr.includes(marker)&&!p.stdout.includes(marker))
    return p.stdout.trim()
  }
  const git=(...args)=>run('git',['-c','core.autocrlf=false','-c','core.hooksPath='+join(dir,'no-hooks'),...args])
  const pack=(where,args=[],status=0)=>run(python,['-B',script,'--directory',where,...args],status)
  function put(name,body){
    const target=join(repo,name)
    mkdirSync(dirname(target),{recursive:true})
    writeFileSync(target,body)
  }
  function commit(){
    git('add','-f','--all')
    git('commit','-qm','synthetic')
    return git('rev-parse','HEAD')
  }
  git('init','-q')
  mkdirSync(join(repo,'deploy'))
  copyFileSync(join(root,script),join(repo,script))
  const required=JSON.parse(run(python,['-B','-c',
    "import json,runpy;print(json.dumps(sorted(runpy.run_path('deploy/package-source.py')['REQUIRED'])))"]))
  const accepted=[...required,'integration/recognition.ts','integration/enswer.ts','server/src/catalog-transport.ts',
    'server/test/enswer/helper.ts',
    'server/src/enswer/lookup.ts','server/test/enswer/lookup.test.ts','web/src/enswer/form.tsx',
    'web/src/app/enswer-dock.css','web/src/app/original.css','vision/layout.py','web/e2e/monthly.mjs']
  for(const name of accepted)if(name!==script)put(name,/\.(woff2|png)$/.test(name)?readFileSync(join(root,name)):
    name==='web/src/app-cases.json'?'{"synthetic":true}':payload)
  const blocked=['.env','.env.example','access.json','deploy/keys.pem','credentials.json','web/dist/bundle.js',
    'integration/uploads/test.ts','vision/__pycache__/work.py','web/src/.local/override.ts','server/src/private/data.ts',
    'web/src/node_modules/pkg/entry.ts','server/src/db/row.ts','vision/snapshots/item.py','server/src/secret.ts',
    'docs/notes.md','web/capture.png','server/khuddak.sqlite','web/src/doc.xlsx','demo/report.pdf','input/raw.pptx']
  for(const name of blocked)put(name,marker)
  const revision=commit()
  const filename='khuddak-source-'+revision.slice(0,12)+'.zip'
  const file=join(out,filename)
  await t.test('작업 중인 수정 및 등록하지 않은 파일은 제외하고 ZIP과 명세가 바이트 단위로 일치한다',()=>{
    put('integration/start.ts',marker)
    put('web/src/untracked.ts',marker)
    const log=pack(out)
    const raw=readFileSync(file)
    assert.ok(log.includes(createHash('sha256').update(raw).digest('hex')))
    assert.equal(raw.includes(Buffer.from(marker)),false)
    assert.equal(raw.includes(Buffer.from(dir)),false)
    const check=JSON.parse(run(python,['-B','-c',inspect,file]))
    assert.equal(check.commit,revision)
    assert.deepEqual(check.names,accepted.sort())
    assert.equal(check.main,payload)
    assert.equal(pack(out,['--verify']),log)
    assert.equal(pack(again),log)
    assert.deepEqual(readFileSync(join(again,filename)),raw)
    put('integration/start.ts',payload)
  })
  await t.test('기존 파일이 다르면 생성과 검사 모두 실패하고 덮어쓰지 않는다',()=>{
    writeFileSync(file,'changed')
    pack(out,['--verify'],1)
    pack(out,[],1)
    assert.equal(readFileSync(file,'utf8'),'changed')
    pack(repo,[],1)
  })
  await t.test('시작 이미지와 이름이 같아도 바이트가 다르면 포함할 수 없다',()=>{
    const name='web/src/app/enscape.png'
    put(name,marker)
    commit()
    pack(again,[],1)
    put(name,readFileSync(join(root,name)))
    commit()
  })
  await t.test('승인된 파일의 개인 경로, 비밀, 비합성 입력과 링크를 차단한다',()=>{
    const path=['C:','Users',marker,'document'].join('/')
    const key=['KHUDDAK_LLM_API','KEY'].join('_')+'='+marker
    const assignment=['const apiKey',JSON.stringify(marker)].join(' = ')
    for(const value of [path,key,assignment,Buffer.from([0,1,2])]){
      put('integration/start.ts',value)
      commit()
      pack(out,[],1)
    }
    put('integration/start.ts',payload)
    put('web/src/app-cases.json','{"synthetic":false}')
    commit()
    pack(out,[],1)
    put('web/src/app-cases.json','{"synthetic":true}')
    git('add','--all')
    const oid=git('rev-parse','HEAD:integration/start.ts')
    git('update-index','--add','--cacheinfo','120000,'+oid+',integration/link.ts')
    git('commit','-qm','fixture-link')
    pack(out,[],1)
    assert.deepEqual(readdirSync(out),[filename])
  })
})
