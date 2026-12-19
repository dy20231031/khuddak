import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ENSWER_SUGGESTIONS, enswerSuggestions } from '../../src/enswer/index.ts'
import {
  ENSWER_DEFAULT_SUGGESTIONS,
  ENSWER_DISABLED_MESSAGE,
  ENSWER_ERROR_MESSAGE,
  enswerErrorMessage,
  enswerInitialSuggestions,
  enswerKindLabel,
  enswerShouldSend,
  normalizeEnswerReply,
} from '../../../web/src/enswer/helpers.ts'

const ROOT = join(import.meta.dirname, '..', '..', '..')
const SERVER_ENSWER_DIR = join(ROOT, 'server', 'src', 'enswer')
const WEB_ENSWER_DIR = join(ROOT, 'web', 'src', 'enswer')

test('13-1. UI 기본 추천은 서버 추천과 같은 원문·순서(사원 4개·관리자 5개)이고 prop이 있으면 prop을 쓴다', () => {
  assert.deepEqual([...ENSWER_DEFAULT_SUGGESTIONS.employee], [...ENSWER_SUGGESTIONS.employee])
  assert.deepEqual([...ENSWER_DEFAULT_SUGGESTIONS.admin], [...ENSWER_SUGGESTIONS.admin])
  assert.deepEqual(enswerInitialSuggestions('employee'), enswerSuggestions({ role: 'employee', employeeNo: '1001' }))
  assert.deepEqual(enswerInitialSuggestions('admin'), enswerSuggestions({ role: 'admin' }))
  assert.equal(enswerInitialSuggestions('employee').length, 4)
  assert.equal(enswerInitialSuggestions('admin').length, 5)
  const custom = ['내가 원하는 질문?', '  두 번째 질문  ']
  assert.deepEqual(enswerInitialSuggestions('employee', custom), ['내가 원하는 질문?', '두 번째 질문'])
  assert.deepEqual(enswerInitialSuggestions('admin', []), [...ENSWER_DEFAULT_SUGGESTIONS.admin])
  assert.deepEqual(enswerInitialSuggestions('admin', undefined), [...ENSWER_DEFAULT_SUGGESTIONS.admin])
  // The returned array is a copy: mutating it must not corrupt later calls.
  const first = enswerInitialSuggestions('admin')
  first.push('mutated')
  assert.equal(enswerInitialSuggestions('admin').length, 5)
})

test('13-2. UI 오류 문구는 원시 예외 메시지를 노출하지 않고 고정 안전 문구를 쓴다', () => {
  const path = join('internal','path','store.sqlite')
  const raw = new Error('SECRET-KEY-123 at ' + path)
  const message = enswerErrorMessage(raw)
  assert.equal(message, ENSWER_ERROR_MESSAGE)
  assert.doesNotMatch(message, /SECRET|internal|sqlite/)
  assert.ok(!message.includes(path))
  assert.doesNotMatch(enswerErrorMessage('boom'), /boom/)
  assert.equal(enswerErrorMessage(null, '   '), ENSWER_ERROR_MESSAGE)
  assert.equal(enswerKindLabel('answer'), '답변')
  assert.equal(enswerKindLabel('clarify'), '되묻기')
  assert.equal(enswerKindLabel('empty'), '자료 없음')
  assert.equal(enswerKindLabel('error'), '오류')
  assert.match(ENSWER_DISABLED_MESSAGE, /사용할 수 없/)
  assert.equal(enswerShouldSend('질문', false, false), true)
  assert.equal(enswerShouldSend('   ', false, false), false)
  assert.equal(enswerShouldSend('질문', true, false), false)
  assert.equal(enswerShouldSend('질문', false, true), false)
})

test('13-3. 응답 정규화: 정상 응답은 보존하고 카드·표·추천의 비정상 항목은 버리며 잘못된 응답은 error로 바꾼다', () => {
  const valid = normalizeEnswerReply({
    kind: 'answer',
    answer: '  합성 답변입니다.  ',
    suggestions: ['후속 질문?', '', '후속 질문?', 7],
    cards: [
      { label: '총 사용 금액', value: '46,000원', hint: '3건', tone: 'positive' },
      { label: '잘못된 카드' },
      { label: '용량', value: '2건', tone: 'unknown' },
    ],
    tables: [
      {
        title: '프로젝트별',
        columns: ['프로젝트', '금액'],
        rows: [
          ['알파', '15,000원'],
          ['미지정', null, 'ignored extra'],
        ],
        note: '합성 메모',
      },
      { title: '열 없음', columns: [], rows: [] },
    ],
  })
  assert.equal(valid.kind, 'answer')
  assert.equal(valid.answer, '합성 답변입니다.')
  assert.deepEqual(valid.suggestions, ['후속 질문?'])
  assert.equal(valid.cards?.length, 2)
  assert.deepEqual(valid.cards?.[0], { label: '총 사용 금액', value: '46,000원', hint: '3건', tone: 'positive' })
  assert.deepEqual(valid.cards?.[1], { label: '용량', value: '2건', tone: 'default' })
  assert.equal(valid.tables?.length, 1)
  assert.equal(valid.tables?.[0].title, '프로젝트별')
  assert.deepEqual(valid.tables?.[0].rows, [
    ['알파', '15,000원'],
    ['미지정', null],
  ])
  assert.equal(valid.tables?.[0].note, '합성 메모')

  for (const garbage of [null, undefined, 'text', 42, [], {}, { kind: 'answer' }, { kind: 'answer', answer: '   ' }]) {
    const fallback = normalizeEnswerReply(garbage)
    assert.equal(fallback.kind, 'error')
    assert.equal(fallback.answer, ENSWER_ERROR_MESSAGE)
    assert.equal(fallback.cards, undefined)
    assert.equal(fallback.tables, undefined)
  }

  const empty = normalizeEnswerReply({ kind: 'empty', answer: '자료가 없어요.' })
  assert.deepEqual(empty, { kind: 'empty', answer: '자료가 없어요.' })
})

