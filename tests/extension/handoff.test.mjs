import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { createMinxHandoff } from '../../extension/handoff.js'

const origin = 'https://minx.chat'
const page = origin + '/import'
const transferType = 'minx-archive-handoff-v1'
const chunkSize = 512 * 1024

function event() {
  const listeners = new Set()
  return {
    listeners,
    addListener: listener => listeners.add(listener),
    removeListener: listener => listeners.delete(listener),
    emit: (...args) => [...listeners].map(listener => listener(...args)),
  }
}

function deferred() {
  let resolve
  const promise = new Promise(finish => { resolve = finish })
  return { promise, resolve }
}

function setup(t, status = 'complete') {
  const onMessageExternal = event()
  const onRemoved = event()
  const onUpdated = event()
  const created = [], navigated = [], closed = []
  let now = 1_000, loadStatus = status
  const api = { runtime: { onMessageExternal }, tabs: {
    onRemoved, onUpdated,
    async create(options) {
      assert.deepEqual(options, { url: 'about:blank', active: true })
      const id = created.length + 11
      created.push(id)
      return { id, status: loadStatus }
    },
    async get(id) { return { id, status: loadStatus } },
    async update(id, { url }) {
      navigated.push({ id, url })
      onUpdated.emit(id, { status: 'loading' })
      onUpdated.emit(id, { status: 'complete' })
    },
    async remove(id) { closed.push(id) },
  } }
  const handoff = createMinxHandoff(api, { now: () => now })
  t.after(() => handoff.dispose())

  function consume(transfer = navigated.at(-1), index = 0, overrides = {}, claimed = {}) {
    const nonce = new URL(transfer.url).hash.slice('#handoff='.length)
    const sender = { origin, url: page, frameId: 0, tab: { id: transfer.id }, documentId: 'first-document', ...overrides }
    const request = { type: transferType, nonce, index, ...claimed }
    const response = deferred()
    const accepted = onMessageExternal.emit(request, sender, response.resolve).includes(true)
    return accepted ? response.promise : undefined
  }

  return { handoff, api, created, navigated, closed, consume, expire: () => { now += 15 * 60_000 }, ready: () => { loadStatus = 'complete' } }
}

