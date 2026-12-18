import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { api } from '../server/api.ts'
import { Journal } from '../src/storage.ts'
import { starter, trace, split, statusOf } from '../src/model.ts'
import { connect, sync, SyncError } from '../src/sync.ts'
import { planMerge } from '../src/merge.ts'

function client(path = ':memory:') {
  const db = new DatabaseSync(path)
  const journal = new Journal(
    {
      execSync: (sql) => db.exec(sql),
      runSync: (sql, ...args) => db.prepare(sql).run(...args),
      getAllSync: <T>(sql: string, ...args: string[]) => db.prepare(sql).all(...args) as T[],
    },
    randomUUID,
  )
  return { journal, close: () => db.close() }
}
const normal = { offline: false, interrupt: false }
const draft = { id: 'ridge', title: 'Ridge', body: 'North gate open.' }
async function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'notes-'))
  const svc = api(join(root, 'api.db')),
    server = svc.app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address === 'object')
  const url = 'http://127.0.0.1:' + address.port
  const path = join(root, 'client.db')
  const open = () => {
    const c = client(path)
    return c
  }
  t.after(() => {
    server.close()
    svc.close()
    rmSync(root, { recursive: true, force: true })
  })
  return { open, url, remote: connect(url) }
}
test('an offline create survives closing SQLite and makes no requests until reconnect', async (t) => {
  const { open, remote } = await setup(t)
  const first = open()
  first.journal.save(draft)
  const snapshot = first.journal.get(draft.id)!
  await sync(first.journal, remote, { ...normal, offline: true })
  assert.equal((await remote.pull()).length, 1)
  first.close()
  const second = open()
  assert.deepEqual(second.journal.get(draft.id), snapshot)
  await sync(second.journal, remote, normal)
  assert.equal(statusOf(second.journal.get(draft.id)!), 'Synced')
  assert.equal((await remote.pull()).length, 2)
  second.close()
})
test('a lost note response is idempotent even after another writer commits', async (t) => {
  const { remote } = await setup(t)
  const write = { ...draft, version: 0, mutation: randomUUID() }
  const receipt = await remote.push(write)
  await remote.peer(draft.id)
  assert.deepEqual(await remote.push(write), receipt)
  assert.equal((await remote.pull()).find((n) => n.id === draft.id)?.version, 2)
  await assert.rejects(remote.push({ ...write, body: 'Different' }), /422/)
})
for (const choice of ['merge', 'mine', 'theirs'] as const)
  test('conflict survives restart, resolved with ' + choice, async (t) => {
    const { open, remote } = await setup(t)
    const first = open()
    first.journal.save({ ...starter, body: 'My observation.' })
    const peer = await remote.peer(starter.id)
    await sync(first.journal, remote, normal)
    first.close()
    const second = open()
    assert.deepEqual(second.journal.get(starter.id)?.conflict, peer)
    second.journal.resolve(starter.id, choice)
    await sync(second.journal, remote, normal)
    const saved = (await remote.pull())[0]
    assert.equal(
      saved.body,
      choice === 'mine'
        ? 'My observation.'
        : choice === 'theirs'
          ? peer.body
          : 'My observation.\n' + peer.body,
    )
    assert.equal(saved.version, choice === 'theirs' ? 2 : 3)
    assert.equal(statusOf(second.journal.get(starter.id)!), 'Synced')
    second.close()
  })
test('lost second chunk response resumes at third part, then verifies all bytes', async (t) => {
  const { open, remote, url } = await setup(t)
  const first = open()
  const hash = createHash('sha256').update(trace).digest('hex')
  first.journal.save(draft, { hash, parts: split(trace), confirmed: 0 })
  assert.match(
    await sync(first.journal, remote, { offline: false, interrupt: true }),
    /Upload interrupted/,
  )
  assert.equal(first.journal.get(draft.id)?.attachment?.confirmed, 1)
  assert.equal((await remote.cursor(hash)).confirmed, 2)
  assert.equal((await fetch(url + '/uploads/' + hash + '/content')).status, 404)
  first.close()
  const second = open(),
    indexes: number[] = []
  await sync(
    second.journal,
    {
      ...remote,
      send: (...args) => {
        indexes.push(args[1])
        return remote.send(...args)
      },
    },
    normal,
  )
  assert.deepEqual(indexes, [2])
  assert.equal(statusOf(second.journal.get(draft.id)!), 'Synced')
  assert.equal((await remote.pull()).find((n) => n.id === draft.id)?.file, hash)
  assert.equal(await (await fetch(url + '/uploads/' + hash + '/content')).text(), trace)
  second.close()
})
test('out-of-order parts and corrupt final data cannot publish an attachment', async (t) => {
  const { remote } = await setup(t)
  const hash = 'a'.repeat(64)
  await assert.rejects(remote.send(hash, 1, 'bad', false), /409/)
  await remote.send(hash, 0, 'x', false)
  assert.equal((await remote.send(hash, 0, 'x', false)).confirmed, 1)
  await remote.send(hash, 1, 'z', false)
  await assert.rejects(remote.send(hash, 2, 'other', false), /422/)
  assert.equal((await remote.cursor(hash)).confirmed, 0)
})
test('a late response never erases an even newer local edit', () => {
  const c = client()
  c.journal.save(draft)
  const pending = c.journal.get(draft.id)?.pending!
  c.journal.save({ ...draft, body: 'Newer' })
  c.journal.applied(draft.id, pending, { ...draft, version: 1 })
  assert.equal(c.journal.get(draft.id)?.body, 'Newer')
  assert.notEqual(c.journal.get(draft.id)?.pending, pending)
  c.close()
})

