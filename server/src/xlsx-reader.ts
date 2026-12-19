import { crc32, inflateRawSync } from 'node:zlib'

export type XlsxCellType = 'empty' | 'string' | 'number' | 'boolean' | 'date' | 'error'

export type XlsxCell = {
  value: string | number | boolean | null
  type: XlsxCellType
  raw: string | null
  styleIndex: number | null
}

export type XlsxSheet = {
  name: string
  hidden: boolean
  rows: XlsxCell[][]
}

export type XlsxWorkbook = {
  sheets: XlsxSheet[]
  date1904: boolean
}

export class XlsxReadError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'XlsxReadError'
    this.code = code
  }
}

type ZipRecord = { name: string; data: Buffer }
const MAX_ENTRY_BYTES = 64 * 1024 * 1024
const MAX_TOTAL_BYTES = 128 * 1024 * 1024
const MAX_ROWS = 200_000
const MAX_COLUMNS = 1_024
const XML_NS = '(?:[A-Za-z_][A-Za-z0-9_.-]*:)?'

function emptyCell(): XlsxCell {
  return { value: null, type: 'empty', raw: null, styleIndex: null }
}

function decodeXml(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (whole, entity: string) => {
    if (entity === 'amp') return '&'
    if (entity === 'lt') return '<'
    if (entity === 'gt') return '>'
    if (entity === 'quot') return '"'
    if (entity === 'apos') return "'"
    if (entity.startsWith('#x')) {
      const point = Number.parseInt(entity.slice(2), 16)
      return Number.isInteger(point) && point >= 0 && point <= 0x10ffff ? String.fromCodePoint(point) : whole
    }
    if (entity.startsWith('#')) {
      const point = Number.parseInt(entity.slice(1), 10)
      return Number.isInteger(point) && point >= 0 && point <= 0x10ffff ? String.fromCodePoint(point) : whole
    }
    return whole
  })
}

function attributes(source: string): Record<string, string> {
  const result: Record<string, string> = {}
  const pattern = /([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  for (const match of source.matchAll(pattern)) {
    result[match[1]] = decodeXml(match[2] ?? match[3] ?? '')
  }
  return result
}

function readZip(buffer: Buffer): Map<string, ZipRecord> {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new XlsxReadError('INVALID_XLSX', 'XLSX 파일이 ZIP 컨테이너로 열리지 않습니다.')
  }
  let end = -1
  const earliest = Math.max(0, buffer.length - 65_557)
  for (let offset = buffer.length - 22; offset >= earliest; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      end = offset
      break
    }
  }
  if (end < 0) throw new XlsxReadError('INVALID_XLSX', 'XLSX ZIP 중앙 디렉터리를 찾을 수 없습니다.')
  const entryCount = buffer.readUInt16LE(end + 10)
  const directorySize = buffer.readUInt32LE(end + 12)
  const directoryOffset = buffer.readUInt32LE(end + 16)
  if (entryCount === 0xffff || directoryOffset === 0xffffffff || directorySize === 0xffffffff) {
    throw new XlsxReadError('UNSUPPORTED_ZIP64', 'ZIP64 XLSX 파일은 현재 지원하지 않습니다.')
  }
  if (directoryOffset + directorySize > buffer.length) {
    throw new XlsxReadError('INVALID_XLSX', 'XLSX ZIP 중앙 디렉터리 범위가 올바르지 않습니다.')
  }

  const records = new Map<string, ZipRecord>()
  let totalBytes = 0
  let offset = directoryOffset
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new XlsxReadError('INVALID_XLSX', 'XLSX ZIP 중앙 디렉터리 항목이 손상되었습니다.')
    }
    const flags = buffer.readUInt16LE(offset + 8)
    const method = buffer.readUInt16LE(offset + 10)
    const expectedCrc = buffer.readUInt32LE(offset + 16)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const uncompressedSize = buffer.readUInt32LE(offset + 24)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    const nameBytes = buffer.subarray(offset + 46, offset + 46 + nameLength)
    const name = nameBytes.toString(flags & 0x0800 ? 'utf8' : 'latin1').replaceAll('\\', '/')
    offset += 46 + nameLength + extraLength + commentLength

    if (name.endsWith('/')) continue
    if (flags & 0x0001) throw new XlsxReadError('ENCRYPTED_XLSX', '암호로 보호된 XLSX 파일은 지원하지 않습니다.')
    if (method !== 0 && method !== 8) {
      throw new XlsxReadError('UNSUPPORTED_COMPRESSION', `지원하지 않는 XLSX ZIP 압축 방식입니다: ${method}`)
    }
    if (uncompressedSize > MAX_ENTRY_BYTES) {
      throw new XlsxReadError('XLSX_TOO_LARGE', 'XLSX 내부 항목이 허용 크기를 초과했습니다.')
    }
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new XlsxReadError('INVALID_XLSX', 'XLSX ZIP 로컬 헤더가 손상되었습니다.')
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26)
    const localExtraLength = buffer.readUInt16LE(localOffset + 28)
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength
    if (dataOffset + compressedSize > buffer.length) {
      throw new XlsxReadError('INVALID_XLSX', 'XLSX ZIP 압축 데이터 범위가 올바르지 않습니다.')
    }
    const compressed = buffer.subarray(dataOffset, dataOffset + compressedSize)
    let data: Buffer
    try {
      data = method === 0 ? Buffer.from(compressed) : inflateRawSync(compressed)
    } catch {
      throw new XlsxReadError('INVALID_XLSX', 'XLSX ZIP 압축 데이터를 해제할 수 없습니다.')
    }
    if (data.length !== uncompressedSize) {
      throw new XlsxReadError('INVALID_XLSX', 'XLSX ZIP 항목 크기가 헤더와 일치하지 않습니다.')
    }
    if ((crc32(data) >>> 0) !== expectedCrc) {
      throw new XlsxReadError('INVALID_XLSX', 'XLSX ZIP 항목 체크섬이 일치하지 않습니다.')
    }
    totalBytes += data.length
    if (totalBytes > MAX_TOTAL_BYTES) {
      throw new XlsxReadError('XLSX_TOO_LARGE', 'XLSX 압축 해제 용량이 허용 범위를 초과했습니다.')
    }
    records.set(name.replace(/^\/+/, ''), { name, data })
  }
  return records
}

