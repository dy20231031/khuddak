import { fileURLToPath } from 'node:url'
import { createApp } from './app.ts'

const defaultDataDir = fileURLToPath(new URL('../data', import.meta.url))
const dataDir = process.env.KHUDDAK_DATA_DIR || defaultDataDir
const port = Number(process.env.PORT || 8787)
const host = process.env.HOST || '127.0.0.1'

const app = createApp({ dataDir })
const listeningPort = await app.listen(port, host)
console.log(`khuddak synthetic backend listening on http://${host}:${listeningPort}`)

async function shutdown() {
  await app.close()
  process.exit(0)
}

process.once('SIGINT', () => void shutdown())
process.once('SIGTERM', () => void shutdown())