test('a third edit arriving during review forces another explicit resolution', async (t) => {
  const { open, remote } = await setup(t)
  const c = open()
  c.journal.save({ ...starter, body: 'A second nest.' })
  await remote.peer(starter.id)
  await sync(c.journal, remote, normal)
  const newest = await remote.peer(starter.id)
  c.journal.resolve(starter.id, 'mine')
  await sync(c.journal, remote, normal)
  assert.equal(statusOf(c.journal.get(starter.id)!), 'Conflict')
  assert.equal(c.journal.get(starter.id)!.body, 'A second nest.')
  assert.deepEqual(c.journal.get(starter.id)!.conflict, newest)
  assert.equal((await remote.pull())[0].version, 3)
  c.close()
})

test('two independent local journals can exchange new records without overwriting offline work', async (t) => {
  const { remote, open } = await setup(t)
  const left = open(),
    right = client()
  left.journal.save(draft)
  right.journal.save({ ...starter, body: 'East bank.' })
  await sync(left.journal, remote, normal)
  await sync(right.journal, remote, normal)
  await sync(left.journal, remote, normal)
  for (const c of [left, right]) {
    assert.equal(c.journal.get(draft.id)?.body, draft.body)
    assert.equal(c.journal.get(starter.id)?.body, 'East bank.')
    c.close()
  }
})

function survey(text: string) {
  return {
    hash: createHash('sha256').update(text).digest('hex'),
    parts: split(text),
    confirmed: 0,
  }
}

test('a lost part reply leaves only that survey paused and other records sync in the same pass', async (t) => {
  const { open, remote, url } = await setup(t)
  const first = open()
  const older = survey('first survey\n' + trace)
  const later = survey('second survey\n' + trace)
  // The journal returns the most recent edit first. It hits the interruption.
  first.journal.save(draft, older)
  first.journal.save({ ...draft, id: 'creek', title: 'Creek' }, later)
  const team = await remote.peer(starter.id)
  const result = await sync(first.journal, remote, { ...normal, interrupt: true })
  assert.match(result, /Upload interrupted/)
  assert.equal(first.journal.get(starter.id)?.body, team.body)
  assert.equal(statusOf(first.journal.get(draft.id)!), 'Synced')
  assert.equal(statusOf(first.journal.get('creek')!), 'Upload paused')
  assert.equal((await remote.cursor(later.hash)).confirmed, 2)
  assert.equal(
    await (await fetch(url + '/uploads/' + older.hash + '/content')).text(),
    older.parts.join(''),
  )
  first.close()

  const next = open()
  assert.equal(statusOf(next.journal.get('creek')!), 'Upload paused')
  const sent: Array<[string, number]> = []
  await sync(
    next.journal,
    {
      ...remote,
      send: (...args) => {
        sent.push([args[0], args[1]])
        return remote.send(...args)
      },
    },
    normal,
  )
  assert.deepEqual(sent, [[later.hash, 2]])
  assert(next.journal.list().every((note) => statusOf(note) === 'Synced'))
  next.close()
})

test('a lost note receipt does not create a self-conflict or stop unrelated edits', async (t) => {
  const { open, remote } = await setup(t)
  const first = open()
  first.journal.save({ ...starter, body: 'North bank is clear.' })
  first.journal.save(draft)
  const key = first.journal.get(draft.id)?.pending
  const result = await sync(
    first.journal,
    {
      ...remote,
      push: async (write) => {
        const response = await remote.push(write)
        if (write.id === draft.id) throw Error('Lost response after commit')
        return response
      },
    },
    normal,
  )
  assert.match(result, /retry/i)
  assert.equal(first.journal.get(draft.id)?.pending, key)
  assert(!first.journal.get(draft.id)?.conflict)
  assert.equal(first.journal.get(starter.id)?.version, 2)
  first.close()
  const next = open()
  assert.equal(statusOf(next.journal.get(draft.id)!), 'Retry needed')
  assert.equal(await sync(next.journal, remote, normal), 'All changes synced.')
  assert.equal(next.journal.get(draft.id)?.version, 1)
  assert.equal(statusOf(next.journal.get(draft.id)!), 'Synced')
  assert.equal((await remote.pull()).find((n) => n.id === draft.id)?.version, 1)
  next.close()
})

