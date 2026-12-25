import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_GROQ_MODELS,
  buildCompactSchemaHint,
  callOpenAICompatibleJson,
  clampGroqPayloadToBudget,
  createLLMRouter,
  parseJsonSafe,
  resolveGroqMaxTokens,
  resolveProviderKeys,
  stripThinkAndFence,
} from '../lib/llmRouter.mjs'

function makeOkJsonResponse(obj, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    text: async () => JSON.stringify(obj),
  }
}

test('resolveProviderKeys loads 6 keys across Gemini and Groq, deduplicates, and supports single-key Gemini mode', () => {
  const keys = resolveProviderKeys({
    GEMINI_API_KEY: 'gem-1',
    GEMINI_API_KEYS: 'gem-2, gem-1; gem-3',
    GROQ_API_KEY: 'gsk-1',
    GROQ_API_KEY_2: 'gsk-2',
    GROQ_API_KEY_3: 'gsk-3',
  })
  assert.equal(keys.gemini.length, 3)
  assert.equal(keys.groq.length, 3)

  const single = resolveProviderKeys({ GEMINI_API_KEY: 'only-gem' })
  assert.equal(single.gemini.length, 1)
  assert.equal(single.groq.length, 0)
})

test('DEFAULT_GROQ_MODELS prioritizes openai/gpt-oss-120b + 20b and excludes 404/1000-OTPM models', () => {
  assert.deepEqual(DEFAULT_GROQ_MODELS, ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'])
  assert.equal(DEFAULT_GROQ_MODELS.includes('qwen/qwen3.8-27b'), false)
  assert.equal(DEFAULT_GROQ_MODELS.includes('llama-3.3-70b-versatile'), false)
})

test('router rotates evenly across groq -> gemini with zero pacing wait when keys are idle', async () => {
  let waits = 0
  const seenProviders = []
  const router = createLLMRouter({
    env: {
      GEMINI_API_KEY: 'gem-key-1',
      GROQ_API_KEY: 'groq-key-1',
    },
    waitImpl: async () => { waits++ },
    nowFn: () => 1_000_000,
    callGeminiImpl: async () => ({ draft: { ok: true, src: 'gemini' }, usage: null }),
    fetchImpl: async () => makeOkJsonResponse({
      choices: [{ finish_reason: 'stop', message: { content: '{"ok":true,"src":"groq"}' } }],
    }),
  })

  for (let i = 0; i < 2; i++) {
    const res = await router.invoke('hello', { schema: { type: 'object' } })
    seenProviders.push(res.provider)
  }

  assert.deepEqual(seenProviders, ['groq', 'gemini'])
  assert.equal(waits, 0)
  const stats = router.getStats()
  assert.equal(stats.totalSuccess, 2)
  assert.equal(stats.providers.groq.success, 1)
  assert.equal(stats.providers.gemini.success, 1)
})

test('router fails over immediately on temporary Groq TPM 429 without banning route permanently', async () => {
  let waits = 0
  let callCount = 0
  let now = 2_000_000
  let failGroq = true
  const router = createLLMRouter({
    env: {
      GROQ_API_KEY: 'groq-key-1',
      GEMINI_API_KEY: 'gem-key-1',
    },
    groqModels: ['llama-3.3-70b-versatile'],
    waitImpl: async () => { waits++ },
    nowFn: () => now,
    callGeminiImpl: async () => ({ draft: { ok: true, src: 'gemini' } }),
    fetchImpl: async () => {
      callCount++
      if (failGroq) {
        return makeOkJsonResponse({
          error: {
            message: 'Rate limit reached for model `llama-3.3-70b-versatile` in organization `org_123` service tier `on_demand` on tokens per minute (TPM): Limit 8000, Used 7900, Requested 1000. Please try again in 12.5s.',
          },
        }, 429)
      }
      return makeOkJsonResponse({
        choices: [{ finish_reason: 'stop', message: { content: '{"ok":true,"src":"groq"}' } }],
      })
    },
  })

  const res = await router.invoke('test prompt', { schema: { type: 'object' } })
  assert.equal(res.provider, 'gemini')
  assert.equal(callCount, 1)
  assert.equal(waits, 0)
  assert.equal(router.getStats().providers.groq.rateLimit429, 1)

  // After 61s, the TPM 429 route recovers and is NOT permanently banned
  failGroq = false
  now += 61_000
  const r2 = await router.invoke('recovered prompt 1')
  const r3 = await router.invoke('recovered prompt 2')
  assert.equal([r2.provider, r3.provider].includes('groq'), true)
})

test('router marks 401/403 keys unavailable for the rest of the session', async () => {
  const groqHits = []
  const router = createLLMRouter({
    env: {
      GROQ_API_KEY: 'groq-bad-401',
      GROQ_API_KEY_2: 'groq-good-2',
    },
    waitImpl: async () => {},
    nowFn: () => 3_000_000,
    fetchImpl: async (_url, init) => {
      const auth = init.headers.authorization
      groqHits.push(auth)
      if (auth.includes('groq-bad-401')) {
        return makeOkJsonResponse({ error: { message: 'invalid_api_key' } }, 401)
      }
      return makeOkJsonResponse({
        choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
      })
    },
  })

  const r1 = await router.invoke('p1')
  const r2 = await router.invoke('p2')
  assert.equal(r1.keyLabel, 'GROQ_API_KEY_2')
  assert.equal(r2.keyLabel, 'GROQ_API_KEY_2')
  assert.equal(groqHits.filter(h => h.includes('groq-bad-401')).length, 1)
})

test('Groq never sends response_format and strips <think>, fences, and surrounding prose', async () => {
  const seenResponseFormats = []
  const router = createLLMRouter({
    env: { GROQ_API_KEY: 'groq-only' },
    groqModels: ['openai/gpt-oss-120b'],
    waitImpl: async () => {},
    nowFn: () => 4_000_000,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body)
      seenResponseFormats.push(body.response_format ?? null)
      return makeOkJsonResponse({
        choices: [{
          finish_reason: 'stop',
          message: {
            content: '<think>reasoning step</think>\nHere is the JSON:\n```json\n{"headline":"Test","ok":true}\n```\nHope this helps!',
          },
        }],
      })
    },
  })

  const schema = { type: 'object', properties: { ok: { type: 'boolean' } } }
  const res1 = await router.invoke('p1', { schema })
  assert.deepEqual(seenResponseFormats, [null])
  assert.deepEqual(res1.parsed, { headline: 'Test', ok: true })
  assert.equal(stripThinkAndFence('<think>a</think>```json\n{"x":1}\n```'), '{"x":1}')
  assert.deepEqual(parseJsonSafe('Prose before {"a":1,"b":{"c":2}} prose after').parsed, { a: 1, b: { c: 2 } })

  // Generic OpenAI-compatible provider still supports 400/422 json_schema -> json_object downgrade
  const genericFormats = []
  const cache = new Set()
  await callOpenAICompatibleJson({
    provider: 'openai_compat',
    endpoint: 'https://example.test/v1/chat/completions',
    apiKey: 'test',
    model: 'm1',
    prompt: 'hi',
    schema,
    jsonObjectPreferredModels: cache,
    fetchImpl: async (_u, init) => {
      const b = JSON.parse(init.body)
      genericFormats.push(b.response_format.type)
      if (b.response_format.type === 'json_schema') {
        return makeOkJsonResponse({ error: { message: 'unsupported' } }, 422)
      }
      return makeOkJsonResponse({ choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }] })
    },
  })
  assert.deepEqual(genericFormats, ['json_schema', 'json_object'])
})

