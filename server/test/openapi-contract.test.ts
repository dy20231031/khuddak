import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }
type JsonObject = { [key: string]: JsonValue }

const testDir = dirname(fileURLToPath(import.meta.url))
const serverDir = join(testDir, '..')
const openapiPath = join(serverDir, 'openapi.yaml')
const appPath = join(serverDir, 'src', 'app.ts')
const openapiRaw = readFileSync(openapiPath, 'utf8')
const appSource = readFileSync(appPath, 'utf8')

function normalizeLineEndings(source: string): string {
  return source.replace(/\r\n/g, '\n')
}

const openapiText = normalizeLineEndings(openapiRaw)

// 외부 YAML 패키지 없이 이 계약 문서가 쓰는 YAML 부분집합만 엄격하게 읽는다.
// 매핑, 시퀀스, 중첩 블록, 한 줄 인라인 배열/객체, 단일·이중 따옴표 문자열, 주석을 지원한다.
type YamlLine = { indent: number; content: string; lineNo: number }

function yamlError(lineNo: number, message: string): never {
  throw new Error(`openapi.yaml:${lineNo}: ${message}`)
}

function stripYamlComment(raw: string): string {
  let quote: '"' | "'" | null = null
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]
    if (quote === '"') {
      if (char === '\\') index += 1
      else if (char === '"') quote = null
      continue
    }
    if (quote === "'") {
      if (char === "'") {
        if (raw[index + 1] === "'") index += 1
        else quote = null
      }
      continue
    }
    if (char === '"' || char === "'") quote = char
    else if (char === '#' && (index === 0 || /\s/.test(raw[index - 1]))) return raw.slice(0, index)
  }
  return raw
}

function tokenizeYaml(source: string): YamlLine[] {
  const lines: YamlLine[] = []
  const rawLines = source.replace(/\r\n/g, '\n').split('\n')
  for (let index = 0; index < rawLines.length; index += 1) {
    const lineNo = index + 1
    const raw = rawLines[index]
    if (/^ *\t/.test(raw) || /^\t/.test(raw)) yamlError(lineNo, '들여쓰기에 탭을 쓸 수 없습니다.')
    const withoutComment = stripYamlComment(raw)
    if (!withoutComment.trim()) continue
    const indent = withoutComment.match(/^ */)![0].length
    const content = withoutComment.slice(indent).trimEnd()
    if (content === '---') {
      if (lines.length > 0) yamlError(lineNo, '문서 시작 표시는 맨 앞에만 올 수 있습니다.')
      continue
    }
    if (!content) continue
    lines.push({ indent, content, lineNo })
  }
  return lines
}

function parsePlainScalar(text: string): JsonValue {
  const value = text.trim()
  if (value === '' || value === '~' || value === 'null') return value === '' ? '' : null
  if (value === 'true') return true
  if (value === 'false') return false
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) return Number(value)
  return value
}

function parseYamlSingleQuoted(text: string, offset: number, lineNo: number): { value: string; end: number } {
  let value = ''
  for (let index = offset + 1; index < text.length; index += 1) {
    if (text[index] === "'") {
      if (text[index + 1] === "'") {
        value += "'"
        index += 1
        continue
      }
      return { value, end: index + 1 }
    }
    value += text[index]
  }
  return yamlError(lineNo, '닫히지 않은 단일 따옴표 문자열입니다.')
}

function parseYamlDoubleQuoted(text: string, offset: number, lineNo: number): { value: string; end: number } {
  for (let index = offset + 1; index < text.length; index += 1) {
    if (text[index] === '\\') {
      index += 1
      continue
    }
    if (text[index] === '"') {
      const raw = text.slice(offset, index + 1)
      try {
        return { value: JSON.parse(raw) as string, end: index + 1 }
      } catch {
        yamlError(lineNo, '이중 따옴표 문자열의 이스케이프가 올바르지 않습니다.')
      }
    }
  }
  return yamlError(lineNo, '닫히지 않은 이중 따옴표 문자열입니다.')
}

class YamlFlowReader {
  private readonly text: string
  private readonly lineNo: number
  private position = 0

  constructor(text: string, lineNo: number) {
    this.text = text
    this.lineNo = lineNo
  }

  parseComplete(): JsonValue {
    const value = this.parseValue()
    this.skipWhitespace()
    if (this.position !== this.text.length) yamlError(this.lineNo, `인라인 값 뒤에 해석할 수 없는 문자가 있습니다: ${this.text.slice(this.position)}`)
    return value
  }

  private skipWhitespace() {
    while (this.position < this.text.length && /\s/.test(this.text[this.position])) this.position += 1
  }

  private expect(char: string) {
    this.skipWhitespace()
    if (this.text[this.position] !== char) {
      yamlError(this.lineNo, `인라인 값에 ${char}가 필요합니다: ${this.text.slice(this.position)}`)
    }
    this.position += 1
  }

  private parseValue(): JsonValue {
    this.skipWhitespace()
    const char = this.text[this.position]
    if (char === undefined) yamlError(this.lineNo, '인라인 값이 비어 있습니다.')
    if (char === '[') return this.parseArray()
    if (char === '{') return this.parseObject()
    if (char === "'") {
      const parsed = parseYamlSingleQuoted(this.text, this.position, this.lineNo)
      this.position = parsed.end
      return parsed.value
    }
    if (char === '"') {
      const parsed = parseYamlDoubleQuoted(this.text, this.position, this.lineNo)
      this.position = parsed.end
      return parsed.value
    }
    return this.parsePlain()
  }

  private parsePlain(): JsonValue {
    const start = this.position
    while (this.position < this.text.length && !',]}:'.includes(this.text[this.position])) {
      this.position += 1
    }
    const raw = this.text.slice(start, this.position).trim()
    if (!raw) yamlError(this.lineNo, '인라인 스칼라 값이 비어 있습니다.')
    return parsePlainScalar(raw)
  }

  private parseArray(): JsonValue[] {
    this.expect('[')
    const values: JsonValue[] = []
    this.skipWhitespace()
    if (this.text[this.position] === ']') {
      this.position += 1
      return values
    }
    while (true) {
      values.push(this.parseValue())
      this.skipWhitespace()
      const next = this.text[this.position]
      if (next === ',') {
        this.position += 1
        continue
      }
      if (next === ']') {
        this.position += 1
        return values
      }
      yamlError(this.lineNo, `인라인 배열 구분자가 올바르지 않습니다: ${this.text.slice(this.position)}`)
    }
  }

  private parseFlowKey(): string {
    this.skipWhitespace()
    const char = this.text[this.position]
    if (char === "'") {
      const parsed = parseYamlSingleQuoted(this.text, this.position, this.lineNo)
      this.position = parsed.end
      return parsed.value
    }
    if (char === '"') {
      const parsed = parseYamlDoubleQuoted(this.text, this.position, this.lineNo)
      this.position = parsed.end
      return parsed.value
    }
    const start = this.position
    while (this.position < this.text.length && this.text[this.position] !== ':') this.position += 1
    const key = this.text.slice(start, this.position).trim()
    if (!key) yamlError(this.lineNo, '인라인 객체 키가 비어 있습니다.')
    return key
  }

  private parseObject(): JsonObject {
    this.expect('{')
    const object: JsonObject = {}
    this.skipWhitespace()
    if (this.text[this.position] === '}') {
      this.position += 1
      return object
    }
    while (true) {
      const key = this.parseFlowKey()
      this.expect(':')
      const value = this.parseValue()
      if (Object.hasOwn(object, key)) yamlError(this.lineNo, `중복 키입니다: ${key}`)
      object[key] = value
      this.skipWhitespace()
      const next = this.text[this.position]
      if (next === ',') {
        this.position += 1
        continue
      }
      if (next === '}') {
        this.position += 1
        return object
      }
      yamlError(this.lineNo, `인라인 객체 구분자가 올바르지 않습니다: ${this.text.slice(this.position)}`)
    }
  }
}

function splitYamlMappingPair(content: string, lineNo: number): { key: string; value: string } | null {
  let quote: '"' | "'" | null = null
  let depth = 0
  for (let index = 0; index < content.length; index += 1) {
    const char = content[index]
    if (quote === '"') {
      if (char === '\\') index += 1
      else if (char === '"') quote = null
      continue
    }
    if (quote === "'") {
      if (char === "'") {
        if (content[index + 1] === "'") index += 1
        else quote = null
      }
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === '[' || char === '{') {
      depth += 1
      continue
    }
    if (char === ']' || char === '}') {
      depth -= 1
      continue
    }
    if (char === ':' && depth === 0 && (index === content.length - 1 || /\s/.test(content[index + 1]))) {
      const keyRaw = content.slice(0, index).trim()
      if (!keyRaw) yamlError(lineNo, '매핑 키가 비어 있습니다.')
      let key: string
      if (keyRaw.startsWith("'")) {
        const parsed = parseYamlSingleQuoted(keyRaw, 0, lineNo)
        if (parsed.end !== keyRaw.length) yamlError(lineNo, `매핑 키 뒤에 문자가 있습니다: ${keyRaw}`)
        key = parsed.value
      } else if (keyRaw.startsWith('"')) {
        const parsed = parseYamlDoubleQuoted(keyRaw, 0, lineNo)
        if (parsed.end !== keyRaw.length) yamlError(lineNo, `매핑 키 뒤에 문자가 있습니다: ${keyRaw}`)
        key = parsed.value
      } else {
        key = keyRaw
      }
      return { key, value: content.slice(index + 1).trim() }
    }
  }
  return null
}

