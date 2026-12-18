import type { Attachment, Note, Result, Write } from './model'
import { Journal } from './storage'

export class SyncError extends Error {
  constructor(readonly status: number) {
    super('Sync failed (' + status + ')')
  }
}

export function connect(origin: string) {
  async function call<T>(path: string, method = 'GET', payload?: object, drop = false): Promise<T> {
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), 7000)
    try {
      const response = await fetch(origin + path, {
        method,
        headers: { 'Content-Type': 'application/json', ...(drop ? { 'X-Lab-Drop': 'yes' } : {}) },
        body: payload ? JSON.stringify(payload) : undefined,
        signal: abort.signal,
      })
      if (!response.ok && !(path.startsWith('/notes/') && response.status === 409))
        throw new SyncError(response.status)
      return await response.json()
    } finally {
      clearTimeout(timer)
    }
  }
  return {
    pull: () => call<Note[]>('/notes'),
    push: (write: Write) => call<Result>('/notes/' + write.id, 'PUT', write),
    peer: (id: string) => call<Note>('/lab/peer/' + id, 'POST', {}),
    cursor: (hash: string) => call<{ confirmed: number }>('/uploads/' + hash),
    send: (hash: string, index: number, text: string, drop: boolean) =>
      call<{ confirmed: number }>('/uploads/' + hash, 'PUT', { index, text }, drop),
  }
}

type Remote = ReturnType<typeof connect>
type SyncOptions = { offline: boolean; interrupt: boolean | string; changed?: () => void }

// Return the initial server offset or null when only this file needs another attempt.
// A missing reply is ambiguous. Never advance a cursor until the server confirms it.
async function transfer(
  remote: Remote,
  { hash, parts }: Attachment,
  drop: boolean,
  checkpoint: (count: number) => void,
) {
  const cursor = await remote.cursor(hash).catch(() => null)
  if (
    !cursor ||
    !Number.isInteger(cursor.confirmed) ||
    cursor.confirmed < 0 ||
    cursor.confirmed > parts.length
  )
    return null
  let index = cursor.confirmed
  checkpoint(index)
  while (index < parts.length) {
    const next = await remote.send(hash, index, parts[index], drop && index === 1).catch(() => null)
    if (
      !next ||
      !Number.isInteger(next.confirmed) ||
      next.confirmed <= index ||
      next.confirmed > parts.length
    )
      return null
    index = next.confirmed
    checkpoint(index)
  }
  return cursor.confirmed
}

export async function sync(journal: Journal, remote: Remote, options: SyncOptions) {
  if (options.offline) return 'Offline · changes saved on this device.'
  const unconfirmed = new Set<string>()
  // Save text first so an interrupted attachment cannot hold up unrelated observations.
  for (const { id, pending, inFlight, conflict } of journal.list()) {
    if (!pending || conflict) continue
    // Resolve the previous receipt before submitting an edit based on that revision.
    const keys =
      inFlight && inFlight.mutation !== pending ? [inFlight.mutation, pending] : [pending]
    for (const key of keys) {
      const write = journal.prepare(id, key)
      if (!write) break
      const result = await remote.push(write).catch(() => null)
      if (!result) {
        unconfirmed.add(id)
        journal.failed(id, 'note', key)
      } else if (result.ok) journal.applied(id, key, result.note)
      else journal.receive(result.note)
      options.changed?.()
      if (!result?.ok) break
    }
  }

  // If a push committed and the reply was lost, the pulled revision might be our own.
  // Retry that mutation with its original key before deciding whether two writers collided.
  for (const note of await remote.pull()) {
    if (!unconfirmed.has(note.id)) journal.receive(note)
  }
  options.changed?.()

  let resumed = 0
  let interrupt = options.interrupt
  for (const { id, pending, attachment, conflict } of journal.list()) {
    if (pending || conflict || !attachment || attachment.confirmed === attachment.parts.length)
      continue
    const drop = interrupt === true || interrupt === id
    if (drop) interrupt = false
    const offset = await transfer(remote, attachment, drop, (confirmed) => {
      journal.checkpoint(id, attachment.hash, confirmed)
      options.changed?.()
    })
    if (offset === null) {
      journal.failed(id, 'upload', attachment.hash)
      options.changed?.()
    } else if (offset > 0) resumed = offset
  }

  const notes = journal.list()
  const failures = notes.filter((n) => n.retry)
  if (failures.length === 1 && failures[0].retry === 'upload')
    return 'Upload interrupted. Sync to resume.'
  if (failures.length > 0)
    return (
      failures.length +
      (failures.length === 1 ? ' note needs' : ' notes need') +
      ' a retry. Sync again.'
    )
  if (notes.some((n) => n.conflict)) return 'Two edits need your review.'
  if (notes.some((n) => n.pending)) return 'Newer edits queued. Sync again.'
  return resumed ? 'Resumed after part ' + resumed + '. Upload complete.' : 'All changes synced.'
}
