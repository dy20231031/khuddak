export function normalizeBusinessNo(value: string): string {
  return value.trim().replace(/[\s-]+/g, '')
}

export function normalizeEmployeeNo(value: string): string {
  return value.normalize('NFKC').trim().replace(/[\s-]+/g, '').toUpperCase()
}
