import type {Scan} from '../core/ledger'
import {won} from './api'
import {OriginalViewer} from './OriginalViewer'

export function Proof({scan:s}:{scan:Scan}){
  if(s.preview)return <OriginalViewer src={s.preview} thumbnail="영수증 미리보기" title="영수증 원본"/>
  return <div className="slip">
    <small>판독 내역 · 원본 이미지 없음</small>
    <h3>{s.merchantName||'거래처 미확인'}</h3>
    <small>{s.paidOn?.replaceAll('-','.')||'날짜 미확인'}</small>
    <dl>{([['승인번호',s.approvalNo??'미인식'],['과세 공급가액',won(s.taxableSupply)],['면세 금액',won(s.exempt)],['부가세',won(s.vat)],['총액',won(s.total)]]).map(([label,v])=>
      <div key={label}><dt>{label}</dt><dd>{v}</dd></div>)}</dl>
  </div>
}
