import fs from 'node:fs/promises'
import {wikiJson, wikiQueryAll, WikiApiPause} from './source.mjs'
import {V3_NEW_CARD_MIN} from '../../src/lib/v3ContentUiContract.js'

export const WIKI_PROBE_BATCH_SIZE = 50
export const WIKI_PROBE_DELAY_MS = 250
export const MIN_PRECHECK_SOURCE_CHARS = 1200
export const MIN_PRECHECK_PHOTOS = V3_NEW_CARD_MIN
export const EXPLORATION_RATE = 0.15
export const WIKI_USER_AGENT = 'SAGA-Editorial-Reader/1.0 (https://saga.id.vn; saga@saga.id.vn)'

const BLOCKED_IMG_EXT_RE = /\.(?:svg|gif|tif|tiff|ogv|webm|mp4|pdf|djvu|xcf)$/i
const BLOCKED_IMG_NAME_RE = /(?:^|[\s_\-/])(?:logo|icon|flag|coat[\s_-]*of[\s_-]*arms|seal[\s_-]*of|emblem|crest|insignia|symbol|question[\s_-]*mark|wikimedia|wikipedia|commons[\s_-]*logo|blank[\s_-]*map|location[\s_-]*map|locator[\s_-]*map|outline[\s_-]*map|political[\s_-]*map|world[\s_-]*map|relief[\s_-]*location|map[\s_-]*of|diagram|chart|graph|plot|flowchart|schematic|signature|autograph|wordmark|badge|stub|placeholder|nuvola|ambox|crystal[\s_-]*clear|edit[\s_-]*clear|gnome[\s_-]*|tango[\s_-]*|increase|decrease|steady|p[\s_-]*vip|red[\s_-]*pog|blue[\s_-]*pog|dot[\s_-]*yellow|col?lage|multi[\s_-]*panel|infographic)(?:$|[\s_\-/.0-9])/i
const ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp'])
const DISAMBIG_OR_STUB_CAT_RE = /\b(?:disambiguation|stub|all stub articles|list of|lists of)\b/i
const DISAMBIG_OR_LIST_TITLE_RE = /^(?:list of |lists of )|\((?:disambiguation)\)$/i

const sleep = ms => new Promise(r => setTimeout(r, ms))

export function isBlockedPrecheckImageName(fileTitle = '') {
  const name = String(fileTitle || '').replace(/^File:/i, '').trim()
  if (!name) return true
  return BLOCKED_IMG_EXT_RE.test(name) || BLOCKED_IMG_NAME_RE.test(name)
}

export function isUsableImageInfo(info = {}) {
  const mime = String(info?.mime || '').toLowerCase()
  const w = Number(info?.width || 0)
  const h = Number(info?.height || 0)
  if (!ALLOWED_MIMES.has(mime)) return false
  if (w < 640 || h < 350) return false
  const ratio = w / h
  return ratio >= 0.65 && ratio <= 2.0
}

export function evaluateCandidatePrecheck(item = {}, {
  minPhotos = MIN_PRECHECK_PHOTOS,
  minChars = MIN_PRECHECK_SOURCE_CHARS,
  requireImages = String(process.env.SAGA_PRECHECK_REQUIRE_IMAGES || '0') === '1',
} = {}) {
  if (item.isDisambigOrStub === true || DISAMBIG_OR_LIST_TITLE_RE.test(String(item.title || '').trim())) {
    return { ok: false, reason: 'disambiguation_or_stub' }
  }
  if (typeof item.srcChars === 'number' && item.srcChars < minChars) {
    return { ok: false, reason: `source_too_short(${item.srcChars}<${minChars})` }
  }
  if (requireImages && typeof item.usableImgCount === 'number' && item.usableImgCount < minPhotos) {
    return { ok: false, reason: `insufficient_usable_images(${item.usableImgCount}<${minPhotos})` }
  }
  return { ok: true, reason: null }
}

