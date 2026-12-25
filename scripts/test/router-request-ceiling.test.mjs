import test from 'node:test'
import assert from 'node:assert/strict'
import { createLLMRouter, MODEL_503_ATTEMPT_LIMIT } from '../lib/llmRouter.mjs'

const SIX_KEYS = { GEMINI_API_KEYS: 'key-aaa1,key-aaa2,key-aaa3,key-aaa4,key-aaa5,key-aaa6' }
const viaFetch = async (_prompt, { fetchImpl }) => {
  const res = await fetchImpl('https://example.invalid/')
  if (!res.ok) throw Object.assign(new Error(`Gemini HTTP ${res.status}`), { status: res.status, kind: 'unavailable' })
  return { draft: { ok: true }, usage: null }
}

test('a model outage is tried a fixed number of times, not once per key', async () => {
  const perModel = {}
  const router = createLLMRouter({
    env: SIX_KEYS,
    geminiModels: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
    waitImpl: async () => {},
    callGeminiImpl: async (_prompt, { model }) => {
      perModel[model] = (perModel[model] || 0) + 1
      if (model === 'gemini-3.5-flash-lite') throw Object.assign(new Error('Gemini HTTP 503: high demand'), { status: 503, kind: 'unavailable' })
      return { draft: { ok: true }, usage: null }
    },
  })
  const res = await router.invoke('hello', { role: 'single_pass' })
  assert.equal(res.model, 'gemini-3.1-flash-lite')
  assert.equal(perModel['gemini-3.5-flash-lite'], MODEL_503_ATTEMPT_LIMIT)
})

test('HTTP requests are counted at the transport, including failed attempts', async () => {
  let n = 0
  const router = createLLMRouter({
    env: { GEMINI_API_KEY: 'key-aaa1' },
    geminiModels: ['gemini-3.5-flash-lite'],
    waitImpl: async () => {},
    fetchImpl: async () => new Response('{}', { status: ++n < 3 ? 503 : 200 }),
    callGeminiImpl: viaFetch,
  })
  await router.invoke('hello', { role: 'single_pass' })
  const { http } = router.getStats()
  assert.equal(http.total, 3)
  assert.equal(http.byRole.single_pass, 3)
})

test('the run ceiling stops before dispatch and is not retried on other keys', async () => {
  let sent = 0
  const router = createLLMRouter({
    env: SIX_KEYS,
    geminiModels: ['gemini-3.5-flash-lite'],
    waitImpl: async () => {},
    maxHttpRequests: 2,
    fetchImpl: async () => { sent++; return new Response('{}', { status: 200 }) },
    callGeminiImpl: viaFetch,
  })
  await router.invoke('one', { role: 'single_pass' })
  await router.invoke('two', { role: 'single_pass' })
  await assert.rejects(() => router.invoke('three', { role: 'single_pass' }), e => e.kind === 'budget_exhausted' && e.isBudget === true)
  assert.equal(sent, 2)
})

for (const unit of ['RPM', 'RPD', 'TPM', 'TPD']) {
  test(`concurrent Gemini keys share a single ${unit} reservation before HTTP`, async () => {
    let requests = 0
    const router = createLLMRouter({
      env: { ...SIX_KEYS, ['SAGA_GEMINI_' + unit]: unit.startsWith('T') ? '100' : '1' },
      geminiModels: ['gemini-3.5-flash-lite'],
      waitImpl: async () => {},
      fetchImpl: async () => { requests++; return new Response('{}') },
      callGeminiImpl: async (_, { fetchImpl }) => {
        await fetchImpl('https://example.invalid/', { body: JSON.stringify({ generationConfig: { maxOutputTokens: 75 } }) })
        return { draft: { ok: true } }
      },
    })
    const results = await Promise.allSettled([router.invoke('first'), router.invoke('second')])
    assert.equal(requests, 1)
    assert.equal(results.filter(r => r.reason?.isBudget).length, 1)
  })
}

test('direct vision requests and routed generation share the same HTTP ceiling', async () => {
  let sent = 0
  const router = createLLMRouter({
    env: SIX_KEYS, maxHttpRequests: 1, geminiModels: ['gemini-3.5-flash-lite'],
    callGeminiImpl: viaFetch, fetchImpl: async () => { sent++; return new Response('{}') },
  })
  await router.directGeminiFetch('vision')('https://example.invalid/')
  await assert.rejects(router.invoke('generate'), err => err.isBudget)
  assert.equal(sent, 1)
  assert.equal(router.getStats().http.byRole.vision, 1)
})

