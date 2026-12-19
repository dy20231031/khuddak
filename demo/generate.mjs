import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {buildXlsx} from '../server/src/xlsx.ts'
import {ERP_LEDGER_COLUMNS, parseErpLedger, readLedgerWorkbook} from '../server/src/erp-ledger.ts'
import {monthNow, voucherOf} from '../web/src/app/api.ts'
import {reconcile} from '../web/src/core/ledger.ts'

const root = resolve(import.meta.dirname, '..')
const out = resolve(root, '../demo-samples')
const paidOn = monthNow() + '-19'
const cases = [
  {merchantName:'예시마트', businessNo:'000-00-10001', approvalNo:'00001234', paidOn,
    taxableSupply:10000, exempt:5000, vat:1000, total:16000},
  {merchantName:'합성문구', businessNo:'000-00-20002', approvalNo:'00005678', paidOn,
    taxableSupply:20000, exempt:2000, vat:2000, total:24000},
]
const vouchers = ['SYN-001','SYN-002']
const png = cases.map((item,i) => '[' + vouchers[i] + '] 합성 영수증 ' + item.merchantName + '.png')
const bundle = '합성 증빙 2건'
const ledger = '합성 ERP 전표 2건.xlsx'
const venv = join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
const interpreter = process.env.KHUDDAK_PYTHON || (existsSync(venv) ? venv : 'python')
function python(script, args, input) {
  const env = {}
  for (const key of ['PATH','SystemRoot','WINDIR','SYSTEMDRIVE','USERPROFILE','HOME','TMP','TEMP','LANG','PYTHONPATH'])
    if (process.env[key]) env[key] = process.env[key]
  const job = spawnSync(interpreter, ['-B','-X','utf8',script,...args],
    {env, input, cwd:root, encoding:'utf8', windowsHide:true, timeout:120000, maxBuffer:2**20})
  if (job.error) throw job.error
  if (job.status !== 0) throw new Error(job.stderr || job.stdout || 'Python 실행을 확인하세요.')
  return job.stdout
}

function erp() {
  const rows = [ERP_LEDGER_COLUMNS.map(c => c.label)]
  for (const [i,r] of cases.entries()) {
    const entries = [
      ['소모품비', r.total-r.vat, null],
      ['부가세대급금', r.vat, null],
      ['미지급금', null, r.total],
    ]
    for (const [line,[account,debit,credit]] of entries.entries()) {
      const values = {A:paidOn, B:vouchers[i], D:'SYN-00'+(i*3+line+1), O:account,
        P:line === 1 ? r.taxableSupply + (i === 0 ? 100 : 0) : null, Q:debit, R:credit,
        V:'시연용 합성 자료', W:r.merchantName, X:r.businessNo, AA:line === 1 ? paidOn : null}
      rows.push(ERP_LEDGER_COLUMNS.map(c => values[c.letter] ?? null))
    }
  }
  return buildXlsx([{name:'전표조회_오류 수정 전(원본)',rows}])
}

function check(label, scans, rows) {
  assert.equal(scans.length, 2)
  for (const [i,expected] of cases.entries())
    for (const [field,value] of Object.entries(expected))
      assert.equal(scans[i][field], value, [label,expected.merchantName,field].join(' · '))
  const results = reconcile(scans, rows)
  assert.deepEqual(results.map(r=>r.status), ['불일치','일치'])
  assert.deepEqual(results[0].recommendations.map(r=>[r.key,r.delta]), [['taxableSupply',100]])
  console.log(label, '· 예시마트 과세 +100원 · 합성문구 일치')
}

function scan(file) {
  const start = performance.now()
  const output = python('vision/worker.py', [file.split('.').pop()], readFileSync(join(out,file)))
  const events = output.trim().split(/\r?\n/).map(line => JSON.parse(line))
  assert.equal(events.at(-1).type,'done')
  const scans = events.filter(e=>e.type==='receipt').map(({receipt})=>({...receipt, file, voucherNo:voucherOf(file)}))
  console.log(file, scans.length+'건', ((performance.now()-start)/1000).toFixed(2)+'초')
  return scans
}

mkdirSync(out, {recursive:true})
const sheets = buildXlsx([{name:'합성 증빙', rows:[['시연용 합성 영수증 두 건']]}])
python('demo/samples.py', [out], JSON.stringify({cases,png,bundle,sheets:sheets.toString('base64')}))
writeFileSync(join(out,ledger), erp())
const parsed = parseErpLedger(readLedgerWorkbook(readFileSync(join(out,ledger))))
assert.equal(parsed.columnsMapped,47)
assert.equal(parsed.rowsParsed,6)
assert.equal(parsed.summary.voucherCount,2)
assert.deepEqual(parsed.issues,[])
check('ERP 재열기', cases, parsed.rows)
console.log(out, paidOn)
if (process.argv.includes('--ocr')) {
  check('PNG', png.flatMap(scan), parsed.rows)
  for (const ext of ['pptx','pdf','xlsx']) check(ext.toUpperCase(),scan(bundle+'.'+ext),parsed.rows)
}
