import express from 'express'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { starter, type Note } from '../src/model.ts'

const id = z.string().regex(/^[a-zA-Z0-9-]{1,70}$/)
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const write = z
  .object({
    id,
    title: z.string().trim().min(1).max(70),
    body: z.string().trim().min(1).max(2000),
    version: z.number().int().min(0).max(2147483646),
    file: hash.nullish(),
    mutation: id,
  })
  .strict()
const part = z
  .object({ index: z.number().int().min(0).max(2), text: z.string().min(1).max(8192) })
  .strict()

export function api(path: string) {
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY,title TEXT,body TEXT,version INTEGER,file TEXT);
 CREATE TABLE IF NOT EXISTS receipts(mutation TEXT PRIMARY KEY,request TEXT,response TEXT);
 CREATE TABLE IF NOT EXISTS chunks(hash TEXT,idx INTEGER,text TEXT,PRIMARY KEY(hash,idx));`)
  const lookup = (key: string) =>
    db.prepare('SELECT * FROM notes WHERE id=?').get(key) as Note | undefined
  const put = db.prepare('INSERT OR REPLACE INTO notes VALUES(?,?,?,?,?)')
  if (!lookup(starter.id)) put.run(starter.id, starter.title, starter.body, starter.version, null)
  function atomic<T>(callback: () => T) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = callback()
      db.exec('COMMIT')
      return result
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  const app = express()
  app.use(express.json({ limit: '32kb' }))
  app.get('/notes', (_req, res) => res.json(db.prepare('SELECT * FROM notes ORDER BY id').all()))
  app.put('/notes/:id', (req, res) => {
    const parsed = write.safeParse(req.body)
    if (!parsed.success || req.params.id !== parsed.data.id) return res.sendStatus(400)
    const data = parsed.data
    const result = atomic(() => {
      const request = JSON.stringify(data)
      const receipt = db.prepare('SELECT * FROM receipts WHERE mutation=?').get(data.mutation)
      if (receipt)
        return request === receipt.request
          ? { code: 200, body: JSON.parse(String(receipt.response)) }
          : { code: 422, body: { error: 'Mutation reused' } }
      const current = lookup(data.id)
      if (!current && data.version > 0) return { code: 404, body: { error: 'Unknown base' } }
      if (current && current.version !== data.version)
        return { code: 409, body: { ok: false, note: current } }
      const note: Note = {
        id: data.id,
        title: data.title,
        body: data.body,
        version: data.version + 1,
        file: data.file ?? null,
      }
      put.run(note.id, note.title, note.body, note.version, note.file ?? null)
      const response = { ok: true, note }
      db.prepare('INSERT INTO receipts VALUES(?,?,?)').run(
        data.mutation,
        request,
        JSON.stringify(response),
      )
      return { code: 200, body: response }
    })
    res.status(result.code).json(result.body)
  })
  app.post('/lab/peer/:id', (req, res) => {
    if (!req.is('application/json')) return res.sendStatus(415)
    const updated = atomic(() => {
      const current = lookup(req.params.id)
      if (!current) return null
      const observation = current.body.endsWith('Water rose past the marker.')
        ? 'A heron moved downstream.'
        : 'Water rose past the marker.'
      const body = current.body + '\n' + observation
      if (body.length > 2000) return 'full'
      const next = {
        ...current,
        version: current.version + 1,
        body,
      }
      put.run(next.id, next.title, next.body, next.version, next.file ?? null)
      return next
    })
    if (!updated) return res.sendStatus(404)
    if (updated === 'full') return res.sendStatus(422)
    res.json(updated)
  })
  const parts = (key: string) =>
    db
      .prepare('SELECT text FROM chunks WHERE hash=? ORDER BY idx')
      .all(key)
      .map((row) => String(row.text))
  app.get('/uploads/:hash/content', (req, res) => {
    if (!hash.safeParse(req.params.hash).success) return res.sendStatus(400)
    const stored = parts(req.params.hash)
    if (stored.length !== 3) return res.sendStatus(404)
    res.type('text/csv').send(stored.join(''))
  })
  app.get('/uploads/:hash', (req, res) => {
    if (!hash.safeParse(req.params.hash).success) return res.sendStatus(400)
    res.json({ confirmed: parts(req.params.hash).length })
  })
  app.put('/uploads/:hash', (req, res) => {
    const key = req.params.hash,
      parsed = part.safeParse(req.body)
    if (!hash.safeParse(key).success || !parsed.success) return res.sendStatus(400)
    const { index, text } = parsed.data
    const response = atomic(() => {
      const saved = parts(key)
      if (saved.length > index && saved[index] === text)
        return { code: 200, confirmed: saved.length }
      if (saved.length !== index) return { code: 409, confirmed: saved.length }
      if (
        index === 2 &&
        createHash('sha256')
          .update([...saved, text].join(''))
          .digest('hex') !== key
      ) {
        db.prepare('DELETE FROM chunks WHERE hash=?').run(key)
        return { code: 422, confirmed: 0 }
      }
      db.prepare('INSERT INTO chunks VALUES(?,?,?)').run(key, index, text)
      return { code: 200, confirmed: index + 1 }
    })
    // The lab loses a reply *after* the durable write. The next sync must ask the server.
    if (index === 1 && response.code === 200 && req.get('x-lab-drop') === 'yes')
      return req.socket.destroy()
    res.status(response.code).json({ confirmed: response.confirmed })
  })
  return { app, close: () => db.close() }
}
