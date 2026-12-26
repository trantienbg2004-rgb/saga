import { safeLocalStorage } from './safeStorage.js'
import {
  mergePreferences,
  mergeReadingProgress,
  mergeReadingTelemetry,
  mergeSenses,
} from './cloudSyncMerge.js'
import {
  applyOutboxOverlayToSenses,
  countPendingOps,
  createOutboxState,
  enqueueMetaUpsert,
  enqueueSenseDelete,
  enqueueSenseUpsert,
} from './cloudOutbox.js'
import {
  DEFAULT_PREFERENCES,
  DEFAULT_READING_PROGRESS,
  DEFAULT_READING_TELEMETRY,
} from './vocabDb.js'

const EMPTY_GUEST_STATE = () => ({
  senses: [],
  preferences: { ...DEFAULT_PREFERENCES },
  readingProgress: { ...DEFAULT_READING_PROGRESS },
  readingTelemetry: { ...DEFAULT_READING_TELEMETRY },
  seenIds: [],
})

function hasNonEmptyUserData(state) {
  if (!state || typeof state !== 'object') return false
  if (Array.isArray(state.senses) && state.senses.length > 0) return true
  if (Object.keys(state.readingProgress?.completed || {}).length > 0) return true
  if (Array.isArray(state.seenIds) && state.seenIds.length > 0) return true
  if (Object.keys(state.readingTelemetry?.sessions || {}).length > 0) return true
  return false
}

