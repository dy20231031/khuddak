import {join} from 'node:path'
import {launch} from '../deploy/runtime.ts'

const service=await launch()
console.log('후딱 실행 중  '+service.origin)
console.log('로컬 접근 코드 파일  '+join(service.dataDir,'access.json'))
console.log('실행 환경 '+service.profile+' · 합성 사원·프로젝트 · 원본 인식은 서버에서 실행')
console.log('추가 계정과목 '+service.workbookAccounts+'개')
if(service.profile==='submission')console.log('합성 자료 전용 · 실제 영수증과 회사 자료를 업로드하지 마세요.')
for(const signal of ['SIGINT','SIGTERM'] as const) process.once(signal,()=>{void service.close()})
