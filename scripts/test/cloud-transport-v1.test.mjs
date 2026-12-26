import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { enqueueSenseDelete, enqueueSenseUpsert } from '../../src/lib/cloudOutbox.js'

// Exercise the production ack/reconcile paths without initializing a Firebase app.
const hook = registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('/firebase-stub.mjs')) return { format: 'module', shortCircuit: true, source: `
      export const getFirestore = null, initializeFirestore = null, onSnapshot = null,
        persistentLocalCache = null, persistentMultipleTabManager = null
      export const doc = (...parts) => parts.at(-1), collection = doc
      export const getDocs = key => key === 'senses' ? [{data: () => ({id:'old',word:'old',savedAt:1})}] : []
      export const writeBatch = () => ({set() {}, commit() { globalThis.commits++ }})
      export const deleteDoc = () => { throw new Error('delete denied') }
      export const setDoc = async () => {}
      export const getDoc = async () => ({data: () => undefined})
    ` }
    const result = nextLoad(url, context)
    if (url.endsWith('/services/cloudSync.js')) {
      result.source = result.source.toString().replace('function getFirebaseClient() {', 'function getFirebaseClient() { return {db:{}};')
    }
    return result
  },
  resolve(specifier, context, nextResolve) {
    if (specifier === 'firebase/firestore') return { url: new URL('./firebase-stub.mjs', import.meta.url).href, shortCircuit: true }
    return nextResolve(specifier, context)
  },
})
const { flushOutboxToCloud, loadFirebase, syncLocalAndCloud } = await import('../../src/services/cloudSync.js')
await loadFirebase()
hook.deregister()

test('only acknowledge valid senses actually sent in a mixed batch', async () => {
  let outbox = enqueueSenseUpsert(null, { id: 'missing', word: '' })
  outbox = enqueueSenseUpsert(outbox, { id: 'valid', word: 'valid' })
  const result = await flushOutboxToCloud('test', { getOutbox: () => outbox, saveOutbox: next => { outbox = next } })
  assert.equal(result.ok, false)
  assert.equal(result.writes, 1)
  assert.deepEqual(Object.keys(outbox.ops), ['sense:missing'])
  assert.equal(outbox.ops['sense:missing'].attempts, 1)
})

test('session change stops subsequent writes and leaves the durable outbox intact', async () => {
  globalThis.commits = 0
  const outbox = enqueueSenseDelete(enqueueSenseUpsert(null, { id: 'valid', word: 'valid' }), 'old')
  const result = await flushOutboxToCloud('test', {
    getOutbox: () => outbox, isCurrent: () => !globalThis.commits, saveOutbox: () => assert.fail('stale ack'),
  })
  assert.equal(result.reason, 'stale-session')
  assert.equal(globalThis.commits, 1)
  delete globalThis.commits
})

test('reconciliation never reports a failed cloud deletion as synced', async () => {
  await assert.rejects(syncLocalAndCloud('test', {}, { deletedMapOverride: { old: Date.now() } }), /delete denied/)
})
