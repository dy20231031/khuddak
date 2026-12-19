import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { review } from '../core/review.ts'
import samples from '../app-cases.json'
import './preview.css'

const labels = { total:'총 결제금액', taxableSupply:'과세 공급가액', exempt:'면세 금액', vat:'부가세' }
const cases = samples.cases.map(c=>({...c, result:review(c)}))
const format = new Intl.NumberFormat('ko-KR')
const amount = (v: number | null, empty = '미인식') => v === null ? empty : format.format(v)
const signed = (v: number | null) => v === null ? '—' : (v > 0 ? '+' : '') + format.format(v)
const tone = (status: string) => status === '일치' ? 'ok' : status === '불일치' ? 'error' : 'warn'

function App() {
  const [selected, select] = useState('G')
  const current = cases.find(c => c.id === selected)!
  const r = current.result
  const next = cases[(cases.indexOf(current)+1)%cases.length]
  const expenseDelta = r.erpExpense !== null && r.expense !== null ? r.erpExpense-r.expense : null
  const empty = r.voucherId ? '미인식' : '—'
  const guidance = r.issues.includes('multiple_candidates') ? '전표가 두 건입니다. 원본을 비교해 연결할 전표를 선택해야 합니다.'
    : r.issues.includes('no_candidate') ? '연결할 전표가 없습니다. 승인번호와 결제일자를 다시 확인하세요.'
    : r.status==='확인 필요' ? '미인식 항목을 원본에서 확인하세요. 금액을 0원으로 처리하지 않았습니다.'
    : r.erpGap ? '전표의 세부 합계가 총액과 ' + amount(Math.abs(r.erpGap)) + '원 차이 납니다. 원본과 대조하세요.'
    : r.status==='일치' ? '네 가지 금액이 일치합니다. 관리자 확인 전입니다.' : '차이가 있는 항목을 원본과 대조하세요.'
  return <main>
    <header><h1>영수증 전표 대조</h1><span>합성 데이터 · {cases.length}건</span></header>
    <div className="grid">
      <select aria-label="검증 사례 선택" value={selected} onChange={event=>select(event.target.value)}>
        {cases.map(c=><option key={c.id} value={c.id}>{c.id} · {c.description}</option>)}
      </select>
      <nav aria-label="검증 사례">{cases.map(c=>
        <button key={c.id} aria-pressed={c===current} onClick={()=>select(c.id)}>
          <b>{c.id}</b><span>{c.description}</span>
          <small className={tone(c.result.status)}>{c.result.status}</small>
        </button>)}</nav>
      <section aria-live="polite">
        <div className="heading"><h2>{current.id} · {current.description}</h2><small className={tone(r.status)}>{r.status}</small></div>
        <p>승인번호 {current.ai.approvalNo}　·　{r.candidateIds.join(' / ') || '연결 전표 없음'}</p>
        <table>
          <caption>단위 원 · 차이는 전표에서 영수증 금액을 뺀 값</caption>
          <thead><tr><th>항목</th><th>영수증</th><th>ERP 전표</th><th>차이</th></tr></thead>
          <tbody>{r.rows.map(row=>
            <tr key={row.field} className={row.delta !== 0 && r.voucherId ? 'diff' : ''}>
              <th scope="row">{labels[row.field]}</th><td>{amount(row.ai)}</td><td>{amount(row.erp,empty)}</td><td>{signed(row.delta)}</td>
            </tr>)}</tbody>
          <tfoot><tr><th scope="row">비용처리 금액</th><td>{amount(r.expense,'미정')}</td><td>{amount(r.erpExpense,'미정')}</td><td>{signed(expenseDelta)}</td></tr></tfoot>
        </table>
        <p className={'notice '+tone(r.status)}>{guidance}</p>
        <div className="next"><button onClick={()=>select(next.id)}>다음 사례 →</button></div>
      </section>
    </div>
    <footer>연동 시험용 화면입니다. 실제 영수증 사진, ERP 연결 및 승인 저장은 사용하지 않습니다.</footer>
  </main>
}
createRoot(document.getElementById('root')!).render(<App/>)
