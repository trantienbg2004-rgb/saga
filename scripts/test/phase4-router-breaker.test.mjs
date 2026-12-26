import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createLLMRouter } from '../lib/llmRouter.mjs'
import { filterPhotosWithVision } from '../wiki/batch-media.mjs'
import {
  computeNextPacificMidnightMs,
  computeNextUtcMidnightMs,
  loadProviderState,
  parseResetDurationMs,
  saveProviderState,
} from '../lib/providerState.mjs'

test('Phase 4: Gemini quota_exhausted locks model across all same-project keys without rotating', async () => {
  let calls = 0
  const locks = {}
  const router = createLLMRouter({
    env: { GEMINI_API_KEY: 'k1', GEMINI_API_KEY_2: 'k2', GEMINI_API_KEY_3: 'k3' },
    geminiModels: ['gemini-3.6-flash', 'gemini-3.5-flash-lite'],
    waitImpl: async () => {},
    onPersistentLock: (k, v) => { locks[k] = v },
    callGeminiImpl: async (_prompt, { model }) => {
      calls++
      if (model === 'gemini-3.6-flash') {
        const err = new Error('Gemini HTTP 429 quota exceeded')
        err.status = 429
        err.isQuota = true
        err.kind = 'quota_exhausted'
        throw err
      }
      return { draft: { ok: true }, usage: { promptTokenCount: 100, candidatesTokenCount: 20, totalTokenCount: 120 } }
    },
  })

  const res = await router.invoke('hello', { role: 'single_pass' })
  assert.equal(res.model, 'gemini-3.5-flash-lite')
  // Only 1 call on 3.6-flash before locking across all 3 keys + 1 call on 3.5-flash-lite = 2 total (old: 4 calls)
  assert.equal(calls, 2)
  assert.ok(locks['gemini::gemini-3.6-flash']?.lockedUntil > Date.now())
})

test('Phase 4: Groq 429 TPD stops each model across all keys and persists across runs', async () => {
  let groqCalls = 0
  const locks = {}
  const router = createLLMRouter({
    env: { GROQ_API_KEY: 'gk1', GROQ_API_KEY_2: 'gk2', GROQ_API_KEY_3: 'gk3' },
    groqModels: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'],
    waitImpl: async () => {},
    onPersistentLock: (k, v) => { locks[k] = v },
    fetchImpl: async () => {
      groqCalls++
      return new Response(JSON.stringify({
        error: { message: 'Rate limit reached for model `openai/gpt-oss-120b` on tokens per day (TPD): Limit 200000, Used 200000' },
      }), { status: 429, headers: { 'content-type': 'application/json' } })
    },
  })

  await assert.rejects(() => router.invoke('hello', { role: 'generate' }))
  assert.equal(groqCalls, 2) // One per model, not per key.
  assert.equal(router.hasUsableRoute(), false)
  assert.equal(router.quotaSpent(), true)
  assert.equal(locks['groq::openai/gpt-oss-120b']?.reason, 'groq_tpd_exhausted')
  for (const initialLocks of [locks, { 'groq::openai/gpt-oss-120b::GROQ_API_KEY': locks['groq::openai/gpt-oss-120b'] }]) {
    const restart = createLLMRouter({ env: { GROQ_API_KEY_2: 'another' }, groqModels: ['openai/gpt-oss-120b'], initialLocks })
    assert.equal(restart.hasUsableRoute(), false)
  }
})

test('Phase 4: 5xx circuit breaker opens after N=3 failures and persistent providerState locks survive restart', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-p4-lock-'))
  const stateFile = path.join(tmpDir, 'provider_state.json')
  const future = Date.now() + 3600_000
  await saveProviderState(stateFile, {
    'gemini::gemini-3.5-flash-lite': { lockedUntil: future, reason: 'gemini_project_quota_exhausted' },
    groq: { lockedUntil: future, reason: 'groq_tpd_exhausted' },
  })
  const loaded = await loadProviderState(stateFile)

  const router = createLLMRouter({
    env: { GEMINI_API_KEY: 'k1', GROQ_API_KEY: 'gk1' },
    geminiModels: ['gemini-3.5-flash-lite'],
    groqModels: ['openai/gpt-oss-120b'],
    initialLocks: loaded.locks,
    waitImpl: async () => {},
  })
  assert.equal(router.hasUsableRoute(), false)

  assert.ok(computeNextPacificMidnightMs(Date.now()) > Date.now())
  assert.ok(computeNextUtcMidnightMs(Date.now()) > Date.now())
  assert.equal(parseResetDurationMs('Please try again in 1m30s'), 91_000)

  await fs.rm(tmpDir, { recursive: true, force: true })
})