test('cefr_review role prefers a different provider from the generator', async () => {
  const router = createLLMRouter({
    env: {
      GROQ_API_KEY: 'g-1',
      GEMINI_API_KEY: 'gem-1',
    },
    waitImpl: async () => {},
    nowFn: () => 5_000_000,
    callGeminiImpl: async () => ({ draft: { review: 'gemini' } }),
    fetchImpl: async () => makeOkJsonResponse({
      choices: [{ finish_reason: 'stop', message: { content: '{"review":"groq"}' } }],
    }),
  })

  const rev = await router.invoke('review me', {
    role: 'cefr_review',
    excludeProvider: 'groq',
    excludeModel: 'llama-3.3-70b-versatile',
  })
  assert.notEqual(rev.provider, 'groq')
})

test('router redacts real API key strings from error messages and Route failed logs', async () => {
  const secret = 'gsk_super_secret_value_123456'
  const warnings = []
  const origWarn = console.warn
  console.warn = (...args) => warnings.push(args.join(' '))
  try {
    const router = createLLMRouter({
      env: { GROQ_API_KEY: secret },
      waitImpl: async () => {},
      nowFn: () => 6_000_000,
      fetchImpl: async () => makeOkJsonResponse({ error: { message: `bad key ${secret}` } }, 401),
    })

    await assert.rejects(
      () => router.invoke('test'),
      err => {
        assert.equal(err.message.includes(secret), false)
        assert.equal(err.message.includes('[REDACTED]'), true)
        return true
      }
    )
  } finally {
    console.warn = origWarn
  }

  assert.equal(warnings.some(w => w.includes('[llmRouter] Route failed:') && w.includes('[REDACTED]') && !w.includes(secret)), true)
})

