import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

// A small in-memory Firestore that counts what the free plan bills. Two "devices" are two localStorages.
const store = new Map()
const watchers = new Set()
const bill = { reads: 0, writes: 0 }
const merge = (a, b) => {
  const out = { ...a }
  for (const [k, v] of Object.entries(b)) out[k] = v && typeof v === 'object' && !Array.isArray(v) ? merge(a?.[k] || {}, v) : v
  return out
}
const inside = path => [...store.keys()].filter(k => k.startsWith(`${path}/`) && !k.slice(path.length + 1).includes('/'))
const put = (path, data) => { bill.writes++; store.set(path, merge(store.get(path) || {}, data)); for (const w of watchers) w(path) }
globalThis.fakeStore = {
  doc: (_db, ...p) => p.join('/'),
  getDoc: async path => { bill.reads++; return { data: () => store.get(path) } },
  getDocs: async path => {
    const keys = inside(path)
    bill.reads += Math.max(1, keys.length)
    return keys.map(k => ({ id: k.split('/').pop(), data: () => store.get(k) }))
  },
  setDoc: async (path, data) => put(path, data),
  deleteDoc: async path => { bill.writes++; store.delete(path) },
  writeBatch: () => { const ops = []; return { set: (p, d) => ops.push([p, d]), commit: async () => ops.forEach(([p, d]) => put(p, d)) } },
  onSnapshot: (path, _options, next) => {
    const send = () => { bill.reads++; next({ data: () => store.get(path), metadata: { fromCache: false, hasPendingWrites: false } }) }
    const watch = changed => { if (changed === path) send() }
    watchers.add(watch)
    send()
    return () => watchers.delete(watch)
  },
}
const hook = registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('/quota-stub.mjs')) {
      return { format: 'module', shortCircuit: true, source: `
        export const getFirestore = null, initializeFirestore = null, persistentLocalCache = null, persistentMultipleTabManager = null
        export const { doc, getDoc, getDocs, setDoc, deleteDoc, writeBatch, onSnapshot } = globalThis.fakeStore
        export const collection = doc
      ` }
    }
    const result = nextLoad(url, context)
    if (url.endsWith('/services/cloudSync.js')) {
      result.source = result.source.toString().replace('function getFirebaseClient() {', 'function getFirebaseClient() { return {db:{}};')
    }
    return result
  },
  resolve(specifier, context, nextResolve) {
    if (specifier === 'firebase/firestore') return { url: new URL('./quota-stub.mjs', import.meta.url).href, shortCircuit: true }
    return nextResolve(specifier, context)
  },
})
const { flushOutboxToCloud, loadFirebase, subscribeUserCloud, syncLocalAndCloud } = await import('../../src/services/cloudSync.js')
await loadFirebase()
hook.deregister()
const { enqueueSenseUpsert } = await import('../../src/lib/cloudOutbox.js')
const { createCloudSessionCoordinator } = await import('../../src/lib/cloudSessionCoordinator.js')

const device = () => {
  const data = new Map()
  return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k) }
}
const use = d => Object.defineProperty(globalThis, 'localStorage', { value: d, configurable: true })
const words = n => Array.from({ length: n }, (_, i) => ({ id: `w${i}`, word: `word${i}`, definition: 'A test.', savedAt: 1 }))
const counted = async fn => { const before = { ...bill }; const result = await fn(); return { result, reads: bill.reads - before.reads, writes: bill.writes - before.writes } }

test('opening the app again costs one read, and a change on another phone still arrives', async () => {
  const phone = device(), laptop = device(), saved = words(300)
  use(phone)
  assert.equal((await syncLocalAndCloud('u', { senses: saved })).ok, true)
  const again = await counted(() => syncLocalAndCloud('u', { senses: saved }))
  assert.equal(again.result.unchanged, true)
  assert.deepEqual([again.reads, again.writes], [1, 0])

  use(laptop)
  const first = await syncLocalAndCloud('u', { senses: [] })
  assert.equal(first.senses.length, 300)
  let outbox = enqueueSenseUpsert(null, { id: 'new', word: 'fresh', definition: 'New.', savedAt: 2 })
  assert.equal((await flushOutboxToCloud('u', { getOutbox: () => outbox, saveOutbox: next => { outbox = next } })).ok, true)

  use(phone)
  const changed = await syncLocalAndCloud('u', { senses: saved })
  assert.equal(changed.unchanged, undefined)
  assert.ok(changed.senses.some(s => s.word === 'fresh'))
  assert.equal((await syncLocalAndCloud('u', { senses: changed.senses })).unchanged, true)
})

test('a device whose words were wiped loads them again', async () => {
  const phone = device()
  use(phone)
  await syncLocalAndCloud('v', { senses: words(5) })
  assert.equal((await syncLocalAndCloud('v', { senses: [] })).senses.length, 5)
})

test('an open app reloads only when another device writes', async () => {
  const phone = device(), laptop = device()
  use(phone)
  await syncLocalAndCloud('x', { senses: words(50) })
  const events = []
  const stop = subscribeUserCloud('x', { onReady: () => events.push('ready'), onSenses: rows => events.push(rows.length), onMeta: () => {} })
  await new Promise(setImmediate)
  assert.deepEqual(events, ['ready'])
  let outbox = enqueueSenseUpsert(null, { id: 'own', word: 'own', savedAt: 2 })
  await flushOutboxToCloud('x', { getOutbox: () => outbox, saveOutbox: next => { outbox = next } })
  await new Promise(setImmediate)
  assert.deepEqual(events, ['ready', 'ready'], 'its own writes do not reload anything')
  store.set('users/x/senses/far', { id: 'far', word: 'far' })
  const revs = store.get('users/x').revs
  assert.equal(Object.keys(revs).length, 1)
  put('users/x', { revs: { laptop: 5 } })
  await new Promise(setImmediate)
  assert.equal(events.at(-1), 52)
  stop()
  use(laptop)
})

test('ten page turns leave as one write per document', async () => {
  use(device())
  let sent = 0
  const outboxes = new Map()
  const c = createCloudSessionCoordinator({
    vocabStore: { loadAccountSnapshot: async () => null, loadOutbox: async u => outboxes.get(u), saveOutbox: async (u, o) => { outboxes.set(u, o); return { ok: true } } },
    getActiveState: () => ({ senses: [], preferences: {}, readingProgress: {}, readingTelemetry: {}, seenIds: [] }),
    applyActiveState: async () => {},
    getActiveOwner: () => 'u', setActiveOwner() {}, getLastCloudUid: () => 'u', setLastCloudUid() {},
    syncFn: async (_uid, s) => ({ ok: true, ...s }),
    flushFn: async (_uid, { getOutbox, saveOutbox }) => { sent += Object.keys((await getOutbox()).ops).length; await saveOutbox({ ops: {}, localRev: 0 }); return { ok: true } },
    subscribeFn: (_uid, h) => { h.onReady(); return () => {} },
    isOnline: () => true, flushDelayMs: 40,
  })
  await c.handleAuthResolved({ uid: 'u' })
  for (let page = 1; page <= 10; page++) await c.enqueueMetaChange('readingProgress', { inProgress: { cardIndex: page } })
  assert.equal(sent, 0)
  assert.equal(outboxes.get('u').ops['meta:readingProgress'].payload.inProgress.cardIndex, 10, 'saved on the device at once')
  await new Promise(r => setTimeout(r, 90))
  assert.equal(sent, 1)
  await c.enqueueMetaChange('readingProgress', { inProgress: { cardIndex: 11 } })
  await c.triggerSync()
  assert.equal(sent, 2, 'hiding the app sends what is waiting')
  c.dispose()
})
