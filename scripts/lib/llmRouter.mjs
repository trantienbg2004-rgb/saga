/**
 * Multi-provider LLM Router for SAGA Wiki pipeline.
 * Supports Gemini and Groq (up to 6+ API keys) with:
 * - Per-key pacing (no global 8s stall when multiple keys are available)
 * - Organization-wide Groq TPM ledger per model
 * - Round-robin load balancing across healthy providers & keys
 * - Cross-provider CEFR review routing
 * - Safe OpenAI-compatible JSON schema fallback + <think>/fence stripping
 * - Zero API key leakage in errors or stats
 */

import {
  computeNextPacificMidnightMs,
  computeNextUtcMidnightMs,
  parseResetDurationMs,
} from './providerState.mjs'

export const GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions'

export const DEFAULT_GROQ_MODELS = Object.freeze([
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
])

export const DEFAULT_GEMINI_MODELS = Object.freeze([
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.6-flash',
  'gemini-3.8-flash',
])

export const FREE_TIER_ALLOWED_MODEL_RE = /^(?:gemini-(?:(?:2\.0|2\.5|3\.[0-9]+)-flash(?:-lite)?|4-hydrogen|(?:4-)?helium)|gemma-4-(?:31b|26b-a4b)-it|llama-3\.[13]-(?:8b-instant|70b-versatile)|meta-llama\/llama-4-scout-17b-16e-instruct|openai\/gpt-oss-(?:20b|120b)|qwen\/qwen3-32b)$/i

export function assertFreeTierGuard({ env = process.env, models = [], requireConfirmation = true } = {}) {
  const uniqueModels = [...new Set((models || []).map(m => String(m || '').trim()).filter(Boolean))]
  const disallowedPaidModels = uniqueModels.filter(m => !FREE_TIER_ALLOWED_MODEL_RE.test(m))
  if (disallowedPaidModels.length) {
    const err = new Error(`Zero-cost guard blocked non-free-tier model(s): ${disallowedPaidModels.join(', ')}`)
    err.code = 'PAID_MODEL_BLOCKED'
    err.disallowedPaidModels = disallowedPaidModels
    throw err
  }
  const confirmed = String(env?.SAGA_FREE_TIER_CONFIRMED || '').trim() === '1'
  if (requireConfirmation && !confirmed) {
    const err = new Error('Zero-cost guard failed closed: SAGA_FREE_TIER_CONFIRMED=1 is required to confirm free-tier API accounts before live AI requests.')
    err.code = 'FREE_TIER_NOT_CONFIRMED'
    throw err
  }
  return { ok: true, confirmed, checkedModels: uniqueModels }
}

export const PROVIDER_PACING_MS = Object.freeze({
  groq: 6000, // Phase 4e: 10 RPM org limit from 0c (old: 2000)
  gemini: 4000, // Phase 4e: 15 RPM project limit from 0c (old: 2000)
})

export const CIRCUIT_5XX_THRESHOLD = 3 // Phase 4a: N=3 consecutive 5xx trips route circuit
// Consecutive 503s on one model, counted across every key: the keys share a backend.
export const MODEL_503_ATTEMPT_LIMIT = 4
export const MAX_PROVIDER_CIRCUIT_OPENS = 5 // Phase 4a: K=5 opens drops provider for remainder of run
const CIRCUIT_JITTER_MAX_MS = 15_000

const MAX_WAIT_WHEN_ALL_COOLING_MS = 15_000
const TEMP_429_COOLDOWN_MS = 60_000
const MIN_429_COOLDOWN_MS = 2_000
const UNAVAILABLE_503_COOLDOWN_MS = 120_000
const GEMINI_503_STREAK_COOLDOWN_MS = 180_000
const DEFAULT_TIMEOUT_MS = 35_000
const DEFAULT_MAX_TOKENS = 4096
const OPENAI_COMPAT_MAX_TOKENS_CAP = 2000
const OPENAI_COMPAT_LENGTH_RETRY_CAP = 2800
const GROQ_MIN_OUTPUT_TOKENS = 1000
const GROQ_HARD_TOTAL_TOKEN_CAP = 6500
const GROQ_TPM_WINDOW_MS = 60_000
const GROQ_SAFE_TPM_LIMIT = 6500
// One writer request may use the whole free 8K TPM window of the strongest text model.
const GROQ_WRITER_MODEL = 'openai/gpt-oss-120b'
const GROQ_WRITER_TOTAL_CAP = 7800
const GROQ_WRITER_MIN_OUTPUT = 1500
const estimateWriterTokens = (...texts) => Math.ceil(texts.join('').length / 3.8)
const HEAVY_PROMPT_TOKEN_THRESHOLD = 3000
const MAX_WAIT_RECOVERY_ROUNDS = 4
const MAX_SAME_ROUTE_TRANSIENT_RETRIES = 3
const MODEL_HUNG_COOLDOWN_MS = 10 * 60_000
const TRANSIENT_RETRY_BASE_MS = 1_000
const TRANSIENT_RETRY_JITTER_MS = 500
const TRANSIENT_RETRY_MAX_DELAY_MS = 15_000

const GROQ_ROLE_MAX_TOKENS = Object.freeze({
  blueprint: 1200,
  single_level: 1800,
  single_pass: 2400,
  page_patch: 1600,
  generate: 1800,
  glossary: 1200,
  cefr_review: 2200,
  repair: 2200,
})

const defaultJsonObjectPreferredModels = new Set()

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export function sanitizeSecretText(text, keys = []) {
  let out = String(text || '')
  for (const k of keys) {
    const val = typeof k === 'string' ? k : k?.key
    if (val && val.length >= 6) {
      out = out.split(val).join('[REDACTED]')
    }
  }
  return out
}

function collectProviderKeyList(env, singleNames, bulkName, explicitSingle = '', explicitList = null) {
  const raw = []
  if (Array.isArray(explicitList) && explicitList.length) {
    explicitList.forEach((entry, idx) => {
      if (typeof entry === 'string' && entry.trim()) {
        raw.push({ label: `KEY_${idx + 1}`, key: entry.trim() })
      } else if (entry && typeof entry.key === 'string' && entry.key.trim()) {
        raw.push({ label: String(entry.label || `KEY_${idx + 1}`), key: entry.key.trim() })
      }
    })
  } else {
    if (explicitSingle && String(explicitSingle).trim()) {
      raw.push({ label: singleNames[0], key: String(explicitSingle).trim() })
    }
    for (const envName of singleNames) {
      const val = String(env?.[envName] || '').trim()
      if (val) raw.push({ label: envName, key: val })
    }
    if (bulkName) {
      const bulk = String(env?.[bulkName] || '').split(/[\s,;]+/).map(s => s.trim()).filter(Boolean)
      bulk.forEach((key, idx) => raw.push({ label: `${bulkName}_${idx + 1}`, key }))
    }
  }
  const seen = new Set()
  const unique = []
  for (const item of raw) {
    if (seen.has(item.key)) continue
    seen.add(item.key)
    unique.push(item)
  }
  return unique
}

export function resolveProviderKeys(env = process.env, { geminiApiKey = '', geminiApiKeys = null } = {}) {
  const gemini = collectProviderKeyList(
    env,
    ['GEMINI_API_KEY', 'GEMINI_API_KEY_2', 'GEMINI_API_KEY_3', 'SAGA_IMAGE_TEST_API_KEY'],
    'GEMINI_API_KEYS',
    geminiApiKey,
    geminiApiKeys
  )
  const groq = collectProviderKeyList(
    env,
    ['GROQ_API_KEY', 'GROQ_API_KEY_2', 'GROQ_API_KEY_3'],
    'GROQ_API_KEYS'
  )
  return { gemini, groq }
}

