import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createService } from '../integration/app.ts'
import { observation } from '../integration/recognition.ts'
import { readXlsx } from '../server/src/xlsx-reader.ts'

// Priority 2 (#18): synthetic OCR observations -> actual save -> regular/mobile exports.
// This checks the observation boundary used by local OCR, not OCR accuracy itself.
const OCR_FIELDS = {
  zeroVat: {
    merchantName: '합성 OCR 영수증 0원',
    businessNo: '123-45-67890',
    paidOn: '2026-12-19',
    approvalNo: '00001001',
    total: 16000,
    taxableSupply: 0,
    exempt: 16000,
    vat: 0,
    city: '서울시',
    location: '1쪽',
    file: 'synthetic-ocr-zero.png',
    fingerprint: 'synthetic-fp-zero',
    snippets: [],
    position: 1,
  },
  missingVat: {
    merchantName: '합성 OCR 영수증 미인식',
    businessNo: '111-22-33333',
    paidOn: '2026-12-20',
    approvalNo: '00002002',
    total: 16000,
    city: '서울시',
    location: '2쪽',
    file: 'synthetic-ocr-missing.png',
    fingerprint: 'synthetic-fp-missing',
    snippets: [],
    position: 2,
    // Must never be used to fill unread OCR fields.
    erp: { taxableSupply: 999, vat: 999, total: 999999 },
  },
  missingTotal: {
    merchantName: '합성 OCR 합계 미인식',
    businessNo: '222-22-22222',
    paidOn: '2026-12-21',
    approvalNo: '00003003',
    vat: 1000,
    taxableSupply: 10000,
    city: '서울시',
    location: '3쪽',
    file: 'synthetic-ocr-total-missing.png',
    fingerprint: 'synthetic-fp-total',
    snippets: [],
    position: 3,
  },
}

const val = (row, index) => row[index]?.value ?? null
const typeOf = (row, index) => row[index]?.type ?? 'empty'

const jsonPost = (data) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(data),
})

async function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'khuddak-ocr-export-'))
  const codes = { admin: randomUUID(), employees: { '1001': randomUUID() } }
  const service = createService({
    dataDir,
    codes,
    env: { KHUDDAK_PROFILE: 'local', KHUDDAK_LLM_PROVIDER: 'off', KHUDDAK_FINAL_EVALUATION: '0' },
  })
  const base = 'http://127.0.0.1:' + (await service.listen(0)) + '/api'
  t.after(async () => {
    await service.close()
    rmSync(dataDir, { recursive: true, force: true })
  })
  const login = await fetch(base + '/session', jsonPost({
    role: 'employee', employeeNo: '1001', code: codes.employees['1001'],
  }))
  assert.equal(login.status, 200)
  const cookie = login.headers.get('set-cookie').split(';')[0]
  const client = (path, init = {}) => fetch(base + path, { ...init, headers: { ...init.headers, cookie } })
  return { dataDir, client, service }
}

function receiptInput(obs) {
  return {
    employeeNo: '1001',
    merchantName: obs.merchantName,
    businessNo: obs.businessNo,
    paidOn: obs.paidOn,
    approvalNo: obs.approvalNo,
    total: obs.total,
    taxableSupply: obs.taxableSupply,
    exempt: obs.exempt,
    vat: obs.vat,
  }
}

