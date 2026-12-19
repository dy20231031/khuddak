import test from 'node:test'
import assert from 'node:assert/strict'
import { crc32, inflateRawSync } from 'node:zlib'
import { withWorkbookAccounts } from '../src/account-catalog.ts'
import { createSyntheticLookup } from '../src/lookup.ts'
import { XlsxReadError } from '../src/xlsx-reader.ts'
import { buildXlsx, type CellValue, type SheetSpec } from '../src/xlsx.ts'

const MAPPING_SHEET = '계정과목·세목 및 매핑'
const HEADER: CellValue[] = ['계정과목', '계정세목', '공백', '설명1', '설명2', '설명3']
const CODE_LIKE = /^[A-Z]{2,}[-_]?\d+$/

function mappingBytes(rows: CellValue[][], name = MAPPING_SHEET): Buffer {
  return buildXlsx([{ name, rows: [HEADER, ...rows] }])
}

function addedAccounts(bytes: Buffer) {
  const base = createSyntheticLookup()
  const baseAccounts = base.listAccounts()
  const accounts = withWorkbookAccounts(base, bytes).listAccounts()
  return accounts.slice(baseAccounts.length)
}

type ZipEntry = { name: string; data: Buffer }

function readZipEntries(bytes: Buffer): ZipEntry[] {
  const end = bytes.length - 22
  assert.equal(bytes.readUInt32LE(end), 0x06054b50, 'ZIP end record must exist')
  const count = bytes.readUInt16LE(end + 10)
  let offset = bytes.readUInt32LE(end + 16)
  const entries: ZipEntry[] = []
  for (let index = 0; index < count; index += 1) {
    assert.equal(bytes.readUInt32LE(offset), 0x02014b50)
    const method = bytes.readUInt16LE(offset + 10)
    const compressedSize = bytes.readUInt32LE(offset + 20)
    const nameLength = bytes.readUInt16LE(offset + 28)
    const extraLength = bytes.readUInt16LE(offset + 30)
    const commentLength = bytes.readUInt16LE(offset + 32)
    const localOffset = bytes.readUInt32LE(offset + 42)
    const name = bytes.subarray(offset + 46, offset + 46 + nameLength).toString('utf8')
    offset += 46 + nameLength + extraLength + commentLength
    const localNameLength = bytes.readUInt16LE(localOffset + 26)
    const localExtraLength = bytes.readUInt16LE(localOffset + 28)
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength
    const compressed = bytes.subarray(dataOffset, dataOffset + compressedSize)
    entries.push({ name, data: method === 0 ? Buffer.from(compressed) : inflateRawSync(compressed) })
  }
  return entries
}

function buildStoredZip(entries: ZipEntry[]): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const fileName = Buffer.from(entry.name, 'utf8')
    const checksum = crc32(entry.data) >>> 0
    const dosDate = ((2026 - 1980) << 9) | (12 << 5) | 19
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(dosDate, 12)
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(entry.data.length, 18)
    local.writeUInt32LE(entry.data.length, 22)
    local.writeUInt16LE(fileName.length, 26)
    local.writeUInt16LE(0, 28)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(dosDate, 14)
    central.writeUInt32LE(checksum, 16)
    central.writeUInt32LE(entry.data.length, 20)
    central.writeUInt32LE(entry.data.length, 24)
    central.writeUInt16LE(fileName.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    localParts.push(Buffer.concat([local, fileName, entry.data]))
    centralParts.push(Buffer.concat([central, fileName]))
    offset += 30 + fileName.length + entry.data.length
  }
  const centralDirectory = Buffer.concat(centralParts)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralDirectory.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)
  return Buffer.concat([...localParts, centralDirectory, end])
}

/** buildXlsx가 만든 ZIP에서 특정 항목을 빼고 CRC·디렉터리가 유효한 ZIP으로 다시 묶는다. */
function withoutZipEntry(bytes: Buffer, entryName: string): Buffer {
  const entries = readZipEntries(bytes)
  assert.ok(entries.some((entry) => entry.name === entryName), `${entryName} 항목이 있어야 한다`)
  return buildStoredZip(entries.filter((entry) => entry.name !== entryName))
}

