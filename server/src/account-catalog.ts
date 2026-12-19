import type { Account, LookupCatalog } from './lookup.ts'
import { readXlsx, XlsxReadError, type XlsxCell, type XlsxSheet, type XlsxWorkbook } from './xlsx-reader.ts'

// 계정과목·세목 매핑표에는 공식 코드가 없다. 표시 이름을 그대로 안정적인 id로 쓰고,
// 세목 id에는 상위 계정을 포함해 다른 계정 아래 같은 세목명과 충돌하지 않게 한다.
const SUB_ACCOUNT_SEPARATOR = '>'
const PAIR_KEY_SEPARATOR = '\u0000'
const EXCLUDED_ACCOUNT_KEYWORDS = ['부가세', '미지급금'] as const
const EXCLUDED_SHEET_MARKERS = ['수정후', '정답', '교정후', 'corrected', 'answerkey'] as const

function compact(value: string): string {
  return value.normalize('NFKC').replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase()
}

function normalizeLabel(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim()
}

/**
 * 전표/전표 상세, 수정 후·정답·교정 후 시트처럼 매핑표가 아닌 시트를 readXlsx 단계에서 거른다.
 * 수정 후 등 제외 표지가 하나라도 있으면 매핑이라는 글자가 있어도 읽지 않는다.
 */
function isAccountMappingSheetName(name: string): boolean {
  const normalized = compact(name)
  if (!normalized) return false
  if (EXCLUDED_SHEET_MARKERS.some((marker) => normalized.includes(marker))) return false
  return normalized.includes('계정과목') && normalized.includes('세목') && normalized.includes('매핑')
}

function isExcludedAccountName(name: string): boolean {
  const normalized = compact(name)
  return EXCLUDED_ACCOUNT_KEYWORDS.some((keyword) => normalized.includes(keyword))
}

/**
 * readXlsx는 includeSheet가 호출된 시트 수와 그중 선택된 시트 수를 알려주지 않는다.
 * 대신 필터 콜백에서 센다. 워크북 XML의 시트 목록까지 읽혔다면 seenSheets > 0이고,
 * 매핑표가 하나도 없으면 matchedSheets === 0인 채로 "읽을 수 있는 시트 없음" 오류가 난다.
 * 이 경우에만 매핑표 없는 정상 XLSX로 보고 base만 유지한다.
 * seenSheets === 0(ZIP 손상, workbook.xml·시트 목록 없음)이거나 매핑 시트를 선택했는데
 * 읽기/파싱에 실패한 경우(matchedSheets > 0)에는 XlsxReadError를 그대로 전파한다.
 */
function readMappingWorkbook(bytes: Buffer): XlsxWorkbook | null {
  let seenSheets = 0
  let matchedSheets = 0
  try {
    return readXlsx(bytes, (name) => {
      seenSheets += 1
      const matched = isAccountMappingSheetName(name)
      if (matched) matchedSheets += 1
      return matched
    })
  } catch (error) {
    if (!(error instanceof XlsxReadError)) throw error
    if (seenSheets > 0 && matchedSheets === 0) return null
    throw error
  }
}

function cellLabel(cell: XlsxCell | undefined): string {
  if (!cell || typeof cell.value !== 'string') return ''
  return normalizeLabel(cell.value)
}

function looksLikeHeaderRow(accountLabel: string, subAccountLabel: string): boolean {
  const account = compact(accountLabel)
  const subAccount = compact(subAccountLabel)
  return (
    account === '계정' ||
    account.startsWith('계정과목') ||
    subAccount === '세목' ||
    subAccount.startsWith('계정세목')
  )
}

/**
 * 첫 데이터 행의 위치를 찾는다. 앞쪽 빈 행은 건너뛰고, 첫 비어 있지 않은 행이
 * 헤더(예: 계정과목 / 계정세목)이면 그다음 행부터 읽는다. 헤더가 없으면 첫 행부터 읽는다.
 */
function dataStartIndex(rows: XlsxCell[][]): number {
  const limit = Math.min(rows.length, 10)
  for (let index = 0; index < limit; index += 1) {
    const row = rows[index] ?? []
    const accountLabel = cellLabel(row[0])
    const subAccountLabel = cellLabel(row[1])
    if (!accountLabel && !subAccountLabel) continue
    return looksLikeHeaderRow(accountLabel, subAccountLabel) ? index + 1 : index
  }
  return limit
}

function subAccountId(accountId: string, subAccountName: string): string {
  return `${accountId}${SUB_ACCOUNT_SEPARATOR}${subAccountName}`
}

function pairKey(account: string, subAccount: string): string {
  return `${account}${PAIR_KEY_SEPARATOR}${subAccount}`
}

function cloneAccount(account: Account): Account {
  return {
    account: account.account,
    name: account.name,
    subAccounts: account.subAccounts.map((sub) => ({ subAccount: sub.subAccount, name: sub.name })),
  }
}