function parseYamlInlineValue(text: string, lineNo: number): JsonValue {
  const trimmed = text.trim()
  if (!trimmed) return null
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) return new YamlFlowReader(trimmed, lineNo).parseComplete()
  if (trimmed.startsWith("'")) {
    const parsed = parseYamlSingleQuoted(trimmed, 0, lineNo)
    if (trimmed.slice(parsed.end).trim()) yamlError(lineNo, `따옴표 문자열 뒤에 문자가 있습니다: ${trimmed}`)
    return parsed.value
  }
  if (trimmed.startsWith('"')) {
    const parsed = parseYamlDoubleQuoted(trimmed, 0, lineNo)
    if (trimmed.slice(parsed.end).trim()) yamlError(lineNo, `따옴표 문자열 뒤에 문자가 있습니다: ${trimmed}`)
    return parsed.value
  }
  return parsePlainScalar(trimmed)
}

class MiniYamlParser {
  private readonly lines: YamlLine[]
  private position = 0

  constructor(source: string) {
    this.lines = tokenizeYaml(source)
  }

  parseDocument(): JsonValue {
    if (this.lines.length === 0) throw new Error('openapi.yaml: 빈 YAML 문서입니다.')
    if (this.lines[0].indent !== 0) yamlError(this.lines[0].lineNo, '최상위 키는 들여쓰기 0이어야 합니다.')
    const value = this.parseBlock(0)
    if (this.position !== this.lines.length) {
      const extra = this.lines[this.position]
      yamlError(extra.lineNo, `예상하지 못한 들여쓰기 또는 내용입니다: ${extra.content}`)
    }
    return value
  }

  private isSequenceLine(content: string): boolean {
    return content === '-' || content.startsWith('- ')
  }

  private parseBlock(indent: number): JsonValue {
    const line = this.lines[this.position]
    if (!line || line.indent < indent) return null
    if (this.isSequenceLine(line.content)) return this.parseSequence(indent)
    return this.parseMapping(indent)
  }

  private parsePairValue(pair: { key: string; value: string }, ownerIndent: number, lineNo: number): JsonValue {
    if (pair.value !== '') return parseYamlInlineValue(pair.value, lineNo)
    const next = this.lines[this.position]
    if (next && next.indent > ownerIndent) return this.parseBlock(next.indent)
    return null
  }

  private parseMapping(indent: number): JsonObject {
    const object: JsonObject = {}
    while (this.position < this.lines.length) {
      const line = this.lines[this.position]
      if (line.indent < indent) break
      if (line.indent > indent) yamlError(line.lineNo, `예상하지 못한 들여쓰기입니다: ${line.content}`)
      if (this.isSequenceLine(line.content)) {
        yamlError(line.lineNo, `매핑 위치에 시퀀스 항목이 있습니다: ${line.content}`)
      }
      const pair = splitYamlMappingPair(line.content, line.lineNo)
      if (!pair) yamlError(line.lineNo, `매핑 키: 값 형식이 아닙니다: ${line.content}`)
      this.position += 1
      if (Object.hasOwn(object, pair.key)) yamlError(line.lineNo, `중복 키입니다: ${pair.key}`)
      object[pair.key] = this.parsePairValue(pair, indent, line.lineNo)
    }
    return object
  }

  private parseSequence(indent: number): JsonValue[] {
    const values: JsonValue[] = []
    while (this.position < this.lines.length) {
      const line = this.lines[this.position]
      if (line.indent < indent) break
      if (line.indent > indent) yamlError(line.lineNo, `예상하지 못한 들여쓰기입니다: ${line.content}`)
      if (!this.isSequenceLine(line.content)) break
      if (line.content.startsWith('-') && line.content.length > 1 && line.content[1] !== ' ') {
        yamlError(line.lineNo, `시퀀스 표시 뒤에는 공백이 필요합니다: ${line.content}`)
      }
      const itemIndent = indent + 2
      const remainder = line.content === '-' ? '' : line.content.slice(2).trimStart()
      this.position += 1
      if (!remainder) {
        const next = this.lines[this.position]
        values.push(next && next.indent > indent ? this.parseBlock(next.indent) : null)
        continue
      }
      const firstPair = splitYamlMappingPair(remainder, line.lineNo)
      if (!firstPair) {
        const next = this.lines[this.position]
        if (next && next.indent > indent) yamlError(next.lineNo, '스칼라 시퀀스 항목 아래에 중첩 내용이 있습니다.')
        values.push(parseYamlInlineValue(remainder, line.lineNo))
        continue
      }
      const object: JsonObject = {}
      if (Object.hasOwn(object, firstPair.key)) yamlError(line.lineNo, `중복 키입니다: ${firstPair.key}`)
      object[firstPair.key] = this.parsePairValue(firstPair, itemIndent, line.lineNo)
      while (this.position < this.lines.length && this.lines[this.position].indent > indent) {
        const continuation = this.lines[this.position]
        if (continuation.indent !== itemIndent) {
          yamlError(continuation.lineNo, `시퀀스 매핑의 연속 키 들여쓰기가 올바르지 않습니다: ${continuation.content}`)
        }
        if (this.isSequenceLine(continuation.content)) {
          yamlError(continuation.lineNo, `시퀀스 매핑 위치에 또 다른 시퀀스가 있습니다: ${continuation.content}`)
        }
        const pair = splitYamlMappingPair(continuation.content, continuation.lineNo)
        if (!pair) yamlError(continuation.lineNo, `매핑 키: 값 형식이 아닙니다: ${continuation.content}`)
        this.position += 1
        if (Object.hasOwn(object, pair.key)) yamlError(continuation.lineNo, `중복 키입니다: ${pair.key}`)
        object[pair.key] = this.parsePairValue(pair, itemIndent, continuation.lineNo)
      }
      values.push(object)
    }
    return values
  }
}

function parseYaml(source: string): JsonValue {
  return new MiniYamlParser(source).parseDocument()
}

const document = parseYaml(openapiText)

const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asObject(value: JsonValue | undefined, label: string): JsonObject {
  assert.ok(isObject(value), `${label}은(는) 객체여야 합니다.`)
  return value
}

function asArray(value: JsonValue | undefined, label: string): JsonValue[] {
  assert.ok(Array.isArray(value), `${label}은(는) 배열이어야 합니다.`)
  return value
}

function asString(value: JsonValue | undefined, label: string): string {
  assert.equal(typeof value, 'string', `${label}은(는) 문자열이어야 합니다.`)
  return value as string
}

const api = asObject(document, '문서')
const components = asObject(api.components, 'components')
const schemas = asObject(components.schemas, 'components.schemas')
const paths = asObject(api.paths, 'paths')
const responsesComponents = asObject(components.responses, 'components.responses')

function getSchema(name: string): JsonObject {
  return asObject(schemas[name], `components.schemas.${name}`)
}