test('A열이 빈 B-only 행은 직전 계정과목으로 forward-fill 된다', () => {
  const bytes = mappingBytes([
    ['여비교통비', '국내출장비'],
    [null, '시내교통비'],
    ['', '택시비'],
    ['복리후생비', '점심대'],
    [null, '간식비'],
    [null, '회식비'],
  ])
  const added = addedAccounts(bytes)
  assert.deepEqual(added, [
    {
      account: '여비교통비',
      name: '여비교통비',
      subAccounts: [
        { subAccount: '여비교통비>국내출장비', name: '국내출장비' },
        { subAccount: '여비교통비>시내교통비', name: '시내교통비' },
        { subAccount: '여비교통비>택시비', name: '택시비' },
      ],
    },
    {
      account: '복리후생비',
      name: '복리후생비',
      subAccounts: [
        { subAccount: '복리후생비>점심대', name: '점심대' },
        { subAccount: '복리후생비>간식비', name: '간식비' },
        { subAccount: '복리후생비>회식비', name: '회식비' },
      ],
    },
  ])
})

test('다른 상위 계정 아래 같은 세목명은 둘 다 유지하고 교차 조합은 false다', () => {
  const lookup = withWorkbookAccounts(
    createSyntheticLookup(),
    mappingBytes([
      ['여비교통비', '기타'],
      ['복리후생비', '기타'],
    ]),
  )
  const accounts = lookup.listAccounts()
  const travel = accounts.find((account) => account.account === '여비교통비')
  const welfare = accounts.find((account) => account.account === '복리후생비')
  assert.ok(travel && welfare)
  assert.equal(travel.subAccounts.length, 1)
  assert.equal(welfare.subAccounts.length, 1)
  assert.equal(travel.subAccounts[0].name, '기타')
  assert.equal(welfare.subAccounts[0].name, '기타')
  assert.notEqual(travel.subAccounts[0].subAccount, welfare.subAccounts[0].subAccount)

  const travelSub = travel.subAccounts[0].subAccount
  const welfareSub = welfare.subAccounts[0].subAccount
  assert.equal(lookup.hasAccount('여비교통비', travelSub), true)
  assert.equal(lookup.hasAccount('복리후생비', welfareSub), true)
  assert.equal(lookup.hasAccount('여비교통비', welfareSub), false)
  assert.equal(lookup.hasAccount('복리후생비', travelSub), false)
  assert.equal(lookup.hasAccount('여비교통비', '기타'), false)
})

test('중복·빈 행·숫자 셀·고아 B-only 행은 건너뛰고 C~F와 공백을 정리한다', () => {
  const bytes = mappingBytes([
    [null, '고아세목'],
    ['소모품비', '사무용품'],
    [null, '사무용품'],
    ['  소모품비  ', ' 사무용품 '],
    [null, ''],
    [null, null],
    [123, 456],
    ['소모품비', 'Ａ４용지'],
    [null, 999],
    [null, '복사용지', '무시C', '무시D', '무시E', '무시F'],
    ['   ', '   '],
    [null, '복사용지'],
  ])
  const added = addedAccounts(bytes)
  assert.deepEqual(added, [
    {
      account: '소모품비',
      name: '소모품비',
      subAccounts: [
        { subAccount: '소모품비>사무용품', name: '사무용품' },
        { subAccount: '소모품비>A4용지', name: 'A4용지' },
        { subAccount: '소모품비>복사용지', name: '복사용지' },
      ],
    },
  ])
})

test('부가세·미지급금 계정과 그 아래 B-only 행은 추가하지 않는다', () => {
  const bytes = mappingBytes([
    ['여비교통비', '기타여비'],
    ['부가세대급금', null],
    [null, '매입부가세세목'],
    [null, '매입부가세세목2'],
    ['미지급금원화-법인카드', null],
    [null, '카드미지급세목'],
    ['복리후생비', '야근식대'],
    ['부가세', '부가세세목'],
    ['미지급금', '미지급금세목'],
    ['부 가 세 대 급 금', '공백변형세목'],
  ])
  const added = addedAccounts(bytes)
  assert.deepEqual(
    added.map((account) => account.account),
    ['여비교통비', '복리후생비'],
  )
  const allSubNames = added.flatMap((account) => account.subAccounts.map((sub) => sub.name))
  assert.deepEqual(allSubNames, ['기타여비', '야근식대'])
  assert.ok(added.every((account) => !/부가세|미지급금/.test(account.name.replace(/\s+/g, ''))))
})

