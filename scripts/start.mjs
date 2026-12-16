import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
const port = process.env.PORT ?? '4314'
const metro = process.env.METRO_PORT ?? '8081'
const args = [
  'start',
  '--localhost',
  '--go',
  '--port',
  metro,
  '--max-workers',
  '1',
  ...process.argv.slice(2),
]
const api = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], { stdio: 'inherit' })
const expo = spawn(resolve('node_modules/.bin/expo'), args, {
  env: { ...process.env, EXPO_NO_TELEMETRY: '1', EXPO_PUBLIC_API_URL: 'http://127.0.0.1:' + port },
  stdio: 'inherit',
})
const stop = () => {
  api.kill('SIGTERM')
  expo.kill('SIGTERM')
}
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, stop)
try {
  const [code] = await Promise.race([once(api, 'exit'), once(expo, 'exit')])
  process.exitCode = code ?? 0
} finally {
  stop()
}
