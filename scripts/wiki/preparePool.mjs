/**
 * Decoupled Image-First Article Preparation Pool (ZERO AI calls).
 * Fetches source text, trims evidence, collects & verifies >= 5 pixel-clean photos,
 * and stores ready packets in data/engine-cache/prepared_pool.json.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { canonicalStoryKey, readWikiCatalog } from './catalog.mjs'
import { WIKI_TOPICS } from './discovery.mjs'
import { fetchWikipediaParsePage, WikiApiPause, deferWikimedia } from './source.mjs'
import { collectTwoTierArticlePhotos } from './batch-media.mjs'
import { fetchOpenSourceArticle, fetchOpenSourceCandidates } from './openSources.mjs'
import { createEngineCache } from './engineCache.mjs'
import { createBrowserPixelDecoder, filterPhotosByPixels } from '../lib/pixelDiagramDetector.mjs'
import { evaluateCandidatePrecheck, probePendingCandidatesBatch } from './precheckAndScore.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const DEFAULT_PREPARED_POOL_FILE = path.join(ROOT, 'data', 'engine-cache', 'prepared_pool.json')
export const PREPARED_POOL_TTL_MS = 7 * 86400_000
const DEFAULT_QUEUE_FILE = path.join(ROOT, 'data', 'wiki_queue.json')

export function isPreparedPacketFresh(pkt, { nowMs = Date.now(), ttlMs = PREPARED_POOL_TTL_MS } = {}) {
  const ts = Date.parse(pkt?.preparedAt || '')
  if (!Number.isFinite(ts)) return false
  return (nowMs - ts) <= ttlMs
}
const sha256 = text => createHash('sha256').update(String(text || '')).digest('hex')
const wordCount = text => String(text || '').trim().split(/\s+/).filter(Boolean).length

function trimEvidenceLocal(source, { targetMinWords = 1200, targetMaxWords = 1500 } = {}) {
  const rawRows = source?.paragraphDetails?.length
    ? source.paragraphDetails
    : Array.isArray(source?.sections) && source.sections.length
      ? source.sections.flatMap(sec => (sec.paragraphs || []).map(text => ({ sectionIndex: sec.sectionIndex, heading: sec.heading, text })))
      : (source?.paragraphs || []).map(text => ({ sectionIndex: 0, heading: 'Lead', text }))

  const rows = rawRows
    .filter(row => !/^(?:references|notes|further reading|external links|bibliography|see also|citations|sources|gallery)$/i.test(String(row.heading || '').trim()))
    .filter(row => wordCount(row.text) >= 20 && row.text.length <= 2800)
  if (!rows.length) throw Error('Source article lacks narrative paragraphs')

  const lead = rows.slice(0, 3)
  const seenSection = new Set()
  const sectionHeads = []
  const remainder = []
  for (const row of rows.slice(3)) {
    const secKey = Number.isInteger(row.sectionIndex) ? `#${row.sectionIndex}` : String(row.heading || 'Lead').trim().toLowerCase()
    if (!seenSection.has(secKey)) {
      seenSection.add(secKey)
      sectionHeads.push(row)
    } else {
      remainder.push(row)
    }
  }
  const seenText = new Set()
  const chosen = []
  let totalWords = 0
  for (const row of [...lead, ...sectionHeads, ...remainder]) {
    if (seenText.has(row.text)) continue
    const wc = wordCount(row.text)
    if (totalWords + wc > targetMaxWords) {
      if (totalWords >= targetMinWords) break
      if (chosen.length >= 4) continue
    }
    seenText.add(row.text)
    totalWords += wc
    const heading = String(row.heading || 'Lead').trim() || 'Lead'
    const sectionIndex = Number.isInteger(row.sectionIndex) ? row.sectionIndex : (/^(?:lead|infobox)$/i.test(heading) ? 0 : 1)
    chosen.push({
      id: `P${chosen.length + 1}`,
      sectionIndex,
      heading,
      text: row.text,
      hash: sha256(row.text),
      excerpt: row.text.slice(0, 140),
    })
    if (totalWords >= targetMaxWords - 40) break
  }
  if (chosen.length < 3 || totalWords < 220) throw Error(`Source too short after trimming (${totalWords} words)`)
  return { evidence: chosen, wordCount: totalWords }
}

async function writeJsonAtomic(filePath, payload) {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`
  await fs.writeFile(tmp, JSON.stringify(payload) + '\n', 'utf8')
  await fs.rename(tmp, filePath)
}

export async function loadPreparedPool(poolFile = DEFAULT_PREPARED_POOL_FILE) {
  try {
    const raw = JSON.parse(await fs.readFile(poolFile, 'utf8'))
    return {
      version: 1,
      updatedAt: raw.updatedAt || null,
      items: Array.isArray(raw.items) ? raw.items : [],
    }
  } catch {
    return { version: 1, updatedAt: null, items: [] }
  }
}

export async function savePreparedPool(poolFile = DEFAULT_PREPARED_POOL_FILE, pool = { items: [] }) {
  const payload = {
    version: 1,
    updatedAt: new Date().toISOString(),
    items: Array.isArray(pool?.items) ? pool.items : [],
  }
  await writeJsonAtomic(poolFile, payload)
  return payload
}

export function compactSourcePacket(source) {
  return {
    pageId: source.pageId ?? null,
    ...(source.sourceOrigin ? { sourceOrigin: source.sourceOrigin } : {}),
    ...(source.sourceId ? { sourceId: source.sourceId } : {}),
    ...(source.sourceContentHash ? { sourceContentHash: source.sourceContentHash } : {}),
    ...(source.sourceVersion ? { sourceVersion: source.sourceVersion } : {}),
    sourceTitle: source.sourceTitle,
    sourceUrl: source.sourceUrl,
    ...(source.sourceName ? { sourceName: source.sourceName } : {}),
    ...(source.publisher ? { publisher: source.publisher } : {}),
    sourceRevisionId: source.sourceRevisionId ?? null,
    sourceRevisionUrl: source.sourceRevisionUrl || source.sourceUrl,
    sourceRetrievedAt: source.sourceRetrievedAt,
    textLicense: source.textLicense,
    textLicenseUrl: source.textLicenseUrl,
    ...(source.attribution ? { attribution: source.attribution } : {}),
    paragraphs: Array.isArray(source.paragraphs) ? source.paragraphs.slice(0, 4) : [],
    wordCount: source.wordCount,
  }
}

export async function prepareArticleCandidate(item, {
  usedImages = new Set(),
  fetchImpl = fetch,
  fetchPageImpl = fetchWikipediaParsePage,
  pixelDecoder = null,
  cache = null,
  bufferCache = null,
  minPhotos = 5,
  targetPhotos = 7,
  skipPixel = false,
} = {}) {
  const isOpen = Boolean(item?.sourceOrigin && item.sourceOrigin !== 'wikipedia')
  const source = isOpen
    ? await fetchOpenSourceArticle(item, { fetchImpl, bufferCache })
    : await fetchPageImpl(item.title, { fetchImpl, spacingMs: 250 })

  const trimmed = trimEvidenceLocal(source, { targetMinWords: 1200, targetMaxWords: 1500 })
  const mediaCheck = await collectTwoTierArticlePhotos(source, {
    usedImages,
    fetchImpl,
    spacingMs: 250,
    minPhotos,
    targetPhotos,
    cache,
  })
  let verifiedPhotos = mediaCheck.photos || []
  if (!skipPixel && verifiedPhotos.length >= minPhotos && (fetchImpl === fetch || fetchImpl?.isLiveFetch === true || pixelDecoder)) {
    verifiedPhotos = await filterPhotosByPixels(verifiedPhotos, {
      fetchImpl,
      browserDecoder: pixelDecoder,
      cache,
      bufferCache,
      deferAmbiguous: process.env.SAGA_VISION_FILTER !== '0',
    })
  }

  if (verifiedPhotos.length < minPhotos) {
    return {
      ok: false,
      reason: 'insufficient_photos',
      source,
      verifiedPhotos,
    }
  }

  const key = canonicalStoryKey({
    sourcePageId: source.pageId,
    sourceOrigin: source.sourceOrigin,
    sourceId: source.sourceId,
    sourceUrl: source.sourceUrl,
  })
  const sourceVersion = source.sourceRevisionId || source.sourceContentHash || ''
  return {
    ok: true,
    packet: {
      key,
      sourceVersion,
      item: {
        ...item,
        pageId: source.pageId ?? null,
        ...(source.sourceOrigin ? { sourceOrigin: source.sourceOrigin } : {}),
        ...(source.sourceId ? { sourceId: source.sourceId } : {}),
        sourceUrl: source.sourceUrl,
      },
      source: compactSourcePacket(source),
      trimmed,
      verifiedPhotos,
      preparedAt: new Date().toISOString(),
    },
  }
}

export async function runPreparePool({
  root = ROOT,
  queueFile = DEFAULT_QUEUE_FILE,
  poolFile = DEFAULT_PREPARED_POOL_FILE,
  targetReady = 40,
  maxScan = 80,
  maxRuntimeMs = 8 * 60_000,
  minPhotos = 5,
  includeOpenSources = false,
  fetchImpl = fetch,
  fetchPageImpl = fetchWikipediaParsePage,
  cache = null,
  skipPixel = false,
} = {}) {
  const startedAt = Date.now()
  const deadlineMs = Number.isFinite(Number(maxRuntimeMs)) && Number(maxRuntimeMs) > 0
    ? startedAt + Number(maxRuntimeMs)
    : Infinity
  const activeCache = cache || createEngineCache()
  const catalog = await readWikiCatalog(root)
  const usedKeys = new Set(catalog.stories.map(canonicalStoryKey).filter(Boolean))
  const usedImages = new Set(catalog.stories.flatMap(s => s.pages.flatMap(p => [p.image, p.imageProvenance?.imagePageUrl]).filter(Boolean)))
  const byTopic = catalog.manifest?.byTopic || Object.fromEntries(WIKI_TOPICS.map(t => [t, 0]))

  const pool = await loadPreparedPool(poolFile)
  pool.items = pool.items.filter(p => p?.key && !usedKeys.has(p.key) && isPreparedPacketFresh(p) && Array.isArray(p.verifiedPhotos) && p.verifiedPhotos.length >= minPhotos)
  const preparedKeys = new Set(pool.items.map(p => p.key))
  for (const pkt of pool.items) {
    for (const ph of pkt.verifiedPhotos || []) {
      if (ph?.url) usedImages.add(ph.url)
      if (ph?.provenance?.imagePageUrl) usedImages.add(ph.provenance.imagePageUrl)
    }
  }

  if (pool.items.length >= targetReady) {
    await savePreparedPool(poolFile, pool)
    return { ready: pool.items.length, added: 0, skippedNoImage: 0, scanned: 0, poolFile }
  }

  const queue = JSON.parse(await fs.readFile(queueFile, 'utf8'))
  const orderedTopics = [...WIKI_TOPICS].sort((a, b) => (byTopic[a] || 0) - (byTopic[b] || 0) || a.localeCompare(b))
  const buckets = new Map(orderedTopics.map(t => [t, []]))

  const settledKeys = new Set()
  for (const item of queue.items || []) {
    const key = canonicalStoryKey({ sourcePageId: item?.pageId, sourceOrigin: item?.sourceOrigin, sourceId: item?.sourceId, sourceUrl: item?.sourceUrl })
    if (item?.status !== 'pending' || Date.parse(item.retryAfter || '') > Date.now()) {
      if (key) settledKeys.add(key)
      continue
    }
    if (!WIKI_TOPICS.includes(item.topic)) continue
    if ((key && (usedKeys.has(key) || preparedKeys.has(key)))) continue
    buckets.get(item.topic).push(item)
  }

  if (includeOpenSources) {
    const openCands = await fetchOpenSourceCandidates({ fetchImpl, maxPerSource: 8 })
    for (const oc of openCands) {
      const key = canonicalStoryKey(oc)
      if (!key || usedKeys.has(key) || preparedKeys.has(key) || settledKeys.has(key)) continue
      buckets.get(oc.topic)?.push(oc)
    }
  }

  for (const list of buckets.values()) {
    list.sort((a, b) =>
      ((b.readinessScore || 0) - (a.readinessScore || 0)) ||
      ((b.embeddedPhotoEstimate || 0) - (a.embeddedPhotoEstimate || 0)) ||
      (Number(!!b.hasLeadImage) - Number(!!a.hasLeadImage)) ||
      ((a.priority ?? 1) - (b.priority ?? 1)) ||
      ((b.views || 0) - (a.views || 0))
    )
  }

  const candidates = []
  for (;;) {
    let advanced = false
    for (const topic of orderedTopics) {
      const next = buckets.get(topic).shift()
      if (next) { candidates.push(next); advanced = true }
    }
    if (!advanced) break
  }

  let pixelDecoder = null
  const getDecoder = async () => {
    if (!pixelDecoder && !skipPixel && (fetchImpl === fetch || fetchImpl?.isLiveFetch === true)) {
      pixelDecoder = await createBrowserPixelDecoder().catch(() => null)
    }
    return pixelDecoder
  }

  let added = 0
  let skippedNoImage = 0
  let skippedPrecheck = 0
  let scanned = 0
  let queueDirty = false
  let timedOut = false
  const bufferCache = new Map()

  let paused = activeCache.get('media', 'wikiRetryAt') > Date.now()
  if (!paused && process.env.SAGA_PRECHECK_ENABLED !== '0' && candidates.length) {
    try {
      const result = await probePendingCandidatesBatch(candidates, { fetchImpl, maxItems: maxScan })
      queueDirty = result.probed > 0
    } catch (err) {
      if (!(err instanceof WikiApiPause)) throw err
      deferWikimedia(activeCache, err)
      paused = true
    }
  }

  try {
    for (const item of candidates) {
      if (pool.items.length >= targetReady || scanned >= maxScan) break
      if (paused && (!item.sourceOrigin || item.sourceOrigin === 'wikipedia')) continue
      if (Date.now() >= deadlineMs) {
        timedOut = true
        break
      }
      if (process.env.SAGA_PRECHECK_ENABLED !== '0' && item.status === 'pending') {
        const pre = evaluateCandidatePrecheck(item, { minPhotos })
        if (!pre.ok) {
          item.status = 'skipped_precheck'
          item.precheckReason = pre.reason
          item.checkedAt = new Date().toISOString()
          queueDirty = true
          skippedPrecheck++
          continue
        }
      }
      scanned++
      try {
        const res = await prepareArticleCandidate(item, {
          usedImages,
          fetchImpl,
          fetchPageImpl,
          pixelDecoder: await getDecoder(),
          cache: activeCache,
          bufferCache,
          minPhotos,
          targetPhotos: minPhotos + 2,
          skipPixel,
        })
        if (!res.ok) {
          if (item.status === 'pending') {
            item.status = 'skipped_no_lead_image'
            if (res.source?.pageId) item.pageId = res.source.pageId
            item.checkedAt = new Date().toISOString()
            queueDirty = true
          }
          skippedNoImage++
          continue
        }
        if (usedKeys.has(res.packet.key) || preparedKeys.has(res.packet.key)) continue
        preparedKeys.add(res.packet.key)
        for (const ph of res.packet.verifiedPhotos || []) {
          if (ph?.url) usedImages.add(ph.url)
          if (ph?.provenance?.imagePageUrl) usedImages.add(ph.provenance.imagePageUrl)
        }
        pool.items.push(res.packet)
        added++
      } catch (err) {
        if (err instanceof WikiApiPause) {
          item.retryAfter = deferWikimedia(activeCache, err)
          paused = queueDirty = true
        } else {
          console.warn('[pool] Candidate deferred:', item.title, err.message)
        }
      }
    }
  } finally {
    if (pixelDecoder) await pixelDecoder.close().catch(() => {})
    await savePreparedPool(poolFile, pool).catch(() => {})
    activeCache.flush()
    if (queueDirty) {
      await writeJsonAtomic(queueFile, queue).catch(() => {})
    }
  }
  return { ready: pool.items.length, added, skippedNoImage, skippedPrecheck, scanned, timedOut, poolFile }
}
