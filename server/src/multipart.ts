import type { IncomingMessage } from 'node:http'
import { ValidationError } from './domain.ts'

export type MultipartFile = {
  data: Buffer
  filename: string
  contentType: string
}

export type MultipartBody = {
  fields: Record<string, string>
  files: Record<string, MultipartFile>
}

export async function readBody(request: IncomingMessage, limitBytes: number): Promise<Buffer> {
  const declaredLength = Number(request.headers['content-length'] ?? 0)
  if (Number.isFinite(declaredLength) && declaredLength > limitBytes) {
    throw new ValidationError(413, 'PAYLOAD_TOO_LARGE', `요청 본문은 ${limitBytes}바이트 이하여야 합니다.`)
  }
  const chunks: Buffer[] = []
  let received = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    received += buffer.length
    if (received > limitBytes) {
      throw new ValidationError(413, 'PAYLOAD_TOO_LARGE', `요청 본문은 ${limitBytes}바이트 이하여야 합니다.`)
    }
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

function headerValue(headers: string, name: string): string | null {
  const pattern = new RegExp(`^${name}:\\s*(.+)$`, 'im')
  const matched = headers.match(pattern)
  return matched ? matched[1].trim() : null
}

function dispositionValue(disposition: string, key: string): string | null {
  const pattern = new RegExp(`${key}="([^"]*)"`, 'i')
  const matched = disposition.match(pattern)
  return matched ? matched[1] : null
}

export function parseMultipart(buffer: Buffer, contentType: string): MultipartBody {
  const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i)
  if (!boundaryMatch) {
    throw new ValidationError(400, 'INVALID_MULTIPART', 'multipart boundary가 없습니다.')
  }
  const boundary = boundaryMatch[1] ?? boundaryMatch[2]
  const separator = Buffer.from(`--${boundary}`)
  const headerSeparator = Buffer.from('\r\n\r\n')
  const fields: Record<string, string> = {}
  const files: Record<string, MultipartFile> = {}

  let position = buffer.indexOf(separator)
  if (position < 0) {
    throw new ValidationError(400, 'INVALID_MULTIPART', 'multipart 본문을 해석할 수 없습니다.')
  }

  while (position >= 0) {
    position += separator.length
    if (buffer[position] === 45 && buffer[position + 1] === 45) break
    if (buffer[position] === 13 && buffer[position + 1] === 10) position += 2
    const headerEnd = buffer.indexOf(headerSeparator, position)
    if (headerEnd < 0) {
      throw new ValidationError(400, 'INVALID_MULTIPART', 'multipart 헤더를 해석할 수 없습니다.')
    }
    const headers = buffer.subarray(position, headerEnd).toString('utf8')
    const contentStart = headerEnd + headerSeparator.length
    const nextSeparator = Buffer.from(`\r\n--${boundary}`)
    const bodyEnd = buffer.indexOf(nextSeparator, contentStart)
    if (bodyEnd < 0) {
      throw new ValidationError(400, 'INVALID_MULTIPART', 'multipart 끝 경계를 찾을 수 없습니다.')
    }
    const body = buffer.subarray(contentStart, bodyEnd)
    const disposition = headerValue(headers, 'Content-Disposition')
    const name = disposition ? dispositionValue(disposition, 'name') : null
    if (disposition && name) {
      const filename = dispositionValue(disposition, 'filename')
      if (filename !== null) {
        files[name] = {
          data: Buffer.from(body),
          filename: filename.replace(/[\\/]/g, '_').replace(/[\u0000-\u001f]/g, '_').slice(0, 200),
          contentType: headerValue(headers, 'Content-Type') ?? 'application/octet-stream',
        }
      } else {
        fields[name] = body.toString('utf8')
      }
    }
    position = buffer.indexOf(separator, bodyEnd + 2)
  }
  return { fields, files }
}
