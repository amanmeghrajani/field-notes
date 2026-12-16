import { starter, type Content, type Local, type Note, type Attachment } from './model'

// Implemented by expo-sqlite in the app and real SQLite on disk in the Node tests.
export interface SQLite {
  execSync(sql: string): void
  runSync(sql: string, ...params: string[]): unknown
  getAllSync<T>(sql: string, ...params: string[]): T[]
}

export class Journal {
  constructor(
    private db: SQLite,
    private uuid: () => string,
  ) {
    db.execSync(
      'PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS journal(id TEXT PRIMARY KEY, value TEXT NOT NULL)',
    )
    if (!this.list().length) this.put(starter)
  }
  list(): Local[] {
    return this.db
      .getAllSync<{ value: string }>('SELECT value FROM journal ORDER BY rowid DESC')
      .map((row) => JSON.parse(row.value))
  }
  get(id: string) {
    return this.list().find((n) => n.id === id)
  }
  private put(note: Local) {
    // Persist the visible edit, its base revision and retry key as a single durable row.
    this.db.runSync(
      'INSERT INTO journal VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value',
      note.id,
      JSON.stringify(note),
    )
  }
  save(record: Content, attachment?: Attachment) {
    const current = this.get(record.id)
    if (current?.conflict) throw Error('Resolve the conflict first.')
    const next: Local = {
      ...current,
      ...record,
      version: current?.version ?? 0,
      pending: this.uuid(),
    }
    if (attachment) {
      next.attachment = attachment
      next.file = attachment.hash
    }
    this.put(next)
  }
  applied(id: string, key: string, note: Note) {
    const current = this.get(id)
    if (current?.pending !== key) return
    this.put({ ...note, attachment: current.attachment })
  }
  receive(note: Note) {
    const current = this.get(note.id)
    if (!current) {
      this.put(note)
      return
    }
    if (note.version <= current.version) return
    if (current.pending) this.put({ ...current, conflict: note })
    else
      this.put({
        ...note,
        attachment: current.attachment?.hash === note.file ? current.attachment : undefined,
      })
  }
  resolve(id: string, choice: 'mine' | 'theirs' | 'merge') {
    const local = this.get(id),
      other = local?.conflict
    if (!local || !other) throw Error('No conflicting edit')
    if (choice === 'theirs') {
      this.put({ ...other, attachment: other.file === local.file ? local.attachment : undefined })
      return
    }
    const body = choice === 'merge' ? local.body + '\n' + other.body : local.body
    if (body.length > 2000) throw Error('Combined note is too long. Choose one version.')
    this.put({ ...local, body, version: other.version, conflict: undefined, pending: this.uuid() })
  }
  checkpoint(id: string, hash: string, confirmed: number) {
    const current = this.get(id)
    if (current?.attachment?.hash !== hash) return
    this.put({ ...current, attachment: { ...current.attachment, confirmed } })
  }
}