/**
 * Batch-probe pending Wikipedia candidates (<=50 titles/request, maxlag=5, pause between batches).
 * Populates srcChars, usableImgCount, isDisambigOrStub, precheckedAt WITHOUT mutating old status.
 */
export async function probePendingCandidatesBatch(items = [], {
  fetchImpl = fetch,
  spacingMs = WIKI_PROBE_DELAY_MS,
  maxItems = 50,
} = {}) {
  const targets = (items || [])
    .filter(it => it && it.status === 'pending' && (!it.sourceOrigin || it.sourceOrigin === 'wikipedia') && typeof it.usableImgCount !== 'number')
    .slice(0, maxItems)
  if (!targets.length) return { probed: 0 }

  const candidateImagesByTitle = new Map()
  const allCandidateFiles = new Set()

  for (let i = 0; i < targets.length; i += WIKI_PROBE_BATCH_SIZE) {
    const chunk = targets.slice(i, i + WIKI_PROBE_BATCH_SIZE)
    const titlesParam = chunk.map(it => it.title).join('|')
    const url = `https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&prop=info|images|pageprops|categories&cllimit=max&imlimit=max&redirects=1&maxlag=5&titles=${encodeURIComponent(titlesParam)}`
    try {
      const data = await wikiQueryAll(url, { fetchImpl, spacingMs })
      const pagesByTitle = new Map()
      const redirectMap = new Map()
      for (const rd of data?.query?.redirects || []) {
        redirectMap.set(String(rd.from || '').toLowerCase(), String(rd.to || ''))
      }
      for (const p of data?.query?.pages || []) {
        pagesByTitle.set(String(p.title || '').toLowerCase(), p)
      }
      for (const item of chunk) {
        const key = String(item.title || '').toLowerCase()
        const resolved = (redirectMap.get(key) || item.title || '').toLowerCase()
        const page = pagesByTitle.get(resolved) || pagesByTitle.get(key)
        if (!page || page.missing) continue
        item.srcChars = Number(page.length || 0)
        const cats = (page.categories || []).map(c => String(c.title || '')).join(' ')
        item.isDisambigOrStub = Boolean(page.pageprops?.disambiguation !== undefined || DISAMBIG_OR_STUB_CAT_RE.test(cats))
        const files = (page.images || []).map(im => String(im.title || '')).filter(f => !isBlockedPrecheckImageName(f))
        if (!data.continue) candidateImagesByTitle.set(item.title, files)
        for (const f of files.slice(0, 40)) allCandidateFiles.add(f)
        item.precheckedAt = new Date().toISOString()
      }
    } catch (err) {
      if (err instanceof WikiApiPause) throw err
      // Non-fatal probe failure: item keeps pending without precheck fields
    }
    if (i + WIKI_PROBE_BATCH_SIZE < targets.length && spacingMs > 0) await sleep(spacingMs)
  }

  // Batch-check imageinfo (mime, width, height) in <=50 file chunks
  const usableSet = new Set()
  const fileList = [...allCandidateFiles]
  for (let i = 0; i < fileList.length; i += WIKI_PROBE_BATCH_SIZE) {
    const chunk = fileList.slice(i, i + WIKI_PROBE_BATCH_SIZE)
    const url = `https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&prop=imageinfo&iiprop=url|size|mime&maxlag=5&titles=${encodeURIComponent(chunk.join('|'))}`
    try {
      const data = await wikiJson(url, { fetchImpl, spacingMs })
      for (const p of data?.query?.pages || []) {
        const info = Array.isArray(p.imageinfo) ? p.imageinfo[0] : null
        if (info && isUsableImageInfo(info)) usableSet.add(p.title)
      }
    } catch (err) {
      if (err instanceof WikiApiPause) throw err
      return { probed: 0 }
    }
    if (i + WIKI_PROBE_BATCH_SIZE < fileList.length && spacingMs > 0) await sleep(spacingMs)
  }

  for (const item of targets) {
    const files = candidateImagesByTitle.get(item.title)
    if (Array.isArray(files)) {
      item.usableImgCount = files.filter(f => usableSet.has(f)).length
    }
  }
  return { probed: targets.length }
}

