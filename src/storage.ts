import { starter, type Content, type Local, type Note, type Attachment, type Write } from './model'
import { planMerge } from './merge'

function baseline({ title, body }: Note) {
  return { title, body }
}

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
  get(id: string): Local | undefined {
    const [row] = this.db.getAllSync<{ value: string }>('SELECT value FROM journal WHERE id=?', id)
    return row ? JSON.parse(row.value) : undefined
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
      id: record.id,
      title: record.title,
      body: record.body,
      // A second offline save still descends from the same synchronized revision.
      base: current?.pending ? current.base : current && baseline(current),
      version: current?.version ?? 0,
      pending: this.uuid(),
      retry: undefined,
    }
    if (attachment) {
      next.attachment = attachment
      next.file = attachment.hash
    }
    this.put(next)
  }
  prepare(id: string, key: string): Write | undefined {
    const current = this.get(id)
    if (!current || current.conflict) return
    if (current.inFlight) return current.inFlight.mutation === key ? current.inFlight : undefined
    if (current.pending !== key) return
    const { title, body, version, file } = current
    const inFlight = { id, title, body, version, file, mutation: key }
    // A crash can happen between the server commit and the local acknowledgement.
    // Preserve the exact outbound write even if a subsequent save changes the draft.
    this.put({ ...current, inFlight })
    return inFlight
  }
  applied(id: string, key: string, note: Note) {
    const current = this.get(id)
    if (!current || current.conflict) return
    if (current.pending !== key) {
      if (current.inFlight?.mutation === key)
        this.put({
          ...current,
          version: note.version,
          base: baseline(note),
          inFlight: undefined,
          retry: undefined,
        })
      return
    }
    this.put({ ...note, attachment: current.attachment })
  }
  failed(id: string, kind: 'note' | 'upload', key: string) {
    const current = this.get(id)
    if (!current || current.conflict) return
    if (kind === 'note') {
      if (current.inFlight?.mutation !== key) return
    } else {
      const file = current.attachment
      if (current.pending || file?.hash !== key || file.confirmed === file.parts.length) return
    }
    this.put({ ...current, retry: kind })
  }
  receive(note: Note) {
    const current = this.get(note.id)
    if (!current) {
      this.put(note)
      return
    }
    if (note.version <= (current.conflict?.version ?? current.version)) return
    if (current.pending)
      this.put({ ...current, conflict: note, inFlight: undefined, retry: undefined })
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
    const proposal = choice === 'merge' ? planMerge(local, other) : null
    if (proposal && !proposal.ok) throw Error(proposal.reason)
    this.put({
      ...local,
      title: proposal?.title ?? local.title,
      body: proposal?.body ?? local.body,
      file: proposal?.file ?? local.file,
      base: baseline(other),
      version: other.version,
      inFlight: undefined,
      conflict: undefined,
      retry: undefined,
      pending: this.uuid(),
    })
  }
  checkpoint(id: string, hash: string, confirmed: number) {
    const current = this.get(id)
    if (current?.attachment?.hash !== hash) return
    this.put({ ...current, retry: undefined, attachment: { ...current.attachment, confirmed } })
  }
}