test('Groq TPM is shared by keys in the same model bucket but not across models', async () => {
  const seenModels = []
  const now = 9_000_000
  const router = createLLMRouter({
    env: { GROQ_API_KEYS: 'gsk-key-1,gsk-key-2' },
    groqModels: ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b'],
    waitImpl: async () => {},
    nowFn: () => now,
    fetchImpl: async (_url, init) => {
      const m = JSON.parse(init.body).model
      seenModels.push(m)
      return makeOkJsonResponse({
        choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
        usage: { total_tokens: 5500 },
      })
    },
  })

  const first = await router.invoke('short prompt 1')
  assert.equal(first.model, 'llama-3.3-70b-versatile')

  // Second call needs ~1000 tokens -> llama-3.3-70b-versatile is at 5500/6000 TPM, so it switches to openai/gpt-oss-120b on the same key
  const second = await router.invoke('word '.repeat(700))
  assert.equal(second.model, 'openai/gpt-oss-120b')
  assert.deepEqual(seenModels, ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b'])
})

test('heavy prompt (> 3000 estimated tokens) prefers gemini before groq', async () => {
  const seenProviders = []
  const router = createLLMRouter({
    env: {
      GROQ_API_KEY: 'gsk-1',
      GEMINI_API_KEY: 'gem-1',
    },
    waitImpl: async () => {},
    nowFn: () => 10_000_000,
    callGeminiImpl: async () => {
      seenProviders.push('gemini')
      return { draft: { ok: true } }
    },
    fetchImpl: async () => {
      seenProviders.push('groq')
      return makeOkJsonResponse({
        choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
      })
    },
  })

  const heavyPrompt = 'A'.repeat(11_000) // ~3143 tokens (> 3000)
  const res = await router.invoke(heavyPrompt)
  assert.equal(res.provider, 'gemini')
  assert.deepEqual(seenProviders, ['gemini'])
})

test('Groq HTTP 400 Failed to validate JSON rescues valid object from error.failed_generation', async () => {
  const router = createLLMRouter({
    env: { GROQ_API_KEY: 'gsk-1' },
    waitImpl: async () => {},
    nowFn: () => 12_000_000,
    fetchImpl: async () => makeOkJsonResponse({
      error: {
        message: 'Failed to validate JSON. Please adjust your prompt. See \'failed_generation\' for more details.',
        code: 'json_validate_failed',
        failed_generation: '```json\n{"headline":"Rescued Title","ok":true}\n```',
      },
    }, 400),
  })

  const res = await router.invoke('rescue me', { schema: { type: 'object', properties: { ok: { type: 'boolean' } } } })
  assert.equal(res.provider, 'groq')
  assert.deepEqual(res.parsed, { headline: 'Rescued Title', ok: true })
  assert.equal(router.getStats().providers.groq.success, 1)
})

test('Groq HTTP 400 Failed to validate JSON without valid failed_generation falls back without permanently banning route', async () => {
  let groqCalls = 0
  let forceGroqBad = true
  let now = 13_000_000
  const router = createLLMRouter({
    env: {
      GROQ_API_KEY: 'gsk-1',
      GEMINI_API_KEY: 'gem-1',
    },
    groqModels: ['llama-3.3-70b-versatile'],
    waitImpl: async () => {},
    nowFn: () => now,
    callGeminiImpl: async () => ({ draft: { ok: true, src: 'gemini' } }),
    fetchImpl: async () => {
      groqCalls++
      if (forceGroqBad) {
        return makeOkJsonResponse({
          error: {
            message: 'Failed to validate JSON. Please adjust your prompt.',
            failed_generation: '{broken json',
          },
        }, 400)
      }
      return makeOkJsonResponse({
        choices: [{ finish_reason: 'stop', message: { content: '{"ok":true,"src":"groq-recovered"}' } }],
      })
    },
  })

  const first = await router.invoke('p1')
  assert.equal(first.provider, 'gemini')
  assert.equal(groqCalls, 2) // initial + 1 retry before falling back

  forceGroqBad = false
  now += 5_000
  const second = await router.invoke('p2')
  now += 5_000
  const third = await router.invoke('p3')
  assert.equal([second.provider, third.provider].includes('groq'), true)
})

test('buildCompactSchemaHint preserves all top-level & level keys (including B1-B2) without mid-JSON truncation', () => {
  const levelNode = {
    type: 'object',
    description: 'Long description '.repeat(25),
    properties: {
      headline: { type: 'string', description: 'Headline desc '.repeat(15) },
      pages: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            text: { type: 'string', description: 'Text desc '.repeat(15) },
            caption: { type: 'string', description: 'Caption desc '.repeat(15) },
            evidenceIds: { type: 'array', items: { type: 'string' } },
          },
          required: ['text', 'evidenceIds'],
        },
      },
      glossary: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            surface: { type: 'string' },
            en_def: { type: 'string' },
          },
          required: ['surface', 'en_def'],
        },
      },
    },
    required: ['headline', 'pages'],
  }
  const multiLevelSchema = {
    type: 'object',
    properties: {
      variants: {
        type: 'object',
        properties: {
          'A1-A2': levelNode,
          'B1-B2': levelNode,
          'C1-C2': levelNode,
        },
        required: ['A1-A2', 'B1-B2', 'C1-C2'],
      },
    },
    required: ['variants'],
  }

  const hint = buildCompactSchemaHint(multiLevelSchema)
  const parsed = JSON.parse(hint)
  assert.ok(parsed.properties.variants.properties['A1-A2'])
  assert.ok(parsed.properties.variants.properties['B1-B2'])
  assert.ok(parsed.properties.variants.properties['C1-C2'])
  assert.equal(hint.endsWith('...'), false)
})

