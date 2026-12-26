import { minimumReaderPages, V3_PAGE_COUNT_BOUNDS } from './v3ContentUiContract.js'

// DAILY NEWS V17: feed scanning is separate from React so it can be tested
// against thousands of articles without rendering or calling external APIs.
export const storyId = item => item.sourceUrl || item.sourceTitle || `${item.category}:${item.title}`

export const readableStory = item => {
  if (!Array.isArray(item?.pages) || !item.pages.length) return false
  const words = item.pages.reduce((sum, page) => sum + (typeof page.text === 'string'
    ? page.text.trim().split(/\s+/).filter(Boolean).length : 0), 0)
  // Publisher RSS previews are deliberately short. Never fabricate additional text.
  if (item.contentType === 'news-preview') return false // V22-C rejects RSS snippets
  if (item.contentType === 'wiki') {
    const isV4 = item.readerLayoutVersion === 4 || item.editorialProfile === 'lore-cards-v2' || item.editorialProfile === 'lore-cards-v3'
    if (isV4) {
      return item.editorialVersion === 2 && item.readingKind === 'full' &&
        item.pages.length >= minimumReaderPages(item) && item.pages.length <= V3_PAGE_COUNT_BOUNDS.max && words >= 100 &&
        item.pages.every(p => Boolean(p?.image)) && ['A1-A2','B1-B2','C1-C2'].every(level =>
          Array.isArray(item.levelVariants?.[level]?.pages) &&
          item.levelVariants[level].pages.length === item.pages.length &&
          item.levelVariants[level].pages.every((p, i) => p?.image === item.pages[i].image && Boolean(p.caption?.trim())))
    }
    return item.editorialVersion === 2 && item.readingKind === 'full' &&
      item.pages.length >= 4 && item.pages.length <= 7 && words >= 120 &&
      item.pages.some(p => Boolean(p?.image)) && ['A1-A2','B1-B2','C1-C2'].every(level =>
        Array.isArray(item.levelVariants?.[level]?.pages) &&
        item.levelVariants[level].pages.length >= 4 && item.levelVariants[level].pages.length <= (item.readerLayoutVersion===3?(level==='A1-A2'?6:8):7) &&
        item.levelVariants[level].pages.some(p => Boolean(p?.image)))
  }
  if (item.contentType === 'lore') return item.editorialVersion === 1 && item.readingKind === 'full' && item.pages.length >= 3 && words >= 400 && words <= 800 && item.pages.some(p => p.image && p.imageProvenance?.license)
  return item.contentType === 'news' && item.readingKind === 'full' && item.pages.length >= 1 && words >= 10
}

export const validStories = data => Array.isArray(data) && data.every(item =>
  item && typeof item.title === 'string' && Array.isArray(item.pages) && item.pages.length > 0 &&
  item.pages.every(p => typeof p.text === 'string' && typeof p.image === 'string'))

export function shuffle(values, random = Math.random) {
  const copy = [...values]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}

// Newest 24 chunks are inspected first, but older unread content is not lost.
export function chunkOrder(count, random = Math.random) {
  if (!Number.isSafeInteger(count) || count < 0) throw new Error('Invalid chunk count')
  const recent = Math.min(24, count)
  // V21: check freshly published newsroom chunks first, then diversify.
  // Historic content remains reachable; the permanent seen set still wins.
  const newest = Math.min(4, recent)
  return [
    ...Array.from({length: newest}, (_, i) => count - 1 - i),
    ...shuffle(Array.from({length: recent - newest}, (_, i) => count - recent + i), random),
    ...shuffle(Array.from({length: count - recent}, (_, i) => i), random),
  ]
}

export async function fetchWithTimeout(fetchImpl, url, options = {}, timeoutMs = 12000) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetchImpl(url, {...options, signal: controller.signal})
  } finally {
    clearTimeout(timeout)
  }
}

export async function fetchManifest(fetchImpl, baseUrl, nonce = Date.now(), feedPath = 'feed') {
  const response = await fetchWithTimeout(fetchImpl, `${baseUrl}${feedPath}/manifest.json?t=${nonce}`, {cache: 'no-store'})
  if (!response.ok) throw new Error(`Feed manifest HTTP ${response.status}`)
  const manifest = await response.json()
  const count = Number(manifest?.chunks)
  if (!Number.isSafeInteger(count) || count < 0 || count > 100000) throw new Error('Invalid feed manifest')
  const total = manifest?.total == null ? null : Number(manifest.total)
  if (total !== null && (!Number.isSafeInteger(total) || total < 0 || total > 1000000)) throw new Error('Invalid feed total')
  return {count, total, version: `${manifest.contentHash || manifest.updatedAt || ''}:${manifest.catalogIndexHash || ''}:${count}:${total ?? 'unknown'}`, updatedAt: manifest.updatedAt || '',
    ready: manifest.ready, feedType: manifest.feedType, newsOnly: manifest.newsOnly === true, sourceCount: manifest.sourceCount, editorialVersion: Number(manifest.editorialVersion || 0),
    withVerifiedPhoto: Number(manifest.withVerifiedPhoto || 0), sourcePhotosOnly: manifest.sourcePhotosOnly === true, contentHash: manifest.contentHash || '',
    indexFile: manifest.catalogIndex === 'catalog-index.json' || /^catalog-index-[0-9a-f]{12}\.json$/.test(manifest.catalogIndex || '') ? manifest.catalogIndex : '',
    indexHash: manifest.catalogIndexHash || '', byTopic: manifest.byTopic || {}}
}

