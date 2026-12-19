import test from 'node:test'
import assert from 'node:assert/strict'
import {afterCorrection,reviewPositions,defaultQuery} from '../src/core/review-list.ts'
import {reconcile} from '../src/core/ledger.ts'
import {demo} from '../src/app/compare.ts'

const {scans,lines}=demo()
const findings=reconcile(scans,lines,false)
const results=(q,items=findings,checked=[true,false,undefined])=>
  reviewPositions(items,i=>checked[i],{...defaultQuery,...q})

test('원본 인덱스 보존, 불일치와 미검토 우선, 검토 이력 조회 중은 미검토에서 제외',()=>{
  assert.deepEqual(results({order:'ERP 불일치 우선'}),[1,2,0])
  assert.deepEqual(results({order:'미검토 우선'}),[1,0,2])
  assert.deepEqual(results({review:'미검토'}),[1])
  assert.deepEqual(results({review:'검토 완료'}),[0])
  assert.deepEqual(results({}),[0,1,2])
  assert.deepEqual(findings.map(f=>f.scan.merchantName),['가상편의점','모래문구','한빛카페'])
})

test('차액은 항목 중 가장 큰 절댓값을 사용하고 실제 0원과 누락값을 구분',()=>{
  assert.deepEqual(results({order:'차액 큰 순'}),[1,0,2])
  const differences=[[null,null],[0,null],[-1,0],[100,100],[-101,null],[0,-5000]]
  const items=differences.map(fields=>({...findings[0],fields:fields.map(delta=>({delta}))}))
  assert.deepEqual(results({order:'차액 큰 순'},items),[5,4,3,2,1,0])
})

test('금액 양방향 정렬에서 동액은 원래 순서, 0원은 유효하고 미인식은 마지막',()=>{
  const items=[null,0,5500,5500,10].map(total=>({...findings[0],scan:{...scans[0],total}}))
  assert.deepEqual(results({order:'결제금액 높은 순'},items),[2,3,4,1,0])
  assert.deepEqual(results({order:'결제금액 낮은 순'},items),[1,4,2,3,0])
})

test('양쪽 결제일 포함, 시작 또는 종료만 지정, 유효하지 않은 날짜와 범위 처리',()=>{
  const unknown=paidOn=>({...findings[0],row:null,scan:{...scans[0],paidOn}})
  const items=[...findings,unknown(null),unknown('2026-02-30')]
  assert.deepEqual(results({order:'결제일 최신순'},items),[2,1,0,3,4])
  assert.deepEqual(results({order:'결제일 오래된 순'},items),[0,1,2,3,4])
  assert.deepEqual(results({from:'2026-12-20'},items),[1,2])
  assert.deepEqual(results({to:'2026-12-20'},items),[0,1])
  assert.deepEqual(results({from:'2026-12-21',to:'2026-12-20'},items),[])
  assert.deepEqual(results({from:'2026-12-20',to:'2026-12-20'},items),[1])
})

test('거래처·전표행·번호·금액·날짜 검색과 판정·검토·기간을 교집합으로 적용',()=>{
  const q={status:'불일치',review:'미검토',from:'2026-12-20',to:'2026-12-21',
    search:'  모래 문구    demo01  d-003 16,000 1112233333 00001001 20261220  '}
  assert.deepEqual(results(q),[1])
  assert.deepEqual(results({...q,review:'검토 완료'}),[])
  assert.deepEqual(results({...q,from:'2026-12-21'}),[])
  assert.deepEqual(results({...q,status:'일치'}),[])
  assert.deepEqual(results({search:'한빛 가상편의점'}),[])
  assert.deepEqual(results({search:'합성 영수증.PPTX 부가세'}),[2])
})

test('대조 결과가 바뀌면 수정한 거래를 가리는 조건만 해제하고 검색과 정렬은 유지',()=>{
  const q={...defaultQuery,search:'모래',order:'결제일 최신순',status:'불일치',from:'2026-12-19',to:'2026-12-20'}
  const corrected={...findings[1],status:'확인 필요'}
  assert.deepEqual(afterCorrection(corrected,q),{...q,status:'전체'})
  assert.deepEqual(afterCorrection(findings[2],q),{...q,status:'전체',search:'',to:''})
})