function xmlText(records: Map<string, ZipRecord>, name: string): string | null {
  return records.get(name)?.data.toString('utf8') ?? null
}

function extractTextRuns(fragment: string): string {
  const withoutPhonetic = fragment.replace(
    new RegExp(`<${XML_NS}rPh\\b[^>]*>[\\s\\S]*?<\\/${XML_NS}rPh>`, 'g'),
    '',
  )
  let text = ''
  const pattern = new RegExp(`<${XML_NS}t\\b[^>]*?(?:\\/>|>([\\s\\S]*?)<\\/${XML_NS}t>)`, 'g')
  for (const match of withoutPhonetic.matchAll(pattern)) text += decodeXml(match[1] ?? '')
  return text
}

function parseSharedStrings(xml: string | null): string[] {
  if (!xml) return []
  const values: string[] = []
  const pattern = new RegExp(`<${XML_NS}si\\b[^>]*>([\\s\\S]*?)<\\/${XML_NS}si>`, 'g')
  for (const match of xml.matchAll(pattern)) values.push(extractTextRuns(match[1]))
  return values
}

const BUILTIN_DATE_FORMATS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22,
  27, 28, 29, 30, 31, 32, 33, 34, 35, 36,
  45, 46, 47,
  50, 51, 52, 53, 54, 55, 56, 57, 58,
])

function isDateFormatCode(code: string): boolean {
  const cleaned = code
    .replace(/"[^"]*"/g, '')
    .replace(/\\./g, '')
    .replace(/_./g, '')
    .replace(/\*./g, '')
    .replace(/\[[^\]]*\]/g, '')
  return /[ymdhs]/i.test(cleaned)
}

function parseDateStyles(xml: string | null): Set<number> {
  if (!xml) return new Set()
  const customFormats = new Map<number, string>()
  const numFmtPattern = new RegExp(`<${XML_NS}numFmt\\b([^>]*?)\\/?>`, 'g')
  for (const match of xml.matchAll(numFmtPattern)) {
    const attrs = attributes(match[1])
    const id = Number.parseInt(attrs.numFmtId ?? '', 10)
    if (Number.isInteger(id)) customFormats.set(id, attrs.formatCode ?? '')
  }
  const block = xml.match(new RegExp(`<${XML_NS}cellXfs\\b[^>]*>([\\s\\S]*?)<\\/${XML_NS}cellXfs>`))?.[1]
  if (!block) return new Set()
  const xfPattern = new RegExp(`<${XML_NS}xf\\b([^>]*?)(?:\\/>|>[\\s\\S]*?<\\/${XML_NS}xf>)`, 'g')
  const result = new Set<number>()
  let index = 0
  for (const match of block.matchAll(xfPattern)) {
    const attrs = attributes(match[1])
    const id = Number.parseInt(attrs.numFmtId ?? '0', 10)
    if (BUILTIN_DATE_FORMATS.has(id) || (customFormats.has(id) && isDateFormatCode(customFormats.get(id)!))) {
      result.add(index)
    }
    index += 1
  }
  return result
}

