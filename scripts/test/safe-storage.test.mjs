import test from 'node:test'
import assert from 'node:assert/strict'
import { readLegacyHistory, persistReadMarker, replaceSeenHistory } from '../../src/lib/seenHistory.js'
import { createVocabStore } from '../../src/lib/vocabDb.js'
import { createDictionaryCache } from '../../src/lib/dictionary.js'
import { createCloudSessionCoordinator } from '../../src/lib/cloudSessionCoordinator.js'
import { clearFullArticleCache } from '../../src/services/fullArticleService.js'

function withThrowingStorage(fn) {
  const prevLS = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const prevSS = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() { throw new Error('SecurityError: localStorage blocked') },
  })
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    get() { throw new Error('SecurityError: sessionStorage blocked') },
  })
  try {
    return fn()
  } finally {
    if (prevLS) Object.defineProperty(globalThis, 'localStorage', prevLS)
    else delete globalThis.localStorage
    if (prevSS) Object.defineProperty(globalThis, 'sessionStorage', prevSS)
    else delete globalThis.sessionStorage
  }
}

test('BUG-001: core storage helpers do not throw when localStorage/sessionStorage getters throw SecurityError', async () => {
  await withThrowingStorage(async () => {
    assert.deepEqual([...readLegacyHistory()], [])
    assert.doesNotThrow(() => persistReadMarker(null, 'story-1', new Set(['story-1'])))
    await assert.doesNotReject(() => replaceSeenHistory(null, ['story-1']))
    assert.doesNotThrow(() => createVocabStore({ indexedDBImpl: null }))
    assert.doesNotThrow(() => createDictionaryCache())
    assert.doesNotThrow(() => createCloudSessionCoordinator())
    assert.doesNotThrow(() => clearFullArticleCache())
  })
})