test('수정 후·정답·교정 후·corrected·answerkey 시트와 전표 시트는 읽지 않는다', () => {
  const sheets: SheetSpec[] = [
    { name: '전표조회_오류 수정 후', rows: [HEADER, ['수정후비용', '수정후세목']] },
    { name: '정답', rows: [HEADER, ['정답비용', '정답세목']] },
    { name: '교정 후 계정과목 세목 매핑', rows: [HEADER, ['교정비용', '교정세목']] },
    { name: 'corrected 계정과목 세목 매핑', rows: [HEADER, ['corrected비용', 'corrected세목']] },
    { name: 'answer key 계정과목 세목 매핑', rows: [HEADER, ['answer비용', 'answer세목']] },
    { name: '전표', rows: [HEADER, ['전표비용', '전표세목']] },
    { name: MAPPING_SHEET, rows: [HEADER, ['여비교통비', '택시비']] },
    { name: '전표 상세', rows: [HEADER, ['상세비용', '상세세목']] },
  ]
  const added = addedAccounts(buildXlsx(sheets))
  assert.deepEqual(added, [
    {
      account: '여비교통비',
      name: '여비교통비',
      subAccounts: [{ subAccount: '여비교통비>택시비', name: '택시비' }],
    },
  ])

  const variant = addedAccounts(
    buildXlsx([{ name: '계정과목_세목_매핑', rows: [HEADER, ['교육훈련비', '도서구입비']] }]),
  )
  assert.deepEqual(
    variant.map((account) => account.account),
    ['교육훈련비'],
  )
})

test('기존 합성 계정·사원·프로젝트 조회와 source를 유지하고 반환 목록은 복사본이다', () => {
  const base = createSyntheticLookup()
  const originalAccounts = base.listAccounts()
  const lookup = withWorkbookAccounts(base, mappingBytes([['여비교통비', '택시비']]))

  assert.equal(lookup.source, 'synthetic')
  assert.equal(lookup.source, base.source)

  const accounts = lookup.listAccounts()
  assert.deepEqual(accounts.slice(0, originalAccounts.length), originalAccounts)
  assert.equal(accounts.length, originalAccounts.length + 1)
  assert.deepEqual(accounts[accounts.length - 1].account, '여비교통비')

  assert.equal(lookup.hasAccount('SYN-EXP-01', 'SYN-EXP-01-01'), true)
  assert.equal(lookup.hasAccount('SYN-EXP-01', 'SYN-EXP-01-02'), true)
  assert.equal(lookup.hasAccount('SYN-EXP-01', 'SYN-EXP-02-01'), false)
  assert.equal(lookup.hasAccount('여비교통비', '여비교통비>택시비'), true)
  assert.equal(lookup.hasAccount('여비교통비', '택시비'), false)
  assert.equal(lookup.hasAccount('없는계정', '없는세목'), false)

  for (const query of [undefined, '', '합성', '재무']) {
    assert.deepEqual(lookup.listEmployees(query), base.listEmployees(query))
    assert.deepEqual(lookup.listProjects(query), base.listProjects(query))
  }
  assert.deepEqual(lookup.findEmployee('1001'), base.findEmployee('1001'))
  assert.deepEqual(lookup.findEmployee('a-2002'), base.findEmployee('a-2002'))
  assert.deepEqual(lookup.findProject('SYN-PRJ-001'), base.findProject('SYN-PRJ-001'))
  assert.equal(lookup.findEmployee('없는사번'), null)
  assert.equal(lookup.findProject('없는프로젝트'), null)

  // 반환 목록을 변형해도 내부 상태와 base가 바뀌지 않는다.
  accounts[0].subAccounts.push({ subAccount: '변조', name: '변조' })
  accounts[accounts.length - 1].subAccounts.length = 0
  const second = lookup.listAccounts()
  assert.deepEqual(second.slice(0, originalAccounts.length), originalAccounts)
  assert.equal(second[second.length - 1].subAccounts.length, 1)
  assert.deepEqual(base.listAccounts(), originalAccounts)
})

