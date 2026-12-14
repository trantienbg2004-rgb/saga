/**
 * Minimal persistent TTL cache for SAGA Autonomous Engine V2.
 * Namespaces: media, vision, glossary, editorial.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const DEFAULT_ENGINE_CACHE_DIR = path.join(ROOT, 'data', 'engine-cache')
const DEFAULT_TTL_MS = 14 * 86400_000
const MAX_ENTRIES_PER_NS = 5000
const NAMESPACES = ['media', 'vision', 'glossary', 'editorial']

function writeFileAtomicSync(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
  try {
    fs.writeFileSync(tmp, content, 'utf8')
    fs.renameSync(tmp, filePath)
  } catch (err) {
    try { fs.unlinkSync(tmp) } catch {}
    throw err
  }
}

export function createEngineCache({
  cacheDir = DEFAULT_ENGINE_CACHE_DIR,
  ttlMs = DEFAULT_TTL_MS,
  maxEntries = MAX_ENTRIES_PER_NS,
  nowFn = () => Date.now(),
} = {}) {
  const stores = new Map()
  const dirty = new Set()
  const stats = Object.fromEntries(NAMESPACES.map(ns => [ns, { hits: 0, misses: 0, writes: 0 }]))

  const fileFor = ns => path.join(cacheDir, `${ns}.json`)

  function ensureLoaded(ns) {
    if (stores.has(ns)) return stores.get(ns)
    const map = new Map()
    const file = fileFor(ns)
    try {
      if (fs.existsSync(file)) {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
        const entries = parsed && typeof parsed === 'object' ? (parsed.entries || parsed) : {}
        const now = nowFn()
        for (const [k, row] of Object.entries(entries)) {
          if (!row || typeof row !== 'object') continue
          const ts = Number(row.cachedAt || row.checkedAt || 0)
          if (ttlMs > 0 && ts > 0 && (now - ts) > ttlMs) continue
          map.set(k, row)
        }
      }
    } catch {
      // Ignore corrupt cache file and rebuild cleanly
    }
    stores.set(ns, map)
    return map
  }

  function ensureStat(ns) {
    if (!stats[ns]) stats[ns] = { hits: 0, misses: 0, writes: 0 }
    return stats[ns]
  }

  function get(ns, key) {
    const k = String(key || '').trim()
    if (!k) return null
    const map = ensureLoaded(ns)
    const stat = ensureStat(ns)
    const row = map.get(k)
    if (!row) {
      stat.misses++
      return null
    }
    const ts = Number(row.cachedAt || row.checkedAt || 0)
    if (ttlMs > 0 && ts > 0 && (nowFn() - ts) > ttlMs) {
      map.delete(k)
      dirty.add(ns)
      stat.misses++
      return null
    }
    // Refresh insertion order for LRU eviction
    map.delete(k)
    map.set(k, row)
    stat.hits++
    return row.value !== undefined ? row.value : row
  }

  function has(ns, key) {
    const k = String(key || '').trim()
    if (!k) return false
    const map = ensureLoaded(ns)
    const row = map.get(k)
    if (!row) return false
    const ts = Number(row.cachedAt || row.checkedAt || 0)
    if (ttlMs > 0 && ts > 0 && (nowFn() - ts) > ttlMs) {
      map.delete(k)
      dirty.add(ns)
      return false
    }
    return true
  }

  function set(ns, key, value) {
    const k = String(key || '').trim()
    if (!k) return
    const map = ensureLoaded(ns)
    const stat = ensureStat(ns)
    map.delete(k)
    map.set(k, { value, cachedAt: nowFn() })
    while (map.size > maxEntries) {
      const oldest = map.keys().next().value
      if (oldest === undefined) break
      map.delete(oldest)
    }
    dirty.add(ns)
    stat.writes++
  }

  function flush(targetNs = null) {
    const targets = targetNs ? [targetNs] : [...dirty]
    for (const ns of targets) {
      if (!stores.has(ns)) continue
      const map = stores.get(ns)
      const entries = Object.fromEntries(map.entries())
      writeFileAtomicSync(fileFor(ns), JSON.stringify({ version: 1, updatedAt: new Date(nowFn()).toISOString(), entries }) + '\n')
      dirty.delete(ns)
    }
  }

  function getStats() {
    const out = {}
    for (const [ns, s] of Object.entries(stats)) {
      const total = s.hits + s.misses
      out[ns] = {
        ...s,
        entries: stores.has(ns) ? stores.get(ns).size : 0,
        hitRate: total > 0 ? Number((s.hits / total).toFixed(3)) : 0,
      }
    }
    return out
  }

  return { get, set, has, flush, getStats, cacheDir }
}
