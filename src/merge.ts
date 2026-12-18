import type { Local, Note } from './model'

type Proposal =
  | { ok: false; reason: string }
  | { ok: true; title: string; body: string; file: string | null; detail: string }

function addition(text: string, base: string) {
  if (!text.startsWith(base)) return
  const rest = text.slice(base.length)
  // "Pine" -> "Pinewood" is a rewrite, not a new observation.
  if (/^\s/.test(rest)) return rest.trim()
}

// Preview and commit use the same rules. Resolving always requires a human choice.
export function planMerge(device: Local, team: Note): Proposal {
  const base = device.base
  if (device.file && team.file && device.file !== team.file)
    return { ok: false, reason: 'Different surveys. Choose a copy to keep its file.' }
  const file = device.file ?? team.file ?? null
  if (device.title !== team.title && device.title !== base?.title && team.title !== base?.title)
    return { ok: false, reason: 'Both site names changed. Choose which copy to keep.' }
  const title = device.title === base?.title ? team.title : device.title
  let body: string
  let detail: string
  if (device.body === team.body) {
    body = team.body
    detail = 'Identical text kept once'
  } else if (device.body === base?.body || team.body === base?.body) {
    body = device.body === base.body ? team.body : device.body
    detail = 'Only one observation changed'
  } else {
    const mine = base && addition(device.body, base.body)
    const theirs = base && addition(team.body, base.body)
    if (mine && theirs) {
      // The next edit is based on team.version. Keep that body as the prefix
      // so a further append during review can be reconciled the same way.
      body = mine === theirs ? team.body : team.body + '\n' + mine
      detail = mine === theirs ? 'Matching addition kept once' : 'Shared opening kept once'
    } else {
      body = device.body + '\n' + team.body
      detail = 'Both observations in full'
    }
  }
  if (body.length > 2000)
    return { ok: false, reason: 'Together these exceed 2,000 characters. Choose one copy.' }
  return { ok: true, title, body, file, detail }
}