test('13-4. TSX 소스 정적 검토: named export·위험 API 부재·외곽 크롬 중복 없음·전체 CSS 스코프', () => {
  const tsx = readFileSync(join(WEB_ENSWER_DIR, 'index.tsx'), 'utf8')
  const helpers = readFileSync(join(WEB_ENSWER_DIR, 'helpers.ts'), 'utf8')
  const css = readFileSync(join(WEB_ENSWER_DIR, 'enswer.css'), 'utf8')

  assert.match(tsx, /export function EnswerChat\(props: EnswerChatProps\): ReactElement/)
  assert.match(tsx, /export type EnswerChatProps = \{/)
  assert.match(tsx, /export default EnswerChat/)
  assert.match(tsx, /export type EnswerUiCard = /)
  assert.match(tsx, /export type EnswerUiReply = /)
  assert.match(tsx, /export type EnswerUiTable = /)
  // Internal UI only: no duplicate outer chrome controls.
  assert.doesNotMatch(tsx, /최소화|새 대화|닫기|플로팅|floating|createPortal/)
  // React text only, no HTML injection, no network/storage.
  assert.doesNotMatch(tsx, /dangerouslySetInnerHTML|innerHTML|eval\s*\(/)

  // Every CSS selector is scoped with the .enswer- prefix and there is no fixed/floating window styling.
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const selectorLines = stripped
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.includes('{'))
    .map((line) => line.slice(0, line.indexOf('{')).trim())
    .filter((selector) => selector.length > 0 && !selector.startsWith('@'))
  assert.ok(selectorLines.length > 20)
  for (const selector of selectorLines) {
    for (const part of selector.split(',')) {
      assert.ok(part.trim().startsWith('.enswer-'), `unscoped CSS selector: ${part}`)
    }
  }
  assert.doesNotMatch(stripped, /position\s*:\s*(fixed|sticky)/)
  assert.match(stripped, /\.enswer-messages\s*\{[^}]*overflow-y\s*:\s*auto/)
  assert.match(stripped, /\.enswer-messages\s*\{[^}]*min-height\s*:\s*0/)
  assert.match(stripped, /\.enswer-table-wrap\s*\{[^}]*overflow-x\s*:\s*auto/)
  assert.match(stripped, /\.enswer-chat\s*\{[^}]*min-height\s*:\s*0/)

  const combinedUi = `${tsx}\n${helpers}`
  for (const pattern of [
    /\bfetch\s*\(/,
    /XMLHttpRequest/,
    /WebSocket/,
    /localStorage/,
    /sessionStorage/,
    /document\.cookie/,
    /indexedDB/,
  ]) {
    assert.doesNotMatch(combinedUi, pattern, `forbidden browser API: ${pattern}`)
  }
})

test('13-5. 서버 엔진 소스는 네트워크·외부 프로세스·파일 저장소 API를 전혀 사용하지 않는다', () => {
  const files = readdirSync(SERVER_ENSWER_DIR).filter((name) => name.endsWith('.ts'))
  assert.ok(files.length >= 6)
  assert.ok(files.includes('types.ts') && files.includes('suggestions.ts') && files.includes('intents.ts'))
  assert.ok(files.includes('analysis.ts') && files.includes('answer.ts') && files.includes('index.ts'))
  const forbidden = [
    /\bfetch\s*\(/,
    /globalThis\.fetch/,
    /XMLHttpRequest/,
    /WebSocket/,
    /child_process/,
    /from\s+['"](?:node:)?(?:http|https|http2|net|tls|dgram|dns)(?:\/[^'"]*)?['"]/,
    /require\s*\(\s*['"](?:node:)?(?:http|https|net|child_process)['"]\s*\)/,
    /localStorage/,
    /sessionStorage/,
    /writeFileSync/,
    /apiKey|API_KEY|Authorization/i,
  ]
  for (const file of files) {
    const source = readFileSync(join(SERVER_ENSWER_DIR, file), 'utf8')
    for (const pattern of forbidden) {
      assert.doesNotMatch(source, pattern, `${file} must not contain ${pattern}`)
    }
  }
  const index = readFileSync(join(SERVER_ENSWER_DIR, 'index.ts'), 'utf8')
  for (const exported of [
    'EnswerRole',
    'EnswerScope',
    'EnswerWorkflowState',
    'EnswerReceipt',
    'EnswerProject',
    'EnswerEmployee',
    'EnswerFilters',
    'EnswerErpSummary',
    'EnswerDataAccess',
    'EnswerTableCell',
    'EnswerTable',
    'EnswerSummaryCard',
    'EnswerContext',
    'EnswerReply',
    'EnswerAnswerProvider',
    'EnswerAnswerContext',
    'askEnswer',
    'enswerSuggestions',
    'isEnswerEnabled',
    'createEnswer',
  ]) {
    assert.match(index, new RegExp(`\\b${exported}\\b`), `index.ts must export ${exported}`)
  }
  assert.doesNotMatch(index, /enswoer/i)
})