test('llmRouter retries 503 on the same route up to 3 times with backoff+jitter before failing over to Groq', async () => {
  const waits = []
  const callLog = []
  const router = createLLMRouter({
    env: { GEMINI_API_KEY: 'k1', GROQ_API_KEY: 'gk1' },
    geminiModels: ['gemini-3.5-flash-lite'],
    groqModels: ['openai/gpt-oss-120b'],
    waitImpl: async ms => { waits.push(ms) },
    callGeminiImpl: async () => {
      callLog.push('gemini')
      const err = new Error('Gemini HTTP 503: high demand')
      err.status = 503
      err.kind = 'unavailable'
      throw err
    },
    fetchImpl: async () => {
      callLog.push('groq')
      return new Response(JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
  })

  const res = await router.invoke('hello', { role: 'repair' })
  assert.equal(res.provider, 'groq')
  // 1 initial + 3 same-route retries = 4 gemini attempts before failover to groq
  assert.equal(callLog.filter(p => p === 'gemini').length, 4)
  assert.equal(callLog.filter(p => p === 'groq').length, 1)
  assert.equal(waits.length, 3)
  assert.ok(waits[0] >= 1000 && waits[0] < 1500)
  assert.ok(waits[1] >= 2000 && waits[1] < 2500)
  assert.ok(waits[2] >= 4000 && waits[2] < 4500)
})

test('llmRouter retries timeout on the same route and succeeds on retry #2 without failing over', async () => {
  let attempts = 0
  const waits = []
  const router = createLLMRouter({
    env: { GEMINI_API_KEY: 'k1', GROQ_API_KEY: 'gk1' },
    geminiModels: ['gemini-3.5-flash-lite'],
    groqModels: ['openai/gpt-oss-120b'],
    waitImpl: async ms => { waits.push(ms) },
    callGeminiImpl: async () => {
      attempts++
      if (attempts <= 2) {
        const err = new Error('gemini request timed out')
        err.kind = 'timeout'
        throw err
      }
      return { draft: { ok: true }, usage: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 } }
    },
  })

  const res = await router.invoke('hello', { role: 'generate' })
  assert.equal(res.provider, 'gemini')
  assert.equal(attempts, 3)
  assert.equal(waits.length, 2)
})

test('llmRouter leaves a model that hung for a minute instead of repeating it on any key', async () => {
  const calls = []
  const router = createLLMRouter({
    env: { GEMINI_API_KEYS: 'k1,k2' },
    geminiModels: ['gemini-4-hydrogen', 'gemini-helium'],
    waitImpl: async () => {},
    callGeminiImpl: async (_prompt, { model }) => {
      calls.push(model)
      if (model === 'gemini-4-hydrogen') throw Object.assign(new Error('timed out'), { kind: 'timeout' })
      return { draft: { ok: true } }
    },
  })
  const res = await router.invoke('hello', { role: 'single_pass', timeoutMs: 240_000 })
  assert.equal(res.model, 'gemini-helium')
  assert.deepEqual(calls, ['gemini-4-hydrogen', 'gemini-helium'])
})

test('SAGA_ROUTER_TRANSIENT_RETRY=0 disables same-route 503 retries', async () => {
  let geminiCalls = 0
  const router = createLLMRouter({
    env: { GEMINI_API_KEY: 'k1', GROQ_API_KEY: 'gk1', SAGA_ROUTER_TRANSIENT_RETRY: '0' },
    geminiModels: ['gemini-3.5-flash-lite'],
    groqModels: ['openai/gpt-oss-120b'],
    waitImpl: async () => {},
    callGeminiImpl: async () => {
      geminiCalls++
      const err = new Error('Gemini HTTP 503: high demand')
      err.status = 503
      err.kind = 'unavailable'
      throw err
    },
    fetchImpl: async () => new Response(JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  })

  const res = await router.invoke('hello', { role: 'repair' })
  assert.equal(res.provider, 'groq')
  assert.equal(geminiCalls, 1)
})

test('llmRouter keeps vision/extraParts calls on Gemini and never routes multimodal calls to Groq', async () => {
  let groqCalls = 0
  const router = createLLMRouter({
    env: { GEMINI_API_KEY: 'k1', GROQ_API_KEY: 'gk1' },
    geminiModels: ['gemini-3.5-flash-lite'],
    groqModels: ['openai/gpt-oss-120b'],
    waitImpl: async () => {},
    callGeminiImpl: async () => {
      const err = new Error('Gemini HTTP 503: unavailable')
      err.status = 503
      err.kind = 'unavailable'
      throw err
    },
    fetchImpl: async () => {
      groqCalls++
      return new Response('{}', { status: 200 })
    },
  })

  await assert.rejects(() => router.invoke('check image', {
    role: 'vision',
    extraParts: [{ inlineData: { mimeType: 'image/jpeg', data: 'abc' } }],
  }))
  assert.equal(groqCalls, 0)
})

test('providerState ignores expired lockedUntil and respects SAGA_PROVIDER_STATE_CACHE=0', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-pstate-'))
  const stateFile = path.join(tmpDir, 'provider_state.json')
  const now = 1_700_000_000_000
  await saveProviderState(stateFile, {
    'gemini::gemini-3.5-flash-lite': { lockedUntil: now - 1000, reason: 'expired' },
    'groq::openai/gpt-oss-120b::GROQ_API_KEY': { lockedUntil: now + 60_000, reason: 'active' },
  }, now)

  const loaded = await loadProviderState(stateFile, now)
  assert.equal(loaded.locks['gemini::gemini-3.5-flash-lite'], undefined)
  assert.ok(loaded.locks['groq::openai/gpt-oss-120b::GROQ_API_KEY'])

  const disabled = await loadProviderState(stateFile, now, { SAGA_PROVIDER_STATE_CACHE: '0' })
  assert.deepEqual(disabled.locks, {})

  await fs.rm(tmpDir, { recursive: true, force: true })
})

test('image decisions are reused only where the verdict still applies', async () => {
  const store = new Map()
  const cache = { get: (ns, k) => store.get(`${ns}:${k}`) || null, set: (ns, k, v) => { store.set(`${ns}:${k}`, v) } }
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const fetchImpl = async () => new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } })
  const photo = name => ({ imageId: 'IMG_0', fileTitle: `File:${name}.jpg`, url: `https://upload.wikimedia.org/wikipedia/commons/a/ab/${name}.jpg`, mime: 'image/jpeg' })
  let calls = 0
  const check = (name, title, row) => filterPhotosWithVision([photo(name)], {
    source: { sourceTitle: title }, fetchImpl, cache,
    callVision: async () => { calls++; return { decisions: [{ imageId: 'IMG_0', ...row }] } },
  })
  const era = { keep: false, score: 2, rejectType: 'era_mismatch' }
  const good = { keep: true, score: 5, rejectType: 'none' }
  const unsafe = { keep: false, score: 1, rejectType: 'unsafe_content' }

  await check('Modern_Rome', 'Ancient Rome', era)
  await check('Modern_Rome', 'Ancient Rome', good)
  assert.equal(calls, 1, 'same image and article: cached')

  const modern = await check('Modern_Rome', 'Rome', good)
  assert.equal(calls, 2, 'another article must be judged again')
  assert.equal(modern.photos.length, 1)

  await check('Injury', 'First aid', unsafe)
  const reused = await check('Injury', 'Hospital', good)
  assert.equal(calls, 3, 'an unsafe image stays rejected everywhere without a new request')
  assert.equal(reused.photos.length, 0)
})
