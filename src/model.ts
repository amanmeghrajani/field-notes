export type Content = { id: string; title: string; body: string }
export type Note = Content & { version: number; file?: string | null }
export type Attachment = { hash: string; parts: string[]; confirmed: number }
export type Local = Note & {
  base?: Pick<Note, 'title' | 'body'>
  pending?: string
  inFlight?: Write
  conflict?: Note
  attachment?: Attachment
  retry?: 'note' | 'upload'
}
export type Write = Note & { mutation: string }
export type Result = { ok: boolean; note: Note }
export const starter: Note = {
  id: 'oak-bend',
  title: 'Oak Bend',
  body: 'Two herons at the north bank.',
  version: 1,
}
export const trace = Array.from({ length: 180 }, (_, i) =>
  [i, 120 + Math.round(12 * Math.sin(i / 22)), i % 11].join(','),
).join('\n')
export const split = (text: string) =>
  [0, 1, 2].map((i) =>
    text.slice(Math.floor((i * text.length) / 3), Math.floor(((i + 1) * text.length) / 3)),
  )
export function statusOf(note: Local) {
  if (note.conflict) return 'Conflict'
  if (note.retry === 'note') return 'Retry needed'
  if (note.retry === 'upload') return 'Upload paused'
  if (note.pending) return 'Queued'
  if (note.attachment && note.attachment.confirmed < note.attachment.parts.length)
    return 'Uploading'
  return 'Synced'
}
