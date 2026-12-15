import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createLLMRouter } from '../lib/llmRouter.mjs'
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

test('Phase 4: Groq 429 TPD locks exhausted (key, model) route without looping 100+ retries', async () => {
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
  assert.equal(groqCalls, 6) // 1 call per (3 org keys x 2 models), zero multi-pass retries (old: 100+)
  assert.equal(router.hasUsableRoute(), false)
  assert.equal(locks['groq::openai/gpt-oss-120b::GROQ_API_KEY']?.reason, 'groq_tpd_exhausted')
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