export function excelSerialToIso(serial: number, date1904 = false): string {
  if (!Number.isFinite(serial)) return ''
  const whole = Math.floor(serial)
  const fraction = serial - whole
  if (date1904) {
    const date = new Date(Date.UTC(1904, 0, 1) + whole * 86_400_000 + Math.round(fraction * 86_400_000))
    return fraction === 0 ? date.toISOString().slice(0, 10) : date.toISOString()
  }
  if (whole >= 1 && whole < 60) {
    const date = new Date(Date.UTC(1900, 0, 1) + (whole - 1) * 86_400_000 + Math.round(fraction * 86_400_000))
    return fraction === 0 ? date.toISOString().slice(0, 10) : date.toISOString()
  }
  if (whole === 60 && fraction === 0) return '1900-02-29'
  const date = new Date(Date.UTC(1899, 11, 30) + whole * 86_400_000 + Math.round(fraction * 86_400_000))
  return fraction === 0 ? date.toISOString().slice(0, 10) : date.toISOString()
}

function columnIndex(referenceLetters: string): number {
  if (!/^[A-Z]{1,4}$/i.test(referenceLetters)) return -1
  let result = 0
  for (const character of referenceLetters.toUpperCase()) result = result * 26 + character.charCodeAt(0) - 64
  return result - 1
}

function parseCell(attrs: Record<string, string>, inner: string | undefined, shared: string[], dateStyles: Set<number>, date1904: boolean): XlsxCell {
  const type = attrs.t ?? 'n'
  const styleIndex = attrs.s === undefined ? null : Number.parseInt(attrs.s, 10)
  const rawMatch = inner?.match(new RegExp(`<${XML_NS}v\\b[^>]*>([\\s\\S]*?)<\\/${XML_NS}v>`))
  const raw = rawMatch ? decodeXml(rawMatch[1]) : null
  if (inner === undefined) return { value: null, type: 'empty', raw: null, styleIndex: Number.isInteger(styleIndex) ? styleIndex : null }
  if (type === 'inlineStr') {
    return { value: extractTextRuns(inner), type: 'string', raw: null, styleIndex }
  }
  if (raw === null) return { value: null, type: 'empty', raw: null, styleIndex: Number.isInteger(styleIndex) ? styleIndex : null }
  if (type === 's') {
    const sharedIndex = Number.parseInt(raw, 10)
    if (!Number.isInteger(sharedIndex) || sharedIndex < 0 || sharedIndex >= shared.length) {
      throw new XlsxReadError('INVALID_XLSX', '공유 문자열 인덱스가 올바르지 않습니다.')
    }
    return { value: shared[sharedIndex], type: 'string', raw, styleIndex }
  }
  if (type === 'str') return { value: raw, type: 'string', raw, styleIndex }
  if (type === 'b') return { value: raw === '1' || raw.toLowerCase() === 'true', type: 'boolean', raw, styleIndex }
  if (type === 'e') return { value: raw, type: 'error', raw, styleIndex }
  if (type === 'd') return { value: raw.slice(0, 19), type: 'date', raw, styleIndex }
  const numeric = Number(raw)
  if (!Number.isFinite(numeric)) return { value: raw, type: 'string', raw, styleIndex }
  if (styleIndex !== null && dateStyles.has(styleIndex)) {
    return { value: excelSerialToIso(numeric, date1904), type: 'date', raw, styleIndex }
  }
  return { value: numeric, type: 'number', raw, styleIndex }
}

function parseSheet(xml: string, shared: string[], dateStyles: Set<number>, date1904: boolean): XlsxCell[][] {
  const sheetData = xml.match(new RegExp(`<${XML_NS}sheetData\\b[^>]*>([\\s\\S]*?)<\\/${XML_NS}sheetData>`))?.[1]
  if (!sheetData) return []
  const rows: XlsxCell[][] = []
  const rowPattern = new RegExp(`<${XML_NS}row\\b([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/${XML_NS}row>)`, 'g')
  let lastRow = -1
  for (const rowMatch of sheetData.matchAll(rowPattern)) {
    const rowAttrs = attributes(rowMatch[1])
    const parsedRow = rowAttrs.r ? Number.parseInt(rowAttrs.r, 10) - 1 : lastRow + 1
    if (!Number.isInteger(parsedRow) || parsedRow < 0 || parsedRow >= MAX_ROWS) {
      throw new XlsxReadError('XLSX_ROW_LIMIT', '워크시트 행 번호 또는 행 수가 허용 범위를 벗어났습니다.')
    }
    lastRow = parsedRow
    while (rows.length <= parsedRow) rows.push([])
    const cells: XlsxCell[] = []
    let lastColumn = -1
    const cellPattern = new RegExp(`<${XML_NS}c\\b([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/${XML_NS}c>)`, 'g')
    for (const cellMatch of rowMatch[2]?.matchAll(cellPattern) ?? []) {
      const cellAttrs = attributes(cellMatch[1])
      const letters = (cellAttrs.r ?? '').replace(/\d+$/, '')
      const parsedColumn = letters ? columnIndex(letters) : lastColumn + 1
      if (parsedColumn < 0 || parsedColumn >= MAX_COLUMNS) {
        throw new XlsxReadError('XLSX_COLUMN_LIMIT', '워크시트 열 번호가 허용 범위를 벗어났습니다.')
      }
      lastColumn = parsedColumn
      while (cells.length <= parsedColumn) cells.push(emptyCell())
      cells[parsedColumn] = parseCell(cellAttrs, cellMatch[2], shared, dateStyles, date1904)
    }
    rows[parsedRow] = cells
  }
  return rows
}