test('invalid upload cursors cannot advance the local checkpoint', async (t) => {
  const { open, remote } = await setup(t)
  const c = open()
  c.journal.save(draft, survey(trace))
  for (const confirmed of [-1, 1.5, 4]) {
    const result = await sync(
      c.journal,
      {
        ...remote,
        cursor: async () => ({ confirmed }),
      },
      normal,
    )
    assert.match(result, /Upload interrupted/)
    assert.equal(c.journal.get(draft.id)?.attachment?.confirmed, 0)
  }
  assert.equal(await sync(c.journal, remote, normal), 'All changes synced.')
  assert.equal(c.journal.get(draft.id)?.attachment?.confirmed, 3)
  c.close()
})

for (const withPeer of [false, true]) {
  test(
    'a new edit after a lost note acknowledgement ' +
      (withPeer ? 'preserves a peer conflict' : 'builds on its own receipt'),
    async (t) => {
      const { open, remote } = await setup(t)
      const first = open()
      first.journal.save(draft)
      const original = first.journal.get(draft.id)!.pending
      await sync(
        first.journal,
        {
          ...remote,
          push: async (write) => {
            await remote.push(write)
            throw Error('No acknowledgement')
          },
        },
        normal,
      )
      first.journal.save({ ...draft, body: 'Two nests by the gate.' })
      first.close()
      const other = withPeer ? await remote.peer(draft.id) : undefined
      const next = open()
      const writes: string[] = []
      await sync(
        next.journal,
        {
          ...remote,
          push: async (write) => {
            writes.push(write.mutation)
            return remote.push(write)
          },
        },
        normal,
      )
      const local = next.journal.get(draft.id)!
      assert.equal(writes[0], original)
      assert.equal(writes.length, 2)
      assert.notEqual(writes[1], original)
      assert.equal(local.body, 'Two nests by the gate.')
      assert.deepEqual(local.conflict, other)
      const saved = (await remote.pull()).find((n) => n.id === draft.id)!
      assert.equal(saved.body, other?.body ?? local.body)
      assert.equal(saved.version, 2)
      assert.equal(statusOf(local), withPeer ? 'Conflict' : 'Synced')
      if (withPeer) {
        next.journal.resolve(draft.id, 'mine')
        await sync(next.journal, remote, normal)
        assert.equal(next.journal.get(draft.id)?.version, 3)
      }
      next.close()
    },
  )
}

test('the lab interrupts the selected file even if a different file starts first', async (t) => {
  const { open, remote } = await setup(t)
  const c = open()
  c.journal.save(draft, survey(trace))
  c.journal.save({ ...draft, id: 'lake' }, survey('later\n' + trace))
  await sync(c.journal, remote, { ...normal, interrupt: draft.id })
  assert.equal(statusOf(c.journal.get(draft.id)!), 'Upload paused')
  assert.equal(statusOf(c.journal.get('lake')!), 'Synced')
  c.close()
})

test('two offline additions share the original once across saves, restart and another conflict', async (t) => {
  const { open, remote } = await setup(t)
  const left = open()
  const right = client()
  const id = starter.id
  left.journal.save({ ...starter, body: starter.body + ' First draft.' })
  left.journal.save({ ...starter, body: starter.body + ' New tracks.' })
  const team = starter.body + '\nLevel rising.'
  right.journal.save({ ...starter, body: team })
  await sync(right.journal, remote, normal)
  await sync(left.journal, remote, normal)
  left.close()
  const reopened = open()
  reopened.journal.resolve(id, 'merge')
  assert.equal(reopened.journal.get(id)?.body, team + '\nNew tracks.')
  right.journal.save({ ...starter, body: team + '\nRain to the east.' })
  await sync(right.journal, remote, normal)
  await sync(reopened.journal, remote, normal)
  assert.equal(statusOf(reopened.journal.get(id)!), 'Conflict')
  reopened.journal.resolve(id, 'merge')
  await sync(reopened.journal, remote, normal)
  const saved = (await remote.pull())[0]
  assert.equal(saved.body, team + '\nRain to the east.\nNew tracks.')
  assert.equal(saved.version, 4)
  reopened.close()
  right.close()
})

