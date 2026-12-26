// Decoupled Firebase Auth (Google) & Cloud Firestore Sync Engine.
// Automatically degrades to Local-First mode with zero errors when VITE_FIREBASE_*
// environment variables are absent (e.g. GitHub Actions CI or local dev without .env).

import {
  computeSenseDiff,
  mergePreferences,
  mergeReadingProgress,
  mergeReadingTelemetry,
  mergeSenses,
  readFirebaseEnvConfig,
  sanitizeSenseDocId,
  serializeSenseForFirestore,
} from '../lib/cloudSyncMerge.js'
import { acknowledgeSentOps, markOpsFailed } from '../lib/cloudOutbox.js'

// The Firebase SDK is as large as the rest of the app, so it is downloaded after the first page is on screen.
let initializeApp, getApps, getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signOut
let collection, deleteDoc, doc, getDoc, getDocs, getFirestore, initializeFirestore, onSnapshot
let persistentLocalCache, persistentMultipleTabManager, setDoc, writeBatch
let sdkLoading = null

export function loadFirebase() {
  sdkLoading ||= import('./firebaseSdk.js').then(sdk => {
    ;({
      initializeApp, getApps, getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signOut,
      collection, deleteDoc, doc, getDoc, getDocs, getFirestore, initializeFirestore, onSnapshot,
      persistentLocalCache, persistentMultipleTabManager, setDoc, writeBatch,
    } = sdk)
  }).catch(error => {
    sdkLoading = null // offline: the next call tries again
    throw error
  })
  return sdkLoading
}

const DIRTY_KEY = 'sagaCloudDirtyV1'
const DELETED_KEY = 'sagaCloudDeletedV1'
const LAST_UID_KEY = 'sagaLastCloudUidV1'
const ACTIVE_OWNER_KEY = 'sagaActiveOwnerV1'
const OWNER_TRANSITION_KEY = 'sagaOwnerTransitionV1'
const DEVICE_KEY = 'sagaDeviceIdV1'
const SEEN_REVS_KEY = 'sagaCloudRevsV1'
// The free plan allows 50,000 document reads a day for all readers together. Every device stamps
// users/{uid}.revs after it writes, so the others read one document and reload only when a stamp moved.
const FULL_RELOAD_MS = 7 * 86_400_000