const FRESH_WINDOW_MS = 72 * 3600 * 1000

/**
 * 3-Tier Personal Feed Queue:
 * - Tier 1: Unread stories published within <= 72h, newest-first.
 * - Tier 2: Remaining unread backlog, articles of the current standard before the older short ones, each part
 *   deterministically topic-interleaved so
 *   consecutive stories never share the same category when others are available.
 * - Tier 3: Completed stories are excluded from the Read feed (shown in Profile Archive).
 */
/** Unopened stories first; when none are left, the ones opened but not finished. A finished story never returns. */
export function buildUnfinishedQueue(stories, completed = {}, opened = completed) {
  const unopened = buildFeedQueue(stories, opened)
  return unopened.length ? unopened : buildFeedQueue(stories, completed)
}

export function buildFeedQueue(stories, completedIds = new Set(), now = Date.now()) {
  const doneSet = completedIds instanceof Set
    ? completedIds
    : Array.isArray(completedIds)
      ? new Set(completedIds)
      : completedIds && typeof completedIds === 'object'
        ? new Set(Object.keys(completedIds))
        : new Set()

  const unread = (Array.isArray(stories) ? stories : []).filter(s => s && !doneSet.has(storyId(s)))
  const fresh = []
  const backlog = []

  for (const item of unread) {
    const pubMs = Date.parse(item.publishedAt || '')
    if (Number.isFinite(pubMs) && now - pubMs <= FRESH_WINDOW_MS && pubMs <= now + 3600 * 1000) {
      fresh.push(item)
    } else {
      backlog.push(item)
    }
  }

  fresh.sort((a, b) => (Date.parse(b.publishedAt || '') || 0) - (Date.parse(a.publishedAt || '') || 0))

  const current = backlog.filter(s => s.cardFloorVersion >= 3)
  const older = backlog.filter(s => !(s.cardFloorVersion >= 3))
  const queue = [...fresh]
  for (const part of [current, older]) queue.push(...interleaveTopics(part, queue.at(-1)))
  return queue
}

function interleaveTopics(items, previous) {
  const buckets = new Map()
  for (const item of items) {
    const cat = String(item.category || item.topic || 'General').trim()
    if (!buckets.has(cat)) buckets.set(cat, [])
    buckets.get(cat).push(item)
  }
  for (const arr of buckets.values()) {
    arr.sort((a, b) => (Date.parse(b.publishedAt || '') || 0) - (Date.parse(a.publishedAt || '') || 0))
  }

  const interleaved = []
  let lastCat = String(previous?.category || previous?.topic || '')

  while (buckets.size > 0) {
    const candidates = [...buckets.entries()]
      .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    const pick = candidates.find(([cat]) => cat !== lastCat) || candidates[0]
    const [cat, arr] = pick
    interleaved.push(arr.shift())
    lastCat = cat
    if (!arr.length) buckets.delete(cat)
  }

  return interleaved
}

async function fetchChunk(fetchImpl, baseUrl, chunkNumber, updatedAt, feedPath = 'feed') {
  const url = `${baseUrl}${feedPath}/${String(chunkNumber).padStart(4, '0')}.json?v=${encodeURIComponent(updatedAt)}`
  const response = await fetchWithTimeout(fetchImpl, url, {cache: 'no-cache'})
  if (!response.ok) throw new Error(`Feed chunk ${chunkNumber} HTTP ${response.status}`)
  const items = await response.json()
  if (!validStories(items)) throw new Error(`Invalid feed chunk ${chunkNumber}`)
  return items
}

// Parallel fetches speed up the long archive scan; only contiguous successful
// chunks advance the cursor, so a network error cannot silently skip stories.
export async function scanFeed({fetchImpl, baseUrl, order, cursor = 0, updatedAt = '',
  seen = new Set(), loaded = new Set(), target = 30, maxChunks = 36,
  concurrency = 3, random = Math.random, feedPath = 'feed'}) {
  if (!Array.isArray(order) || cursor < 0 || cursor > order.length) throw new Error('Invalid scan position')
  const items = []
  const ids = new Set()
  let next = cursor
  let error = null
  while (next < order.length && next - cursor < maxChunks && items.length < target) {
    const width = Math.min(concurrency, maxChunks - (next - cursor), order.length - next)
    const batch = order.slice(next, next + width)
    const results = await Promise.allSettled(batch.map(number => fetchChunk(fetchImpl, baseUrl, number, updatedAt, feedPath)))
    let failed = false
    for (let i = 0; i < results.length; i++) {
      const result = results[i]
      if (result.status === 'rejected') {
        error = result.reason
        failed = true
        break
      }
      for (const item of shuffle(result.value, random)) {
        const id = storyId(item)
        if (readableStory(item) && !seen.has(id) && !loaded.has(id) && !ids.has(id)) {
          ids.add(id)
          items.push(item)
        }
      }
      next++
    }
    if (failed) break
  }
  return {items, ids, cursor: next, done: next >= order.length, error, scanned: next - cursor}
}

// V22-A collector stores newest stories in chunk 0000, so scan forward.
export function newsChunkOrder(count) {
  if (!Number.isSafeInteger(count) || count < 0) throw new Error('Invalid news chunk count')
  return Array.from({length: count}, (_, i) => i)
}
