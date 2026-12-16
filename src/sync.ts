import type { Note, Result, Write } from './model'
import { Journal } from './storage'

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
        throw Error('Sync failed (' + response.status + ')')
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

export async function sync(
  journal: Journal,
  remote: ReturnType<typeof connect>,
  options: { offline: boolean; interrupt: boolean; changed?: () => void },
) {
  if (options.offline) return 'Offline · changes saved on this device.'
  let resumed = 0,
    drop = options.interrupt
  for (const item of journal.list()) {
    if (item.conflict) continue
    const { id, title, body, version, pending, file } = item
    if (pending) {
      const result = await remote.push({ id, title, body, version, mutation: pending, file })
      if (!result.ok) {
        journal.receive(result.note)
        continue
      }
      journal.applied(id, pending, result.note)
      options.changed?.()
    }
    const upload = journal.get(id)?.attachment
    if (!upload || upload.confirmed === upload.parts.length) continue
    // A lost reply makes local progress a lower bound. Ask the server before sending bytes.
    const { hash, parts } = upload
    let { confirmed } = await remote.cursor(hash)
    if (confirmed > 0) resumed = confirmed
    journal.checkpoint(id, hash, confirmed)
    while (confirmed < parts.length) {
      const response = await remote.send(hash, confirmed, parts[confirmed], drop && confirmed === 1)
      if (response.confirmed <= confirmed || response.confirmed > parts.length)
        throw Error('Invalid upload cursor')
      confirmed = response.confirmed
      journal.checkpoint(id, hash, confirmed)
      options.changed?.()
    }
    drop = false
  }
  for (const note of await remote.pull()) journal.receive(note)
  if (journal.list().some((n) => n.conflict)) return 'Two edits need your review.'
  return resumed ? 'Resumed after part ' + resumed + '. Upload complete.' : 'All changes synced.'
}