export function getOwnerTransition() {
  const storage = getStorage()
  if (!storage) return null
  try {
    const raw = storage.getItem(OWNER_TRANSITION_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

export function setOwnerTransition(journal) {
  const storage = getStorage()
  if (!storage) return
  try {
    if (journal) storage.setItem(OWNER_TRANSITION_KEY, JSON.stringify(journal))
    else storage.removeItem(OWNER_TRANSITION_KEY)
  } catch {
    // Ignore storage errors
  }
}

export function clearOwnerTransition() {
  setOwnerTransition(null)
}

export function hasLegacyCloudMarkers() {
  const storage = getStorage()
  if (!storage) return false
  try {
    return Boolean(storage.getItem(DIRTY_KEY) || storage.getItem(DELETED_KEY))
  } catch {
    return false
  }
}

function dirtyStorageKey(uid) {
  const clean = String(uid || '').trim()
  return clean ? `${DIRTY_KEY}:${clean}` : DIRTY_KEY
}

function deletedStorageKey(uid) {
  const clean = String(uid || '').trim()
  return clean ? `${DELETED_KEY}:${clean}` : DELETED_KEY
}

export function getActiveOwner() {
  const storage = getStorage()
  if (!storage) return null
  try { return storage.getItem(ACTIVE_OWNER_KEY) || null } catch { return null }
}

export function setActiveOwner(owner) {
  const storage = getStorage()
  if (!storage) return
  try {
    if (owner) storage.setItem(ACTIVE_OWNER_KEY, String(owner))
    else storage.removeItem(ACTIVE_OWNER_KEY)
  } catch {
    // Ignore storage errors
  }
}

export function getLastCloudUid() {
  const storage = getStorage()
  if (!storage) return null
  try { return storage.getItem(LAST_UID_KEY) || null } catch { return null }
}

export function setLastCloudUid(uid) {
  const storage = getStorage()
  if (!storage) return
  try {
    if (uid) storage.setItem(LAST_UID_KEY, String(uid))
    else storage.removeItem(LAST_UID_KEY)
  } catch {
    // Ignore storage errors
  }
}

export function clearDeletedSenseMap(uid = getLastCloudUid()) {
  const storage = getStorage()
  if (!storage) return
  try { storage.removeItem(deletedStorageKey(uid)) } catch { /* ignore */ }
}

export function replaceDeletedSenseMap(uid, nextMap = {}) {
  const storage = getStorage()
  if (!storage) return
  const key = deletedStorageKey(uid)
  try {
    const clean = nextMap && typeof nextMap === 'object' ? nextMap : {}
    if (Object.keys(clean).length === 0) storage.removeItem(key)
    else storage.setItem(key, JSON.stringify(clean))
  } catch {
    // Ignore storage errors
  }
}

import { safeLocalStorage } from '../lib/safeStorage.js'

let cachedClient = undefined

function getStorage() {
  return safeLocalStorage()
}

export function isCloudConfigured(env = import.meta.env) {
  return Boolean(readFirebaseEnvConfig(env))
}

function getFirebaseClient() {
  if (cachedClient !== undefined) return cachedClient
  if (!initializeApp) return null // not downloaded yet
  const config = readFirebaseEnvConfig(import.meta.env)
  if (!config) {
    cachedClient = null
    return null
  }
  try {
    const app = getApps().length ? getApps()[0] : initializeApp(config)
    const auth = getAuth(app)
    let db
    try {
      db = initializeFirestore(app, {
        localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
      })
    } catch {
      db = getFirestore(app)
    }
    const provider = new GoogleAuthProvider()
    provider.setCustomParameters({ prompt: 'select_account' })
    cachedClient = { app, auth, db, provider, projectId: config.projectId }
    return cachedClient
  } catch {
    cachedClient = null
    return null
  }
}

export function markCloudDirty(dirty = true, uid = getLastCloudUid()) {
  const storage = getStorage()
  if (!storage) return
  const key = dirtyStorageKey(uid)
  try {
    if (dirty) storage.setItem(key, String(Date.now()))
    else storage.removeItem(key)
  } catch {
    // Ignore storage quota / private mode
  }
}

export function hasCloudDirty(uid = getLastCloudUid()) {
  const storage = getStorage()
  if (!storage) return false
  try {
    return Boolean(storage.getItem(dirtyStorageKey(uid)))
  } catch {
    return false
  }
}

export function readDeletedSenseMap(uid = getLastCloudUid()) {
  const storage = getStorage()
  if (!storage) return {}
  try {
    const parsed = JSON.parse(storage.getItem(deletedStorageKey(uid)) || '{}')
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function recordDeletedSense(senseId, uid = getLastCloudUid()) {
  if (!senseId) return
  const storage = getStorage()
  if (!storage) return
  try {
    const next = { ...readDeletedSenseMap(uid), [senseId]: Date.now() }
    storage.setItem(deletedStorageKey(uid), JSON.stringify(next))
  } catch {
    // Ignore storage errors
  }
}

export function getCurrentAuthUser() {
  const client = getFirebaseClient()
  if (!client) return null
  const fbUser = client.auth?.currentUser
  if (!fbUser) return null
  return {
    uid: fbUser.uid,
    email: fbUser.email || '',
    displayName: fbUser.displayName || fbUser.email || 'Google Reader',
    photoURL: fbUser.photoURL || '',
  }
}

export function subscribeAuthState(callback) {
  if (!isCloudConfigured()) {
    callback({ user: null, configured: false, ready: true })
    return () => {}
  }
  let active = true
  let stop = () => {}
  // Until the SDK has answered nobody is told "signed out": that would hide a signed-in reader's words.
  const start = () => loadFirebase().then(() => {
    const client = active && getFirebaseClient()
    if (client) stop = onAuthStateChanged(client.auth, () => callback({ user: getCurrentAuthUser(), configured: true, ready: true }))
    else if (active) callback({ user: null, configured: false, ready: true })
  }).catch(() => {
    if (active) globalThis.addEventListener?.('online', start, { once: true })
  })
  start()
  return () => {
    active = false
    globalThis.removeEventListener?.('online', start)
    stop()
  }
}

let signInInFlight = null

export async function signInWithGoogle() {
  // Normally loaded long before the button is pressed; awaiting it then would make Safari block the popup.
  if (!initializeApp && isCloudConfigured()) await loadFirebase().catch(() => {})
  const client = getFirebaseClient()
  if (!client) return { ok: false, reason: 'local-only' }
  if (signInInFlight) return signInInFlight
  signInInFlight = (async () => {
    try {
      const result = await signInWithPopup(client.auth, client.provider)
      return {
        ok: true,
        user: {
          uid: result.user.uid,
          email: result.user.email || '',
          displayName: result.user.displayName || result.user.email || 'Google Reader',
          photoURL: result.user.photoURL || '',
        },
      }
    } catch (err) {
      const code = String(err?.code || '')
      return { ok: false, reason: code || err?.message || 'sign-in-failed' }
    } finally {
      signInInFlight = null
    }
  })()
  return signInInFlight
}

export async function signOutGoogle() {
  const client = getFirebaseClient()
  if (!client) return { ok: false, reason: 'local-only' }
  await signOut(client.auth)
  return { ok: true }
}

function deviceId() {
  const storage = getStorage()
  try {
    let id = storage?.getItem(DEVICE_KEY)
    if (!id && storage) {
      id = `d${Math.random().toString(36).slice(2, 12)}`
      storage.setItem(DEVICE_KEY, id)
    }
    return id || ''
  } catch {
    return ''
  }
}

const otherDevices = revs => JSON.stringify(Object.entries(revs || {}).filter(([id]) => id !== deviceId()).sort())

function readSeenRevs(uid) {
  try { return JSON.parse(getStorage()?.getItem(`${SEEN_REVS_KEY}:${uid}`) || 'null') } catch { return null }
}

function saveSeenRevs(uid, seen) {
  try {
    if (seen) getStorage()?.setItem(`${SEEN_REVS_KEY}:${uid}`, JSON.stringify(seen))
    else getStorage()?.removeItem(`${SEEN_REVS_KEY}:${uid}`)
  } catch {
    // Without storage every start reloads everything, as before
  }
}

async function stampDevice(db, uid) {
  const id = deviceId()
  await setDoc(
    doc(db, 'users', uid),
    { updatedAt: Date.now(), schemaVersion: 1, ...(id ? { revs: { [id]: Date.now() } } : {}) },
    { merge: true },
  )
}

async function fetchUserCloudSnapshot(db, uid) {
  const [sensesSnap, metaSnap] = await Promise.all([
    getDocs(collection(db, 'users', uid, 'senses')),
    getDocs(collection(db, 'users', uid, 'meta')),
  ])
  const senses = []
  sensesSnap.forEach(d => {
    const data = d.data()
    if (data && data.id) senses.push(data)
  })
  const meta = {}
  metaSnap.forEach(d => {
    meta[d.id] = d.data()
  })
  return {
    senses,
    preferences: meta.preferences || {},
    readingProgress: meta.readingProgress || {},
    readingTelemetry: meta.readingTelemetry || {},
  }
}

async function writeBatchedSenses(db, uid, senses, isCurrent) {
  const valid = senses.map(serializeSenseForFirestore).filter(Boolean)
  const chunkSize = 400
  for (let i = 0; i < valid.length; i += chunkSize) {
    if (isCurrent && !isCurrent()) return
    const batch = writeBatch(db)
    for (const item of valid.slice(i, i + chunkSize)) {
      const ref = doc(db, 'users', uid, 'senses', sanitizeSenseDocId(item.id))
      batch.set(ref, item, { merge: true })
    }
    await batch.commit()
  }
}

function metaWithoutTimestamp(obj) {
  if (!obj || typeof obj !== 'object') return '{}'
  const copy = {}
  for (const k of Object.keys(obj).sort()) {
    if (k === 'updatedAt') continue
    copy[k] = obj[k]
  }
  return JSON.stringify(copy)
}

export async function syncLocalAndCloud(uid, localState, { replaceLocal = false, deletedMapOverride = null, isCurrent = null } = {}) {
  const client = getFirebaseClient()
  if (!client || !uid) return { ok: false, reason: 'local-only' }
  const { db } = client
  const deletedMap = deletedMapOverride && typeof deletedMapOverride === 'object'
    ? deletedMapOverride
    : readDeletedSenseMap(uid)
  // Read the stamps before the documents: a change made in between is then seen as new next time.
  const revs = (await getDoc(doc(db, 'users', uid)))?.data()?.revs
  const seen = readSeenRevs(uid)
  const stamped = Boolean(revs?.[deviceId()])
  if (
    !replaceLocal && stamped && seen && seen.others === otherDevices(revs) && !hasCloudDirty(uid) &&
    Date.now() - seen.at < FULL_RELOAD_MS && (localState?.senses || []).length >= Math.min(1, seen.count)
  ) {
    return {
      ok: true,
      unchanged: true,
      senses: localState?.senses || [],
      preferences: localState?.preferences || {},
      readingProgress: localState?.readingProgress || {},
      readingTelemetry: localState?.readingTelemetry || {},
      stats: { reads: 1, writes: 0, deletes: 0 },
    }
  }
  const cloud = await fetchUserCloudSnapshot(db, uid)
  if (isCurrent && !isCurrent()) return { ok: false, reason: 'stale-session' }

  const localSenses = replaceLocal ? [] : (localState?.senses || [])
  const localProgress = replaceLocal ? {} : (localState?.readingProgress || {})
  const localPrefs = replaceLocal ? {} : (localState?.preferences || {})
  const localTelemetry = replaceLocal ? {} : (localState?.readingTelemetry || {})

  const mergedSenses = mergeSenses(localSenses, cloud.senses, deletedMap)
  const mergedProgress = mergeReadingProgress(localProgress, cloud.readingProgress)
  const mergedPrefs = mergePreferences(localPrefs, cloud.preferences)
  const mergedTelemetry = mergeReadingTelemetry(localTelemetry, cloud.readingTelemetry)

  if (isCurrent && !isCurrent()) return { ok: false, reason: 'stale-session' }

  const { toUpsert, toDelete } = computeSenseDiff(mergedSenses, cloud.senses, deletedMap)
  const prefsChanged = metaWithoutTimestamp(mergedPrefs) !== metaWithoutTimestamp(cloud.preferences)
  const progressChanged = metaWithoutTimestamp(mergedProgress) !== metaWithoutTimestamp(cloud.readingProgress)
  const telemetryChanged = metaWithoutTimestamp(mergedTelemetry) !== metaWithoutTimestamp(cloud.readingTelemetry)
  const anyWrite = toUpsert.length > 0 || toDelete.length > 0 || prefsChanged || progressChanged || telemetryChanged

  if (anyWrite) {
    if (toUpsert.length > 0) {
      await writeBatchedSenses(db, uid, toUpsert, isCurrent)
    }
    for (const delId of toDelete) {
      if (isCurrent && !isCurrent()) return { ok: false, reason: 'stale-session' }
      await deleteDoc(doc(db, 'users', uid, 'senses', sanitizeSenseDocId(delId)))
    }
    if (isCurrent && !isCurrent()) return { ok: false, reason: 'stale-session' }
    const metaWrites = []
    if (prefsChanged) metaWrites.push(setDoc(doc(db, 'users', uid, 'meta', 'preferences'), { ...mergedPrefs, updatedAt: Date.now() }, { merge: true }))
    if (progressChanged) metaWrites.push(setDoc(doc(db, 'users', uid, 'meta', 'readingProgress'), { ...mergedProgress, updatedAt: Date.now() }, { merge: true }))
    if (telemetryChanged) metaWrites.push(setDoc(doc(db, 'users', uid, 'meta', 'readingTelemetry'), { ...mergedTelemetry, updatedAt: Date.now() }, { merge: true }))
    if (metaWrites.length > 0) await Promise.all(metaWrites)
  }

  if (isCurrent && !isCurrent()) return { ok: false, reason: 'stale-session' }

  // Last, so that another device never sees the stamp before the data behind it.
  if (anyWrite || !stamped) await stampDevice(db, uid)
  saveSeenRevs(uid, { others: otherDevices(revs), at: Date.now(), count: mergedSenses.length })
  setLastCloudUid(uid)
  markCloudDirty(false, uid)
  return {
    ok: true,
    senses: mergedSenses,
    preferences: mergedPrefs,
    readingProgress: mergedProgress,
    readingTelemetry: mergedTelemetry,
    stats: {
      reads: cloud.senses.length + 4,
      writes: (anyWrite || !stamped ? 1 : 0) + toUpsert.length + (prefsChanged ? 1 : 0) + (progressChanged ? 1 : 0) + (telemetryChanged ? 1 : 0),
      deletes: toDelete.length,
    },
  }
}

export async function flushOutboxToCloud(uid, { getOutbox, saveOutbox, isCurrent = null, ignoreBackoff = false, now = Date.now() } = {}) {
  const client = getFirebaseClient()
  if (!client || !uid) return { ok: false, reason: 'local-only' }
  const owner = getActiveOwner()
  if (owner && owner !== uid) return { ok: false, reason: 'stale-owner' }

  const outbox = typeof getOutbox === 'function' ? await getOutbox() : { localRev: 0, ops: {} }
  const entries = Object.entries(outbox?.ops || {})
    .filter(([, op]) => op && (ignoreBackoff || !op.nextRetryAt || now >= Number(op.nextRetryAt)))
    .map(([key, op]) => ({ key, sentOpId: op.opId, op }))

  if (entries.length === 0) {
    return {
      ok: true,
      flushedCount: 0,
      writes: 0,
      deletes: 0,
      hasMorePending: Object.keys(outbox?.ops || {}).length > 0,
    }
  }

  const upsertSenses = entries.filter(e => e.op.kind === 'upsert_sense' && e.op.payload)
  const deleteSenses = entries.filter(e => e.op.kind === 'delete_sense' && e.op.targetId)
  const upsertMeta = entries.filter(e => e.op.kind === 'upsert_meta' && e.op.targetId)

  const acked = []
  const failed = []
  let writes = 0
  let deletes = 0
  let lastErr = null

  if (upsertSenses.length > 0) {
    const chunkSize = 400
    for (let i = 0; i < upsertSenses.length; i += chunkSize) {
      if (isCurrent && !isCurrent()) return { ok: false, reason: 'stale-session', writes, deletes }
      const chunk = upsertSenses.slice(i, i + chunkSize)
      const batch = writeBatch(client.db)
      const sent = []
      for (const entry of chunk) {
        const ser = serializeSenseForFirestore(entry.op.payload)
        if (!ser) {
          lastErr = 'invalid-sense'
          failed.push({ key: entry.key, sentOpId: entry.sentOpId })
          continue
        }
        const ref = doc(client.db, 'users', uid, 'senses', sanitizeSenseDocId(ser.id))
        batch.set(ref, ser, { merge: true })
        sent.push({ key: entry.key, sentOpId: entry.sentOpId })
      }
      if (sent.length) {
        try {
          await batch.commit()
          writes += sent.length
          acked.push(...sent)
        } catch (err) {
          lastErr = err?.code || err?.message || 'batch-commit-failed'
          failed.push(...sent)
        }
      }
    }
  }

  for (const entry of deleteSenses) {
    if (isCurrent && !isCurrent()) return { ok: false, reason: 'stale-session', writes, deletes }
    try {
      await deleteDoc(doc(client.db, 'users', uid, 'senses', sanitizeSenseDocId(entry.op.targetId)))
      deletes += 1
      acked.push({ key: entry.key, sentOpId: entry.sentOpId })
    } catch (err) {
      lastErr = err?.code || err?.message || 'delete-failed'
      failed.push({ key: entry.key, sentOpId: entry.sentOpId })
    }
  }

  for (const entry of upsertMeta) {
    if (isCurrent && !isCurrent()) return { ok: false, reason: 'stale-session', writes, deletes }
    try {
      await setDoc(
        doc(client.db, 'users', uid, 'meta', entry.op.targetId),
        { ...(entry.op.payload || {}), updatedAt: Date.now() },
        { merge: true },
      )
      writes += 1
      acked.push({ key: entry.key, sentOpId: entry.sentOpId })
    } catch (err) {
      lastErr = err?.code || err?.message || 'meta-push-failed'
      failed.push({ key: entry.key, sentOpId: entry.sentOpId })
    }
  }

  if (isCurrent && !isCurrent()) {
    return { ok: false, reason: 'stale-session', writes, deletes }
  }

  let latest = typeof getOutbox === 'function' ? await getOutbox() : outbox
  if (isCurrent && !isCurrent()) return { ok: false, reason: 'stale-session', writes, deletes }
  if (acked.length > 0) {
    latest = acknowledgeSentOps(latest, acked)
    // Data is safe already; without the stamp this device only reloads everything next time.
    try { await stampDevice(client.db, uid) } catch { saveSeenRevs(uid, null) }
  }
  if (failed.length > 0) {
    latest = markOpsFailed(latest, failed, lastErr || 'flush-failed')
  }
  if (typeof saveOutbox === 'function') {
    await saveOutbox(latest)
  }
  const remaining = Object.keys(latest?.ops || {}).length
  markCloudDirty(remaining > 0, uid)

  return {
    ok: failed.length === 0,
    reason: failed.length === 0 ? 'flushed' : (lastErr || 'partial-failure'),
    flushedCount: acked.length,
    writes,
    deletes,
    remainingOps: remaining,
    hasMorePending: remaining > 0,
  }
}

export async function pushSensesToCloud(uid, senses) {
  const client = getFirebaseClient()
  if (!client || !uid) return { ok: false, reason: 'local-only' }
  const owner = getActiveOwner()
  if (owner && owner !== uid) return { ok: false, reason: 'stale-owner' }
  markCloudDirty(true, uid)
  try {
    await writeBatchedSenses(client.db, uid, senses)
    markCloudDirty(false, uid)
    return { ok: true }
  } catch (err) {
    return { ok: false, reason: err?.code || err?.message || 'push-failed' }
  }
}

export async function deleteSenseFromCloud(uid, senseId) {
  const owner = getActiveOwner()
  if (owner && owner !== uid) return { ok: false, reason: 'stale-owner' }
  recordDeletedSense(senseId, uid)
  const client = getFirebaseClient()
  if (!client || !uid || !senseId) return { ok: false, reason: 'local-only' }
  markCloudDirty(true, uid)
  try {
    await deleteDoc(doc(client.db, 'users', uid, 'senses', sanitizeSenseDocId(senseId)))
    markCloudDirty(false, uid)
    return { ok: true }
  } catch (err) {
    return { ok: false, reason: err?.code || err?.message || 'delete-failed' }
  }
}

export async function pushMetaToCloud(uid, docId, payload) {
  const client = getFirebaseClient()
  if (!client || !uid) return { ok: false, reason: 'local-only' }
  const owner = getActiveOwner()
  if (owner && owner !== uid) return { ok: false, reason: 'stale-owner' }
  if (!['preferences', 'readingProgress', 'readingTelemetry'].includes(docId)) {
    return { ok: false, reason: 'invalid-meta-doc' }
  }
  markCloudDirty(true, uid)
  try {
    await setDoc(
      doc(client.db, 'users', uid, 'meta', docId),
      { ...(payload || {}), updatedAt: Date.now() },
      { merge: true },
    )
    markCloudDirty(false, uid)
    return { ok: true }
  } catch (err) {
    return { ok: false, reason: err?.code || err?.message || 'meta-push-failed' }
  }
}

/** Watches one document; loads the collections only when another device has written. */
export function subscribeUserCloud(uid, handlers) {
  const client = getFirebaseClient()
  if (!client || !uid) return () => {}
  let stopped = false
  let legacy = null
  let queue = Promise.resolve()
  const handle = async snap => {
    if (stopped || legacy) return
    const revs = snap.data()?.revs
    if (!revs?.[deviceId()]) {
      legacy = subscribeCollections(client.db, uid, handlers)
      return
    }
    const others = otherDevices(revs)
    if (readSeenRevs(uid)?.others === others) {
      handlers.onReady?.()
      return
    }
    const cloud = await fetchUserCloudSnapshot(client.db, uid)
    if (stopped) return
    handlers.onSenses?.(cloud.senses, { fromCache: false, hasPendingWrites: false })
    handlers.onMeta?.(cloud)
    saveSeenRevs(uid, { others, at: Date.now(), count: cloud.senses.length })
  }
  const stop = onSnapshot(
    doc(client.db, 'users', uid),
    { includeMetadataChanges: true }, // otherwise an unchanged document is never confirmed by the server
    snap => {
      if (snap.metadata.hasPendingWrites || snap.metadata.fromCache) return
      queue = queue.then(() => handle(snap)).catch(err => { handlers.onError?.(err) })
    },
    err => { handlers.onError?.(err) },
  )
  return () => {
    stopped = true
    stop()
    legacy?.()
  }
}

function subscribeCollections(db, uid, { onSenses, onMeta, onError }) {
  const unsubSenses = onSnapshot(
    collection(db, 'users', uid, 'senses'),
    snap => {
      if (snap.metadata.hasPendingWrites) return
      const rows = []
      snap.forEach(d => {
        const data = d.data()
        if (data && data.id) rows.push(data)
      })
      onSenses?.(rows, {
        fromCache: Boolean(snap.metadata.fromCache),
        hasPendingWrites: Boolean(snap.metadata.hasPendingWrites),
      })
    },
    err => { onError?.(err) },
  )
  const unsubMeta = onSnapshot(
    collection(db, 'users', uid, 'meta'),
    snap => {
      if (snap.metadata.hasPendingWrites) return
      const meta = {}
      snap.forEach(d => {
        meta[d.id] = d.data()
      })
      onMeta?.(meta, {
        fromCache: Boolean(snap.metadata.fromCache),
        hasPendingWrites: Boolean(snap.metadata.hasPendingWrites),
      })
    },
    err => { onError?.(err) },
  )
  return () => {
    unsubSenses()
    unsubMeta()
  }
}