test('combining a field edit with a teammate survey keeps the new title and file', async (t) => {
  const { open, remote, url } = await setup(t)
  const left = open()
  const right = client()
  const sample = survey(trace)
  const body = 'Fresh nests.'
  left.journal.save({ ...starter, body })
  right.journal.save({ ...starter, title: 'Lower Oak Bend' }, sample)
  await sync(right.journal, remote, normal)
  await sync(left.journal, remote, normal)
  left.journal.resolve(starter.id, 'merge')
  await sync(left.journal, remote, normal)
  const saved = (await remote.pull())[0]
  assert.equal(saved.file, sample.hash)
  assert.equal(saved.title, 'Lower Oak Bend')
  assert.equal(saved.body, body)
  assert.equal(await (await fetch(url + '/uploads/' + saved.file + '/content')).text(), trace)
  left.close()
  right.close()
})

test('matching additions fit even if concatenating the entire notes would exceed 2,000', () => {
  const c = client()
  const body = starter.body + ' Reed'.repeat(390)
  c.journal.save({ ...starter, body })
  c.journal.receive({ ...starter, body, version: 2 })
  c.journal.resolve(starter.id, 'merge')
  assert.equal(c.journal.get(starter.id)!.body, body)
  c.close()
})

test('legacy drafts and similar word stems keep the two full observations', () => {
  for (const base of [undefined, { title: starter.title, body: 'Pine' }]) {
    const local = { ...starter, base, body: 'Pinewood across the trail.' }
    const peer = { ...starter, body: 'Pine beside the gate.', version: 2 }
    const preview = planMerge(local, peer)
    assert(preview.ok)
    assert.equal(preview.body, local.body + '\n' + peer.body)
  }
})

test('an obsolete reply cannot lower the team version during review', () => {
  const c = client()
  c.journal.save({ ...starter, body: starter.body + ' Tracks.' })
  const newest = { ...starter, body: starter.body + '\nDusk.', version: 3 }
  c.journal.receive(newest)
  c.journal.receive({ ...starter, body: 'Earlier version.', version: 2 })
  const conflict = c.journal.get(starter.id)!
  assert.deepEqual(conflict.conflict, newest)
  const preview = planMerge(conflict, newest)
  assert(preview.ok)
  c.journal.resolve(starter.id, 'merge')
  assert.equal(c.journal.get(starter.id)?.body, preview.body)
  assert.equal(c.journal.get(starter.id)?.version, newest.version)
  c.close()
})

test('the teammate demo cannot append past the note limit', async (t) => {
  const { remote } = await setup(t)
  const full = { ...draft, body: 'x'.repeat(2000), version: 0, mutation: randomUUID() }
  const { note } = await remote.push(full)
  await assert.rejects(remote.peer(draft.id), (e) => e instanceof SyncError && e.status === 422)
  assert.deepEqual(
    (await remote.pull()).find((n) => n.id === draft.id),
    note,
  )
})

test('an acknowledged in-flight revision becomes the base of a newer draft', async (t) => {
  const { open, remote } = await setup(t)
  const left = open()
  left.journal.save(draft)
  await sync(
    left.journal,
    {
      ...remote,
      push: async (write) => {
        await remote.push(write)
        throw Error('Reply lost')
      },
    },
    normal,
  )
  left.journal.save({ ...draft, body: draft.body + ' Tracks.' })
  await remote.push({
    ...draft,
    version: 1,
    body: draft.body + ' Birds.',
    mutation: randomUUID(),
  })
  await sync(left.journal, remote, normal)
  left.journal.resolve(draft.id, 'merge')
  await sync(left.journal, remote, normal)
  assert.equal(left.journal.get(draft.id)?.body, draft.body + ' Birds.\nTracks.')
  left.close()
})

for (const kind of ['titles', 'surveys', 'length'] as const) {
  test('an unsafe combination preserves both copies for review · ' + kind, () => {
    const c = client()
    const mine = kind === 'surveys' ? survey(trace) : undefined
    c.journal.save(
      {
        ...starter,
        title: kind === 'titles' ? 'Upper bank' : starter.title,
        body: kind === 'length' ? 'x'.repeat(1500) : 'Dry.',
      },
      mine,
    )
    c.journal.receive({
      ...starter,
      version: 2,
      title: kind === 'titles' ? 'Lower bank' : starter.title,
      body: kind === 'length' ? 'y'.repeat(500) : 'Wet.',
      file: kind === 'surveys' ? survey('new\n' + trace).hash : null,
    })
    const before = c.journal.get(starter.id)!
    assert.throws(() => c.journal.resolve(starter.id, 'merge'), /choose/i)
    assert.deepEqual(c.journal.get(starter.id), before)
    c.journal.resolve(starter.id, 'theirs')
    assert.equal(c.journal.get(starter.id)?.body, before.conflict?.body)
    c.close()
  })
}
