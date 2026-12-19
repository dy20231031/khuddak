import type { ReactNode } from 'react'
import './mobile.css'

export type EmployeeReceipt = {
  id: string
  merchant: string | null
  paidOn: string | null
  total: number | null
  reason?: string | null
  status: '확인 필요' | '보완 요청' | '등록 완료' | '제출 완료' | '승인 완료'
}

const won = (n: number | null) => n === null ? '금액 미확인' : n.toLocaleString('ko-KR') + '원'

function Icon({ name }: { name: 'camera' | 'receipt' | 'next' | 'check' }) {
  const paths = {
    camera: 'M4 6h3l2-3h6l2 3h3a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2ZM16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
    receipt: 'M5 3h14v18l-3.5-2-3.5 2-3.5-2L5 21ZM9 8h6M9 12h4',
    next: 'm9 6 6 6-6 6',
    check: 'm5 12 4 4 10-10',
  }
  return <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name]} />
  </svg>
}

export function ReceiptCard({ receipt, onSelect }: {
  receipt: EmployeeReceipt
  onSelect: (id: string) => void
}) {
  return <button type="button" className="kd-row" onClick={() => onSelect(receipt.id)}>
    <span className="kd-stack">
      <strong>{receipt.merchant || '거래처 미확인'}</strong>
      <small>{receipt.paidOn || '결제일 미확인'}</small>
    </span>
    <span className="kd-stack kd-right">
      <strong>{won(receipt.total)}</strong>
      <span className="kd-badge" data-done={receipt.status === '등록 완료'||receipt.status === '승인 완료'} data-sent={receipt.status==='제출 완료'}>{receipt.status}</span>
    </span>
    <Icon name="next" />
    {receipt.reason&&<small className="kd-reason kd-month-reason">보완 사유 · {receipt.reason}</small>}
  </button>
}

export type HomeProps = {
  // Only the current employee's actionable items, filtered by the app.
  pending: readonly EmployeeReceipt[]
  month: {
    label: string; count: number; total: number | null; expense?: number | null
    missingTotal?: number; missingExpense?: number; placeholder?: string
  }
  onCapture: () => void
  onAlbum?: () => void
  onManual?: () => void
  onSelect: (id: string) => void
  onHistory: () => void
  sample?: boolean
  priority?: 'capture' | 'review'
}

export function EmployeeHome({ pending, month, onCapture, onAlbum, onManual, onSelect, onHistory, sample, priority = 'capture' }: HomeProps) {
  const capture = <><button type="button" className="kd-primary" onClick={onCapture}>
    <Icon name="camera" />영수증 촬영하기
  </button>
    {(onAlbum||onManual)&&<div className="kd-alternatives">
      {onAlbum&&<button type="button" className="kd-secondary" onClick={onAlbum}>앨범에서 선택</button>}
      {onManual&&<button type="button" className="kd-secondary" onClick={onManual}>직접 입력</button>}
    </div>}
  </>
  return <div className="kd-mobile">
    <div className="kd-brand"><Icon name="receipt" />후딱 {sample && <small>합성 데이터</small>}</div>
    <h1>내 영수증</h1>
    {priority === 'capture' && capture}
    {(pending.length>0||!onManual)&&<section className="kd-panel">
      <h2>확인할 영수증 <span>{pending.length}건</span></h2>
      {pending.length ? pending.map(item =>
        <ReceiptCard key={item.id} receipt={item} onSelect={onSelect} />
      ) : <p className="kd-empty"><Icon name="check" />확인할 영수증이 없어요.</p>}
    </section>}
    {priority === 'review' && capture}
    <section className="kd-panel">
      <h2>{month.label} 등록 내역</h2>
      <dl className={month.expense===undefined?'kd-summary':'kd-summary kd-month-summary'}>
        <div><dt>등록 건수</dt><dd>{month.placeholder||month.count+'건'}</dd></div>
        <div><dt>결제 합계</dt><dd>{month.placeholder||won(month.total)}</dd>
          {!month.placeholder&&!!month.missingTotal&&<dd className="employee-missing">미확인 {month.missingTotal}건 제외</dd>}</div>
        {month.expense!==undefined&&<div><dt>비용처리 합계</dt><dd>{month.placeholder||won(month.expense)}</dd>
          {!month.placeholder&&!!month.missingExpense&&<dd className="employee-missing">미확인 {month.missingExpense}건 제외</dd>}</div>}
      </dl>
      <button type="button" className="kd-secondary" onClick={onHistory}>전체 내역 보기</button>
    </section>
  </div>
}

export type CaptureProps = {
  preview: ReactNode
  onBack: () => void
  onShoot: () => void
  onConfirm?: () => void
  busy?: boolean
  error?: string
}

export function CaptureScreen({ preview, onBack, onShoot, onConfirm, busy, error }: CaptureProps) {
  return <div className="kd-mobile kd-capture">
    <button type="button" className="kd-back" onClick={onBack}>← 이전</button>
    <h1>{onConfirm ? '사진 확인' : '영수증 촬영'}</h1>
    <p>가맹점 이름부터 결제 금액까지 모두 보이게 해 주세요.</p>
    <div className="kd-frame">{preview}</div>
    <div className="kd-actions">
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">영수증을 확인하고 있어요.</p>}
      <button type="button" disabled={busy} className={onConfirm ? 'kd-secondary' : 'kd-primary'} onClick={onShoot}>
        <Icon name="camera" />{onConfirm ? '다시 촬영' : '촬영하기'}
      </button>
      {onConfirm && <button type="button" disabled={busy} className="kd-primary" onClick={onConfirm}>이 사진 사용</button>}
    </div>
  </div>
}