test('합성 OCR 판독값은 0원과 미인식을 보존한 채 저장되고 정규·모바일·상세 엑셀까지 일관된다', async (t) => {
  const { dataDir, client } = await fixture(t)
  const zeroVat = observation('LOCAL_OCR', OCR_FIELDS.zeroVat)
  const missingVat = observation('LOCAL_OCR', OCR_FIELDS.missingVat)
  const missingTotal = observation('LOCAL_OCR', OCR_FIELDS.missingTotal)

  // 1) Observation boundary: 0 is a value, null is unrecognized, ledger-like nested data is ignored.
  assert.deepEqual([zeroVat.vat, zeroVat.taxableSupply, zeroVat.exempt, zeroVat.total, zeroVat.expenseAmount], [0, 0, 16000, 16000, 16000])
  assert.equal(zeroVat.missing.length, 0)
  assert.deepEqual([missingVat.total, missingVat.vat, missingVat.taxableSupply, missingVat.exempt, missingVat.expenseAmount], [16000, null, null, null, null])
  assert.deepEqual([...missingVat.missing].sort(), ['exempt', 'taxableSupply', 'vat'])
  assert.deepEqual([missingTotal.total, missingTotal.vat, missingTotal.taxableSupply, missingTotal.exempt, missingTotal.expenseAmount], [null, 1000, 10000, null, null])
  assert.deepEqual([...missingTotal.missing].sort(), ['exempt', 'total'])
  assert.equal(missingTotal.taxableSupply, 10000, 'erp.taxableSupply 999 must not replace OCR output')
  assert.equal(missingVat.vat, null, 'erp.vat 999 must not replace unread OCR output')

  // 2) Save via the actual authenticated HTTP API.
  const stored = new Map()
  for (const obs of [zeroVat, missingVat, missingTotal]) {
    const response = await client('/receipts', jsonPost(receiptInput(obs)))
    assert.equal(response.status, 201)
    const { receipt } = await response.json()
    assert.equal(receipt.merchantName, obs.merchantName)
    assert.equal(receipt.vat, obs.vat)
    assert.equal(receipt.taxableSupply, obs.taxableSupply)
    assert.equal(receipt.exempt, obs.exempt)
    assert.equal(receipt.total, obs.total)
    assert.equal(receipt.expenseAmount, obs.expenseAmount)
    assert.equal(receipt.approvalNo, obs.approvalNo)
    stored.set(obs.merchantName, receipt)
  }

  // 3) Saved values and monthly summary distinguish actual zero from missing amounts.
  const list = await (await client('/receipts?month=2026-12')).json()
  assert.equal(list.count, 3)
  for (const item of list.items) {
    const obs = [zeroVat, missingVat, missingTotal].find((o) => o.merchantName === item.merchantName)
    assert.equal(item.vat, obs.vat)
    assert.equal(item.expenseAmount, obs.expenseAmount)
  }
  const summary = await (await client('/summary?month=2026-12')).json()
  assert.deepEqual(summary.total, {
    receiptCount: 3,
    totalAmount: 32000,
    expenseAmount: 16000,
    missingTotalCount: 1,
    missingExpenseCount: 2,
  })

  // 4) Regular XLSX reopen.
  const regularResponse = await client('/exports/receipts.xlsx?month=2026-12')
  assert.equal(regularResponse.status, 200)
  const regularBytes = Buffer.from(await regularResponse.arrayBuffer())
  const regular = readXlsx(regularBytes)
  assert.deepEqual(regular.sheets.map((sheet) => sheet.name), ['요약', '영수증'])
  const summaryRows = regular.sheets.find((sheet) => sheet.name === '요약').rows
  const totalRow = summaryRows.find((row) => val(row,0) === '전체')
  assert.deepEqual([val(totalRow,1), val(totalRow,5), val(totalRow,6), val(totalRow,7), val(totalRow,8)], [3, 32000, 16000, 1, 2])
  const receiptSheet = regular.sheets.find((sheet) => sheet.name === '영수증')
  assert.deepEqual(receiptSheet.rows[0].map((cell) => cell.value), [
    '영수증ID', '승인일', '가맹점명', '사업자번호', '승인번호', '총액', '과세 공급가액', '면세 금액', '부가세',
    '비용처리 금액', '사번', '사원명', '부서', '프로젝트ID', '동반인원', '계정과목', '세부계정', '이미지파일',
  ])
  const regularBy = new Map(receiptSheet.rows.slice(1).map((row) => [val(row,2), row]))
  const rZero = regularBy.get(zeroVat.merchantName)
  const rMissVat = regularBy.get(missingVat.merchantName)
  const rMissTotal = regularBy.get(missingTotal.merchantName)
  assert.deepEqual([val(rZero,4), val(rZero,5), val(rZero,6), val(rZero,7), val(rZero,8), val(rZero,9)], ['00001001', 16000, 0, 16000, 0, 16000])
  assert.deepEqual([val(rMissVat,4), val(rMissVat,5), val(rMissVat,6), val(rMissVat,7), val(rMissVat,8), val(rMissVat,9)], ['00002002', 16000, null, null, null, null])
  assert.deepEqual([val(rMissTotal,4), val(rMissTotal,5), val(rMissTotal,6), val(rMissTotal,7), val(rMissTotal,8), val(rMissTotal,9)], ['00003003', null, 10000, null, 1000, null])

  // 5) Mobile 26-column + detail XLSX reopen.
  const mobileResponse = await client('/exports/receipts-mobile-draft.xlsx?month=2026-12')
  assert.equal(mobileResponse.status, 200)
  assert.equal(mobileResponse.headers.get('x-mobile-mapping-version'), 'mapping-2026-12-19-v3')
  const mobileBytes = Buffer.from(await mobileResponse.arrayBuffer())
  const mobile = readXlsx(mobileBytes)
  assert.deepEqual(mobile.sheets.map((sheet) => sheet.name), ['모바일입력_초안', '매핑상태', '상세'])
  const mainRows = mobile.sheets.find((sheet) => sheet.name === '모바일입력_초안').rows
  const detailRows = mobile.sheets.find((sheet) => sheet.name === '상세').rows
  assert.equal(mainRows.length, 4)
  assert.equal(detailRows.length, 4)
  const mainBy = new Map(mainRows.slice(1).map((row) => [val(row,6), row]))
  const detailBy = new Map(detailRows.slice(1).map((row) => [val(row,3), row]))
  const mZero = mainBy.get(zeroVat.merchantName)
  const mMissVat = mainBy.get(missingVat.merchantName)
  const mMissTotal = mainBy.get(missingTotal.merchantName)
  const dZero = detailBy.get(zeroVat.merchantName)
  const dMissVat = detailBy.get(missingVat.merchantName)
  const dMissTotal = detailBy.get(missingTotal.merchantName)
  // A=D 승인번호, D=3; J=9 / P=15 total; K=10 vat; Q=16 taxableSupply.
  assert.deepEqual([val(mZero,3), val(mZero,9), val(mZero,10), val(mZero,15), val(mZero,16)], ['00001001', 16000, 0, 16000, 0])
  assert.equal(typeOf(mZero,10), 'number')
  assert.deepEqual([val(mMissVat,3), val(mMissVat,9), val(mMissVat,10), val(mMissVat,15), val(mMissVat,16)], ['00002002', 16000, null, 16000, null])
  assert.equal(typeOf(mMissVat,10), 'empty')
  assert.deepEqual([val(mMissTotal,3), val(mMissTotal,9), val(mMissTotal,10), val(mMissTotal,15), val(mMissTotal,16)], ['00003003', null, 1000, null, 10000])
  // Detail: 총액=11, 부가세=12, 과세 공급가액=13, 면세 금액=14, 비용처리 금액=15.
  assert.deepEqual([11, 12, 13, 14, 15].map((i) => val(dZero, i)), [16000, 0, 0, 16000, 16000])
  assert.deepEqual([11, 12, 13, 14, 15].map((i) => val(dMissVat, i)), [16000, null, null, null, null])
  assert.deepEqual([11, 12, 13, 14, 15].map((i) => val(dMissTotal, i)), [null, 1000, 10000, null, null])
  assert.equal(val(dZero,0), stored.get(zeroVat.merchantName).id)
  assert.equal(val(dMissVat,0), stored.get(missingVat.merchantName).id)

  // 6) Independent openpyxl reopen for the actual downloaded bytes.
  const python = join(homedir(), '.cache', 'codex-runtimes', 'codex-primary-runtime', 'dependencies', 'python', 'python.exe')
  await t.test('openpyxl로 실제 다운로드 파일의 0과 빈칸을 교차 확인한다', (st) => {
    if (!existsSync(python)) return st.skip('bundled Python/openpyxl runtime is unavailable')
    const regularPath = join(dataDir, 'ocr-regular.xlsx')
    const mobilePath = join(dataDir, 'ocr-mobile.xlsx')
    writeFileSync(regularPath, regularBytes)
    writeFileSync(mobilePath, mobileBytes)
    const script = [
      'import json, sys, openpyxl',
      'regular = openpyxl.load_workbook(sys.argv[1], data_only=True)["영수증"]',
      'mobile = openpyxl.load_workbook(sys.argv[2], data_only=True)',
      'def rows(ws): return [list(r) for r in ws.iter_rows(values_only=True)]',
      'print(json.dumps({"regular": rows(regular), "main": rows(mobile["모바일입력_초안"]), "detail": rows(mobile["상세"])}, ensure_ascii=False))',
    ].join('\n')
    const out = JSON.parse(execFileSync(python, ['-c', script, regularPath, mobilePath], {
      encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    }))
    const regBy = new Map(out.regular.slice(1).map((row) => [row[2], row]))
    assert.equal(regBy.get(zeroVat.merchantName)[8], 0)
    assert.equal(regBy.get(zeroVat.merchantName)[9], 16000)
    assert.equal(regBy.get(missingVat.merchantName)[8], null)
    assert.equal(regBy.get(missingVat.merchantName)[9], null)
    assert.equal(regBy.get(missingTotal.merchantName)[5], null)
    assert.equal(regBy.get(missingTotal.merchantName)[8], 1000)
    const mobBy = new Map(out.main.slice(1).map((row) => [row[6], row]))
    const detBy = new Map(out.detail.slice(1).map((row) => [row[3], row]))
    assert.equal(mobBy.get(zeroVat.merchantName)[10], 0)
    assert.equal(mobBy.get(zeroVat.merchantName)[16], 0)
    assert.equal(mobBy.get(missingVat.merchantName)[10], null)
    assert.equal(mobBy.get(missingVat.merchantName)[16], null)
    assert.equal(mobBy.get(missingTotal.merchantName)[9], null)
    assert.equal(mobBy.get(missingTotal.merchantName)[10], 1000)
    assert.equal(mobBy.get(missingTotal.merchantName)[16], 10000)
    assert.deepEqual(detBy.get(zeroVat.merchantName).slice(12, 16), [0, 0, 16000, 16000])
    assert.deepEqual(detBy.get(missingVat.merchantName).slice(12, 16), [null, null, null, null])
    assert.deepEqual(detBy.get(missingTotal.merchantName).slice(12, 16), [1000, 10000, null, null])
  })
})