function resolveRef(ref: string): JsonValue {
  assert.match(ref, /^#\//, `로컬 $ref만 사용할 수 있습니다: ${ref}`)
  let current: JsonValue = api
  for (const rawSegment of ref.slice(2).split('/')) {
    const segment = rawSegment.replace(/~1/g, '/').replace(/~0/g, '~')
    const container = asObject(current, `${ref} 해석 중`)
    assert.ok(Object.hasOwn(container, segment), `$ref 대상을 찾을 수 없습니다: ${ref}`)
    current = container[segment]
  }
  return current
}

function deref(value: JsonValue | undefined): JsonValue | undefined {
  if (isObject(value) && typeof value.$ref === 'string') return deref(resolveRef(value.$ref))
  return value
}

function requiredOf(schema: JsonObject, label: string): string[] {
  if (schema.required === undefined) return []
  return asArray(schema.required, `${label}.required`).map((item, index) => asString(item, `${label}.required[${index}]`))
}

function assertRequiredExactly(schema: JsonObject, expected: string[], label: string) {
  assert.deepEqual([...requiredOf(schema, label)].sort(), [...expected].sort(), `${label}.required`)
}

function propsOf(schema: JsonObject, label: string): JsonObject {
  return asObject(schema.properties, `${label}.properties`)
}

function typesOf(value: JsonValue | undefined): Set<string> {
  const resolved = deref(value)
  const types = new Set<string>()
  if (!isObject(resolved)) return types
  const type = resolved.type
  if (typeof type === 'string') types.add(type)
  else if (Array.isArray(type)) {
    for (const item of type) types.add(asString(item, 'schema.type 항목'))
  }
  for (const alternativesKey of ['anyOf', 'oneOf'] as const) {
    const alternatives = resolved[alternativesKey]
    if (Array.isArray(alternatives)) {
      for (const alternative of alternatives) {
        for (const item of typesOf(alternative)) types.add(item)
      }
    }
  }
  return types
}

function assertRefersTo(schema: JsonObject, key: string, expectedName: string, label: string) {
  const target = schema[key]
  if (isObject(target) && typeof target.$ref === 'string') {
    assert.equal(target.$ref, `#/components/schemas/${expectedName}`, `${label}.${key}는 ${expectedName}를 참조해야 합니다.`)
    return
  }
  assert.strictEqual(deref(target), getSchema(expectedName), `${label}.${key}는 ${expectedName}를 참조해야 합니다.`)
}

function schemeNameFromRef(ref: string): string {
  assert.match(ref, /^#\/components\/schemas\//, `스키마 참조가 아닙니다: ${ref}`)
  return ref.split('/').at(-1)!
}

function walkJson(value: JsonValue, path: string, visitor: (path: string, value: JsonValue) => void) {
  visitor(path, value)
  if (Array.isArray(value)) {
    value.forEach((item, index) => walkJson(item, `${path}[${index}]`, visitor))
  } else if (isObject(value)) {
    for (const [key, child] of Object.entries(value)) walkJson(child, `${path}.${key}`, visitor)
  }
}

function findMatchingBrace(source: string, openIndex: number): number {
  let depth = 0
  let quote: string | null = null
  for (let index = openIndex; index < source.length; index += 1) {
    const char = source[index]
    if (quote) {
      if (char === '\\') index += 1
      else if (char === quote) quote = null
      continue
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char
      continue
    }
    if (char === '/' && source[index + 1] === '/') {
      const newline = source.indexOf('\n', index)
      if (newline < 0) break
      index = newline
      continue
    }
    if (char === '/' && source[index + 1] === '*') {
      const end = source.indexOf('*/', index + 2)
      if (end < 0) break
      index = end + 1
      continue
    }
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  throw new Error('app.ts 라우트 블록의 닫는 중괄호를 찾지 못했습니다.')
}

function extractAppRoutes(source: string): string[] {
  const routes = new Set<string>()
  for (const match of source.matchAll(/if \(method === '([A-Z]+)' && path === '([^']+)'\)/g)) {
    routes.add(`${match[1]} ${match[2]}`)
  }
  for (const declaration of source.matchAll(/const\s+(\w+)\s*=\s*path\.match\(\/(.+?)\/\)/g)) {
    const variable = declaration[1]
    const rawRegex = declaration[2]
    if (!rawRegex.startsWith('^') || !rawRegex.endsWith('$')) {
      throw new Error(`지원하지 않는 경로 정규식입니다: ${rawRegex}`)
    }
    let path = rawRegex.slice(1, -1).replaceAll('\\/', '/').replace('([^/]+)', '{id}')
    if (/[()[\\\]]/.test(path)) throw new Error(`경로 매개변수 변환이 필요한 정규식입니다: ${rawRegex}`)
    let found = false
    const directPattern = new RegExp(`if \\(method === '([A-Z]+)' && ${variable}\\)`, 'g')
    for (const direct of source.matchAll(directPattern)) {
      routes.add(`${direct[1]} ${path}`)
      found = true
    }
    const blockPattern = new RegExp(`if \\(${variable}\\) \\{`, 'g')
    for (const blockMatch of source.matchAll(blockPattern)) {
      const openIndex = blockMatch.index! + blockMatch[0].length - 1
      const closeIndex = findMatchingBrace(source, openIndex)
      const block = source.slice(openIndex + 1, closeIndex)
      const methodPattern = /if \(method === '([A-Z]+)'\)/g
      for (const methodMatch of block.matchAll(methodPattern)) {
        routes.add(`${methodMatch[1]} ${path}`)
        found = true
      }
    }
    if (!found) throw new Error(`app.ts에서 ${variable} 경로의 메서드를 찾지 못했습니다: ${path}`)
  }
  return [...routes].sort()
}

function docOperations(): string[] {
  const operations: string[] = []
  for (const [path, rawPathItem] of Object.entries(paths)) {
    const pathItem = asObject(rawPathItem, `paths.${path}`)
    for (const method of HTTP_METHODS) {
      if (Object.hasOwn(pathItem, method)) operations.push(`${method.toUpperCase()} ${path}`)
    }
  }
  return operations.sort()
}

function getOperation(routes: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string): JsonObject {
  const pathItem = asObject(paths[path], `paths.${path}`)
  return asObject(pathItem[routes.toLowerCase()], `${routes} ${path}`)
}

function effectiveParameters(path: string, method: string): Map<string, JsonObject> {
  const pathItem = asObject(paths[path], `paths.${path}`)
  const operation = asObject(pathItem[method.toLowerCase()], `${method} ${path}`)
  const parameters = new Map<string, JsonObject>()
  for (const source of [pathItem.parameters, operation.parameters]) {
    if (!Array.isArray(source)) continue
    for (const rawParameter of source) {
      const parameter = asObject(deref(rawParameter), `${method} ${path} parameter`)
      const name = asString(parameter.name, `${method} ${path} parameter.name`)
      const location = asString(parameter.in, `${method} ${path} parameter.in`)
      parameters.set(`${location}:${name}`, parameter)
    }
  }
  return parameters
}

function responseObject(operation: JsonObject, status: string, label: string): JsonObject {
  const responses = asObject(operation.responses, `${label}.responses`)
  assert.ok(Object.hasOwn(responses, status), `${label}에 ${status} 응답이 필요합니다.`)
  return asObject(deref(responses[status]), `${label}.responses.${status}`)
}

function assertErrorEnvelopeResponse(operation: JsonObject, status: string, label: string) {
  const response = responseObject(operation, status, label)
  assert.equal(typeof response.description, 'string')
  assert.ok((response.description as string).length > 0, `${label} ${status} 응답 설명이 비어 있습니다.`)
  const content = asObject(response.content, `${label}.responses.${status}.content`)
  const media = asObject(content['application/json'], `${label}.responses.${status}.content.application/json`)
  assert.strictEqual(deref(media.schema), getSchema('ErrorEnvelope'), `${label} ${status} 오류는 ErrorEnvelope여야 합니다.`)
}

test('YAML 파서는 LF와 CRLF 문서를 같은 계약으로 읽는다', () => {
  assert.equal(/\r(?!\n)/.test(openapiRaw), false, '단독 CR 줄바꿈은 허용하지 않습니다.')
  assert.deepEqual(parseYaml(openapiText.replace(/\n/g, '\r\n')), document)
})

test('openapi.yaml은 OpenAPI 3.1.0 YAML이고 모든 경로·오퍼레이션·오류 응답·태그·매개변수가 계약을 이룬다', () => {
  assert.notEqual(openapiRaw.charCodeAt(0), 0xfeff, 'UTF-8 BOM 없이 저장해야 합니다.')
  assert.equal(/\r(?!\n)/.test(openapiRaw), false, '줄바꿈은 LF 또는 CRLF여야 합니다.')
  assert.throws(() => JSON.parse(openapiText), 'JSON이 아니라 YAML이어야 합니다.')
  assert.match(openapiText, /^openapi: 3\.1\.0$/m)
  assert.equal(api.openapi, '3.1.0')

  const info = asObject(api.info, 'info')
  assert.ok(asString(info.title, 'info.title').trim().length > 0)
  assert.ok(asString(info.version, 'info.version').trim().length > 0)
  assert.equal(typeof info.description, 'string')

  const servers = asArray(api.servers, 'servers')
  assert.ok(servers.length >= 1)
  assert.ok(servers.some((server) => isObject(server) && server.url === 'http://127.0.0.1:8787'), 'servers에 http://127.0.0.1:8787이 있어야 합니다.')

  const tags = asArray(api.tags, 'tags')
  const tagNames = new Set<string>()
  for (const rawTag of tags) {
    const tag = asObject(rawTag, 'tags 항목')
    const name = asString(tag.name, 'tag.name')
    assert.ok(name.length > 0)
    assert.ok(!tagNames.has(name), `중복 태그입니다: ${name}`)
    tagNames.add(name)
    assert.ok(asString(tag.description, `tag ${name}.description`).length > 0)
  }

  const operationIds = new Set<string>()
  const successStatuses = new Set<string>()
  const operations = docOperations()
  assert.ok(operations.length >= 16, '모든 /api 오퍼레이션이 문서화되어야 합니다.')
  for (const operationKey of operations) {
    const [method, path] = operationKey.split(' ') as [string, string]
    assert.match(path, /^\/api(\/|$)/, `경로는 /api 아래여야 합니다: ${path}`)
    const operation = getOperation(method as 'GET' | 'POST' | 'PATCH' | 'DELETE', path)
    const operationId = asString(operation.operationId, `${operationKey}.operationId`)
    assert.ok(operationId.trim().length > 0, `${operationKey}.operationId가 비어 있습니다.`)
    assert.ok(!operationIds.has(operationId), `operationId가 중복됩니다: ${operationId}`)
    operationIds.add(operationId)
    assert.equal(typeof operation.summary, 'string')
    const operationTags = asArray(operation.tags, `${operationKey}.tags`)
    assert.ok(operationTags.length >= 1, `${operationKey}.tags가 비어 있습니다.`)
    for (const rawTag of operationTags) {
      assert.ok(tagNames.has(asString(rawTag, `${operationKey}.tags 항목`)), `${operationKey}가 선언되지 않은 태그를 씁니다.`)
    }

    const responseMap = asObject(operation.responses, `${operationKey}.responses`)
    for (const [status, rawResponse] of Object.entries(responseMap)) {
      assert.match(status, /^(?:[1-5][0-9]{2}|default)$/, `${operationKey} 응답 키가 이상합니다: ${status}`)
      const response = asObject(deref(rawResponse), `${operationKey}.responses.${status}`)
      assert.ok(asString(response.description, `${operationKey}.responses.${status}.description`).length > 0)
      if (/^[45][0-9]{2}$/.test(status)) {
        assertErrorEnvelopeResponse(operation, status, operationKey)
      }
      if (/^2[0-9]{2}$/.test(status)) successStatuses.add(status)
    }

    const pathParameters = [...path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1])
    const declaredPathParameters = new Set<string>()
    for (const parameter of effectiveParameters(path, method).values()) {
      const name = asString(parameter.name, `${operationKey}.parameter.name`)
      const location = asString(parameter.in, `${operationKey}.parameter.in`)
      assert.ok(['query', 'path', 'header', 'cookie'].includes(location), `${operationKey} 매개변수 위치가 이상합니다: ${location}`)
      assert.ok(isObject(deref(parameter.schema)), `${operationKey} ${name} 매개변수에 schema가 필요합니다.`)
      if (location === 'path') {
        assert.equal(parameter.required, true, `${operationKey} 경로 매개변수 ${name}은(는) required: true여야 합니다.`)
        declaredPathParameters.add(name)
      }
    }
    assert.deepEqual([...declaredPathParameters].sort(), [...pathParameters].sort(), `${operationKey} 경로 매개변수 선언`)
  }
  for (const status of ['200', '201', '204']) {
    assert.ok(successStatuses.has(status), `문서에 ${status} 성공 응답이 있어야 합니다.`)
  }
  for (const [name, rawResponse] of Object.entries(responsesComponents)) {
    const response = asObject(rawResponse, `components.responses.${name}`)
    const content = asObject(response.content, `components.responses.${name}.content`)
    const media = asObject(content['application/json'], `components.responses.${name}.content.application/json`)
    assert.strictEqual(
      deref(media.schema),
      getSchema('ErrorEnvelope'),
      `components.responses.${name}도 ErrorEnvelope를 써야 합니다.`,
    )
  }

  const nullableLocations: string[] = []
  walkJson(document, '$', (location, value) => {
    if (isObject(value) && Object.hasOwn(value, 'nullable')) nullableLocations.push(location)
  })
  assert.deepEqual(nullableLocations, [], 'OpenAPI 3.1에서는 nullable 대신 JSON Schema null 타입을 써야 합니다.')

  for (const name of [
    'ReceiptInput', 'Receipt', 'Companion', 'Summary', 'ErpImportRequest', 'ErpCandidate', 'ErpVoucher',
    'ErpLedgerPreview', 'ErrorEnvelope', 'Health', 'Employee', 'Project', 'Account',
  ]) {
    assert.ok(Object.hasOwn(schemas, name), `components.schemas.${name}이 필요합니다.`)
  }
})

test('OpenAPI의 모든 (method, path)는 app.ts의 정적·정규식 라우트와 정확히 일치한다', () => {
  const appRoutes = extractAppRoutes(appSource)
  const documentedRoutes = docOperations()
  assert.deepEqual(documentedRoutes, appRoutes, '문서 경로와 app.ts 라우트가 다릅니다.')
  assert.equal(appRoutes.length, 16, 'app.ts의 /api 오퍼레이션 수가 예상과 다릅니다.')

  const methodComparisons = [...appSource.matchAll(/method === '[A-Z]+'/g)].length
  assert.equal(methodComparisons, appRoutes.length, 'app.ts의 모든 method === 조건이 라우트로 추출되어야 합니다.')
  assert.deepEqual(appRoutes.filter((route) => route.includes('{')), [
    'DELETE /api/receipts/{id}',
    'GET /api/receipts/{id}',
    'GET /api/receipts/{id}/image',
    'PATCH /api/receipts/{id}',
  ])

  const expectedSuccess: Record<string, string> = {
    'GET /api/health': '200',
    'GET /api/lookups/employees': '200',
    'GET /api/lookups/projects': '200',
    'GET /api/lookups/accounts': '200',
    'GET /api/receipts': '200',
    'POST /api/receipts': '201',
    'GET /api/receipts/{id}': '200',
    'PATCH /api/receipts/{id}': '200',
    'DELETE /api/receipts/{id}': '204',
    'GET /api/receipts/{id}/image': '200',
    'GET /api/summary': '200',
    'POST /api/erp/import': '201',
    'GET /api/erp/candidates': '200',
    'POST /api/erp/xlsx/preview': '200',
    'GET /api/exports/receipts-mobile-draft.xlsx': '200',
    'GET /api/exports/receipts.xlsx': '200',
  }
  assert.deepEqual(Object.keys(expectedSuccess).sort(), appRoutes)
  for (const [routeKey, successStatus] of Object.entries(expectedSuccess)) {
    const [method, path] = routeKey.split(' ') as [string, string]
    const operation = getOperation(method as 'GET' | 'POST' | 'PATCH' | 'DELETE', path)
    responseObject(operation, successStatus, routeKey)
  }
})

test('components.schemas가 Receipt·Companion·Summary·Health·Lookup의 필드와 nullable·enum을 실제 구현과 맞춘다', () => {
  const receipt = getSchema('Receipt')
  const receiptProps = propsOf(receipt, 'Receipt')
  assertRequiredExactly(receipt, [
    'id', 'employeeNo', 'employeeNormalized', 'employeeName', 'department', 'merchantName',
    'businessNo', 'businessNoNormalized', 'paidOn', 'approvalNo', 'total', 'taxableSupply',
    'exempt', 'vat', 'expenseAmount', 'purposeAccount', 'purposeSubAccount', 'projectId',
    'companions', 'totalCompanions', 'image', 'createdAt', 'updatedAt',
  ], 'Receipt')
  assert.equal(receipt.additionalProperties, false)

  for (const field of ['approvalNo', 'purposeAccount', 'purposeSubAccount', 'projectId']) {
    const types = typesOf(receiptProps[field])
    assert.ok(types.has('string') && types.has('null'), `Receipt.${field}은(는) 문자열 또는 null이어야 합니다.`)
  }
  const approvalTypes = typesOf(receiptProps.approvalNo)
  assert.equal(approvalTypes.has('number') || approvalTypes.has('integer'), false, 'Receipt.approvalNo는 숫자형을 허용하면 안 됩니다.')
  for (const field of ['total', 'taxableSupply', 'exempt', 'vat', 'expenseAmount']) {
    const fieldSchema = asObject(receiptProps[field], `Receipt.${field}`)
    const types = typesOf(fieldSchema)
    assert.ok(types.has('integer') && types.has('null'), `Receipt.${field}은(는) 정수 또는 null이어야 합니다.`)
    assert.equal(fieldSchema.minimum, 0, `Receipt.${field}.minimum`)
    assert.equal(fieldSchema.maximum, 9007199254740991, `Receipt.${field}.maximum`)
  }
  assert.equal(asObject(receiptProps.expenseAmount, 'Receipt.expenseAmount').description?.includes('total-vat'), true)

  const companions = asObject(receiptProps.companions, 'Receipt.companions')
  assert.equal(companions.type, 'array')
  assertRefersTo(companions, 'items', 'Companion', 'Receipt.companions')
  const totalCompanions = asObject(receiptProps.totalCompanions, 'Receipt.totalCompanions')
  assert.equal(totalCompanions.minimum, 0)
  assert.equal(totalCompanions.maximum, 50)
  const imageTypes = typesOf(receiptProps.image)
  assert.ok(imageTypes.has('null') && imageTypes.has('object'), 'Receipt.image는 객체 또는 null이어야 합니다.')
  const imageAlternatives = asArray(asObject(receiptProps.image, 'Receipt.image').anyOf, 'Receipt.image.anyOf')
  assert.ok(
    imageAlternatives.some(
      (alternative) => isObject(alternative) && alternative.$ref === '#/components/schemas/ReceiptImage',
    ),
    'Receipt.image.anyOf는 ReceiptImage를 참조해야 합니다.',
  )
  assert.ok(
    imageAlternatives.some((alternative) => isObject(alternative) && alternative.type === 'null'),
    'Receipt.image.anyOf는 null을 허용해야 합니다.',
  )

  const receiptInput = getSchema('ReceiptInput')
  assert.equal(receiptInput.additionalProperties, false)
  assertRequiredExactly(receiptInput, ['employeeNo', 'merchantName', 'businessNo', 'paidOn', 'total', 'taxableSupply', 'exempt', 'vat'], 'ReceiptInput')
  const inputProps = propsOf(receiptInput, 'ReceiptInput')
  assert.equal(Object.hasOwn(inputProps, 'expenseAmount'), false, 'ReceiptInput은 expenseAmount를 받지 않는다.')
  assert.equal(Object.hasOwn(inputProps, 'totalCompanions'), false, 'ReceiptInput은 totalCompanions를 받지 않는다.')
  for (const field of ['approvalNo', 'purposeAccount', 'purposeSubAccount', 'projectId']) {
    const types = typesOf(inputProps[field])
    assert.ok(types.has('string') && types.has('null'), `ReceiptInput.${field}은(는) 문자열 또는 null이어야 합니다.`)
  }
  assert.equal(typesOf(inputProps.approvalNo).has('integer'), false, 'ReceiptInput.approvalNo는 숫자형을 거부해야 한다.')
  assert.equal(asObject(inputProps.approvalNo, 'ReceiptInput.approvalNo').maxLength, 64)
  for (const field of ['total', 'taxableSupply', 'exempt', 'vat']) {
    const fieldSchema = asObject(inputProps[field], `ReceiptInput.${field}`)
    const types = typesOf(fieldSchema)
    assert.ok(types.has('integer') && types.has('null'), `ReceiptInput.${field}은(는) 정수 또는 null이어야 합니다.`)
    assert.equal(fieldSchema.minimum, 0)
  }
  const inputCompanions = asObject(inputProps.companions, 'ReceiptInput.companions')
  assert.ok(typesOf(inputCompanions).has('null') && typesOf(inputCompanions).has('array'))
  assert.equal(inputCompanions.maxItems, 50)
  assertRefersTo(inputCompanions, 'items', 'CompanionInput', 'ReceiptInput.companions')

  const receiptPatch = getSchema('ReceiptPatch')
  assert.equal(receiptPatch.additionalProperties, false)
  assert.equal(receiptPatch.minProperties, 1)
  assert.deepEqual(requiredOf(receiptPatch, 'ReceiptPatch'), [])
  assert.deepEqual(
    Object.keys(propsOf(receiptPatch, 'ReceiptPatch')).sort(),
    Object.keys(inputProps).sort(),
    'ReceiptPatch 허용 필드는 ReceiptInput과 같아야 한다.',
  )

  const companion = getSchema('Companion')
  const companionAlternatives = asArray(companion.oneOf, 'Companion.oneOf')
  assert.deepEqual(
    companionAlternatives.map((item) => schemeNameFromRef(asObject(item, 'Companion.oneOf 항목').$ref as string)).sort(),
    ['ExternalCompanion', 'InternalCompanion'],
  )
  const internal = getSchema('InternalCompanion')
  const external = getSchema('ExternalCompanion')
  assertRequiredExactly(internal, ['type', 'employeeNo', 'normalizedEmployeeNo', 'name', 'department'], 'InternalCompanion')
  assert.deepEqual(asObject(asObject(internal.properties, 'InternalCompanion.properties').type, 'InternalCompanion.type').enum, ['internal'])
  assertRequiredExactly(external, ['type', 'name'], 'ExternalCompanion')
  assert.deepEqual(asObject(asObject(external.properties, 'ExternalCompanion.properties').type, 'ExternalCompanion.type').enum, ['external'])

  const companionInput = getSchema('CompanionInput')
  const inputCompanionAlternatives = asArray(companionInput.oneOf, 'CompanionInput.oneOf')
  assert.deepEqual(
    inputCompanionAlternatives.map((item) => schemeNameFromRef(asObject(item, 'CompanionInput.oneOf 항목').$ref as string)).sort(),
    ['ExternalCompanionInput', 'InternalCompanionInput'],
  )
  const discriminator = asObject(companionInput.discriminator, 'CompanionInput.discriminator')
  assert.equal(discriminator.propertyName, 'type')
  assert.equal(asObject(discriminator.mapping, 'CompanionInput.discriminator.mapping').internal, '#/components/schemas/InternalCompanionInput')
  assert.equal(asObject(discriminator.mapping, 'CompanionInput.discriminator.mapping').external, '#/components/schemas/ExternalCompanionInput')
  assertRequiredExactly(getSchema('InternalCompanionInput'), ['type', 'employeeNo'], 'InternalCompanionInput')
  assertRequiredExactly(getSchema('ExternalCompanionInput'), ['type', 'name'], 'ExternalCompanionInput')

  const summary = getSchema('Summary')
  assertRequiredExactly(summary, ['filters', 'total', 'byEmployee', 'byDepartment'], 'Summary')
  const summaryProps = propsOf(summary, 'Summary')
  assertRefersTo(summaryProps, 'filters', 'ReceiptFilters', 'Summary')
  assertRefersTo(summaryProps, 'total', 'SummaryTotal', 'Summary')
  assertRefersTo(asObject(summaryProps.byEmployee, 'Summary.byEmployee'), 'items', 'EmployeeSummary', 'Summary.byEmployee')
  assertRefersTo(asObject(summaryProps.byDepartment, 'Summary.byDepartment'), 'items', 'DepartmentSummary', 'Summary.byDepartment')

  const total = getSchema('SummaryTotal')
  assertRequiredExactly(total, ['receiptCount', 'totalAmount', 'expenseAmount', 'missingTotalCount', 'missingExpenseCount'], 'SummaryTotal')
  for (const [field, fieldSchema] of Object.entries(propsOf(total, 'SummaryTotal'))) {
    const resolved = asObject(deref(fieldSchema), `SummaryTotal.${field}`)
    assert.equal(typesOf(resolved).has('integer'), true, `SummaryTotal.${field}은(는) 정수여야 합니다.`)
    assert.equal(resolved.minimum, 0, `SummaryTotal.${field}.minimum`)
  }
  for (const [name, identity] of [
    ['EmployeeSummary', ['employeeNo', 'employeeNormalized', 'employeeName', 'department']],
    ['DepartmentSummary', ['department']],
  ] as const) {
    const aggregate = getSchema(name)
    assertRequiredExactly(aggregate, ['count', 'totalAmount', 'expenseAmount', 'missingTotalCount', 'missingExpenseCount', ...identity], name)
  }
  const filters = getSchema('ReceiptFilters')
  assertRequiredExactly(filters, ['month', 'employeeNo', 'department'], 'ReceiptFilters')
  for (const field of ['month', 'employeeNo', 'department']) {
    assert.ok(typesOf(propsOf(filters, 'ReceiptFilters')[field]).has('null'), `ReceiptFilters.${field}은(는) null을 허용해야 합니다.`)
  }

  const errorEnvelope = getSchema('ErrorEnvelope')
  assert.equal(errorEnvelope.additionalProperties, false)
  assertRequiredExactly(errorEnvelope, ['error'], 'ErrorEnvelope')
  const errorBody = asObject(propsOf(errorEnvelope, 'ErrorEnvelope').error, 'ErrorEnvelope.error')
  assert.equal(errorBody.additionalProperties, false)
  assertRequiredExactly(errorBody, ['code', 'message'], 'ErrorEnvelope.error')
  assert.deepEqual(Object.keys(propsOf(errorBody, 'ErrorEnvelope.error')).sort(), ['code', 'details', 'message'])
  assert.equal(requiredOf(errorBody, 'ErrorEnvelope.error').includes('details'), false)

  const health = getSchema('Health')
  assertRequiredExactly(health, ['status', 'persistence', 'apiVersion', 'dataSource', 'externalIntegrations'], 'Health')
  const healthProps = propsOf(health, 'Health')
  assert.deepEqual(asObject(healthProps.status, 'Health.status').enum, ['ok'])
  assert.deepEqual(asObject(healthProps.persistence, 'Health.persistence').enum, ['sqlite'])
  assert.deepEqual(asObject(healthProps.apiVersion, 'Health.apiVersion').enum, ['1'])
  assert.deepEqual(asObject(healthProps.dataSource, 'Health.dataSource').enum, ['synthetic'])
  const integrations = asObject(healthProps.externalIntegrations, 'Health.externalIntegrations')
  assertRequiredExactly(integrations, ['organization', 'projects', 'erp'], 'Health.externalIntegrations')
  const integrationProps = propsOf(integrations, 'Health.externalIntegrations')
  assert.deepEqual(asObject(integrationProps.organization, 'Health.externalIntegrations.organization').enum, ['synthetic-fixture'])
  assert.deepEqual(asObject(integrationProps.projects, 'Health.externalIntegrations.projects').enum, ['synthetic-fixture'])
  assert.deepEqual(asObject(integrationProps.erp, 'Health.externalIntegrations.erp').enum, ['json-import'])

  assertRequiredExactly(getSchema('Employee'), ['employeeNo', 'name', 'department'], 'Employee')
  assertRequiredExactly(getSchema('Project'), ['id', 'name', 'active'], 'Project')
  const account = getSchema('Account')
  assertRequiredExactly(account, ['account', 'name', 'subAccounts'], 'Account')
  assertRefersTo(asObject(propsOf(account, 'Account').subAccounts, 'Account.subAccounts'), 'items', 'AccountSubAccount', 'Account.subAccounts')
  assertRequiredExactly(getSchema('AccountSubAccount'), ['subAccount', 'name'], 'AccountSubAccount')
  for (const [listName, itemName] of [['EmployeeList', 'Employee'], ['ProjectList', 'Project'], ['AccountList', 'Account']] as const) {
    const list = getSchema(listName)
    assertRequiredExactly(list, ['items'], listName)
    assertRefersTo(asObject(propsOf(list, listName).items, `${listName}.items`), 'items', itemName, listName)
  }
})

test('ERP·원장 미리보기 스키마는 blocker/warning·미매핑 null을 기록하고 요청·응답 본문과 헤더가 app.ts와 맞다', () => {
  const importRequest = getSchema('ErpImportRequest')
  assertRequiredExactly(importRequest, ['rows'], 'ErpImportRequest')
  assertRefersTo(asObject(propsOf(importRequest, 'ErpImportRequest').rows, 'ErpImportRequest.rows'), 'items', 'ErpVoucherInput', 'ErpImportRequest.rows')

  const voucherInput = getSchema('ErpVoucherInput')
  assert.equal(voucherInput.additionalProperties, false)
  assertRequiredExactly(voucherInput, ['voucherId', 'businessNo', 'paidOn', 'approvalNo', 'total', 'taxableSupply', 'exempt', 'vat'], 'ErpVoucherInput')
  const voucherInputProps = propsOf(voucherInput, 'ErpVoucherInput')
  assert.equal(Object.hasOwn(voucherInputProps, 'businessNoNormalized'), false)
  assert.equal(typesOf(voucherInputProps.approvalNo).has('null'), false, 'ERP 입력 승인번호는 null이면 안 됩니다.')
  for (const field of ['total', 'taxableSupply', 'exempt', 'vat']) {
    const fieldSchema = asObject(voucherInputProps[field], `ErpVoucherInput.${field}`)
    assert.ok(typesOf(fieldSchema).has('integer') && typesOf(fieldSchema).has('null'))
    assert.equal(fieldSchema.minimum, 0)
  }

  for (const name of ['ErpCandidate', 'ErpVoucher']) {
    const candidate = getSchema(name)
    assert.equal(candidate.additionalProperties, false)
    assertRequiredExactly(candidate, [
      'voucherId', 'businessNo', 'businessNoNormalized', 'paidOn', 'approvalNo',
      'total', 'taxableSupply', 'exempt', 'vat',
    ], name)
    const candidateProps = propsOf(candidate, name)
    assert.equal(typesOf(candidateProps.approvalNo).has('null'), false, `${name}.approvalNo는 문자열이어야 합니다.`)
    for (const field of ['total', 'taxableSupply', 'exempt', 'vat']) {
      const types = typesOf(candidateProps[field])
      assert.ok(types.has('integer') && types.has('null'), `${name}.${field}은(는) 정수 또는 null이어야 합니다.`)
    }
  }
  const candidatesResponse = getSchema('ErpCandidatesResponse')
  assertRequiredExactly(candidatesResponse, ['items', 'count'], 'ErpCandidatesResponse')
  assertRefersTo(asObject(propsOf(candidatesResponse, 'ErpCandidatesResponse').items, 'ErpCandidatesResponse.items'), 'items', 'ErpCandidate', 'ErpCandidatesResponse.items')
  assertRequiredExactly(getSchema('ErpImportResponse'), ['imported'], 'ErpImportResponse')

  const previewResponse = getSchema('ErpLedgerPreviewResponse')
  assertRequiredExactly(previewResponse, ['persisted', 'fileName', 'size', 'workbook', 'ledger'], 'ErpLedgerPreviewResponse')
  const previewResponseProps = propsOf(previewResponse, 'ErpLedgerPreviewResponse')
  const persisted = asObject(previewResponseProps.persisted, 'ErpLedgerPreviewResponse.persisted')
  assert.equal(persisted.const, false, 'persisted는 항상 false여야 합니다.')
  assert.match(asString(persisted.description, 'persisted.description'), /저장하지 않/)
  const previewResponseDescription = asString(previewResponse.description, 'ErpLedgerPreviewResponse.description')
  assert.match(previewResponseDescription, /persisted:false/)
  assert.match(previewResponseDescription, /description은 항상 null/)
  assert.match(previewResponseDescription, /workbook\.sheets에서 제외/)
  const fileNameTypes = typesOf(previewResponseProps.fileName)
  assert.ok(fileNameTypes.has('string') && fileNameTypes.has('null'))
  const previewSize = asObject(previewResponseProps.size, 'ErpLedgerPreviewResponse.size')
  assert.equal(previewSize.minimum, 1)
  assert.equal(previewSize.maximum, 15728640)
  assertRefersTo(previewResponseProps, 'workbook', 'ErpLedgerWorkbook', 'ErpLedgerPreviewResponse')
  assertRefersTo(previewResponseProps, 'ledger', 'ErpLedgerPreview', 'ErpLedgerPreviewResponse')

  const workbook = getSchema('ErpLedgerWorkbook')
  const workbookSheets = asObject(propsOf(workbook, 'ErpLedgerWorkbook').sheets, 'ErpLedgerWorkbook.sheets')
  const workbookSheetsDescription = asString(workbookSheets.description, 'ErpLedgerWorkbook.sheets.description')
  for (const needle of ['NFKC', '수정후', '정답', '교정후', 'corrected', 'answerkey', '제외']) {
    assert.ok(workbookSheetsDescription.includes(needle), `ErpLedgerWorkbook.sheets 설명에 ${needle}가 필요합니다.`)
  }

  const ledger = getSchema('ErpLedgerPreview')
  assertRequiredExactly(ledger, ['sheetName', 'headerRow', 'columnsMapped', 'rowsParsed', 'summary', 'rows', 'vouchers', 'issues'], 'ErpLedgerPreview')
  const ledgerProps = propsOf(ledger, 'ErpLedgerPreview')
  const ledgerSummary = asObject(ledgerProps.summary, 'ErpLedgerPreview.summary')
  assertRequiredExactly(ledgerSummary, ['voucherCount', 'expenseRowCount', 'vatRowCount', 'payableRowCount', 'otherRowCount'], 'ErpLedgerPreview.summary')
  assertRefersTo(asObject(ledgerProps.rows, 'ErpLedgerPreview.rows'), 'items', 'ErpLedgerRow', 'ErpLedgerPreview')
  assertRefersTo(asObject(ledgerProps.vouchers, 'ErpLedgerPreview.vouchers'), 'items', 'ErpVoucherGroup', 'ErpLedgerPreview')
  assertRefersTo(asObject(ledgerProps.issues, 'ErpLedgerPreview.issues'), 'items', 'ErpLedgerIssue', 'ErpLedgerPreview')
  assert.equal(asObject(ledgerProps.columnsMapped, 'ErpLedgerPreview.columnsMapped').maximum, 47)

  const row = getSchema('ErpLedgerRow')
  assertRequiredExactly(row, [
    'sourceRow', 'kind', 'voucherNo', 'lineNo', 'accountingDate', 'accountCode', 'accountTitle',
    'managementItem2', 'managementAmount2', 'debit', 'credit', 'description', 'vendorName',
    'businessNo', 'businessNoNormalized', 'paymentDate',
  ], 'ErpLedgerRow')
  const rowProps = propsOf(row, 'ErpLedgerRow')
  assert.deepEqual(asObject(rowProps.kind, 'ErpLedgerRow.kind').enum, ['expense', 'vat', 'payable', 'other'])
  const descriptionSchema = asObject(rowProps.description, 'ErpLedgerRow.description')
  assert.deepEqual([...typesOf(descriptionSchema)], ['null'], 'ErpLedgerRow.description은 항상 null이어야 합니다.')
  assert.match(asString(descriptionSchema.description, 'ErpLedgerRow.description.description'), /항상 null/)
  const managementItem2Schema = asObject(rowProps.managementItem2, 'ErpLedgerRow.managementItem2')
  const managementItem2Types = typesOf(managementItem2Schema)
  assert.ok(managementItem2Types.has('string') && managementItem2Types.has('null'), 'ErpLedgerRow.managementItem2은(는) 문자열 또는 null이어야 합니다.')
  const managementItem2Description = asString(managementItem2Schema.description, 'ErpLedgerRow.managementItem2.description')
  assert.match(managementItem2Description, /kind === 'vat'/)
  assert.match(managementItem2Description, /항상 null/)
  assert.match(managementItem2Description, /expense·payable·other/)
  const managementAmount2Schema = asObject(rowProps.managementAmount2, 'ErpLedgerRow.managementAmount2')
  const managementAmount2Types = typesOf(managementAmount2Schema)
  assert.ok(managementAmount2Types.has('integer') && managementAmount2Types.has('null'), 'ErpLedgerRow.managementAmount2은(는) 정수 또는 null이어야 합니다.')
  const managementAmount2Description = asString(managementAmount2Schema.description, 'ErpLedgerRow.managementAmount2.description')
  assert.match(managementAmount2Description, /kind === 'vat'/)
  assert.match(managementAmount2Description, /나머지 kind는 항상 null/)
  for (const field of ['debit', 'credit']) {
    const types = typesOf(rowProps[field])
    assert.ok(types.has('integer') && types.has('null'), `ErpLedgerRow.${field}은(는) 정수 또는 null이어야 합니다.`)
  }
  for (const field of ['voucherNo', 'accountingDate', 'paymentDate', 'businessNoNormalized']) {
    assert.ok(typesOf(rowProps[field]).has('null'), `ErpLedgerRow.${field}은(는) null을 허용해야 합니다.`)
  }

  const issue = getSchema('ErpLedgerIssue')
  assertRequiredExactly(issue, ['code', 'severity', 'message'], 'ErpLedgerIssue')
  assert.deepEqual(asObject(propsOf(issue, 'ErpLedgerIssue').severity, 'ErpLedgerIssue.severity').enum, ['warning', 'error'])

  const candidatePreview = getSchema('ErpCandidatePreview')
  assertRequiredExactly(candidatePreview, [
    'voucherId', 'businessNo', 'businessNoNormalized', 'paidOn', 'approvalNo',
    'total', 'taxableSupply', 'exempt', 'vat',
  ], 'ErpCandidatePreview')
  const candidatePreviewProps = propsOf(candidatePreview, 'ErpCandidatePreview')
  assert.deepEqual([...typesOf(candidatePreviewProps.approvalNo)], ['null'], '원장 후보 approvalNo는 항상 null이어야 합니다.')
  assert.deepEqual([...typesOf(candidatePreviewProps.exempt)], ['null'], '원장 후보 exempt는 항상 null이어야 합니다.')
  for (const field of ['total', 'taxableSupply', 'vat']) {
    const types = typesOf(candidatePreviewProps[field])
    assert.ok(types.has('integer') && types.has('null'), `ErpCandidatePreview.${field}`)
  }

  const group = getSchema('ErpVoucherGroup')
  assertRequiredExactly(group, [
    'voucherNo', 'matchable', 'rowCount', 'sourceRows', 'rowCounts', 'totals', 'evidence',
    'candidate', 'derived', 'blockers', 'warnings',
  ], 'ErpVoucherGroup')
  const groupProps = propsOf(group, 'ErpVoucherGroup')
  assert.equal(asObject(groupProps.matchable, 'ErpVoucherGroup.matchable').type, 'boolean')
  assertRefersTo(groupProps, 'candidate', 'ErpCandidatePreview', 'ErpVoucherGroup')
  const groupCandidate = asObject(groupProps.candidate, 'ErpVoucherGroup.candidate')
  assert.equal(groupCandidate.$ref, '#/components/schemas/ErpCandidatePreview')
  const blockers = asObject(groupProps.blockers, 'ErpVoucherGroup.blockers')
  const warnings = asObject(groupProps.warnings, 'ErpVoucherGroup.warnings')
  assert.ok(isObject(blockers.items) && Array.isArray(blockers.items.enum))
  assert.ok(isObject(warnings.items) && Array.isArray(warnings.items.enum))
  assert.deepEqual([...(blockers.items as JsonObject).enum as string[]].sort(), [
    'APPROVAL_NO_NOT_MAPPED', 'BUSINESS_NO_AMBIGUOUS', 'BUSINESS_NO_MISSING', 'EXPENSE_AMOUNT_UNRESOLVED',
    'NO_VAT_ROW', 'PAYMENT_DATE_AMBIGUOUS', 'PAYMENT_DATE_MISSING', 'TAXABLE_SUPPLY_UNRESOLVED',
    'VAT_AMOUNT_UNRESOLVED',
  ])
  assert.deepEqual([...(warnings.items as JsonObject).enum as string[]].sort(), [
    'EXPENSE_ROW_HAS_CREDIT_AMOUNT', 'MULTIPLE_VAT_ROWS_AGGREGATED', 'NEGATIVE_TAXABLE_SUPPLY',
    'OTHER_ROWS_EXCLUDED_FROM_TOTALS', 'PAYABLE_SUMMARY_MISSING', 'ROW_HAS_PARSE_ERROR',
    'TAX_SPLIT_EXCEEDS_TOTAL', 'VAT_ROW_HAS_CREDIT_AMOUNT',
  ])
  const evidence = asObject(groupProps.evidence, 'ErpVoucherGroup.evidence')
  const evidenceProps = propsOf(evidence, 'ErpVoucherGroup.evidence')
  assert.equal(asObject(evidenceProps.approvalNos, 'ErpVoucherGroup.evidence.approvalNos').maxItems, 0)
  const derived = asObject(groupProps.derived, 'ErpVoucherGroup.derived')
  const exemptResidualTypes = typesOf(propsOf(derived, 'ErpVoucherGroup.derived').exemptResidual)
  assert.ok(exemptResidualTypes.has('integer') && exemptResidualTypes.has('null'))

  const postReceipts = getOperation('POST', '/api/receipts')
  const receiptRequestBody = asObject(postReceipts.requestBody, 'POST /api/receipts requestBody')
  assert.equal(receiptRequestBody.required, true)
  const receiptBodyContent = asObject(receiptRequestBody.content, 'POST /api/receipts requestBody.content')
  assert.deepEqual(Object.keys(receiptBodyContent).sort(), ['application/json', 'multipart/form-data'])
  const jsonReceiptSchema = asObject(asObject(receiptBodyContent['application/json'], 'application/json').schema, 'application/json schema')
  assert.equal(jsonReceiptSchema.$ref, '#/components/schemas/ReceiptInput')
  const multipartSchema = asObject(asObject(receiptBodyContent['multipart/form-data'], 'multipart/form-data').schema, 'multipart schema')
  assertRequiredExactly(multipartSchema, ['metadata'], 'POST /api/receipts multipart schema')
  const multipartProps = propsOf(multipartSchema, 'POST /api/receipts multipart schema')
  assert.equal(asObject(multipartProps.metadata, 'multipart.metadata').type, 'string')
  assert.equal(asObject(multipartProps.image, 'multipart.image').format, 'binary')

  const patchReceipt = getOperation('PATCH', '/api/receipts/{id}')
  const patchContent = asObject(asObject(patchReceipt.requestBody, 'PATCH requestBody').content, 'PATCH requestBody.content')
  assert.deepEqual(Object.keys(patchContent), ['application/json'])
  assert.equal(asObject(asObject(patchContent['application/json'], 'PATCH application/json').schema, 'PATCH schema').$ref, '#/components/schemas/ReceiptPatch')

  const postImport = getOperation('POST', '/api/erp/import')
  const importContent = asObject(asObject(postImport.requestBody, 'POST /api/erp/import requestBody').content, 'import requestBody.content')
  assert.deepEqual(Object.keys(importContent), ['application/json'])
  assert.equal(asObject(asObject(importContent['application/json'], 'import application/json').schema, 'import schema').$ref, '#/components/schemas/ErpImportRequest')

  const previewOperation = getOperation('POST', '/api/erp/xlsx/preview')
  const previewDescription = asString(previewOperation.description, 'preview description')
  for (const needle of [
    'persisted:false', '합성 fixture', 'APPROVAL_NO_NOT_MAPPED', 'exempt',
    '정답·수정 후 시트', '수정후', 'answerkey', 'LEDGER_SHEET_NOT_FOUND',
    'description은 항상 null', "managementItem2는 kind === 'vat'",
  ]) {
    assert.ok(previewDescription.includes(needle), `ERP 원장 미리보기 설명에 ${needle}가 필요합니다.`)
  }
  const previewContent = asObject(asObject(previewOperation.requestBody, 'POST preview requestBody').content, 'preview requestBody.content')
  assert.deepEqual(Object.keys(previewContent).sort(), [
    'application/octet-stream',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'multipart/form-data',
  ])
  const previewMultipart = asObject(asObject(previewContent['multipart/form-data'], 'preview multipart').schema, 'preview multipart schema')
  const previewMultipartProps = propsOf(previewMultipart, 'preview multipart schema')
  assert.equal(asObject(previewMultipartProps.file, 'preview multipart file').format, 'binary')
  assert.equal(asObject(previewMultipartProps.xlsx, 'preview multipart xlsx').format, 'binary')

  for (const [path, method] of [
    ['/api/receipts', 'GET'],
    ['/api/summary', 'GET'],
    ['/api/exports/receipts-mobile-draft.xlsx', 'GET'],
    ['/api/exports/receipts.xlsx', 'GET'],
  ] as const) {
    const parameters = effectiveParameters(path, method)
    for (const name of ['month', 'employeeNo', 'department']) {
      const parameter = parameters.get(`query:${name}`)
      assert.ok(parameter, `${method} ${path}에 ${name} 쿼리 매개변수가 필요합니다.`)
      assert.equal(parameter.required, false)
    }
  }
  for (const path of ['/api/lookups/employees', '/api/lookups/projects']) {
    const parameter = effectiveParameters(path, 'GET').get('query:q')
    assert.ok(parameter, `GET ${path}에 q 쿼리 매개변수가 필요합니다.`)
    assert.equal(parameter.required, false)
  }
  assert.equal(effectiveParameters('/api/lookups/accounts', 'GET').size, 0)
  const sheetParameter = effectiveParameters('/api/erp/xlsx/preview', 'POST').get('query:sheet')
  assert.ok(sheetParameter)
  assert.equal(sheetParameter.required, false)
  const sheetDescription = asString(asObject(sheetParameter, 'POST preview sheet parameter').description, 'POST preview sheet parameter.description')
  for (const needle of ['404', 'LEDGER_SHEET_NOT_FOUND', '수정후', '정답', '교정후', 'corrected', 'answerkey']) {
    assert.ok(sheetDescription.includes(needle), `sheet 쿼리 설명에 ${needle}가 필요합니다.`)
  }
  const notFoundResponse = asObject(responsesComponents.NotFound, 'components.responses.NotFound')
  assert.match(asString(notFoundResponse.description, 'components.responses.NotFound.description'), /제외된 시트/)
  const candidateParameters = effectiveParameters('/api/erp/candidates', 'GET')
  for (const name of ['businessNo', 'paidOn', 'approvalNo']) {
    const parameter = candidateParameters.get(`query:${name}`)
    assert.ok(parameter, `GET /api/erp/candidates에 ${name} 쿼리 매개변수가 필요합니다.`)
    assert.equal(parameter.required, true)
  }
  for (const [path, method] of [
    ['/api/receipts/{id}', 'GET'],
    ['/api/receipts/{id}', 'PATCH'],
    ['/api/receipts/{id}', 'DELETE'],
    ['/api/receipts/{id}/image', 'GET'],
  ] as const) {
    const idParameter = effectiveParameters(path, method).get('path:id')
    assert.ok(idParameter, `${method} ${path}에 id 경로 매개변수가 필요합니다.`)
    assert.equal(idParameter.required, true)
  }

  const deleteReceipt = getOperation('DELETE', '/api/receipts/{id}')
  const deleteResponse = responseObject(deleteReceipt, '204', 'DELETE /api/receipts/{id}')
  assert.equal(deleteResponse.content, undefined, '204 응답에는 본문이 없어야 합니다.')

  const imageOperation = getOperation('GET', '/api/receipts/{id}/image')
  const imageResponse = responseObject(imageOperation, '200', 'GET /api/receipts/{id}/image')
  const imageContent = asObject(imageResponse.content, 'image response.content')
  assert.deepEqual(Object.keys(imageContent).sort(), ['image/jpeg', 'image/png', 'image/webp'])
  for (const media of Object.values(imageContent)) {
    assert.equal(asObject(asObject(media, 'image media').schema, 'image media schema').format, 'binary')
  }

  for (const [path, operationId] of [
    ['/api/exports/receipts-mobile-draft.xlsx', 'exportMobileDraftXlsx'],
    ['/api/exports/receipts.xlsx', 'exportReceiptsXlsx'],
  ] as const) {
    const operation = getOperation('GET', path)
    assert.equal(operation.operationId, operationId)
    const response = responseObject(operation, '200', `GET ${path}`)
    const content = asObject(response.content, `GET ${path} response.content`)
    const xlsx = asObject(content['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'], `GET ${path} XLSX content`)
    assert.equal(asObject(xlsx.schema, `GET ${path} XLSX schema`).format, 'binary')
  }

  const mobileOperation = getOperation('GET', '/api/exports/receipts-mobile-draft.xlsx')
  const mobileDescription = asString(mobileOperation.description, 'mobile export description')
  for (const needle of ['mapping-2026-12-19-v3', '16/26', '10/26', '26열', '빈칸', '합성 fixture']) {
    assert.ok(mobileDescription.includes(needle), `모바일 초안 설명에 ${needle}가 필요합니다.`)
  }
  const mobileResponse = responseObject(mobileOperation, '200', 'GET mobile draft')
  const mobileHeaders = asObject(mobileResponse.headers, 'mobile draft headers')
  const expectedMobileHeaders: Record<string, string> = {
    'X-Mobile-Mapping-Version': 'mapping-2026-12-19-v3',
    'X-Mobile-Mapped-Columns': '16/26',
    'X-Mobile-Pending-Columns': '10/26',
  }
  for (const [headerName, expectedValue] of Object.entries(expectedMobileHeaders)) {
    const header = asObject(mobileHeaders[headerName], `mobile header ${headerName}`)
    assert.equal(header.required, true, `${headerName} 헤더는 필수로 문서화해야 합니다.`)
    const headerSchema = asObject(header.schema, `${headerName}.schema`)
    assert.deepEqual(headerSchema.enum, [expectedValue], `${headerName} 값이 매핑 v3와 맞아야 합니다.`)
  }

  for (const operationKey of docOperations()) {
    const [method, path] = operationKey.split(' ')
    const operation = getOperation(method as 'GET' | 'POST' | 'PATCH' | 'DELETE', path)
    assertErrorEnvelopeResponse(operation, '500', operationKey)
  }
})
test('POST /api/receipts는 Idempotency-Key 헤더와 200·201·409·410 응답을 계약으로 둔다', () => {
  const operation = getOperation('POST', '/api/receipts')
  const description = asString(operation.description, 'POST /api/receipts description')
  for (const needle of ['Idempotency-Key', 'canonical JSON', 'boundary', 'filename', '409 IDEMPOTENCY_KEY_CONFLICT', '410 IDEMPOTENCY_KEY_GONE', '재생성']) {
    assert.ok(description.includes(needle), `POST /api/receipts 설명에 ${needle}가 필요합니다.`)
  }

  const parameters = effectiveParameters('/api/receipts', 'POST')
  const header = parameters.get('header:Idempotency-Key')
  assert.ok(header, 'POST /api/receipts에 Idempotency-Key 헤더 매개변수가 필요합니다.')
  assert.equal(header.required, false, 'Idempotency-Key는 선택 헤더여야 합니다.')
  const headerSchema = asObject(header.schema, 'Idempotency-Key schema')
  assert.equal(headerSchema.type, 'string')
  assert.equal(headerSchema.minLength, 1)
  assert.equal(headerSchema.maxLength, 200)
  const headerDescription = asString(header.description, 'Idempotency-Key description')
  assert.ok(headerDescription.includes('INVALID_IDEMPOTENCY_KEY'))
  assert.ok(headerDescription.includes('422'))
  assert.ok(headerDescription.includes('헤더가 없으면'))

  const accepted = responseObject(operation, '201', 'POST /api/receipts')
  const acceptedContent = asObject(accepted.content, 'POST /api/receipts 201 content')
  const acceptedJson = asObject(acceptedContent['application/json'], 'POST /api/receipts 201 application/json')
  assert.strictEqual(deref(acceptedJson.schema), getSchema('ReceiptResponse'))

  const replay = responseObject(operation, '200', 'POST /api/receipts')
  const replayDescription = asString(replay.description, 'POST /api/receipts 200 description')
  assert.ok(replayDescription.includes('receipt.id'))
  assert.ok(replayDescription.includes('재전송'))
  const replayContent = asObject(replay.content, 'POST /api/receipts 200 content')
  const replayJson = asObject(replayContent['application/json'], 'POST /api/receipts 200 application/json')
  assert.strictEqual(deref(replayJson.schema), getSchema('ReceiptResponse'))

  for (const [status, code] of [['409', 'IDEMPOTENCY_KEY_CONFLICT'], ['410', 'IDEMPOTENCY_KEY_GONE']] as const) {
    assertErrorEnvelopeResponse(operation, status, 'POST /api/receipts')
    const response = responseObject(operation, status, 'POST /api/receipts')
    const responseDescription = asString(response.description, `POST /api/receipts ${status} description`)
    assert.ok(responseDescription.includes(code), `${status} 응답 설명에 ${code}가 필요합니다.`)
  }
  for (const status of ['400', '413', '415', '422', '500']) {
    assertErrorEnvelopeResponse(operation, status, 'POST /api/receipts')
  }

  const unprocessable = asString(asObject(responsesComponents.UnprocessableEntity, 'UnprocessableEntity').description, 'UnprocessableEntity description')
  assert.ok(unprocessable.includes('Idempotency-Key'))
})