test('id는 이름 기반으로 결정적이며 공식 코드처럼 보이지 않는다', () => {
  const bytes = mappingBytes([
    ['여비교통비', '국내출장비'],
    [null, '택시비'],
    ['복리후생비', '국내출장비'],
  ])
  const first = addedAccounts(bytes)
  const second = withWorkbookAccounts(createSyntheticLookup(), Buffer.from(bytes)).listAccounts().slice(2)
  assert.deepEqual(first, second)

  for (const account of first) {
    assert.equal(account.account, account.name)
    assert.doesNotMatch(account.account, CODE_LIKE)
    for (const sub of account.subAccounts) {
      assert.equal(sub.subAccount, `${account.account}>${sub.name}`)
      assert.doesNotMatch(sub.subAccount, CODE_LIKE)
      assert.ok(!/^\d+$/.test(sub.subAccount))
    }
  }
})

test('매핑표가 없거나 헤더만 있으면 base 목록만 반환하고 손상된 XLSX는 오류를 전파한다', () => {
  const base = createSyntheticLookup()
  const originalAccounts = base.listAccounts()

  const headerOnly = withWorkbookAccounts(base, buildXlsx([{ name: MAPPING_SHEET, rows: [HEADER] }]))
  assert.deepEqual(headerOnly.listAccounts(), originalAccounts)
  assert.equal(headerOnly.hasAccount('SYN-EXP-01', 'SYN-EXP-01-01'), true)

  const emptySheet = withWorkbookAccounts(base, buildXlsx([{ name: MAPPING_SHEET, rows: [] }]))
  assert.deepEqual(emptySheet.listAccounts(), originalAccounts)

  const noMappingSheet = withWorkbookAccounts(base, buildXlsx([{ name: '전표', rows: [['계정과목', '계정세목'], ['여비교통비', '택시비']] }]))
  assert.deepEqual(noMappingSheet.listAccounts(), originalAccounts)

  assert.throws(
    () => withWorkbookAccounts(base, Buffer.from('not a zip')),
    (error: unknown) => error instanceof XlsxReadError && error.code === 'INVALID_XLSX',
  )
  const truncated = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
  assert.throws(
    () => withWorkbookAccounts(base, truncated),
    (error: unknown) => error instanceof XlsxReadError,
  )
})

test('매핑표가 아닌 시트 XML은 읽지 않고, 매핑 시트 XML을 읽지 못하면 XlsxReadError를 전파한다', () => {
  const base = createSyntheticLookup()
  const originalAccounts = base.listAccounts()

  // 매핑표 이름이 아닌 시트만 있고 그 시트 XML이 빠진 XLSX(다른 ZIP 항목과 CRC는 정상).
  // 매핑표가 없으므로 시트 내용을 읽지 않고 base만 반환해야 한다.
  const voucherOnly = withoutZipEntry(
    buildXlsx([{ name: '전표', rows: [HEADER, ['여비교통비', '택시비']] }]),
    'xl/worksheets/sheet1.xml',
  )
  const noMapping = withWorkbookAccounts(base, voucherOnly)
  assert.deepEqual(noMapping.listAccounts(), originalAccounts)
  assert.equal(noMapping.hasAccount('SYN-EXP-01', 'SYN-EXP-01-01'), true)

  // 매핑표 시트가 선택됐는데 그 XML이 없으면 손상된 매핑표이므로 오류를 전파한다.
  const brokenMapping = withoutZipEntry(
    buildXlsx([{ name: MAPPING_SHEET, rows: [HEADER, ['여비교통비', '택시비']] }]),
    'xl/worksheets/sheet1.xml',
  )
  assert.throws(
    () => withWorkbookAccounts(base, brokenMapping),
    (error: unknown) => error instanceof XlsxReadError && error.code === 'INVALID_XLSX',
  )

  // 매핑표가 아닌 시트의 XML이 없어도 함께 있는 매핑표는 정상적으로 읽는다.
  const mixed = withoutZipEntry(
    buildXlsx([
      { name: '전표', rows: [HEADER, ['전표비용', '전표세목']] },
      { name: MAPPING_SHEET, rows: [HEADER, ['교육훈련비', '도서구입비']] },
    ]),
    'xl/worksheets/sheet1.xml',
  )
  assert.deepEqual(
    addedAccounts(mixed).map((account) => account.account),
    ['교육훈련비'],
  )
})

