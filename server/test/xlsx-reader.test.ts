import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildXlsx } from '../src/xlsx.ts'
import { XlsxReadError, excelSerialToIso, readXlsx } from '../src/xlsx-reader.ts'

test('직접 생성한 XLSX를 다시 읽어 인라인 문자열·숫자·음수·특수문자를 보존한다', () => {
  const buffer = buildXlsx([
    { name: '전표', rows: [['항목', '승인번호', '금액'], ['A<&> "합성"', '00001001', 16000], ['음수 조정', '', -250]] },
    { name: '요약', rows: [['건수', 1]] },
  ])
  const workbook = readXlsx(buffer)
  assert.deepEqual(workbook.sheets.map((sheet) => sheet.name), ['전표', '요약'])
  const rows = workbook.sheets[0].rows
  assert.equal(rows[1][0].value, 'A<&> "합성"')
  assert.equal(rows[1][0].type, 'string')
  assert.equal(rows[1][1].value, '00001001')
  assert.equal(rows[1][2].value, 16000)
  assert.equal(rows[1][2].type, 'number')
  assert.equal(rows[2][2].value, -250)
  assert.equal(workbook.sheets[1].rows[0][1].value, 1)
})

test('엑셀 일련번호 날짜를 1900 체계와 실제 달력으로 변환한다', () => {
  assert.equal(excelSerialToIso(1), '1900-01-01')
  assert.equal(excelSerialToIso(61), '1900-03-01')
  const serial = Math.floor((Date.UTC(2026, 11, 19) - Date.UTC(1899, 11, 30)) / 86_400_000)
  assert.equal(excelSerialToIso(serial), '2026-12-19')
})

test('openpyxl이 만든 공유 문자열·날짜 스타일 XLSX를 읽는다', (t) => {
  const python = join(homedir(), '.cache', 'codex-runtimes', 'codex-primary-runtime', 'dependencies', 'python', 'python.exe')
  if (!existsSync(python)) {
    t.skip('bundled Python/openpyxl runtime is unavailable')
    return
  }
  const directory = mkdtempSync(join(tmpdir(), 'khuddak-xlsx-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const output = join(directory, 'openpyxl-fixture.xlsx')
  const script = [
    'import sys',
    'from datetime import datetime',
    'from openpyxl import Workbook',
    'wb=Workbook()',
    'ws=wb.active',
    'ws.title="합성 전표"',
    'ws.append(["회계일","승인번호","금액","비고"])',
    'ws.append([datetime(2026,12,19),"00001001",16000,"A&B <합성>"])',
    'wb.create_sheet("숨김").sheet_state="hidden"',
    'wb.save(sys.argv[1])',
  ].join('\n')
  execFileSync(python, ['-c', script, output], { env: { ...process.env, PYTHONIOENCODING: 'utf-8' } })
  const workbook = readXlsx(readFileSync(output))
  assert.deepEqual(workbook.sheets.map((sheet) => [sheet.name, sheet.hidden]), [['합성 전표', false], ['숨김', true]])
  const row = workbook.sheets[0].rows[1]
  assert.equal(row[0].type, 'date')
  assert.equal(row[0].value, '2026-12-19')
  assert.equal(row[1].value, '00001001')
  assert.equal(row[1].type, 'string')
  assert.equal(row[2].value, 16000)
  assert.equal(row[3].value, 'A&B <합성>')
})

test('XLSX가 아닌 손상된 파일은 구조 오류로 거부한다', () => {
  assert.throws(() => readXlsx(Buffer.from('not a zip')), (error: unknown) => error instanceof XlsxReadError && error.code === 'INVALID_XLSX')
  const truncatedZip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
  assert.throws(() => readXlsx(truncatedZip), (error: unknown) => error instanceof XlsxReadError)
})
