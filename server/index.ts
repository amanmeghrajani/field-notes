import { mkdirSync } from 'node:fs'
import { api } from './api.ts'
mkdirSync('.local', { recursive: true })
const service = api(process.env.FIELD_DB ?? '.local/field.sqlite')
const port = Number(process.env.PORT ?? 4314)
const server = service.app.listen(port, '127.0.0.1', () =>
  console.log('Notes API · http://127.0.0.1:' + port),
)
for (const sig of ['SIGTERM', 'SIGINT'])
  process.once(sig, () => server.close(() => service.close()))