export function createCloudSessionCoordinator({
  vocabStore,
  getActiveState,
  applyActiveState,
  getActiveOwner,
  setActiveOwner,
  getLastCloudUid,
  setLastCloudUid,
  getOwnerTransition = () => null,
  setOwnerTransition = () => {},
  clearOwnerTransition = () => {},
  hasLegacyCloudMarkers = () => false,
  readDeletedSenseMap,
  replaceDeletedSenseMap,
  hasCloudDirty,
  markCloudDirty,
  syncFn,
  flushFn = null,
  subscribeFn,
  signOutFn,
  getCurrentAuthUser = null,
  withLock = null,
  isOnline = () => (typeof navigator === 'undefined' ? true : navigator.onLine),
  onStatus = () => {},
  flushTimeoutMs = 4000,
  flushDelayMs = 0, // page turns and reviews wait this long and leave as one write per document
  storage = safeLocalStorage(),
} = {}) {
  let epoch = 0
  let activeUid = null
  let unsub = () => {}
  let inFlightSync = null
  let inFlightFlush = null
  let disposed = false
  let staleExternalSession = false
  let listenerHealthy = false
  let initialReconciled = false
  let currentOutbox = createOutboxState()
  let flushTimer = null

  const runWithLock = async fn => {
    if (typeof withLock === 'function') return withLock(fn)
    const locks = typeof navigator !== 'undefined' ? navigator?.locks : null
    if (locks && typeof locks.request === 'function') {
      return locks.request('saga-cloud-session-lock', fn)
    }
    return fn()
  }

  const isCurrent = (myEpoch, myUid) => !disposed && myEpoch === epoch && myUid === activeUid

  const cleanupListener = () => {
    listenerHealthy = false
    clearTimeout(flushTimer)
    flushTimer = null
    try { unsub() } catch { /* ignore */ }
    unsub = () => {}
  }

  const loadUidOutbox = async uid => {
    if (!uid || !vocabStore?.loadOutbox) return { ...createOutboxState(), hasRecord: false }
    const raw = await vocabStore.loadOutbox(uid)
    return { ...createOutboxState(raw), hasRecord: Boolean(raw?.hasRecord) }
  }

  const journalKey = uid => `sagaOutboxJournalV1:${uid}`
  const writeOutboxJournal = (uid, entry) => {
    if (!storage || !uid) return
    try { storage.setItem(journalKey(uid), JSON.stringify(entry)) } catch { /* ignore */ }
  }
  const readOutboxJournal = uid => {
    if (!storage || !uid) return null
    try {
      const raw = storage.getItem(journalKey(uid))
      return raw ? JSON.parse(raw) : null
    } catch { return null }
  }
  const clearOutboxJournal = uid => {
    if (!storage || !uid) return
    try { storage.removeItem(journalKey(uid)) } catch { /* ignore */ }
  }

  const persistUidOutbox = async (uid, outbox) => {
    if (!uid || !vocabStore?.saveOutbox) return { ok: true }
    return vocabStore.saveOutbox(uid, outbox)
  }

  const resolveAuthoritativeOutbox = async (ownerKey, snap) => {
    const storedOutbox = await loadUidOutbox(ownerKey)
    let mergedOps = {}
    if (storedOutbox.hasRecord) {
      // pending_outbox is SSOT: never let stale account_snapshots resurrect already-acked ops
      mergedOps = { ...(storedOutbox.ops || {}) }
      for (const [k, op] of Object.entries(snap?.pendingOps || {})) {
        if (!mergedOps[k] && Number(op?.localRev) > (storedOutbox.localRev || 0)) {
          mergedOps[k] = op
        }
      }
    } else {
      mergedOps = { ...(snap?.pendingOps || {}) }
    }
    const mergedRev = Math.max(Number(snap?.syncMeta?.localRev) || 0, storedOutbox.localRev || 0)
    let resolved = createOutboxState({ localRev: mergedRev, ops: mergedOps })

    const journal = readOutboxJournal(ownerKey)
    let recoveredFromJournal = false
    if (journal && typeof journal === 'object') {
      if (journal.kind === 'senses') {
        for (const s of journal.upsert || []) resolved = enqueueSenseUpsert(resolved, s)
        for (const id of journal.removeIds || []) resolved = enqueueSenseDelete(resolved, id)
        recoveredFromJournal = true
      } else if (journal.kind === 'meta' && journal.docId) {
        resolved = enqueueMetaUpsert(resolved, journal.docId, journal.payload)
        recoveredFromJournal = true
      }
    }

    if (recoveredFromJournal || (Object.keys(mergedOps).length > 0 && !storedOutbox.hasRecord)) {
      await persistUidOutbox(ownerKey, resolved)
    }
    if (recoveredFromJournal) clearOutboxJournal(ownerKey)
    return resolved
  }

  const snapshotOwner = async ownerUid => {
    const cur = getActiveState()
    const deletedMap = readDeletedSenseMap ? readDeletedSenseMap(ownerUid) : {}
    const outbox = ownerUid === activeUid ? currentOutbox : await loadUidOutbox(ownerUid)
    const dirty = (hasCloudDirty ? hasCloudDirty(ownerUid) : false) || countPendingOps(outbox) > 0
    return vocabStore.saveAccountSnapshot(ownerUid, {
      ...cur,
      deletedMap,
      pendingOps: outbox.ops,
      syncMeta: { localRev: outbox.localRev, lastReconciledAt: Date.now() },
      dirty,
      updatedAt: Date.now(),
    })
  }

  const restoreStateForOwner = async ownerKey => {
    const snap = await vocabStore.loadAccountSnapshot(ownerKey)
    const next = snap
      ? {
          senses: snap.senses || [],
          preferences: { ...DEFAULT_PREFERENCES, ...(snap.preferences || {}) },
          readingProgress: snap.readingProgress || { ...DEFAULT_READING_PROGRESS },
          readingTelemetry: snap.readingTelemetry || { ...DEFAULT_READING_TELEMETRY },
          seenIds: snap.seenIds || [],
        }
      : EMPTY_GUEST_STATE()
    await applyActiveState(next, { replaceLocal: true, ownerKey })
    if (replaceDeletedSenseMap && ownerKey !== 'guest' && ownerKey !== 'legacyUnclaimed') {
      replaceDeletedSenseMap(ownerKey, snap?.deletedMap || {})
    }
    if (ownerKey !== 'guest' && ownerKey !== 'legacyUnclaimed') {
      currentOutbox = await resolveAuthoritativeOutbox(ownerKey, snap)
      if (markCloudDirty) {
        markCloudDirty(Boolean(snap?.dirty) || countPendingOps(currentOutbox) > 0, ownerKey)
      }
    } else {
      currentOutbox = createOutboxState()
    }
    return { state: next, snap }
  }

  const transitionOwnerDurably = async (fromOwner, toOwner) => {
    setOwnerTransition({ from: fromOwner, to: toOwner, step: 'preparing', ts: Date.now() })
    const snapRes = await snapshotOwner(fromOwner)
    if (!snapRes?.ok) {
      clearOwnerTransition()
      return snapRes
    }
    setOwnerTransition({ from: fromOwner, to: toOwner, step: 'snapshot_committed', ts: Date.now() })
    await restoreStateForOwner(toOwner)
    setOwnerTransition({ from: fromOwner, to: toOwner, step: 'active_switched', ts: Date.now() })
    setActiveOwner?.(toOwner)
    setLastCloudUid?.(toOwner === 'guest' || toOwner === 'legacyUnclaimed' ? null : toOwner)
    clearOwnerTransition()
    return { ok: true }
  }

  const recoverInterruptedTransition = async () => {
    const journal = getOwnerTransition?.()
    if (!journal || !journal.from || !journal.to) return { recovered: false }
    if (journal.step === 'preparing') {
      const snapRes = await snapshotOwner(journal.from)
      if (!snapRes?.ok) return { recovered: false, error: snapRes }
      setOwnerTransition({ ...journal, step: 'snapshot_committed' })
      await restoreStateForOwner(journal.to)
      setOwnerTransition({ ...journal, step: 'active_switched' })
      setActiveOwner?.(journal.to)
      setLastCloudUid?.(journal.to === 'guest' || journal.to === 'legacyUnclaimed' ? null : journal.to)
      clearOwnerTransition()
      return { recovered: true, from: journal.from, to: journal.to, step: 'preparing' }
    }
    if (journal.step === 'snapshot_committed') {
      await restoreStateForOwner(journal.to)
      setOwnerTransition({ ...journal, step: 'active_switched' })
      setActiveOwner?.(journal.to)
      setLastCloudUid?.(journal.to === 'guest' || journal.to === 'legacyUnclaimed' ? null : journal.to)
      clearOwnerTransition()
      return { recovered: true, from: journal.from, to: journal.to, step: 'snapshot_committed' }
    }
    if (journal.step === 'active_switched') {
      setActiveOwner?.(journal.to)
      setLastCloudUid?.(journal.to === 'guest' || journal.to === 'legacyUnclaimed' ? null : journal.to)
      clearOwnerTransition()
      return { recovered: true, from: journal.from, to: journal.to, step: 'active_switched' }
    }
    clearOwnerTransition()
    return { recovered: false }
  }

  const runFlushForSession = async (myEpoch, uid, { ignoreBackoff = false } = {}) => {
    if (!isCurrent(myEpoch, uid) || !flushFn) return { ok: false, reason: 'stale-session' }
    if (countPendingOps(currentOutbox) === 0) {
      return { ok: true, flushedCount: 0, writes: 0, deletes: 0, hasMorePending: false }
    }
    if (inFlightFlush && inFlightFlush.epoch === myEpoch && inFlightFlush.uid === uid) {
      return inFlightFlush.promise
    }
    const task = (async () => {
      if (!isOnline()) {
        if (isCurrent(myEpoch, uid)) onStatus('offline')
        return { ok: false, reason: 'offline' }
      }
      onStatus('syncing')
      try {
        const res = await flushFn(uid, {
          getOutbox: async () => currentOutbox,
          saveOutbox: async nextOutbox => {
            if (!isCurrent(myEpoch, uid)) return
            currentOutbox = createOutboxState(nextOutbox)
            await persistUidOutbox(uid, currentOutbox)
          },
          isCurrent: () => isCurrent(myEpoch, uid),
          ignoreBackoff,
        })
        if (!isCurrent(myEpoch, uid)) return { ok: false, reason: 'stale-session' }
        if (res?.ok) {
          onStatus('synced')
          // If a new mutation arrived while in-flight, immediately flush remaining ops
          if (res.hasMorePending && countPendingOps(currentOutbox) > 0 && isOnline()) {
            return runFlushForSession(myEpoch, uid)
          }
        } else {
          onStatus(isOnline() ? 'error' : 'offline')
        }
        return res
      } catch (err) {
        if (isCurrent(myEpoch, uid)) {
          onStatus(isOnline() ? 'error' : 'offline')
        }
        return { ok: false, reason: err?.code || err?.message || 'flush-error' }
      }
    })()

    const entry = { epoch: myEpoch, uid, promise: task }
    inFlightFlush = entry
    try {
      return await task
    } finally {
      if (inFlightFlush === entry) inFlightFlush = null
    }
  }

  // The outbox is already saved on this device, so a closed tab loses nothing: the next start sends it.
  const scheduleFlush = (myEpoch, uid) => {
    if (!flushDelayMs) return runFlushForSession(myEpoch, uid)
    flushTimer ??= setTimeout(() => {
      flushTimer = null
      runFlushForSession(myEpoch, uid).catch(() => {})
    }, flushDelayMs)
    return { ok: true, queued: countPendingOps(currentOutbox) }
  }

  const attachRealtimeListener = (myEpoch, uid) => {
    if (!isCurrent(myEpoch, uid) || !subscribeFn) return
    cleanupListener()
    unsub = subscribeFn(uid, {
      onReady: () => {
        if (isCurrent(myEpoch, uid)) listenerHealthy = true
      },
      onSenses: (remoteSenses, meta) => {
        if (!isCurrent(myEpoch, uid)) return
        const ownerNow = getActiveOwner?.()
        if (ownerNow && ownerNow !== uid) return
        listenerHealthy = true
        const cur = getActiveState()
        const deletedMap = readDeletedSenseMap ? readDeletedSenseMap(uid) : {}
        // Never treat missing docs in fromCache snapshot as server deletions.
        // On server-confirmed full snapshot after initial reconciliation, drop senses deleted remotely unless queued in outbox.
        let baseLocal = cur.senses
        if (!meta?.fromCache && initialReconciled) {
          const remoteIds = new Set((Array.isArray(remoteSenses) ? remoteSenses : []).map(s => s?.id).filter(Boolean))
          baseLocal = (cur.senses || []).filter(s => s?.id && remoteIds.has(s.id))
        }
        const merged = mergeSenses(baseLocal, remoteSenses, deletedMap)
        const protectedSenses = applyOutboxOverlayToSenses(merged, currentOutbox)
        applyActiveState({ senses: protectedSenses }, { partial: true, ownerKey: uid })
        onStatus(countPendingOps(currentOutbox) > 0 ? (isOnline() ? 'syncing' : 'offline') : 'synced')
      },
      onMeta: remoteMeta => {
        if (!isCurrent(myEpoch, uid) || !remoteMeta) return
        const ownerNow = getActiveOwner?.()
        if (ownerNow && ownerNow !== uid) return
        listenerHealthy = true
        const cur = getActiveState()
        const patch = {}
        if (remoteMeta.readingProgress && !currentOutbox.ops['meta:readingProgress']) {
          patch.readingProgress = mergeReadingProgress(
            { ...cur.readingProgress, seenIds: cur.seenIds || [] },
            remoteMeta.readingProgress,
          )
        }
        if (remoteMeta.preferences && !currentOutbox.ops['meta:preferences']) {
          patch.preferences = mergePreferences(cur.preferences, remoteMeta.preferences)
        }
        if (remoteMeta.readingTelemetry && !currentOutbox.ops['meta:readingTelemetry']) {
          patch.readingTelemetry = mergeReadingTelemetry(cur.readingTelemetry, remoteMeta.readingTelemetry)
        }
        if (Object.keys(patch).length) {
          applyActiveState(patch, { partial: true, ownerKey: uid })
        }
      },
      onError: () => {
        if (isCurrent(myEpoch, uid)) {
          listenerHealthy = false
        }
      },
    }) || (() => {})
  }

  const runSyncForSession = async (myEpoch, uid, { replaceLocal = false, forceFullReconcile = false, ignoreBackoff = false } = {}) => {
    if (!isCurrent(myEpoch, uid)) return { ok: false, reason: 'stale-session' }
    if (inFlightSync && inFlightSync.epoch === myEpoch && inFlightSync.uid === uid) {
      return inFlightSync.promise
    }
    const task = (async () => {
      if (!isOnline()) {
        if (isCurrent(myEpoch, uid)) onStatus('offline')
        return { ok: false, reason: 'offline' }
      }

      // Fast incremental path: listener is healthy and initial sync already completed -> flush outbox only (0 getDocs reads!)
      if (!forceFullReconcile && initialReconciled && listenerHealthy && flushFn) {
        return runFlushForSession(myEpoch, uid, { ignoreBackoff })
      }

      onStatus('syncing')
      try {
        // Flush pending outbox first so server gets local mutations before reconciliation
        if (flushFn && countPendingOps(currentOutbox) > 0) {
          await runFlushForSession(myEpoch, uid, { ignoreBackoff })
          if (!isCurrent(myEpoch, uid)) return { ok: false, reason: 'stale-session' }
        }

        const cur = getActiveState()
        const deletedMap = readDeletedSenseMap ? readDeletedSenseMap(uid) : {}
        const res = await syncFn(
          uid,
          {
            senses: cur.senses,
            preferences: cur.preferences,
            readingProgress: { ...cur.readingProgress, seenIds: (cur.seenIds || []).slice(-2000) },
            readingTelemetry: cur.readingTelemetry,
          },
          {
            replaceLocal,
            deletedMapOverride: deletedMap,
            isCurrent: () => isCurrent(myEpoch, uid),
          },
        )
        if (!isCurrent(myEpoch, uid)) return { ok: false, reason: 'stale-session' }
        if (!res?.ok) {
          onStatus(isOnline() ? 'error' : 'offline')
          return res || { ok: false, reason: 'sync-failed' }
        }
        const protectedSenses = applyOutboxOverlayToSenses(res.senses, currentOutbox)
        await applyActiveState(
          {
            senses: protectedSenses,
            preferences: res.preferences,
            readingProgress: res.readingProgress,
            readingTelemetry: res.readingTelemetry,
            seenIds: res.readingProgress?.seenIds || [],
          },
          { replaceLocal, ownerKey: uid },
        )
        if (!isCurrent(myEpoch, uid)) return { ok: false, reason: 'stale-session' }
        initialReconciled = true
        if (!listenerHealthy && subscribeFn) {
          attachRealtimeListener(myEpoch, uid)
        }
        onStatus(countPendingOps(currentOutbox) > 0 ? 'syncing' : 'synced')
        return res
      } catch (err) {
        if (isCurrent(myEpoch, uid)) {
          onStatus(isOnline() ? 'error' : 'offline')
        }
        return { ok: false, reason: err?.code || err?.message || 'sync-error' }
      }
    })()

    const entry = { epoch: myEpoch, uid, promise: task }
    inFlightSync = entry
    try {
      return await task
    } finally {
      if (inFlightSync === entry) inFlightSync = null
    }
  }

  return {
    getEpoch: () => epoch,
    getActiveUid: () => activeUid,
    getOutbox: () => currentOutbox,
    isListenerHealthy: () => listenerHealthy,
    isSessionStale: () => staleExternalSession,

    handleExternalOwnerChange(newOwner) {
      if (disposed) return
      const clean = newOwner || null
      if (activeUid && clean !== activeUid) {
        staleExternalSession = true
        epoch += 1
        activeUid = null
        initialReconciled = false
        cleanupListener()
        onStatus('idle')
      }
    },

    async enqueueSenseChanges({ upsert = [], removeIds = [] } = {}) {
      const uid = activeUid
      if (!uid || disposed || staleExternalSession) return { ok: false, reason: 'no-active-uid' }
      const ownerNow = getActiveOwner?.()
      if (ownerNow && ownerNow !== uid) return { ok: false, reason: 'stale-owner' }

      writeOutboxJournal(uid, { kind: 'senses', upsert, removeIds, ts: Date.now() })
      let next = currentOutbox
      for (const s of upsert) next = enqueueSenseUpsert(next, s)
      for (const id of removeIds) next = enqueueSenseDelete(next, id)
      currentOutbox = next
      if (markCloudDirty) markCloudDirty(countPendingOps(next) > 0, uid)
      const saveRes = await persistUidOutbox(uid, next)
      if (!saveRes?.ok) return saveRes
      clearOutboxJournal(uid)

      if (isOnline() && flushFn) {
        return scheduleFlush(epoch, uid)
      }
      if (!isOnline()) onStatus('offline')
      return { ok: true, queued: countPendingOps(next), offline: true }
    },

    async enqueueMetaChange(docId, payload) {
      const uid = activeUid
      if (!uid || disposed || staleExternalSession) return { ok: false, reason: 'no-active-uid' }
      const ownerNow = getActiveOwner?.()
      if (ownerNow && ownerNow !== uid) return { ok: false, reason: 'stale-owner' }

      writeOutboxJournal(uid, { kind: 'meta', docId, payload, ts: Date.now() })
      currentOutbox = enqueueMetaUpsert(currentOutbox, docId, payload)
      if (markCloudDirty) markCloudDirty(true, uid)
      const saveRes = await persistUidOutbox(uid, currentOutbox)
      if (!saveRes?.ok) return saveRes
      clearOutboxJournal(uid)

      if (isOnline() && flushFn) {
        return scheduleFlush(epoch, uid)
      }
      if (!isOnline()) onStatus('offline')
      return { ok: true, queued: countPendingOps(currentOutbox), offline: true }
    },

    async handleAuthResolved(user) {
      const myEpoch = ++epoch
      const nextUid = user?.uid || null
      activeUid = nextUid
      staleExternalSession = false
      initialReconciled = false
      cleanupListener()

      const prep = await runWithLock(async () => {
        try {
          if (!isCurrent(myEpoch, nextUid)) return { ok: false, reason: 'stale-session' }

        const recovery = await recoverInterruptedTransition()
        if (recovery?.error) {
          onStatus('error')
          return { ok: false, reason: recovery.error.reason || 'recovery-failed' }
        }
        if (!isCurrent(myEpoch, nextUid)) return { ok: false, reason: 'stale-session' }

        const storedOwner = getActiveOwner?.() || null
        const lastUid = getLastCloudUid?.() || null

        if (!storedOwner) {
          if (lastUid) {
            setActiveOwner?.(lastUid)
          } else if (hasNonEmptyUserData(getActiveState()) && hasLegacyCloudMarkers?.()) {
            const legacyRes = await transitionOwnerDurably('legacyUnclaimed', 'guest')
            if (!legacyRes?.ok) {
              onStatus('error')
              return { ok: false, reason: legacyRes?.reason || 'legacy-preserve-failed' }
            }
          } else {
            setActiveOwner?.('guest')
          }
        }

        if (!isCurrent(myEpoch, nextUid)) return { ok: false, reason: 'stale-session' }
        const effectiveOwner = getActiveOwner?.() || lastUid || 'guest'

        if (!nextUid) {
          if (effectiveOwner !== 'guest') {
            const trRes = await transitionOwnerDurably(effectiveOwner, 'guest')
            if (!trRes?.ok) {
              onStatus('error')
              return { ok: false, reason: trRes?.reason || 'snapshot-persist-failed' }
            }
          } else {
            currentOutbox = createOutboxState()
            setActiveOwner?.('guest')
            setLastCloudUid?.(null)
          }
          onStatus('idle')
          return { ok: true, mode: 'guest' }
        }

        if (effectiveOwner !== nextUid) {
          if (effectiveOwner !== 'guest') {
            const trRes = await transitionOwnerDurably(effectiveOwner, nextUid)
            if (!trRes?.ok) {
              onStatus('error')
              return { ok: false, reason: trRes?.reason || 'snapshot-persist-failed' }
            }
          } else {
            const guestState = getActiveState()
            const prevAccountSnap = await vocabStore.loadAccountSnapshot(nextUid)
            if (!isCurrent(myEpoch, nextUid)) return { ok: false, reason: 'stale-session' }
            currentOutbox = await resolveAuthoritativeOutbox(nextUid, prevAccountSnap)

            if (prevAccountSnap) {
              const uidDeleted = readDeletedSenseMap ? readDeletedSenseMap(nextUid) : {}
              const mergedDeleted = { ...(prevAccountSnap.deletedMap || {}), ...uidDeleted }
              if (replaceDeletedSenseMap) replaceDeletedSenseMap(nextUid, mergedDeleted)
              const hasGuestData = hasNonEmptyUserData(guestState)
              const combined = {
                senses: mergeSenses(guestState.senses, prevAccountSnap.senses || [], mergedDeleted),
                preferences: hasGuestData
                  ? mergePreferences(guestState.preferences, prevAccountSnap.preferences || {})
                  : { ...DEFAULT_PREFERENCES, ...(prevAccountSnap.preferences || {}) },
                readingProgress: mergeReadingProgress(
                  { ...guestState.readingProgress, seenIds: guestState.seenIds || [] },
                  prevAccountSnap.readingProgress || {},
                ),
                readingTelemetry: mergeReadingTelemetry(guestState.readingTelemetry, prevAccountSnap.readingTelemetry || {}),
              }
              combined.seenIds = combined.readingProgress.seenIds || []
              combined.senses = applyOutboxOverlayToSenses(combined.senses, currentOutbox)
              await applyActiveState(combined, { replaceLocal: true, ownerKey: nextUid })
              if ((prevAccountSnap.dirty || countPendingOps(currentOutbox) > 0) && markCloudDirty) {
                markCloudDirty(true, nextUid)
              }
            }
            setActiveOwner?.(nextUid)
            setLastCloudUid?.(nextUid)
          }
        } else {
          const cur = getActiveState()
          const snap = await vocabStore.loadAccountSnapshot(nextUid)
          if (!isCurrent(myEpoch, nextUid)) return { ok: false, reason: 'stale-session' }
          currentOutbox = await resolveAuthoritativeOutbox(nextUid, snap)
          if (snap && cur.senses.length === 0 && (snap.senses?.length || 0) > 0) {
            await restoreStateForOwner(nextUid)
          } else if (countPendingOps(currentOutbox) > 0) {
            const overlaid = applyOutboxOverlayToSenses(cur.senses, currentOutbox)
            await applyActiveState({ senses: overlaid }, { partial: true, ownerKey: nextUid })
          }
          setActiveOwner?.(nextUid)
          setLastCloudUid?.(nextUid)
        }
        return { ok: true, mode: 'account-ready' }
        } catch (err) {
          if (err?.code === 'SNAPSHOTS_DB_BLOCKED') {
            onStatus('error')
            return { ok: false, reason: 'idb-blocked' }
          }
          throw err
        }
      })

      if (!prep?.ok || prep.mode === 'guest') return prep
      if (!isCurrent(myEpoch, nextUid)) return { ok: false, reason: 'stale-session' }
      const legacyDirtyWithoutOutbox = Boolean(hasCloudDirty?.(nextUid) && countPendingOps(currentOutbox) === 0)
      const syncRes = await runSyncForSession(myEpoch, nextUid, {
        replaceLocal: false,
        forceFullReconcile: legacyDirtyWithoutOutbox || !initialReconciled,
        ignoreBackoff: true,
      })
      if (!isCurrent(myEpoch, nextUid)) return { ok: false, reason: 'stale-session' }
      attachRealtimeListener(myEpoch, nextUid)
      return { ok: true, mode: 'account', syncRes }
    },

    async triggerSync() {
      if (!activeUid || disposed) return { ok: false, reason: 'no-active-uid' }
      return runSyncForSession(epoch, activeUid, { replaceLocal: false, ignoreBackoff: true })
    },

    async safeSignOut() {
      const uid = activeUid
      const flushEpoch = ++epoch
      cleanupListener()

      if (!uid) {
        await signOutFn?.()
        setActiveOwner?.('guest')
        setLastCloudUid?.(null)
        onStatus('idle')
        return { ok: true, flushed: false }
      }

      let flushed = false
      if (isOnline()) {
        try {
          const flushTask = (async () => {
            if (flushFn && countPendingOps(currentOutbox) > 0) {
              return flushFn(uid, {
                getOutbox: async () => currentOutbox,
                saveOutbox: async nextOutbox => {
                  if (!disposed && epoch === flushEpoch) {
                    currentOutbox = createOutboxState(nextOutbox)
                    await persistUidOutbox(uid, currentOutbox)
                  }
                },
                isCurrent: () => !disposed && epoch === flushEpoch,
                ignoreBackoff: true,
              })
            }
            if (hasCloudDirty?.(uid) && syncFn) {
              const cur = getActiveState()
              const deletedMap = readDeletedSenseMap ? readDeletedSenseMap(uid) : {}
              return syncFn(
                uid,
                {
                  senses: cur.senses,
                  preferences: cur.preferences,
                  readingProgress: { ...cur.readingProgress, seenIds: (cur.seenIds || []).slice(-2000) },
                  readingTelemetry: cur.readingTelemetry,
                },
                {
                  replaceLocal: false,
                  deletedMapOverride: deletedMap,
                  isCurrent: () => !disposed && epoch === flushEpoch,
                },
              )
            }
            return { ok: true }
          })()

          const res = await Promise.race([
            flushTask,
            new Promise(resolve => setTimeout(() => resolve({ ok: false, reason: 'flush-timeout' }), flushTimeoutMs)),
          ])
          flushed = Boolean(res?.ok) && countPendingOps(currentOutbox) === 0
        } catch {
          flushed = false
        }
      }

      const postFlushEpoch = ++epoch

      return runWithLock(async () => {
        const cur = getActiveState()
        const deletedMap = readDeletedSenseMap ? readDeletedSenseMap(uid) : {}
        const dirtyNow = countPendingOps(currentOutbox) > 0 || (flushed ? false : Boolean(hasCloudDirty?.(uid)))
        if (markCloudDirty) markCloudDirty(dirtyNow, uid)
        await persistUidOutbox(uid, currentOutbox)

        setOwnerTransition({ from: uid, to: 'guest', step: 'preparing', ts: Date.now() })
        const snapRes = await vocabStore.saveAccountSnapshot(uid, {
          ...cur,
          deletedMap,
          pendingOps: currentOutbox.ops,
          syncMeta: { localRev: currentOutbox.localRev, lastReconciledAt: Date.now() },
          dirty: dirtyNow,
          updatedAt: Date.now(),
        })
        if (!snapRes?.ok) {
          clearOwnerTransition()
          activeUid = uid
          attachRealtimeListener(postFlushEpoch, uid)
          onStatus('error')
          return { ok: false, reason: snapRes?.reason || 'snapshot-persist-failed' }
        }
        setOwnerTransition({ from: uid, to: 'guest', step: 'snapshot_committed', ts: Date.now() })

        try {
          await signOutFn?.()
        } catch (err) {
          clearOwnerTransition()
          const actualAuth = typeof getCurrentAuthUser === 'function' ? getCurrentAuthUser() : { uid }
          if (actualAuth?.uid && actualAuth.uid !== uid) {
            return { ok: false, reason: err?.code || err?.message || 'sign-out-failed', authChangedTo: actualAuth.uid }
          }
          activeUid = uid
          attachRealtimeListener(postFlushEpoch, uid)
          runSyncForSession(postFlushEpoch, uid, { replaceLocal: false }).catch(() => {})
          return { ok: false, reason: err?.code || err?.message || 'sign-out-failed', recoveredSession: true }
        }

        activeUid = null
        initialReconciled = false
        await restoreStateForOwner('guest')
        setOwnerTransition({ from: uid, to: 'guest', step: 'active_switched', ts: Date.now() })
        setActiveOwner?.('guest')
        setLastCloudUid?.(null)
        clearOwnerTransition()
        onStatus('idle')
        return { ok: true, flushed }
      })
    },

    dispose() {
      disposed = true
      epoch += 1
      activeUid = null
      initialReconciled = false
      cleanupListener()
    },
  }
}
