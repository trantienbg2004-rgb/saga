import fs from 'node:fs/promises'
import path from 'node:path'

/** Next midnight in America/Los_Angeles (handles PST UTC-8 and PDT UTC-7). */
export function computeNextPacificMidnightMs(nowMs = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(new Date(nowMs))
  const get = t => Number(parts.find(p => p.type === t)?.value || 0)
  const h = get('hour') % 24
  const m = get('minute')
  const s = get('second')
  const elapsedTodayMs = ((h * 3600) + (m * 60) + s) * 1000
  return nowMs + Math.max(60_000, (86_400_000 - elapsedTodayMs) + 60_000)
}

/** Next midnight UTC (used for Groq TPD fallback when header/duration absent). */
export function computeNextUtcMidnightMs(nowMs = Date.now()) {
  const d = new Date(nowMs)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 1, 0)
}

export function parseResetDurationMs(msg = '', retryAfterMs = null) {
  if (Number.isFinite(Number(retryAfterMs)) && Number(retryAfterMs) > 0) {
    return Math.ceil(Number(retryAfterMs)) + 1000
  }
  const m = String(msg || '').match(/try again in\s+(?:(\d+)h)?(?:(\d+)m)?(\d+(?:\.\d+)?)s/i)
  if (!m) return null
  const hrs = Number(m[1] || 0)
  const mins = Number(m[2] || 0)
  const secs = Number(m[3] || 0)
  const totalMs = Math.ceil(((hrs * 3600) + (mins * 60) + secs) * 1000)
  return totalMs > 0 ? totalMs + 1000 : null
}

export async function loadProviderState(stateFile, nowMs = Date.now(), env = process.env) {
  const locks = {}
  if (env?.SAGA_PROVIDER_STATE_CACHE === '0') {
    return { version: 1, updatedAt: new Date(nowMs).toISOString(), locks }
  }
  try {
    const raw = JSON.parse(await fs.readFile(stateFile, 'utf8'))
    for (const [k, entry] of Object.entries(raw?.locks || {})) {
      if (entry && Number(entry.lockedUntil) > nowMs) {
        locks[k] = entry
      }
    }
  } catch {
    // Missing or unreadable state file starts unlocked
  }
  return { version: 1, updatedAt: new Date(nowMs).toISOString(), locks }
}

export async function saveProviderState(stateFile, locks = {}, nowMs = Date.now(), env = process.env) {
  if (env?.SAGA_PROVIDER_STATE_CACHE === '0') {
    return { version: 1, updatedAt: new Date(nowMs).toISOString(), locks: {} }
  }
  const active = {}
  for (const [k, entry] of Object.entries(locks || {})) {
    if (entry && Number(entry.lockedUntil) > nowMs) {
      active[k] = entry
    }
  }
  const payload = { version: 1, updatedAt: new Date(nowMs).toISOString(), locks: active }
  await fs.mkdir(path.dirname(stateFile), { recursive: true })
  const tmp = `${stateFile}.tmp-${process.pid}-${Date.now()}`
  await fs.writeFile(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf8')
  await fs.rename(tmp, stateFile)
  return payload
}