function resolveModelList(primaryEnv, fallbackEnv, defaults) {
  const primary = String(primaryEnv || '').trim()
  const fallbackRaw = String(fallbackEnv || '').trim()
  const extras = fallbackRaw
    ? (/^(?:none|off|false)$/i.test(fallbackRaw) ? [] : fallbackRaw.split(',').map(s => s.trim()).filter(Boolean))
    : [...defaults]
  const out = []
  for (const m of [primary, ...extras]) {
    if (m && !out.includes(m)) out.push(m)
  }
  return out
}

export function stripThinkAndFence(rawText) {
  let text = String(rawText || '').trim()
  // Strip reasoning blocks emitted by Qwen / reasoning models before JSON
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  if (text.startsWith('```')) {
    text = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim()
  }
  return text
}

function extractBalancedJsonObjects(text) {
  const candidates = []
  let inString = false
  let escape = false
  let depth = 0
  let start = -1
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escape) { escape = false; continue }
      if (ch === '\\') { escape = true; continue }
      if (ch === '"') inString = false
      continue
    }
    if (ch === '"') { inString = true; continue }
    if (ch === '{') {
      if (depth === 0) start = i
      depth++
    } else if (ch === '}' && depth > 0) {
      depth--
      if (depth === 0 && start !== -1) {
        candidates.push(text.slice(start, i + 1))
        start = -1
      }
    }
  }
  return candidates
}

export function parseJsonSafe(rawText) {
  const cleaned = stripThinkAndFence(rawText)
  if (!cleaned) {
    const err = new Error('Model returned empty text')
    err.kind = 'invalid_response'
    throw err
  }
  try {
    const parsed = JSON.parse(cleaned)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { parsed, cleaned }
    }
  } catch {}

  let best = null
  for (const slice of extractBalancedJsonObjects(cleaned)) {
    try {
      const parsed = JSON.parse(slice)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if (!best || slice.length > best.cleaned.length) {
          best = { parsed, cleaned: slice }
        }
      }
    } catch {}
  }
  if (best) return best

  const firstBrace = cleaned.indexOf('{')
  const lastBrace = cleaned.lastIndexOf('}')
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      const sliced = cleaned.slice(firstBrace, lastBrace + 1)
      const parsed = JSON.parse(sliced)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { parsed, cleaned: sliced }
      }
    } catch {}
  }
  const err = new Error('Model returned malformed JSON')
  err.kind = 'invalid_response'
  throw err
}

function parseRetryAfterHeader(headerValue, nowMs = Date.now()) {
  const raw = String(headerValue || '').trim()
  if (!raw) return null
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    return Math.max(0, Math.round(Number(raw) * 1000))
  }
  const ts = Date.parse(raw)
  if (Number.isFinite(ts)) {
    return Math.max(0, ts - nowMs)
  }
  return null
}

function parseRetryDelayFromMessage(message) {
  const msg = String(message || '')
  const match = msg.match(/try again in\s+(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|sec|seconds?|m|min|minutes?)?/i)
  if (!match) return null
  const val = Number(match[1])
  if (!Number.isFinite(val) || val < 0) return null
  const unit = String(match[2] || 's').toLowerCase()
  if (unit.startsWith('ms') || unit.startsWith('millisecond')) return Math.round(val)
  if (unit.startsWith('m')) return Math.round(val * 60_000)
  return Math.round(val * 1000)
}

export function estimateInputTokens(systemInstruction = '', prompt = '') {
  return Math.ceil((String(systemInstruction || '').length + String(prompt || '').length) / 3.2)
}

export function resolveGroqMaxTokens(role = 'generate', requestedMaxTokens = null, isLengthRetry = false) {
  const roleDefault = GROQ_ROLE_MAX_TOKENS[role] || OPENAI_COMPAT_MAX_TOKENS_CAP
  const cap = isLengthRetry ? OPENAI_COMPAT_LENGTH_RETRY_CAP : roleDefault
  const base = Number(requestedMaxTokens) > 0 ? Number(requestedMaxTokens) : roleDefault
  return Math.min(Math.max(Math.floor(base), GROQ_MIN_OUTPUT_TOKENS), cap)
}

export function clampGroqPayloadToBudget(systemText, userPrompt, maxOutTokens, maxTotalTokens = GROQ_HARD_TOTAL_TOKEN_CAP) {
  const sys = String(systemText || '')
  let prompt = String(userPrompt || '')
  let effectiveMaxTokens = Math.max(GROQ_MIN_OUTPUT_TOKENS, Math.floor(Number(maxOutTokens) || OPENAI_COMPAT_MAX_TOKENS_CAP))
  let estInput = estimateInputTokens(sys, prompt)
  if (estInput + effectiveMaxTokens > maxTotalTokens) {
    effectiveMaxTokens = Math.max(GROQ_MIN_OUTPUT_TOKENS, Math.min(effectiveMaxTokens, maxTotalTokens - estInput))
  }
  if (estInput + effectiveMaxTokens > maxTotalTokens) {
    const maxInputChars = Math.max(600, Math.floor((maxTotalTokens - effectiveMaxTokens) * 3.2) - sys.length - 64)
    if (prompt.length > maxInputChars) {
      const headLen = Math.floor(maxInputChars * 0.6)
      const tailLen = Math.max(0, maxInputChars - headLen)
      prompt = `${prompt.slice(0, headLen)}\n\n...[middle context trimmed to fit TPM limit]...\n\n${tailLen > 0 ? prompt.slice(prompt.length - tailLen) : ''}`
      estInput = estimateInputTokens(sys, prompt)
    }
  }
  return {
    sys,
    prompt,
    effectiveMaxTokens,
    estInputTokens: estInput,
    estTotalTokens: estInput + effectiveMaxTokens,
  }
}

function compactSchemaNode(node, depth = 0, maxDepth = 5) {
  if (!node || typeof node !== 'object' || depth > maxDepth) return { type: node?.type || 'object' }
  if (Array.isArray(node)) return node.slice(0, 6).map(item => compactSchemaNode(item, depth + 1, maxDepth))
  const out = {}
  if (node.type) out.type = node.type
  if (Array.isArray(node.enum) && node.enum.length) out.enum = node.enum.slice(0, 12)
  if (node.type === 'object' && node.properties && typeof node.properties === 'object') {
    const props = {}
    for (const [k, v] of Object.entries(node.properties)) {
      props[k] = compactSchemaNode(v, depth + 1, maxDepth)
    }
    out.properties = props
    if (Array.isArray(node.required) && node.required.length) out.required = node.required
  } else if (node.type === 'array' && node.items) {
    out.items = compactSchemaNode(node.items, depth + 1, maxDepth)
  }
  return Object.keys(out).length ? out : { type: 'string' }
}

export function buildCompactSchemaHint(schema, maxChars = 3500) {
  if (!schema || typeof schema !== 'object') return ''
  for (const maxDepth of [5, 4, 3, 2]) {
    const compact = JSON.stringify(compactSchemaNode(schema, 0, maxDepth))
    if (compact.length <= maxChars || maxDepth === 2) return compact
  }
  return JSON.stringify(compactSchemaNode(schema, 0, 2))
}

