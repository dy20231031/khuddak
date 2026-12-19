import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createApp } from './app.ts'
import { readFileSync } from 'node:fs'
import { withWorkbookAccounts } from './account-catalog.ts'
import { createSyntheticLookup } from './lookup.ts'

const defaultDataDir = fileURLToPath(new URL('../data', import.meta.url))
const dataDir = process.env.KHUDDAK_DATA_DIR || defaultDataDir
const port = Number(process.env.PORT || 8787)
const host = process.env.HOST || '127.0.0.1'

if (!['127.0.0.1', '::1'].includes(host) || process.env.KHUDDAK_PROFILE ||
    ['access.json', 'instance.sqlite', 'review.sqlite'].some(file => existsSync(join(dataDir, file)))) {
  throw new Error('합성 시험 서버는 분리된 로컬 폴더만 사용합니다. 실제 앱은 integration/start.ts로 시작하세요.')
}
const workbook = process.env.KHUDDAK_ACCOUNTS_XLSX
const lookup = workbook ? withWorkbookAccounts(createSyntheticLookup(), readFileSync(workbook === '-' ? 0 : workbook)) : undefined
const app = createApp({ dataDir, lookup })
const listeningPort = await app.listen(port, host)
console.log(`khuddak synthetic backend listening on http://${host}:${listeningPort}`)

async function shutdown() {
  await app.close()
  process.exit(0)
}

process.once('SIGINT', () => void shutdown())
process.once('SIGTERM', () => void shutdown())