/**
 * A열(계정과목)을 forward-fill 하고 B열(계정세목)을 그 계정 아래 세목으로 붙인다.
 * - A가 있는 행: 현재 계정을 새 A로 바꾼다. 비용 목적 외 계정이면 아래 B-only 행까지 제외한다.
 * - A가 비고 B만 있는 행: 직전 계정이 유효하면 그 계정에 세목을 추가한다.
 * - 완전히 빈 행, 숫자/불리언 셀, 같은 계정 아래 같은 세목 중복은 건너뛴다.
 * - 다른 계정 아래의 같은 세목명은 서로 다른 id이므로 둘 다 유지한다.
 */
function readAccountsFromSheet(sheet: XlsxSheet): Account[] {
  const accounts = new Map<string, Account>()
  let currentAccountId: string | null = null
  let currentExcluded = false

  for (let index = dataStartIndex(sheet.rows); index < sheet.rows.length; index += 1) {
    const row = sheet.rows[index] ?? []
    const accountLabel = cellLabel(row[0])
    const subAccountLabel = cellLabel(row[1])
    if (!accountLabel && !subAccountLabel) continue

    if (accountLabel) {
      currentAccountId = accountLabel
      currentExcluded = isExcludedAccountName(accountLabel)
      if (currentExcluded) continue
      if (!accounts.has(accountLabel)) {
        accounts.set(accountLabel, { account: accountLabel, name: accountLabel, subAccounts: [] })
      }
    }

    if (!subAccountLabel || !currentAccountId || currentExcluded) continue
    const account = accounts.get(currentAccountId)
    if (!account) continue
    if (account.subAccounts.some((sub) => sub.name === subAccountLabel)) continue
    account.subAccounts.push({
      subAccount: subAccountId(currentAccountId, subAccountLabel),
      name: subAccountLabel,
    })
  }

  return [...accounts.values()]
}

// 원본 N·O열에서 실제 확인한 이름만 사용한다. 접두사만 보고 새 계정을 추정하지 않는다.
function expenseCategories(bytes: Buffer) {
  const verified = new Map<string, '판관' | '제조' | null>()
  let source: XlsxWorkbook
  try {
    source = readXlsx(bytes, name => {
      const key = compact(name)
      return key.includes('전표조회') && key.includes('수정전') &&
        !EXCLUDED_SHEET_MARKERS.some(x => key.includes(x))
    })
  } catch (error) {
    if (!(error instanceof XlsxReadError)) throw error
    return verified
  }
  for (const {rows} of source.sheets) {
    const header = rows.findIndex(r => cellLabel(r[13]) === '비용구분' && cellLabel(r[14]) === '계정과목')
    if (header < 0) continue
    for (const row of rows.slice(header+1)) {
      const name = cellLabel(row[14])
      const value = cellLabel(row[13])
      const expected = name.startsWith('(판)') ? '판관' : name.startsWith('(제)') ? '제조' : null
      if (expected && verified.get(name) !== null) verified.set(name, value === expected ? expected : null)
    }
  }
  return verified
}

export function withWorkbookAccounts(base: LookupCatalog, bytes: Buffer): LookupCatalog {
  const workbook = readMappingWorkbook(bytes)
  const accounts: Account[] = base.listAccounts().map(cloneAccount)
  const byAccount = new Map<string, Account>(accounts.map((account) => [account.account, account]))
  const workbookPairs = new Set<string>()

  if (workbook) {
    for (const sheet of workbook.sheets) {
      for (const parsed of readAccountsFromSheet(sheet)) {
        const existing = byAccount.get(parsed.account)
        if (!existing) {
          const created = cloneAccount(parsed)
          accounts.push(created)
          byAccount.set(created.account, created)
          for (const sub of created.subAccounts) workbookPairs.add(pairKey(created.account, sub.subAccount))
          continue
        }
        // 기존 합성 계정과 id가 겹치면 기존 항목의 이름은 유지하고, 없는 세목만 뒤에 붙인다.
        for (const sub of parsed.subAccounts) {
          if (!existing.subAccounts.some((candidate) => candidate.subAccount === sub.subAccount)) {
            existing.subAccounts.push({ ...sub })
          }
          workbookPairs.add(pairKey(existing.account, sub.subAccount))
        }
      }
    }
  }

  const categories = workbook ? expenseCategories(bytes) : new Map<string, null>()
  return {
    source: base.source,
    confirmedExpenseCategory(account) {
      const name = byAccount.get(account)?.name
      return name ? categories.get(name) ?? null : null
    },
    listEmployees(query) {
      return base.listEmployees(query)
    },
    listProjects(query) {
      return base.listProjects(query)
    },
    listAccounts() {
      return accounts.map(cloneAccount)
    },
    findEmployee(employeeNo) {
      return base.findEmployee(employeeNo)
    },
    findProject(projectId) {
      return base.findProject(projectId)
    },
    hasAccount(account, subAccount) {
      if (base.hasAccount(account, subAccount)) return true
      return workbookPairs.has(pairKey(account, subAccount))
    },
  }
}