function normalizeTarget(target: string): string {
  const parts: string[] = []
  const clean = target.replaceAll('\\', '/').replace(/^\/+/, '')
  for (const part of clean.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return parts.join('/')
}

function relationships(xml: string | null): Map<string, string> {
  const result = new Map<string, string>()
  if (!xml) return result
  const pattern = new RegExp(`<${XML_NS}Relationship\\b([^>]*?)\\/?>`, 'g')
  for (const match of xml.matchAll(pattern)) {
    const attrs = attributes(match[1])
    if (attrs.Id && attrs.Target) result.set(attrs.Id, attrs.Target)
  }
  return result
}

export function readXlsx(buffer: Buffer, includeSheet: (name: string) => boolean = () => true): XlsxWorkbook {
  const records = readZip(buffer)
  const workbookXml = xmlText(records, 'xl/workbook.xml')
  if (!workbookXml) throw new XlsxReadError('INVALID_XLSX', 'XLSX에서 xl/workbook.xml을 찾을 수 없습니다.')
  const shared = parseSharedStrings(xmlText(records, 'xl/sharedStrings.xml'))
  const dateStyles = parseDateStyles(xmlText(records, 'xl/styles.xml'))
  const date1904 = /<(?:[A-Za-z_][\w.-]*:)?workbookPr\b[^>]*\bdate1904\s*=\s*["'](?:1|true)["']/i.test(workbookXml)
  const rels = relationships(xmlText(records, 'xl/_rels/workbook.xml.rels'))
  const sheetList = workbookXml.match(new RegExp(`<${XML_NS}sheets\\b[^>]*>([\\s\\S]*?)<\\/${XML_NS}sheets>`))?.[1]
  if (!sheetList) throw new XlsxReadError('INVALID_XLSX', 'XLSX 워크북에 시트 목록이 없습니다.')

  const sheets: XlsxSheet[] = []
  const sheetPattern = new RegExp(`<${XML_NS}sheet\\b([^>]*?)\\/?>`, 'g')
  let fallbackIndex = 0
  for (const match of sheetList.matchAll(sheetPattern)) {
    fallbackIndex += 1
    const attrs = attributes(match[1])
    const name = attrs.name ?? `Sheet${fallbackIndex}`
    // Do not materialize reference answers as ledger rows, even when they come first.
    if (!includeSheet(name)) continue
    const relId = attrs['r:id'] ?? Object.entries(attrs).find(([key]) => key.endsWith(':id'))?.[1] ?? `rId${fallbackIndex}`
    const target = rels.get(relId)
    const candidate = target
      ? normalizeTarget(target.startsWith('/') || target.toLowerCase().startsWith('xl/') ? target : `xl/${target}`)
      : `xl/worksheets/sheet${fallbackIndex}.xml`
    const xml = xmlText(records, candidate)
    if (!xml) throw new XlsxReadError('INVALID_XLSX', `시트 파일을 찾을 수 없습니다: ${candidate}`)
    sheets.push({
      name,
      hidden: attrs.state === 'hidden' || attrs.state === 'veryHidden',
      rows: parseSheet(xml, shared, dateStyles, date1904),
    })
  }
  if (sheets.length === 0) throw new XlsxReadError('INVALID_XLSX', 'XLSX에 읽을 수 있는 시트가 없습니다.')
  return { sheets, date1904 }
}

export function xlsxCellText(cell: XlsxCell | undefined): string {
  if (!cell || cell.value === null) return ''
  if (typeof cell.value === 'boolean') return cell.value ? 'TRUE' : 'FALSE'
  return String(cell.value)
}