test('router waits minWaitMs + 500 when all routes are temporarily cooling/TPM-full and succeeds on retry', async () => {
  let now = 20_000_000
  const waitCalls = []
  let attempts = 0
  const router = createLLMRouter({
    env: { GROQ_API_KEY: 'gsk-wait-1' },
    groqModels: ['openai/gpt-oss-120b'],
    waitImpl: async (ms) => {
      waitCalls.push(ms)
      now += ms
    },
    nowFn: () => now,
    fetchImpl: async () => {
      attempts++
      if (attempts === 1) {
        return makeOkJsonResponse({
          error: {
            message: 'Rate limit reached for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000, Used 6000, Requested 4000. Please try again in 8.2s.',
          },
        }, 429)
      }
      return makeOkJsonResponse({
        choices: [{ finish_reason: 'stop', message: { content: '{"ok":true,"recovered":true}' } }],
      })
    },
  })

  const res = await router.invoke('recover after short wait')
  assert.equal(res.provider, 'groq')
  assert.equal(res.parsed.recovered, true)
  assert.equal(attempts, 2)
  assert.equal(waitCalls.length, 1)
  assert.equal(waitCalls[0], 10200)
})

test('Groq hard-clamps estTotalTokens <= 6500 and supports multi-round wait recovery', async () => {
  assert.equal(resolveGroqMaxTokens('blueprint'), 1200)
  assert.equal(resolveGroqMaxTokens('single_level'), 1800)
  assert.equal(resolveGroqMaxTokens('glossary'), 1200)
  assert.equal(resolveGroqMaxTokens('repair'), 2200)

  const hugePrompt = 'Word '.repeat(6000) // 30,000 chars (~9375 tokens)
  const clamped = clampGroqPayloadToBudget('System rules', hugePrompt, 1800)
  assert.equal(clamped.estTotalTokens <= 6500, true, `Expected <= 6500, got ${clamped.estTotalTokens}`)
  assert.equal(clamped.effectiveMaxTokens >= 1000, true)

  // Multi-round wait recovery (2 wait rounds before succeeding on 3rd attempt)
  let now = 30_000_000
  const waits = []
  let calls = 0
  const router = createLLMRouter({
    env: { GROQ_API_KEY: 'gsk-multi-wait' },
    groqModels: ['openai/gpt-oss-120b'],
    waitImpl: async (ms) => { waits.push(ms); now += ms },
    nowFn: () => now,
    fetchImpl: async () => {
      calls++
      if (calls <= 2) {
        return makeOkJsonResponse({
          error: { message: 'Rate limit reached (TPM): Limit 8000. Please try again in 4.0s.' },
        }, 429)
      }
      return makeOkJsonResponse({
        choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
      })
    },
  })

  const out = await router.invoke('multi wait')
  assert.equal(out.parsed.ok, true)
  assert.equal(calls, 3)
  assert.equal(waits.length, 2)
})