test('a shared minute window can reopen without increasing the HTTP ceiling', async () => {
  let now = 100000
  const sent = []
  const router = createLLMRouter({
    env: { GEMINI_API_KEY: 'one', SAGA_GEMINI_RPM: '1' },
    geminiModels: ['gemini-3.5-flash-lite'], maxHttpRequests: 2,
    nowFn: () => now, waitImpl: async ms => { now += ms },
    callGeminiImpl: viaFetch, fetchImpl: async () => { sent.push(now); return new Response('{}') },
  })
  await router.invoke('first')
  await router.invoke('second')
  await assert.rejects(router.invoke('third'), e => e.isBudget)
  assert.deepEqual(sent, [100000, 160000])
})

test('articles written at the same time wait for a full minute instead of stopping the run', async () => {
  let now = 100000
  const sent = []
  const router = createLLMRouter({
    env: { GEMINI_API_KEY: 'one', SAGA_GEMINI_RPM: '2' },
    geminiModels: ['gemini-3.5-flash-lite'],
    nowFn: () => now, waitImpl: async ms => { await Promise.resolve(); now = Math.max(now, 100000 + Math.ceil((now + ms - 100000) / 60_050) * 60_050) },
    callGeminiImpl: viaFetch, fetchImpl: async () => { sent.push(now); return new Response('{}') },
  })
  const results = await Promise.allSettled(['a', 'b', 'c', 'd'].map(p => router.invoke(p)))
  assert.deepEqual(results.map(r => r.status), Array(4).fill('fulfilled'))
  for (const t of sent) assert.ok(sent.filter(s => s > t - 60_000 && s <= t).length <= 2)
})

for (const [status, kind] of [[429, 'rate_limit'], [503, 'unavailable']]) test(`${status} Retry-After applies across every key of the same Gemini project`, async () => {
  let now = 1_000_000
  let sent = 0
  const router = createLLMRouter({
    env: SIX_KEYS,
    geminiModels: ['gemini-3.5-flash-lite'],
    nowFn: () => now,
    waitImpl: async ms => { now += ms },
    callGeminiImpl: async () => {
      sent++
      throw Object.assign(new Error('RPM'), { status, kind, retryAfterMs: 180_000 })
    },
  })
  await assert.rejects(router.invoke('first'))
  now += 70_000
  await assert.rejects(router.invoke('second'))
  assert.equal(sent, 1)
})

test('disabled retries do not probe the same unavailable model via sibling keys', async () => {
  const sent = []
  const router = createLLMRouter({
    env: { ...SIX_KEYS, SAGA_ROUTER_TRANSIENT_RETRY: '0' },
    geminiModels: ['gemini-3.6-flash', 'gemini-3.8-flash'],
    callGeminiImpl: async (_, { model }) => {
      sent.push(model)
      if (model === 'gemini-3.6-flash') throw Object.assign(new Error('Busy'), { status: 503, kind: 'unavailable' })
      return { draft: { ok: true } }
    },
  })
  await router.invoke('first')
  assert.deepEqual(sent, ['gemini-3.6-flash', 'gemini-3.8-flash'])
})

test('a live text fallback cannot start a paired article while the writer is cooling down', async () => {
  let now = 100000
  const router = createLLMRouter({
    env: { GEMINI_API_KEY: 'test', GROQ_API_KEY: 'other', SAGA_ROUTER_TRANSIENT_RETRY: '0' },
    geminiModels: ['gemini-3.6-flash'],
    nowFn: () => now, waitImpl: async ms => { now += ms },
    callGeminiImpl: async () => { throw Object.assign(new Error('Busy'), { status: 503, kind: 'unavailable', retryAfterMs: 180000 }) },
  })
  await assert.rejects(router.invoke('draft', {role:'single_pass'}))
  assert.equal(router.hasUsableRoute(), true)
  assert.equal(router.hasHighOutputRoute(), false)
  now += 190000
  assert.equal(router.hasHighOutputRoute(), true)
})

test('disabled transient retries also apply after recovery waits and vision timeouts',async()=>{
  let now=100000
  const sent=[]
  const router=createLLMRouter({
    env:{...SIX_KEYS,SAGA_ROUTER_TRANSIENT_RETRY:'0'},
    geminiModels:['gemini-3.6-flash','gemini-3.8-flash'],
    nowFn:()=>now, waitImpl:async ms=>{now+=ms},
    callGeminiImpl:async (_, {model})=>{
      sent.push(model)
      const timeout=model==='gemini-3.6-flash'
      throw Object.assign(new Error('Busy'),{status:timeout?408:503,kind:timeout?'timeout':'unavailable'})
    },
  })
  await assert.rejects(router.invoke('inspect',{role:'vision'}))
  assert.deepEqual(sent,['gemini-3.6-flash','gemini-3.8-flash'])
})
