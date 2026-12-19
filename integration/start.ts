import {join,resolve} from 'node:path'
import {homedir} from 'node:os'
import {readFileSync} from 'node:fs'
import {withWorkbookAccounts} from '../server/src/account-catalog.ts'
import {createSyntheticLookup} from '../server/src/lookup.ts'
import {createService} from './app.ts'

const directory=resolve(process.env.KHUDDAK_DATA_DIR||join(process.env.LOCALAPPDATA||homedir(),'Khuddak','local'))
const port=Number(process.env.KHUDDAK_PORT??8787)
const base=createSyntheticLookup()
const file=process.env.KHUDDAK_ACCOUNTS_XLSX
const lookup=file?withWorkbookAccounts(base,readFileSync(file==='-'?0:file)):base
const workbookAccounts=lookup.listAccounts().length-base.listAccounts().length
const service=createService({dataDir:directory,lookup,workbookAccounts})
const listening=await service.listen(port,'127.0.0.1')
console.log('후딱 실행 중  http://127.0.0.1:'+listening)
console.log('로컬 접근 코드 파일  '+join(directory,'access.json'))
console.log('합성 사원·프로젝트 · 원본 인식은 로컬에서 실행')
console.log('추가 계정과목 '+workbookAccounts+'개')
for(const signal of ['SIGINT','SIGTERM'] as const) process.once(signal,()=>{void service.close()})