test('개발용 파일과 같은 80행 분포에서 계정·세목 수와 제외 결과가 기대와 같다', () => {
  const accountNames = ['여비교통비', '복리후생비', '소모품비', '교육훈련비', '운반비', '수선비']
  const rows: CellValue[][] = []
  accountNames.forEach((accountName, index) => {
    // A·B 모두 있는 행: 계정별 3개(첫 행 포함) -> 총 18행
    for (const suffix of ['세목1', '세목2', '세목3']) rows.push([accountName, `${accountName} ${suffix}`])
    // A 공란·B만 있는 행: 계정별 7개 새 세목 -> 앞 3개 계정은 중복 1행씩 더해 총 45행
    for (let number = 1; number <= 7; number += 1) rows.push([null, `${accountName} 추가세목${number}`])
    if (index < 3) rows.push([null, `${accountName} 세목1`])
  })
  // A만 있는 제외 대상 2행 + 그 아래 B-only 15행
  rows.push(['부가세대급금', null])
  for (let number = 1; number <= 10; number += 1) rows.push([null, `매입부가세 세목${number}`])
  rows.push(['미지급금원화-법인카드', null])
  for (let number = 1; number <= 5; number += 1) rows.push([null, `카드미지급 세목${number}`])

  // 표본 분포 확인: 헤더 제외 80행, A 있는 행 20, A 공란·B만 60, A·B 18, A만 2
  assert.equal(rows.length, 80)
  assert.equal(rows.filter((row) => row[0] !== null && row[0] !== '').length, 20)
  assert.equal(rows.filter((row) => row[0] === null && row[1] !== null).length, 60)
  assert.equal(rows.filter((row) => row[0] !== null && row[1] !== null && row[0] !== '' && row[1] !== '').length, 18)
  assert.equal(rows.filter((row) => row[1] === null).length, 2)

  const lookup = withWorkbookAccounts(createSyntheticLookup(), mappingBytes(rows))
  const accounts = lookup.listAccounts()
  assert.equal(accounts.length, 2 + 6) // base 합성 2개 + 매핑표 계정 6개
  const added = accounts.slice(2)
  assert.deepEqual(
    added.map((account) => account.account),
    accountNames,
  )
  for (const account of added) {
    assert.equal(account.subAccounts.length, 10) // A·B 3개 + 새 B-only 7개, 중복 1행 제외
    assert.equal(new Set(account.subAccounts.map((sub) => sub.subAccount)).size, 10)
    assert.equal(account.subAccounts.some((sub) => sub.name === `${account.account} 세목1`), true)
    assert.equal(
      lookup.hasAccount(account.account, `${account.account}>${account.account} 세목1`),
      true,
    )
  }
  assert.equal(added.reduce((sum, account) => sum + account.subAccounts.length, 0), 60)
  assert.equal(added.some((account) => /부가세|미지급금/.test(account.name)), false)
  assert.equal(
    added.some((account) => account.subAccounts.some((sub) => /부가세|미지급|카드/.test(sub.name))),
    false,
  )
})

test('S열은 원장과 매핑표의 명칭·접두사가 모두 일치할 때만 허용한다',()=>{
  const columns=(n:string,o:string)=>[...Array(13).fill(null),n,o]
  const bytes=buildXlsx([
    {name:MAPPING_SHEET,rows:[HEADER,['(제)재료','재료'],['(판)소모','문구'],['(제)없음','기타']]},
    {name:'전표조회_오류 수정 전(원본)',rows:[columns('비용구분','계정과목'),
      columns('제조','(제)재료'),columns('판관','(판)소모'),columns('제조','(판)소모')]},
    {name:'전표조회_오류 수정 후',rows:[columns('비용구분','계정과목'),columns('제조','(제)없음')]},
  ])
  const lookup=withWorkbookAccounts(createSyntheticLookup(),bytes)
  assert.deepEqual(['(제)재료','(판)소모','(제)없음','(판)미등록'].map(a=>lookup.confirmedExpenseCategory?.(a)),
    ['제조',null,null,null])
})
