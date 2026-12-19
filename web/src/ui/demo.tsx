import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { EmployeeHome, CaptureScreen, type EmployeeReceipt } from './index'

const examples: EmployeeReceipt[] = [
  { id: '001', merchant: '한빛문구', paidOn: '2026-12-18', total: 16000, status: '확인 필요' },
  { id: '002', merchant: '새봄식당', paidOn: '2026-12-17', total: null, status: '보완 요청' },
]

function Demo() {
  const [screen, set] = useState('home')
  const query = new URLSearchParams(location.search)
  const empty = query.has('empty')
  const pending = query.has('stress') ? [
    { ...examples[0], merchant: '아주긴가맹점명테스트서울중앙역지하상가점', total: 0 },
    { ...examples[1], total: 1234567890 },
  ] : examples
  if (screen === 'camera' || screen === 'photo') {
    const photo = screen === 'photo'
    return <CaptureScreen onBack={() => set('home')} onShoot={() => set('photo')}
      preview={<span>{photo ? '합성 사진 · 한빛문구 16,000원' : '촬영 예시 · 카메라 미연결'}</span>}
      onConfirm={photo ? () => set('금액 확인') : undefined} />
  }
  if (screen !== 'home') return <div className="kd-mobile">
    <small>합성 데이터 · 연결 예시</small>
    <h1>{screen}</h1>
    <button type="button" className="kd-primary" onClick={() => set('home')}>홈으로</button>
  </div>
  return <EmployeeHome sample priority={query.has('review') ? 'review' : 'capture'}
    pending={empty ? [] : pending} month={{label:'12월', count: 8, total: 184500}}
    onCapture={() => set('camera')} onHistory={() => set('전체 내역')}
    onSelect={id => set('영수증 상세 ' + id)} />
}

createRoot(document.getElementById('root')!).render(<Demo />)