function classifyHttpError({ status, message, retryAfterMs }) {
  const msg = String(message || '')
  if (status === 402 || /billing_no_api_budget_configured|subscription to access this api/i.test(msg)) {
    const err = new Error(`HTTP ${status || 402}: ${msg.slice(0, 220)}`)
    err.kind = 'billing_unavailable'
    err.status = status || 402
    return err
  }
  if (status === 401 || status === 403 || /invalid_api_key|authentication|unauthorized|permission_denied/i.test(msg)) {
    const err = new Error(`HTTP ${status}: ${msg.slice(0, 220)}`)
    err.kind = 'auth'
    err.status = status
    return err
  }
  if (status === 429 || /rate.?limit|quota|too many requests|resource_exhausted/i.test(msg)) {
    const isDailyQuota = /tokens per day|\(TPD\)|requests per day|\(RPD\)|quota exceeded|per.?day|daily|limit:\s*0|free.?tier.*limit|billing|insufficient_quota/i.test(msg)
    const isPerMinuteRateLimit = !isDailyQuota && /tokens per minute|\(TPM\)|\(OTPM\)|\(RPM\)|requests per minute|try again in/i.test(msg)
    const looksHardQuota = isDailyQuota && !isPerMinuteRateLimit
    const err = new Error(`HTTP ${status || 429}: ${msg.slice(0, 220)}`)
    err.kind = looksHardQuota ? 'quota_exhausted' : 'rate_limit'
    err.status = status || 429
    err.retryAfterMs = retryAfterMs ?? parseRetryDelayFromMessage(msg)
    return err
  }
  if (status === 502 || status === 503 || status === 504 || /overloaded|unavailable|high demand|bad gateway|gateway timeout/i.test(msg)) {
    const err = new Error(`HTTP ${status || 503}: ${msg.slice(0, 220)}`)
    err.kind = 'unavailable'
    err.status = status || 503
    err.retryAfterMs = retryAfterMs
    return err
  }
  if (status === 404 || /model_not_found|not found|does not exist/i.test(msg)) {
    const err = new Error(`HTTP ${status || 404}: ${msg.slice(0, 220)}`)
    err.kind = 'not_found'
    err.status = status || 404
    return err
  }
  if (status === 400 && /failed to validate json|json_validate_failed/i.test(msg)) {
    const err = new Error(`HTTP 400: ${msg.slice(0, 220)}`)
    err.kind = 'invalid_response'
    err.status = 400
    return err
  }
  if (status === 400 || /invalid_request_error|invalid_argument/i.test(msg)) {
    const err = new Error(`HTTP ${status || 400}: ${msg.slice(0, 220)}`)
    err.kind = 'invalid_request'
    err.status = status || 400
    return err
  }
  const err = new Error(`HTTP ${status || 0}: ${msg.slice(0, 220)}`)
  err.kind = 'other'
  err.status = status || 0
  return err
}

export async function callOpenAICompatibleJson({
  provider,
  endpoint,
  apiKey,
  keyLabel = '',
  model,
  prompt,
  systemInstruction = '',
  schema = null,
  schemaName = 'saga_response',
  role = 'generate',
  maxOutputTokens = DEFAULT_MAX_TOKENS,
  isLengthRetry = false,
  omitResponseFormat = false,
  temperature = 0.3,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = fetch,
  jsonObjectPreferredModels = defaultJsonObjectPreferredModels,
  writer = false,
  formatHint = '',
}) {
  const baseSys = systemInstruction || 'You are a precise JSON assistant. Return valid JSON only.'
  const modelKey = `${provider}:${model}`
  const compactHint = formatHint || (schema ? buildCompactSchemaHint(schema) : '')
  const schemaHint = compactHint
    ? `\nReturn ONLY a single valid JSON object (no markdown, no explanation) matching this compact schema:\n${compactHint}`
    : '\nReturn ONLY a single valid JSON object (no markdown, no explanation).'
  const disableResponseFormat = omitResponseFormat || provider === 'groq'
  const rawRequestedMax = provider === 'groq'
    ? resolveGroqMaxTokens(role, maxOutputTokens, isLengthRetry)
    : Math.min(Math.max(Number(maxOutputTokens) || DEFAULT_MAX_TOKENS, 1024), isLengthRetry ? OPENAI_COMPAT_LENGTH_RETRY_CAP : OPENAI_COMPAT_MAX_TOKENS_CAP)

  const attempts = disableResponseFormat
    ? [
        {
          response_format: null,
          sys: `${baseSys}${schemaHint}`,
        },
      ]
    : (schema
        ? (jsonObjectPreferredModels.has(modelKey)
            ? [
                {
                  response_format: { type: 'json_object' },
                  sys: `${baseSys}${schemaHint}`,
                },
              ]
            : [
                {
                  response_format: {
                    type: 'json_schema',
                    json_schema: { name: schemaName, strict: false, schema },
                  },
                  sys: baseSys,
                },
                {
                  response_format: { type: 'json_object' },
                  sys: `${baseSys}${schemaHint}`,
                },
              ])
        : [
            {
              response_format: { type: 'json_object' },
              sys: baseSys,
            },
          ])

  for (let i = 0; i < attempts.length; i++) {
    const attempt = attempts[i]
    const payload = writer
      ? {
          sys: attempt.sys,
          prompt,
          effectiveMaxTokens: Math.min(Number(maxOutputTokens) || GROQ_WRITER_TOTAL_CAP, GROQ_WRITER_TOTAL_CAP - estimateWriterTokens(attempt.sys, prompt)),
        }
      : provider === 'groq'
      ? clampGroqPayloadToBudget(attempt.sys, prompt, rawRequestedMax, GROQ_HARD_TOTAL_TOKEN_CAP)
      : {
          sys: attempt.sys,
          prompt,
          effectiveMaxTokens: rawRequestedMax,
          estTotalTokens: estimateInputTokens(attempt.sys, prompt) + rawRequestedMax,
        }
    let res
    try {
      res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        signal: AbortSignal.timeout(Math.max(5_000, timeoutMs)),
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: payload.sys },
            { role: 'user', content: payload.prompt },
          ],
          temperature,
          max_tokens: payload.effectiveMaxTokens,
          ...(provider === 'groq' && /gpt-oss/i.test(model) ? { reasoning_effort: 'low' } : {}),
          ...(attempt.response_format ? { response_format: attempt.response_format } : {}),
        }),
      })
    } catch (err) {
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError' || /timed out|aborted/i.test(String(err?.message || ''))) {
        const te = new Error(`${provider} request timed out on ${model}`)
        te.kind = 'timeout'
        throw te
      }
      throw err
    }

    const bodyText = await res.text()
    const retryAfterMs = parseRetryAfterHeader(res.headers?.get?.('retry-after'))
    let json = null
    try { json = JSON.parse(bodyText) } catch { json = null }

    if (!res.ok || json?.error) {
      const status = Number(res.status || json?.error?.code || 0)
      const msg = String(json?.error?.message || bodyText || '')
      const failedGen = json?.error?.failed_generation
      if (status === 400 && typeof failedGen === 'string' && failedGen.trim() && /failed to validate json|json_validate_failed/i.test(msg)) {
        try {
          const { parsed, cleaned } = parseJsonSafe(failedGen)
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return { parsed, rawText: cleaned, provider, model, keyLabel, usage: json?.usage || null }
          }
        } catch {}
      }
      const isSchemaDowngrade = i < attempts.length - 1
        && attempt.response_format?.type === 'json_schema'
        && (status === 400 || status === 422)
      if (isSchemaDowngrade) {
        jsonObjectPreferredModels.add(modelKey)
        continue
      }
      throw classifyHttpError({ status, message: msg, retryAfterMs })
    }

    const choice = json?.choices?.[0]
    const finishReason = String(choice?.finish_reason || 'stop')
    const rawContent = choice?.message?.content || choice?.message?.reasoning || ''
    if (!rawContent || finishReason === 'length') {
      try {
        const { parsed, cleaned } = parseJsonSafe(rawContent)
        return { parsed, rawText: cleaned, provider, model, keyLabel, usage: json?.usage || null }
      } catch (parseErr) {
        parseErr.finishReason = finishReason
        throw parseErr
      }
    }

    const { parsed, cleaned } = parseJsonSafe(rawContent)
    return { parsed, rawText: cleaned, provider, model, keyLabel, usage: json?.usage || null }
  }
}