export function getCandidateBucketKey(item = {}) {
  const len = typeof item.srcChars === 'number'
    ? (item.srcChars < 5000 ? 'short' : item.srcChars < 20000 ? 'medium' : 'long')
    : 'unknown_len'
  const img = typeof item.usableImgCount === 'number'
    ? (item.usableImgCount >= 8 ? 'img8plus' : item.usableImgCount >= 5 ? 'img5to7' : 'imgUnder5')
    : 'unknown_img'
  return `${len}__${img}`
}

export function buildBucketPassRates(records = []) {
  const counts = new Map()
  let sampleSize = 0
  for (const r of records || []) {
    if (!r || (r.outcome !== 'published' && r.outcome !== 'skipped_quality' && r.outcome !== 'skipped_no_lead_image')) continue
    sampleSize++
    const key = r.bucketKey || getCandidateBucketKey(r)
    const row = counts.get(key) || { passes: 0, trials: 0 }
    row.trials++
    if (r.outcome === 'published') row.passes++
    counts.set(key, row)
  }
  const rates = new Map()
  for (const [k, row] of counts.entries()) {
    rates.set(k, { rate: (row.passes + 1) / (row.trials + 2), passes: row.passes, trials: row.trials })
  }
  return { sampleSize, rates }
}

export async function loadHistoricalBucketRates(statsFile) {
  try {
    const raw = JSON.parse(await fs.readFile(statsFile, 'utf8'))
    return buildBucketPassRates(raw?.articles || [])
  } catch {
    return { sampleSize: 0, rates: new Map() }
  }
}

export function scoreAndOrderTopicBucket(items = [], {
  bucketRates = null,
  explorationRate = EXPLORATION_RATE,
} = {}) {
  const list = [...(items || [])]
  if (list.length <= 2) return list
  if (list.every(it => typeof it?.usableImgCount !== 'number' && typeof it?.srcChars !== 'number')) return list
  const rates = bucketRates?.rates instanceof Map ? bucketRates.rates : new Map()
  const scored = list.map((item, idx) => {
    const bKey = getCandidateBucketKey(item)
    const laplace = rates.get(bKey)?.rate ?? (typeof item.usableImgCount === 'number' && item.usableImgCount >= 5 ? 0.55 : 0.45)
    const imgBonus = typeof item.usableImgCount === 'number' ? Math.min(item.usableImgCount, 12) * 0.01 : 0
    // What many people look up is what many readers want: 10 views a day add 0.08, 10,000 add 0.3.
    const viewBonus = item.views > 0 ? Math.min(0.3, Math.log10(item.views + 1) * 0.075) : 0
    return { item, idx, score: laplace + imgBonus + viewBonus }
  })

  const byScore = [...scored].sort((a, b) => (b.score - a.score) || ((b.item.readinessScore || 0) - (a.item.readinessScore || 0)) || ((b.item.priority || 0) - (a.item.priority || 0)) || (a.idx - b.idx))
  const exploreStride = Math.max(2, Math.round(1 / Math.max(0.05, explorationRate)))
  const used = new Set()
  const ordered = []
  let exploitPtr = 0
  let explorePtr = byScore.length - 1

  while (ordered.length < byScore.length) {
    const wantExplore = (ordered.length + 1) % exploreStride === 0
    let picked = null
    if (wantExplore) {
      while (explorePtr >= 0 && used.has(byScore[explorePtr].idx)) explorePtr--
      if (explorePtr >= 0) picked = byScore[explorePtr--]
    }
    if (!picked) {
      while (exploitPtr < byScore.length && used.has(byScore[exploitPtr].idx)) exploitPtr++
      if (exploitPtr < byScore.length) picked = byScore[exploitPtr++]
    }
    if (!picked) break
    used.add(picked.idx)
    ordered.push(picked.item)
  }
  return ordered
}