test('sends the exact transfer in ordered 512 KiB chunks and consumes the offer once', async t => {
  const { api, handoff, navigated, consume } = setup(t)
  const raw = Buffer.alloc(chunkSize + 9, 188)
  raw.write('Synthetic transfer only')
  await handoff.open(new Blob([raw]))
  assert.deepEqual(navigated.map(transfer => transfer.id), [11])
  assert.match(navigated[0].url, /^https:\/\/minx\.chat\/import#handoff=[a-f0-9]{32}$/)

  // Chromium can emit a loading event when the receiving page clears the local fragment.
  api.tabs.onUpdated.emit(11, { status: 'loading' })
  assert.equal(consume(undefined, 1), undefined)
  const hash = createHash('sha256').update(raw).digest('hex')
  const first = await consume()
  assert.deepEqual(first, { index: 0, size: raw.length, hash, data: raw.subarray(0, chunkSize).toString('base64') })
  assert.equal(consume(), undefined)
  api.tabs.onUpdated.emit(11, { status: 'loading' })
  const second = await consume(undefined, 1)
  assert.deepEqual(second, { index: 1, size: raw.length, hash, data: raw.subarray(chunkSize).toString('base64') })
  assert.equal(consume(undefined, 1), undefined)
})

test('requires the exact Minx page, target tab, top frame, document and nonce', async t => {
  const { handoff, consume, navigated } = setup(t)
  await handoff.open(new Blob(['A fictional note']))
  for (const host of [page + '?transfer=1', page + '#handoff=' + '0'.repeat(32), page + '#other', origin + '/different', 'https://www.minx.chat/import', 'https://member@minx.chat/import', 'http://minx.chat/import', 'https://minx.chat:444/import']) {
    assert.equal(consume(undefined, 0, { url: host }), undefined)
  }
  for (const sender of [{ origin: 'https://example.com' }, { frameId: 3 }, { tab: { id: 42 } }, { tab: undefined }, { documentId: '' }]) {
    assert.equal(consume(undefined, 0, sender), undefined)
  }
  for (const request of [{ nonce: '0'.repeat(32) }, { nonce: 'X'.repeat(32) }, { index: '0' }, { index: -1 }, { type: 'other' }]) {
    assert.equal(consume(undefined, 0, {}, request), undefined)
  }
  assert.equal(Buffer.from((await consume(undefined, 0, { url: navigated[0].url })).data, 'base64').toString(), 'A fictional note')
})

test('revokes the offer on a new document claim, tab discard, or tab closure', async t => {
  const { api, handoff, consume } = setup(t)
  const transfer = new Blob([Buffer.alloc(chunkSize + 1)])
  await handoff.open(transfer)
  assert.ok(await consume())
  assert.equal(consume(undefined, 1, { documentId: 'replacement-document' }), undefined)
  assert.equal(consume(undefined, 1), undefined)

  await handoff.open(transfer)
  api.tabs.onRemoved.emit(12)
  assert.equal(consume(), undefined)

  await handoff.open(transfer)
  api.tabs.onUpdated.emit(13, { discarded: true })
  assert.equal(consume(), undefined)
})

test('waits for the new blank tab before navigating and cancels earlier pending opens', async t => {
  const { api, handoff, created, navigated, closed, consume, ready } = setup(t, 'loading')
  const first = handoff.open(new Blob(['first']))
  const firstRejected = assert.rejects(first)
  await Promise.resolve()
  assert.deepEqual(created, [11])
  assert.deepEqual(navigated, [])

  await Promise.resolve()
  const second = handoff.open(new Blob(['second']))
  await Promise.resolve()
  ready()
  api.tabs.onUpdated.emit(12, { status: 'complete' })
  await second
  await firstRejected
  assert.deepEqual(closed, [11])
  assert.deepEqual(navigated.map(entry => entry.id), [12])
  assert.equal(Buffer.from((await consume()).data, 'base64').toString(), 'second')
})

test('expires a pending chunk, rejects contention and disposes its event listeners', async t => {
  const { api, handoff, consume, expire } = setup(t)
  const release = deferred()
  class SlowTransfer extends Blob {
    slice(...args) {
      const sliced = super.slice(...args)
      const read = sliced.arrayBuffer.bind(sliced)
      sliced.arrayBuffer = async () => { await release.promise; return read() }
      return sliced
    }
  }
  await handoff.open(new SlowTransfer(['A fictional conversation']))
  const first = consume()
  assert.ok(first)
  assert.equal(consume(), undefined)
  expire()
  release.resolve()
  assert.equal(await first, undefined)
  assert.equal(consume(), undefined)

  await handoff.open(new Blob(['another']))
  handoff.dispose()
  assert.equal(consume(), undefined)
  assert.equal(api.runtime.onMessageExternal.listeners.size, 0)
  assert.equal(api.tabs.onUpdated.listeners.size, 0)
  assert.equal(api.tabs.onRemoved.listeners.size, 0)
  await assert.rejects(handoff.open(new Blob(['another'])))
})

test('rejects invalid transfer sizes and closes its blank tab on a failed navigation', async t => {
  const { api, handoff, created, closed, consume } = setup(t)
  class OversizedTransfer extends Blob { get size() { return 64 * 1024 * 1024 + 1 } }
  await assert.rejects(handoff.open(new Blob()))
  await assert.rejects(handoff.open(new OversizedTransfer()))
  assert.deepEqual(created, [])
  api.tabs.update = async () => { throw new Error('synthetic navigation failure') }
  await assert.rejects(handoff.open(new Blob(['third'])))
  assert.deepEqual(closed, [11])
  const transfer = { id: 11, url: page + '#handoff=' + '0'.repeat(32) }
  assert.equal(consume(transfer), undefined)
})