export function createLLMRouter({
  env = process.env,
  geminiApiKey = '',
  geminiApiKeys = null,
  geminiModels = null,
  groqModels = null,
  callGeminiImpl = null,
  fetchImpl = fetch,
  nowFn = () => Date.now(),
  waitImpl = sleep,
  fallbackDelayMs = 2000,
  requestTimeoutMs = DEFAULT_TIMEOUT_MS,
  initialLocks = {},
  onPersistentLock = null,
  geminiSameProject = true,
  circuitBreakerEnabled = env?.SAGA_ROUTER_CIRCUIT_BREAKER !== '0',
  transientRetryEnabled = env?.SAGA_ROUTER_TRANSIENT_RETRY !== '0',
  visionGeminiOnly = env?.SAGA_ROUTER_VISION_GEMINI_ONLY !== '0',
  maxHttpRequests = Number(env?.SAGA_MAX_HTTP_AI_REQUESTS) || 0, // 0 = no ceiling
} = {}) {
  // Counted at the transport, so nested retries and schema downgrades are included.
  const http = { total: 0, byProvider: { gemini: 0, groq: 0 }, byRole: {} }
  // One router per run. Unless independent projects are proven, all keys share
  // their provider's allowance. These are local ceilings, not account entitlements.
  const reservations = { gemini: [], groq: [] }
  const providerLimit = (provider, unit) => {
    const configured = env?.[`SAGA_${provider.toUpperCase()}_${unit}`]
    return configured == null || configured === ''
      ? (unit === 'RPM' ? 60_000 / PROVIDER_PACING_MS[provider] : Infinity)
      : Number(configured)
  }
  const countedFetch = (provider, role, model, attempt) => (url, init) => {
    if (maxHttpRequests > 0 && http.total >= maxHttpRequests) {
      const err = new Error(`AI request ceiling reached (${http.total}/${maxHttpRequests} HTTP requests this run)`)
      err.kind = 'budget_exhausted'
      err.isBudget = true
      throw err
    }
    const now = nowFn()
    const payload = JSON.parse(init?.body || '{}')
    const tokens = attempt.writer && provider === 'groq'
      ? estimateWriterTokens(...payload.messages.map(m => m.content)) + payload.max_tokens
      : provider === 'groq'
      ? estimateInputTokens(...payload.messages.map(m => m.content)) + payload.max_tokens
      : estimateInputTokens('', init?.body || '') + (payload.generationConfig?.maxOutputTokens || 0)
    const day = reservations[provider].filter(e => now - e.ts < 86_400_000)
    const minute = day.filter(e => now - e.ts < 60_000)
    const sums = rows => rows.reduce((n, e) => n + e.tokens, 0)
    const usage = { RPM: minute.length + 1, TPM: sums(minute) + tokens, RPD: day.length + 1, TPD: sums(day) + tokens }
    for (const [unit, projected] of Object.entries(usage)) {
      const limit = providerLimit(provider, unit)
      if (!(limit > 0 && projected <= limit)) {
        // A full minute reopens by itself; only a full day must stop the run.
        const minuteWaitMs = unit.endsWith('M') && minute.length && (unit === 'RPM' || tokens <= limit) ? minute[0].ts + 60_000 - now + 50 : 0
        throw Object.assign(new Error(`${provider} shared ${unit} budget exhausted`), { kind: 'budget_exhausted', isBudget: true, minuteWaitMs })
      }
    }
    const entry = { ts: now, tokens }
    // No await between checking and reserving, even for nested adapter retries.
    if (provider === 'groq') {
      if (pruneGroqLedger(model, now) + tokens > (attempt.writer ? GROQ_WRITER_TOTAL_CAP : GROQ_SAFE_TPM_LIMIT)) {
        throw Object.assign(new Error('Groq shared model TPM exhausted'), { kind: 'rate_limit', status: 429 })
      }
      recordGroqUsage(model, entry)
    }
    attempt.last = entry
    day.push(entry)
    reservations[provider] = day
    http.total++
    http.byProvider[provider]++
    http.byRole[role] = (http.byRole[role] || 0) + 1
    attempt.onRequest?.({ role, provider, model: provider + ':' + model })
    return fetchImpl(url, init, role)
  }
  const keysByProvider = resolveProviderKeys(env, { geminiApiKey, geminiApiKeys })
  const allKeyObjects = [
    ...keysByProvider.gemini,
    ...keysByProvider.groq,
  ]
  const modelsByProvider = {
    groq: Array.isArray(groqModels) && groqModels.length
      ? groqModels
      : resolveModelList(env?.GROQ_MODEL, env?.GROQ_FALLBACK_MODELS, DEFAULT_GROQ_MODELS),
    gemini: Array.isArray(geminiModels) && geminiModels.length
      ? geminiModels
      : resolveModelList(env?.GEMINI_MODEL, env?.GEMINI_FALLBACK_MODELS, DEFAULT_GEMINI_MODELS),
  }

  const activeProviders = ['groq', 'gemini'].filter(p => keysByProvider[p].length > 0 && modelsByProvider[p].length > 0)
  const totalKeys = activeProviders.reduce((sum, p) => sum + keysByProvider[p].length, 0)

  const keyLastUsedAt = new Map()
  const unavailableRoutes = new Set() // `${provider}::${model}::${keyLabel}`
  const permanentlyDeadKeys = new Set() // `${provider}::${keyLabel}`
  let dailyQuotaSpent = false
  const permanentlyDeadModels = new Set() // `${provider}::${model}`
  const routeCooldownUntil = new Map() // `${provider}::${model}::${keyLabel}` -> ts
  const model503Streaks = new Map() // `${provider}::${model}` -> consecutive 503 count
  const model503Attempts = new Map() // `${provider}::${model}` -> consecutive 503 responses across all keys
  const route5xxStreaks = new Map() // `${provider}::${model}::${keyLabel}` -> consecutive 5xx count
  const providerCircuitOpens = new Map() // provider -> open count
  const trippedProviders = new Set() // provider dropped for run
  const jsonObjectPreferredModels = new Set() // `${provider}:${model}`
  const groqTokenLedger = new Map() // organization/model -> reservations
  const keyCursorByProvider = { groq: 0, gemini: 0 }
  let providerCursor = 0

  if (circuitBreakerEnabled && initialLocks && typeof initialLocks === 'object') {
    const tNow = nowFn()
    for (const [lockKey, entry] of Object.entries(initialLocks)) {
      if (!entry || Number(entry.lockedUntil) <= tNow) continue
      dailyQuotaSpent = true
      const parts = lockKey.split('::')
      if (parts[0] === 'groq' && parts[1] && entry.reason === 'groq_tpd_exhausted') permanentlyDeadModels.add(parts.slice(0, 2).join('::'))
      else if (parts.length >= 3) unavailableRoutes.add(lockKey)
      else if (parts.length === 2) permanentlyDeadModels.add(lockKey)
      else trippedProviders.add(lockKey)
    }
  }

  const makeStat = () => ({
    calls: 0,
    success: 0,
    errors: 0,
    rateLimit429: 0,
    errors429: 0,
    errors5xx: 0,
    errors4xx: 0,
    errorsOther: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    measuredCalls: 0,
    measuredTokens: 0,
    estimatedCalls: 0,
    estimatedTokens: 0,
  })
  const stats = {
    gemini: makeStat(),
    groq: makeStat(),
  }
  const byRole = new Map()
  const ensureRoleStat = role => {
    const r = String(role || 'generate')
    if (!byRole.has(r)) byRole.set(r, { calls: 0, success: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, measuredCalls: 0, estimatedCalls: 0 })
    return byRole.get(r)
  }
  const extractTokenUsage = (usage, fallbackInput, fallbackOutput = 0) => {
    const isMeasured = Boolean(usage && (usage.promptTokenCount != null || usage.prompt_tokens != null || usage.totalTokenCount != null || usage.total_tokens != null))
    const inTok = Number(usage?.promptTokenCount ?? usage?.prompt_tokens ?? fallbackInput) || 0
    const outBase = Number(usage?.candidatesTokenCount ?? usage?.completion_tokens ?? fallbackOutput) || 0
    const thinkTok = Number(usage?.thoughtsTokenCount ?? 0) || 0
    const outTok = outBase + thinkTok
    const totTok = Number(usage?.totalTokenCount ?? usage?.total_tokens ?? (inTok + outTok)) || (inTok + outTok)
    return { inTok, outTok, totTok, isMeasured }
  }

  const routeId = (p, m, k) => `${p}::${m}::${k}`
  const keyId = (p, k) => `${p}::${k}`
  const modelId = (p, m) => `${p}::${m}`

  function pruneGroqLedger(model, nowMs) {
    const entries = (groqTokenLedger.get(model) || []).filter(e => (nowMs - e.ts) < GROQ_TPM_WINDOW_MS)
    if (entries.length) groqTokenLedger.set(model, entries)
    else groqTokenLedger.delete(model)
    return entries.reduce((sum, e) => sum + e.tokens, 0)
  }

  function recordGroqUsage(model, entry) {
    const entries = groqTokenLedger.get(model) || []
    entries.push(entry)
    groqTokenLedger.set(model, entries)
  }

  function getKeyWaitMs(provider, keyLabel, nowMs) {
    const last = keyLastUsedAt.get(keyId(provider, keyLabel))
    if (!last) return 0
    const minSpacing = totalKeys <= 1
      ? Math.max(PROVIDER_PACING_MS[provider] || 2000, Number(fallbackDelayMs) || 0)
      : (PROVIDER_PACING_MS[provider] || 1500)
    return Math.max(0, last + minSpacing - nowMs)
  }

  function buildCandidateRoutes({ role = 'generate', excludeProvider = null, excludeModel = null, modelChainOverride = null, estInputTokens = 0, hasExtraParts = false, writerTokens = 0 } = {}) {
    const nowMs = nowFn()
    // The Groq routes have a deliberately small output cap and text-only transport;
    // complete three-level drafts, multi-level patches, and multimodal vision calls stay on Gemini.
    // A writer call that fits one Groq minute window takes the strong text model first.
    const groqWriter = writerTokens > 0 && writerTokens + GROQ_WRITER_MIN_OUTPUT <= GROQ_WRITER_TOTAL_CAP
    const geminiOnly = !groqWriter && ['single_pass', 'multi_level_patch', 'review_patch', 'final_review', 'glossary', 'substance'].includes(role)
      || (visionGeminiOnly && (role === 'vision' || hasExtraParts))
    let providerOrder = (geminiOnly
      ? activeProviders.filter(p => p === 'gemini') : [...activeProviders])
      .filter(p => !trippedProviders.has(p))
    if (!providerOrder.length) return []

    const isHeavyPrompt = estInputTokens > HEAVY_PROMPT_TOKEN_THRESHOLD || role === 'repair' || role === 'cefr_review'
    const heavyPreference = ['gemini', 'groq']

    if (groqWriter) {
      providerOrder.sort((a, b) => Number(b === 'groq') - Number(a === 'groq'))
    } else if (role === 'cefr_review' && excludeProvider) {
      const others = providerOrder.filter(p => p !== excludeProvider)
      if (isHeavyPrompt) {
        others.sort((a, b) => heavyPreference.indexOf(a) - heavyPreference.indexOf(b))
      }
      const same = providerOrder.filter(p => p === excludeProvider)
      providerOrder = [...others, ...same]
    } else if (isHeavyPrompt) {
      providerOrder.sort((a, b) => heavyPreference.indexOf(a) - heavyPreference.indexOf(b))
    } else {
      const start = providerCursor % providerOrder.length
      providerOrder = [...providerOrder.slice(start), ...providerOrder.slice(0, start)]
      providerCursor = (providerCursor + 1) % activeProviders.length
    }

    const readyZeroWait = []
    const readyNeedPacing = []
    const coolingDown = []

    for (const provider of providerOrder) {
      const keys = keysByProvider[provider]
      const models = (provider === 'gemini' && Array.isArray(modelChainOverride) && modelChainOverride.length)
        ? modelChainOverride
        : modelsByProvider[provider]

      const kStart = keyCursorByProvider[provider] % keys.length
      const rotatedKeys = [...keys.slice(kStart), ...keys.slice(0, kStart)]

      for (const model of models) {
        if (permanentlyDeadModels.has(modelId(provider, model))) continue
        if (role === 'cefr_review' && excludeProvider === provider && excludeModel && model === excludeModel) continue

        for (const kObj of rotatedKeys) {
          if (permanentlyDeadKeys.has(keyId(provider, kObj.label))) continue
          if (groqWriter && provider === 'groq' && model !== GROQ_WRITER_MODEL) continue
          if (!groqWriter && provider === 'groq' && estInputTokens > 0) {
            const used60s = pruneGroqLedger(model, nowMs)
            if (used60s + estInputTokens > GROQ_SAFE_TPM_LIMIT) continue
          }
          const rId = routeId(provider, model, kObj.label)
          if (unavailableRoutes.has(rId)) continue

          const cooldownUntil = routeCooldownUntil.get(rId) || 0
          if (cooldownUntil > nowMs) {
            coolingDown.push({ provider, model, keyObj: kObj, waitMs: cooldownUntil - nowMs, isCooldown: true })
            continue
          }

          const pacingWait = getKeyWaitMs(provider, kObj.label, nowMs)
          const entry = { provider, model, keyObj: kObj, waitMs: pacingWait, isCooldown: false }
          if (pacingWait === 0) readyZeroWait.push(entry)
          else readyNeedPacing.push(entry)
        }
      }
    }

    readyNeedPacing.sort((a, b) => a.waitMs - b.waitMs)
    coolingDown.sort((a, b) => a.waitMs - b.waitMs)
    const ordered = [...readyZeroWait, ...readyNeedPacing, ...coolingDown]
    return groqWriter ? ordered.sort((a, b) => Number(b.provider === 'groq') - Number(a.provider === 'groq')) : ordered
  }

  function getShortestTemporaryWaitMs(estInputTokens = 0, nowMs = nowFn()) {
    let minWait = Infinity
    for (const provider of activeProviders) {
      if (trippedProviders.has(provider)) continue
      for (const model of modelsByProvider[provider]) {
        if (permanentlyDeadModels.has(modelId(provider, model))) continue
        for (const kObj of keysByProvider[provider]) {
          if (permanentlyDeadKeys.has(keyId(provider, kObj.label))) continue
          const rId = routeId(provider, model, kObj.label)
          if (unavailableRoutes.has(rId)) continue
          const cdUntil = routeCooldownUntil.get(rId) || 0
          if (cdUntil > nowMs) {
            minWait = Math.min(minWait, cdUntil - nowMs)
          }
          if (provider === 'groq' && estInputTokens > 0) {
            const used60s = pruneGroqLedger(model, nowMs)
            if (used60s + estInputTokens > GROQ_SAFE_TPM_LIMIT) {
              const entries = groqTokenLedger.get(model) || []
              if (entries.length) {
                const oldestReset = Math.max(1, (entries[0].ts + GROQ_TPM_WINDOW_MS) - nowMs)
                minWait = Math.min(minWait, oldestReset)
              }
            }
          }
        }
      }
    }
    return minWait
  }

  async function invokeSingleRoute(route, prompt, { attempt, role, schema, schemaName, systemInstruction, maxOutputTokens, isLengthRetry, omitResponseFormat, timeoutMs, extraParts, formatHint = '' }) {
    const { provider, model, keyObj } = route
    keyLastUsedAt.set(keyId(provider, keyObj.label), nowFn())
    const keyIdx = keysByProvider[provider].findIndex(k => k.label === keyObj.label)
    if (keyIdx !== -1) keyCursorByProvider[provider] = (keyIdx + 1) % keysByProvider[provider].length

    stats[provider].calls++

    if (provider === 'gemini') {
      if (typeof callGeminiImpl !== 'function') {
        throw new Error('Gemini route selected but callGeminiImpl was not provided')
      }
      const res = await callGeminiImpl(prompt, {
        apiKey: keyObj.key,
        model,
        fetchImpl: countedFetch('gemini', role, model, attempt),
        ...(/^gemini-3.*flash-lite/.test(model) && ['vision','single_pass','multi_level_patch','review_patch','final_review'].includes(role)
          ? { thinkingConfigOverride: { thinkingLevel: 'LOW' } }
          : /^gemma-4/.test(model) ? { thinkingConfigOverride: { thinkingLevel: 'MINIMAL' } } // it knows only MINIMAL and HIGH
          // The article writer plans briefly; MEDIUM spent 13K tokens thinking and cut the article off.
          : ['single_pass', 'multi_level_patch', 'review_patch', 'final_review'].includes(role) ? { thinkingConfigOverride: { thinkingLevel: model === 'gemini-3-flash-preview' && role !== 'single_pass' ? 'MINIMAL' : 'LOW' } } : {}),
        timeoutMs,
        schema,
        maxOutputTokens,
        extraParts,
      })
      return {
        parsed: res.draft,
        rawText: JSON.stringify(res.draft || {}),
        provider: 'gemini',
        model,
        keyLabel: keyObj.label,
        usage: res.usage || null,
      }
    }

    return callOpenAICompatibleJson({
      provider,
      endpoint: GROQ_ENDPOINT,
      apiKey: keyObj.key,
      keyLabel: keyObj.label,
      model,
      prompt,
      systemInstruction,
      schema,
      schemaName,
      role,
      maxOutputTokens,
      isLengthRetry,
      omitResponseFormat,
      timeoutMs,
      fetchImpl: countedFetch('groq', role, model, attempt),
      jsonObjectPreferredModels,
      writer: attempt.writer,
      formatHint,
    })
  }

  async function invoke(prompt, {
    role = 'generate',
    schema = null,
    schemaName = 'saga_response',
    systemInstruction = '',
    maxOutputTokens = DEFAULT_MAX_TOKENS,
    timeoutMs = requestTimeoutMs,
    deadlineMs = Infinity,
    excludeProvider = null,
    excludeModel = null,
    modelChainOverride = null,
    onRequest = null,
    extraParts = [],
    writer = false,
    formatHint = '',
  } = {}) {
    if (!activeProviders.length) {
      throw new Error('No LLM API keys configured for any provider (Gemini or Groq).')
    }

    const estInputTokens = estimateInputTokens(systemInstruction, prompt)
    const groqRoleMax = resolveGroqMaxTokens(role, maxOutputTokens, false)
    const estTotalForGroq = Math.min(GROQ_HARD_TOTAL_TOKEN_CAP, estInputTokens + groqRoleMax)
    let lastErr = null
    const failedModels = new Set()
    const writerTokens = writer && keysByProvider.groq.length ? estimateWriterTokens(systemInstruction, prompt, formatHint || (schema ? buildCompactSchemaHint(schema) : '')) + 60 : 0
    if (writerTokens && !permanentlyDeadModels.has(modelId('groq', GROQ_WRITER_MODEL)) && pruneGroqLedger(GROQ_WRITER_MODEL, nowFn()) > 0) {
      // Waiting for the shared minute window is free; a weaker writer costs a rejected article.
      const last = groqTokenLedger.get(GROQ_WRITER_MODEL).at(-1).ts
      const wait = Math.max(0, last + GROQ_TPM_WINDOW_MS + 1000 - nowFn())
      if (nowFn() + wait + 60_000 < deadlineMs) await waitImpl(wait)
    }

    for (let pass = 0; pass <= MAX_WAIT_RECOVERY_ROUNDS; pass++) {
      const routes = buildCandidateRoutes({
        role,
        excludeProvider,
        excludeModel,
        modelChainOverride,
        estInputTokens: estTotalForGroq,
        hasExtraParts: Array.isArray(extraParts) && extraParts.length > 0,
        writerTokens,
      })
      const tempCooldownKeysInCall = new Set()

      for (const route of routes) {
        if (failedModels.has(modelId(route.provider, route.model))) continue
        if (trippedProviders.has(route.provider)) continue
        if (permanentlyDeadKeys.has(keyId(route.provider, route.keyObj.label))) continue
        if (permanentlyDeadModels.has(modelId(route.provider, route.model))) continue
        if (unavailableRoutes.has(routeId(route.provider, route.model, route.keyObj.label))) continue
        if (tempCooldownKeysInCall.has(keyId(route.provider, route.keyObj.label))) continue
        const liveCdUntil = routeCooldownUntil.get(routeId(route.provider, route.model, route.keyObj.label)) || 0
        if (liveCdUntil > nowFn() && !route.isCooldown) continue
        const remBudget = deadlineMs - nowFn()
        if (Number.isFinite(deadlineMs) && remBudget < 10_000) {
          const bErr = new Error(`Runtime budget exhausted (${Math.max(0, Math.round(remBudget / 1000))}s remaining)`)
          bErr.kind = 'budget_exhausted'
          bErr.isBudget = true
          throw bErr
        }

        if (route.waitMs > 0) {
          if (route.isCooldown && route.waitMs > MAX_WAIT_WHEN_ALL_COOLING_MS) {
            continue
          }
          const boundedWait = Math.min(route.waitMs, MAX_WAIT_WHEN_ALL_COOLING_MS)
          if (Number.isFinite(deadlineMs) && remBudget - boundedWait < 10_000) {
            continue
          }
          await waitImpl(boundedWait)
        }

        // Wait before starting the HTTP timeout. The transport still reserves atomically.
        const now = nowFn()
        const minute = reservations[route.provider].filter(entry => now - entry.ts < 60_000)
        if (minute.length && minute.length >= providerLimit(route.provider, 'RPM') &&
            !(maxHttpRequests > 0 && http.total >= maxHttpRequests)) {
          const delay = minute[0].ts + 60_000 - now
          if (now + delay + 10_000 <= deadlineMs) await waitImpl(delay)
        }
        const clampedTimeout = Number.isFinite(deadlineMs)
          ? Math.max(5_000, Math.min(timeoutMs, Math.floor((deadlineMs - nowFn()) - 2_000)))
          : timeoutMs

        let attemptTokens = maxOutputTokens
        let isLengthRetry = false
        let omitResponseFormat = false
        let malformedRetried = false
        let transientRetries = 0
        let minuteWaits = 0
        let attemptSystemInstruction = systemInstruction

        while (true) {
          try {
            ensureRoleStat(role).calls++
            const attempt = { onRequest, writer: Boolean(writerTokens && route.provider === 'groq') }
            const out = await invokeSingleRoute(route, prompt, {
              attempt,
              role,
              schema,
              schemaName,
              systemInstruction: attemptSystemInstruction,
              maxOutputTokens: attemptTokens,
              isLengthRetry,
              omitResponseFormat,
              timeoutMs: clampedTimeout,
              extraParts,
              formatHint,
            })
            stats[route.provider].success++
            const rStat = ensureRoleStat(role)
            rStat.success++
            const estOut = Math.ceil(String(out?.rawText || '').length / 3.5)
            const { inTok, outTok, totTok, isMeasured } = extractTokenUsage(out?.usage, estInputTokens, estOut)
            if (attempt.last && isMeasured && totTok > 0) attempt.last.tokens = totTok
            stats[route.provider].inputTokens += inTok
            stats[route.provider].outputTokens += outTok
            stats[route.provider].totalTokens += totTok
            if (isMeasured) {
              stats[route.provider].measuredCalls++
              stats[route.provider].measuredTokens += totTok
              rStat.measuredCalls++
            } else {
              stats[route.provider].estimatedCalls++
              stats[route.provider].estimatedTokens += totTok
              rStat.estimatedCalls++
            }
            rStat.inputTokens += inTok
            rStat.outputTokens += outTok
            rStat.totalTokens += totTok
            model503Streaks.delete(modelId(route.provider, route.model))
            model503Attempts.delete(modelId(route.provider, route.model))
            route5xxStreaks.delete(routeId(route.provider, route.model, route.keyObj.label))
            return out
          } catch (rawErr) {
            // Concurrent articles can fill the minute between the check above and the request.
            if (rawErr?.minuteWaitMs > 0 && minuteWaits < 5 && nowFn() + rawErr.minuteWaitMs + 10_000 <= deadlineMs) {
              minuteWaits++
              await waitImpl(rawErr.minuteWaitMs)
              continue
            }
            if (rawErr?.isBudget) throw rawErr
            const safeMsg = sanitizeSecretText(rawErr?.message || String(rawErr), allKeyObjects)
            const err = new Error(safeMsg)
            err.kind = rawErr?.kind || (rawErr?.isQuota ? 'quota_exhausted' : rawErr?.isTemporaryRateLimit ? 'rate_limit' : rawErr?.isAuthError ? 'auth' : rawErr?.isUnavailable ? 'unavailable' : rawErr?.isTimeout ? 'timeout' : rawErr?.isModelNotFound ? 'not_found' : rawErr?.isMalformedResponse ? 'invalid_response' : 'other')
            err.status = rawErr?.status
            err.retryAfterMs = rawErr?.retryAfterMs
            err.finishReason = rawErr?.finishReason
            lastErr = err

            stats[route.provider].errors++
            if (err.kind === 'rate_limit' || err.kind === 'quota_exhausted' || err.status === 429) {
              stats[route.provider].errors429++
            } else if (err.status >= 500 || err.kind === 'unavailable') {
              stats[route.provider].errors5xx++
            } else if ((err.status >= 400 && err.status < 500) || err.kind === 'auth' || err.kind === 'billing_unavailable' || err.kind === 'not_found' || err.kind === 'invalid_request') {
              stats[route.provider].errors4xx++
            } else {
              stats[route.provider].errorsOther++
            }

            const rId = routeId(route.provider, route.model, route.keyObj.label)

            if (err.kind === 'billing_unavailable') {
              permanentlyDeadKeys.add(keyId(route.provider, route.keyObj.label))
              console.warn(`[llmRouter] Key disabled (HTTP ${err.status || 402} billing/subscription required): ${route.provider}/${route.keyObj.label}`)
              break
            }

            const shortMsg = safeMsg.replace(/\s+/g, ' ').trim().slice(0, 180)
            console.warn(`[llmRouter] Route failed: ${route.provider}/${route.keyObj.label}/${route.model} (${err.kind}, HTTP ${err.status || 'n/a'}): ${shortMsg}`)

            if (route.provider === 'groq' && err.kind === 'rate_limit' && /tokens per day|\bTPD\b/i.test(safeMsg)) err.kind = 'quota_exhausted'
            if (err.kind === 'rate_limit') {
              stats[route.provider].rateLimit429++
              const cd = Number.isFinite(err.retryAfterMs)
                ? Math.max(MIN_429_COOLDOWN_MS, err.retryAfterMs + 1000)
                : TEMP_429_COOLDOWN_MS
              const until = nowFn() + cd
              const shared = route.provider === 'groq' || geminiSameProject
              for (const key of shared ? keysByProvider[route.provider] : [route.keyObj]) {
                const id = routeId(route.provider, route.model, key.label)
                routeCooldownUntil.set(id, Math.max(until, routeCooldownUntil.get(id) || 0))
              }
              if (route.provider === 'groq') {
                recordGroqUsage(route.model, { tokens: GROQ_SAFE_TPM_LIMIT, ts: nowFn() - GROQ_TPM_WINDOW_MS + cd })
              }
              if (route.provider !== 'groq') {
                tempCooldownKeysInCall.add(keyId(route.provider, route.keyObj.label))
              }
              break
            }
            if (err.kind === 'quota_exhausted') {
              stats[route.provider].rateLimit429++
              dailyQuotaSpent = true
              unavailableRoutes.add(rId)
              if (circuitBreakerEnabled && route.provider === 'gemini' && geminiSameProject) {
                permanentlyDeadModels.add(modelId('gemini', route.model))
                const lockedUntil = computeNextPacificMidnightMs(nowFn())
                onPersistentLock?.(`gemini::${route.model}`, { lockedUntil, reason: 'gemini_project_quota_exhausted' })
              } else if (route.provider === 'groq') {
                // Keys are not evidence of separate organizations. Stop this model for all keys.
                permanentlyDeadModels.add(modelId('groq', route.model))
                const dur = parseResetDurationMs(safeMsg, err.retryAfterMs)
                const lockedUntil = dur ? (nowFn() + dur) : computeNextUtcMidnightMs(nowFn())
                onPersistentLock?.(modelId('groq', route.model), { lockedUntil, reason: 'groq_tpd_exhausted' })
              }
              break
            }
            if (err.kind === 'auth') {
              if (err.status === 401) permanentlyDeadKeys.add(keyId(route.provider, route.keyObj.label))
              else unavailableRoutes.add(rId)
              break
            }
            if (err.kind === 'not_found') {
              permanentlyDeadModels.add(modelId(route.provider, route.model))
              break
            }
            const isModel503 = err.kind === 'unavailable'
            const modelAttempts = isModel503 ? (model503Attempts.get(modelId(route.provider, route.model)) || 0) + 1 : 0
            if (isModel503) model503Attempts.set(modelId(route.provider, route.model), modelAttempts)
            const modelCircuitOpen = circuitBreakerEnabled && modelAttempts >= MODEL_503_ATTEMPT_LIMIT
            // A model that hung for a minute or more hangs again: go to the next model instead of repeating it.
            const modelHung = err.kind === 'timeout' && clampedTimeout >= 60_000
            if (!modelHung && (err.kind === 'unavailable' || err.kind === 'timeout' || err.status === 503)) {
              // A recovery pass or sibling key must not silently retry the same failed model.
              if (!transientRetryEnabled) failedModels.add(modelId(route.provider, route.model))
              if (transientRetryEnabled && !modelCircuitOpen && (err.retryAfterMs ?? 0) <= TRANSIENT_RETRY_MAX_DELAY_MS && transientRetries < MAX_SAME_ROUTE_TRANSIENT_RETRIES) {
                const retryDelayMs = Math.min(
                  TRANSIENT_RETRY_MAX_DELAY_MS,
                  Math.max(Number(err.retryAfterMs) || 0, TRANSIENT_RETRY_BASE_MS * (2 ** transientRetries))
                    + Math.floor(Math.random() * TRANSIENT_RETRY_JITTER_MS)
                )
                const remBudgetForRetry = deadlineMs - nowFn() - retryDelayMs
                if (!Number.isFinite(deadlineMs) || remBudgetForRetry >= 10_000) {
                  transientRetries++
                  console.warn(`[llmRouter] Transient ${err.kind} (HTTP ${err.status || 'n/a'}) on ${route.provider}/${route.keyObj.label}/${route.model}; retrying same route (${transientRetries}/${MAX_SAME_ROUTE_TRANSIENT_RETRIES}) in ${retryDelayMs}ms...`)
                  await waitImpl(retryDelayMs)
                  continue
                }
              }
            }
            if (err.kind === 'unavailable') {
              const mKey = modelId(route.provider, route.model)
              const streak = (model503Streaks.get(mKey) || 0) + 1
              model503Streaks.set(mKey, streak)
              const rStreak = (route5xxStreaks.get(rId) || 0) + 1
              route5xxStreaks.set(rId, rStreak)
              const groqAlive = !trippedProviders.has('groq') && keysByProvider.groq.some(k =>
                !permanentlyDeadKeys.has(keyId('groq', k.label))
                && modelsByProvider.groq.some(m =>
                  !permanentlyDeadModels.has(modelId('groq', m))
                  && !unavailableRoutes.has(routeId('groq', m, k.label))
                )
              )
              const baseCd = (route.provider === 'gemini' && !groqAlive)
                ? 45_000
                : ((route.provider === 'gemini' && streak > 2) ? GEMINI_503_STREAK_COOLDOWN_MS : UNAVAILABLE_503_COOLDOWN_MS)
              const jitter = circuitBreakerEnabled ? Math.floor(Math.random() * CIRCUIT_JITTER_MAX_MS) : 0
              const until = nowFn() + Math.max(baseCd, err.retryAfterMs || 0) + jitter
              if (circuitBreakerEnabled && rStreak >= CIRCUIT_5XX_THRESHOLD) {
                const opens = (providerCircuitOpens.get(route.provider) || 0) + 1
                providerCircuitOpens.set(route.provider, opens)
                if (opens > MAX_PROVIDER_CIRCUIT_OPENS) trippedProviders.add(route.provider)
              }
              const sharedCooldown = (route.provider === 'groq' || geminiSameProject) && (err.retryAfterMs > 0 || !transientRetryEnabled)
              if (sharedCooldown || modelCircuitOpen || (route.provider === 'gemini' && streak > 2 && groqAlive)) {
                for (const kObj of keysByProvider[route.provider]) {
                  const id = routeId(route.provider, route.model, kObj.label)
                  routeCooldownUntil.set(id, Math.max(until, routeCooldownUntil.get(id) || 0))
                }
              } else {
                routeCooldownUntil.set(rId, until)
              }
              break
            }
            if (err.kind === 'timeout') {
              for (const key of modelHung ? keysByProvider[route.provider] : [route.keyObj]) {
                routeCooldownUntil.set(routeId(route.provider, route.model, key.label), nowFn() + (modelHung ? MODEL_HUNG_COOLDOWN_MS : TEMP_429_COOLDOWN_MS))
              }
              break
            }
            if (err.kind === 'invalid_response') {
              if (!malformedRetried) {
                malformedRetried = true
                if (err.status === 400 && route.provider !== 'gemini') {
                  jsonObjectPreferredModels.add(`${route.provider}:${route.model}`)
                  omitResponseFormat = true
                  attemptSystemInstruction = `${attemptSystemInstruction ? `${attemptSystemInstruction}\n` : ''}Return ONLY a single valid JSON object matching the schema. No markdown fences or extra text.`
                }
                const fr = String(err.finishReason || '').toUpperCase()
                if (fr === 'LENGTH' || fr === 'MAX_TOKENS') {
                  isLengthRetry = true
                  attemptTokens = route.provider === 'gemini'
                    ? Math.max(attemptTokens * 2, 24_576)
                    : OPENAI_COMPAT_LENGTH_RETRY_CAP
                }
                continue
              }
              break
            }
            unavailableRoutes.add(rId)
            break
          }
        }
      }

      if (failedModels.size && routes.every(r => failedModels.has(modelId(r.provider, r.model)))) break
      if (pass < MAX_WAIT_RECOVERY_ROUNDS) {
        const nowMs = nowFn()
        const minWaitMs = getShortestTemporaryWaitMs(estTotalForGroq, nowMs)
        const waitTotal = minWaitMs + 1000
        const remAfterWait = deadlineMs - nowMs - waitTotal
        if (minWaitMs > 0 && minWaitMs <= 65_000 && (!Number.isFinite(deadlineMs) || remAfterWait >= 12_000)) {
          console.warn(`[llmRouter] All routes temporarily cooling/TPM-full (round ${pass + 1}/${MAX_WAIT_RECOVERY_ROUNDS}); waiting ${Math.ceil(waitTotal / 1000)}s for earliest recovery...`)
          await waitImpl(waitTotal)
          continue
        }
      }

      if (!routes.length && !lastErr) {
        const err = new Error('All configured LLM provider routes are exhausted or unavailable.')
        err.noUsableRoute = true
        throw err
      }
      break
    }

    throw lastErr || new Error('All LLM routes failed')
  }

  /** True once a model has answered that its free requests for the day are used up. */
  function quotaSpent() {
    return dailyQuotaSpent
  }

  function hasUsableRoute() {
    return buildCandidateRoutes().length > 0
  }

  function hasHighOutputRoute() {
    return buildCandidateRoutes({ role: 'single_pass' })
      .some(route => !route.isCooldown || route.waitMs <= MAX_WAIT_WHEN_ALL_COOLING_MS)
  }

  function getProviderSummary() {
    return {
      gemini: keysByProvider.gemini.length,
      groq: keysByProvider.groq.length,
      total: totalKeys,
    }
  }

  function getTokenStats() {
    const inputTokens = stats.gemini.inputTokens + stats.groq.inputTokens
    const outputTokens = stats.gemini.outputTokens + stats.groq.outputTokens
    const totalTokens = stats.gemini.totalTokens + stats.groq.totalTokens
    const measuredCalls = stats.gemini.measuredCalls + stats.groq.measuredCalls
    const measuredTokens = stats.gemini.measuredTokens + stats.groq.measuredTokens
    const estimatedCalls = stats.gemini.estimatedCalls + stats.groq.estimatedCalls
    const estimatedTokens = stats.gemini.estimatedTokens + stats.groq.estimatedTokens
    return {
      inputTokens,
      outputTokens,
      totalTokens,
      measuredCalls,
      measuredTokens,
      estimatedCalls,
      estimatedTokens,
      byRole: Object.fromEntries(byRole.entries()),
    }
  }

  function getStats() {
    const providerStats = {
      gemini: { ...stats.gemini },
      groq: { ...stats.groq },
    }
    const totalCalls = providerStats.gemini.calls + providerStats.groq.calls
    const totalSuccess = providerStats.gemini.success + providerStats.groq.success
    return {
      providers: providerStats,
      totalCalls,
      totalSuccess,
      http: { total: http.total, byProvider: { ...http.byProvider }, byRole: { ...http.byRole } },
      keyCounts: getProviderSummary(),
      tokens: getTokenStats(),
    }
  }

  return {
    invoke,
    directGeminiFetch: role => countedFetch('gemini', role, null, {}),
    quotaSpent,
    hasUsableRoute,
    hasHighOutputRoute,
    getProviderSummary,
    getTokenStats,
    getStats,
    keysByProvider: {
      gemini: keysByProvider.gemini.map(k => ({ label: k.label })),
      groq: keysByProvider.groq.map(k => ({ label: k.label })),
    },
    modelsByProvider,
  }
}