test('gpt-oss sends reasoning_effort=low, falls back to message.reasoning, and classifies TPD as quota_exhausted', async () => {
  const seenBodies = []
  const options = {
    env: {
      GROQ_API_KEY: 'gsk-tpd',
      GROQ_API_KEY_2: 'gsk-good',
    },
    groqModels: ['openai/gpt-oss-120b'],
    waitImpl: async () => {},
    nowFn: () => 40_000_000,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body)
      seenBodies.push(body)
      if (init.headers.authorization.includes('gsk-tpd')) {
        return makeOkJsonResponse({
          error: {
            message: 'Rate limit reached for model `openai/gpt-oss-120b` on tokens per day (TPD): Limit 200000, Used 199999. Please try again in 10m.',
          },
        }, 429)
      }
      return makeOkJsonResponse({
        choices: [{ finish_reason: 'stop', message: { content: '', reasoning: '{"ok":true,"from":"reasoning"}' } }],
      })
    },
  }
  const router = createLLMRouter(options)
  await assert.rejects(router.invoke('p1'))
  assert.equal(seenBodies[0].reasoning_effort, 'low')
  await assert.rejects(router.invoke('p2'))
  assert.equal(seenBodies.length, 1)
  const nextDay = createLLMRouter({ ...options, env: { GROQ_API_KEY_2: 'gsk-good' } })
  assert.equal((await nextDay.invoke('p1')).parsed.from, 'reasoning')
  assert.equal((await nextDay.invoke('p2')).keyLabel, 'GROQ_API_KEY_2')
  assert.equal(seenBodies.length, 3)
})

test('A paired writer call uses the strong Groq model untrimmed, then waits for its minute window', async () => {
  let now = 0
  const waits = [], sent = []
  const router = createLLMRouter({
    env: { GEMINI_API_KEY: 'gem', GROQ_API_KEY: 'gsk' },
    nowFn: () => now,
    waitImpl: async ms => { waits.push(ms); now += ms },
    callGeminiImpl: async () => assert.fail('Gemini is only the fallback'),
    fetchImpl: async (url, init) => {
      sent.push(JSON.parse(init.body))
      return Response.json({ choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }], usage: { total_tokens: 5000 } })
    },
  })
  const prompt = 'word '.repeat(2400)
  for (let i = 0; i < 2; i++) assert.equal((await router.invoke(prompt, { role: 'single_pass', writer: true, formatHint: '{"ok":true}', maxOutputTokens: 10000 })).model, 'openai/gpt-oss-120b')
  assert.equal(sent[0].messages[1].content, prompt)
  assert.ok(sent[0].max_tokens > 4000 && sent[0].max_tokens < 7800)
  assert.ok(waits.some(ms => ms >= 60_000))
})
