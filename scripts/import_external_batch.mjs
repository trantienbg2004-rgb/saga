#!/usr/bin/env node
/**
 * SAGA External Bulk-Import Pipeline (Track 2 — Google AI Studio / Antigravity).
 *
 * Usage:
 *   npm run import:batch                         # Import all *.json files in content-inbox/
 *   npm run import:batch -- --dry-run            # Validate without modifying public/wiki-reader/
 *   npm run import:batch -- --file=my-batch.json # Import a specific JSON batch file
 *
 * Supports two item shapes:
 *   1. External LLM Draft: { wikipediaTitle | sourceUrl, topic, variants: { "A1-A2", "B1-B2", "C1-C2" } }
 *      -> Automatically fetches pinned Wikipedia revision + ONLY verified article-relevant embedded photos.
 *   2. Pre-hydrated SAGA Story: full wiki story JSON (validated directly via validateWikiStory).
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { WIKI_TOPICS } from './wiki/discovery.mjs'
import { fetchWikipediaParsePage } from './wiki/source.mjs'
import { collectTwoTierArticlePhotos, formatCompleteCaption } from './wiki/batch-media.mjs'
import {
  EDITORIAL_PROFILE_LORE_CARDS_V3,
  appendWikiStories,
  makeWikiStory,
  readWikiCatalog,
  validateWikiStory,
} from './wiki/catalog.mjs'
import { evaluateAbsoluteCEFRGate, evaluateArticleCEFR } from './wiki/cefrProfiler.mjs'
import { validateBatchDictionaryPreflight } from './lib/dictionaryPreflightGate.mjs'
import { runSharedPublishGate } from './lib/sharedPublishGate.mjs'
import { verifyCandidateBindingBeforeWrite } from './lib/stagedLayoutGate.mjs'
import { verifyWikiRelease } from './build-reader-index.mjs'
import { countVisibleGraphemes, validateNewBatchLengthParity } from '../src/lib/v3ContentUiContract.js'
import {
  BANNED_FILLER_CLOSERS,
  CAPTION_MAX_CHARS,
  CONTRACT_MAX_PAGES,
  CONTRACT_MIN_PAGES,
  CONTRACT_PAGE_CHAR_BOUNDS,
  CONTRACT_PAGE_WORD_BOUNDS,
  HEADLINE_MAX_CHARS,
  isTextbookColonHeadline,
  isTruncatedCaptionPhrase,
  validateStoryContract,
} from './lib/storyContract.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_INBOX = path.join(ROOT, 'content-inbox')
const STUDIO_CACHE_FILENAME = '.studio-cache.json'
const LEVELS = ['A1-A2', 'B1-B2', 'C1-C2']
const MIN_LEVEL_WORDS = { 'A1-A2': 140, 'B1-B2': 140, 'C1-C2': 140 }
const MIN_PAGE_WORDS = CONTRACT_PAGE_WORD_BOUNDS.min
const MAX_PAGE_WORDS = CONTRACT_PAGE_WORD_BOUNDS.max

const wordCount = text => String(text || '').trim().split(/\s+/).filter(Boolean).length
const normalizeTitle = s => String(s || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const normalizeUrl = s => String(s || '').trim().replace(/\/+$/, '').toLowerCase()
const sha256 = s => createHash('sha256').update(String(s || '')).digest('hex')

export function parseExternalBatchJson(rawText) {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()
  const parsed = JSON.parse(cleaned)
  if (Array.isArray(parsed)) return parsed
  if (Array.isArray(parsed?.articles)) return parsed.articles
  if (Array.isArray(parsed?.stories)) return parsed.stories
  if (parsed && typeof parsed === 'object' && (parsed.variants || parsed.levelVariants)) return [parsed]
  throw new Error('Batch JSON must be an array of articles or an object with an "articles" array.')
}

function validateVariantsProse(variants, { strictCefr = true, sourceTitle = '' } = {}) {
  const errors = []
  const issues = []
  const pushIssue = (level, page, field, code, message) => {
    errors.push(message)
    issues.push({ level, page, field, code, message })
  }
  if (!variants || typeof variants !== 'object') {
    pushIssue('ALL', null, 'variants', 'missing_variants', 'missing_variants')
    return { errors, issues }
  }
  for (const level of LEVELS) {
    const v = variants[level]
    if (!v || typeof v.headline !== 'string' || !v.headline.trim()) {
      pushIssue(level, null, 'headline', 'missing_headline', `${level}:missing_headline`)
      continue
    }
    const hl = v.headline.trim()
    const hlWords = wordCount(hl)
    if (hlWords < 5 || hlWords > 11) {
      pushIssue(level, null, 'headline', 'headline_word_bounds', `${level}:headline_word_bounds(${hlWords}w)`)
    }
    if (hl.length > HEADLINE_MAX_CHARS) {
      pushIssue(level, null, 'headline', 'headline_over_44', `${level}:headline_over_${HEADLINE_MAX_CHARS}(${hl.length})`)
    }
    if (isTextbookColonHeadline(hl)) {
      pushIssue(level, null, 'headline', 'textbook_colon_headline', `${level}:textbook_colon_headline`)
    }
    if (!Array.isArray(v.pages) || v.pages.length < CONTRACT_MIN_PAGES || v.pages.length > CONTRACT_MAX_PAGES) {
      pushIssue(level, null, 'pages', 'page_count_bounds', `${level}:page_count_must_be_${CONTRACT_MIN_PAGES}_to_${CONTRACT_MAX_PAGES}`)
      continue
    }
    let total = 0
    for (let i = 0; i < v.pages.length; i++) {
      const pageText = String(v.pages[i]?.text || '').trim()
      const wc = wordCount(pageText)
      const chars = countVisibleGraphemes(pageText)
      const minChars = CONTRACT_PAGE_CHAR_BOUNDS.min
      total += wc
      if (wc < MIN_PAGE_WORDS || wc > MAX_PAGE_WORDS) {
        pushIssue(level, i + 1, 'text', 'page_word_density', `${level}:page_${i + 1}_word_density(${wc}w)`)
      }
      if (chars < minChars || chars > CONTRACT_PAGE_CHAR_BOUNDS.max) {
        pushIssue(level, i + 1, 'text', 'page_char_bounds', `${level}:page_${i + 1}_char_bounds(${chars}c)`)
      }
      if (BANNED_FILLER_CLOSERS.some(b => pageText.includes(b))) {
        pushIssue(level, i + 1, 'text', 'banned_filler', `${level}:page_${i + 1}_banned_filler`)
      }
      const cap = String(v.pages[i]?.caption || '').trim()
      if (cap) {
        if (cap.length > CAPTION_MAX_CHARS) {
          pushIssue(level, i + 1, 'caption', 'caption_over_44', `${level}:page_${i + 1}_caption_over_${CAPTION_MAX_CHARS}(${cap.length})`)
        }
        if (isTruncatedCaptionPhrase(cap)) {
          pushIssue(level, i + 1, 'caption', 'caption_truncated', `${level}:page_${i + 1}_caption_truncated`)
        }
      }
    }
    if (total < MIN_LEVEL_WORDS[level]) {
      pushIssue(level, null, 'pages', 'total_words_too_short', `${level}:total_words_too_short(${total}w<${MIN_LEVEL_WORDS[level]}w)`)
    }
  }
  const parityErrors = validateNewBatchLengthParity({ levelVariants: variants })
  for (const pe of parityErrors) {
    if (!errors.includes(pe)) {
      pushIssue('ALL', null, 'pages', 'new_batch_parity', pe)
    }
  }
  if (!errors.length && strictCefr) {
    const cefr = evaluateArticleCEFR(variants, { sourceTitle })
    if (!cefr.ok) {
      const reasons = (cefr.errors || []).slice(0, 3).join('; ')
      pushIssue('CEFR', null, 'variants', 'cefr_gate_failed', `cefr_gate_failed:${reasons || 'band_mismatch'}`)
    }
    const absCefr = evaluateAbsoluteCEFRGate({ sourceTitle, levelVariants: variants })
    if (!absCefr.ok) {
      const reasons = (absCefr.errors || []).slice(0, 3).join('; ')
      pushIssue('CEFR', null, 'variants', 'cefr_absolute_gate_failed', `cefr_absolute_gate_failed:${reasons || 'band_mismatch'}`)
    }
  }
  return { errors, issues }
}

function extractWikiTitle(item) {
  if (typeof item?.wikipediaTitle === 'string' && item.wikipediaTitle.trim()) {
    return item.wikipediaTitle.trim()
  }
  const url = String(item?.sourceUrl || '').trim()
  const match = url.match(/en\.wikipedia\.org\/wiki\/([^#?]+)/i)
  if (match) return decodeURIComponent(match[1]).replace(/_/g, ' ').trim()
  return ''
}

function buildEvidenceFromParsed(parsed) {
  const sections = Array.isArray(parsed?.sections) ? parsed.sections : []
  const chunks = []
  for (const sec of sections) {
    const text = String(sec?.text || '').trim()
    if (!text) continue
    chunks.push({ heading: sec.heading || 'Lead', excerpt: text.slice(0, 420) })
    if (chunks.length >= 6) break
  }
  if (!chunks.length) {
    const fallback = String(parsed?.extract || parsed?.sourceTitle || '').trim()
    if (fallback) chunks.push({ heading: 'Lead', excerpt: fallback.slice(0, 420) })
  }
  return chunks.map((row, idx) => ({
    id: `P${idx + 1}`,
    hash: sha256(row.excerpt),
    excerpt: row.excerpt,
    ...(row.heading ? { heading: row.heading } : {}),
  }))
}

async function hydrateExternalDraft(item, {
  usedImages,
  strictCefr = true,
  cachedPhotos = null,
  fetchPageImpl = fetchWikipediaParsePage,
  collectPhotosImpl = collectTwoTierArticlePhotos,
  renderGateFn = undefined,
} = {}) {
  const topic = String(item?.topic || item?.category || '').trim()
  if (!WIKI_TOPICS.includes(topic)) {
    return { ok: false, reason: `invalid_topic:${topic || 'missing'}` }
  }
  const variantsInput = item?.variants || item?.levelVariants
  const wikiTitle = extractWikiTitle(item)
  if (!wikiTitle) {
    return { ok: false, reason: 'missing_wikipediaTitle_or_sourceUrl' }
  }

  const { errors: proseErrors, issues: proseIssues } = validateVariantsProse(variantsInput, { strictCefr, sourceTitle: wikiTitle })
  if (proseErrors.length) {
    return { ok: false, reason: proseErrors.join(' | '), issues: proseIssues }
  }

  const parsed = await fetchPageImpl(wikiTitle)
  const revisionId = parsed?.revisionId || parsed?.sourceRevisionId
  if (!parsed?.pageId || !revisionId) {
    return { ok: false, reason: `wikipedia_fetch_failed:${wikiTitle}` }
  }

  const pageCounts = LEVELS.map(l => variantsInput[l].pages.length)
  if (new Set(pageCounts).size !== 1) {
    return { ok: false, reason: 'cross_level_page_count_mismatch' }
  }
  const pageCount = pageCounts[0]
  const filterValidPhotos = list => (list || []).filter(p => {
    const img = p?.image || p?.url
    const prov = p?.provenance || p?.imageProvenance
    return img && ['wikipedia-embedded', 'wikimedia-commons', 'openverse'].includes(prov?.originType) && !usedImages.has(img)
  })
  let photos = filterValidPhotos(cachedPhotos)
  if (photos.length < pageCount) {
    const photoResult = await collectPhotosImpl(parsed, { usedImages, minPhotos: pageCount, targetPhotos: pageCount })
    photos = filterValidPhotos(photoResult?.photos)
  }
  if (photos.length < pageCount) {
    return { ok: false, reason: `insufficient_verified_photos:${photos.length}<${pageCount}` }
  }

  const evidence = buildEvidenceFromParsed(parsed)
  if (!evidence.length) {
    return { ok: false, reason: 'no_source_evidence_extracted' }
  }

  const primaryEvidenceId = evidence[0].id
  const usablePhotos = photos.slice(0, pageCount)

  const variants = {}
  for (const level of LEVELS) {
    const v = variantsInput[level]
    variants[level] = {
      headline: v.headline.trim(),
      pages: v.pages.map((p, pageIdx) => {
        const photo = usablePhotos[pageIdx]
        const basePage = {
          text: String(p.text || '').trim(),
          image: '',
          caption: '',
          evidenceIds: [evidence[Math.min(pageIdx, evidence.length - 1)]?.id || primaryEvidenceId],
        }
        if (photo) {
          const prov = photo.provenance || photo.imageProvenance || {}
          basePage.image = photo.image || photo.url
          if (Number(photo.width) > 0 && Number(photo.height) > 0) {
            basePage.imageWidth = Number(photo.width)
            basePage.imageHeight = Number(photo.height)
          }
          basePage.caption = formatCompleteCaption(photo.caption || photo.description || parsed.sourceTitle)
          basePage.imageProvenance = {
            ...prov,
            sourceImageUrl: parsed.sourceUrl,
            sourceRevisionUrl: parsed.sourceRevisionUrl,
            evidence: {
              ...(prov.evidence || {}),
              sourcePageId: parsed.pageId,
              sourceRevisionId: revisionId,
              pageIndex: pageIdx,
              fileTitle: photo.fileTitle || prov.evidence?.fileTitle || '',
            },
          }
        }
        return basePage
      }),
      ...(Array.isArray(v.glossary) && v.glossary.length ? { glossary: v.glossary } : {}),
    }
  }

  const story = makeWikiStory({
    source: {
      pageId: parsed.pageId,
      sourceTitle: parsed.sourceTitle || wikiTitle,
      sourceUrl: parsed.sourceUrl,
      sourceRevisionId: revisionId,
      sourceRevisionUrl: parsed.sourceRevisionUrl,
      sourceRetrievedAt: parsed.sourceRetrievedAt || new Date().toISOString(),
    },
    topic,
    draft: {
      editorialProfile: EDITORIAL_PROFILE_LORE_CARDS_V3,
      readerLayoutVersion: 4,
      cardFloorVersion: 3,
      variants,
    },
    photos: usablePhotos.map((p, idx) => ({ pageIndex: idx, ...p })),
    evidence,
  })
  const contract = validateStoryContract(story, { requirePhotoPerPage: true, enforceMaxChars: true })
  if (!contract.ok) {
    return { ok: false, reason: `contract_failed:${contract.errors.join(',')}` }
  }
  return { ok: true, story }
}

function isPreHydratedWikiStory(item) {
  return Boolean(
    item?.contentType === 'wiki'
    && Number.isSafeInteger(item?.sourcePageId)
    && Number.isSafeInteger(item?.sourceRevisionId)
    && Array.isArray(item?.sourceEvidence)
    && item?.levelVariants
  )
}

async function markQueuePublished(queueFile, stories) {
  if (!queueFile || !stories.length) return
  let queue
  try {
    queue = JSON.parse(await fs.readFile(queueFile, 'utf8'))
  } catch {
    return
  }
  if (!Array.isArray(queue?.items)) return
  const pageIds = new Set(stories.map(s => s.sourcePageId).filter(Number.isSafeInteger))
  const titles = new Set(stories.map(s => String(s.sourceTitle || s.title || '').trim().toLowerCase()).filter(Boolean))
  let changed = false
  for (const item of queue.items) {
    if (item.status === 'published') continue
    if ((Number.isSafeInteger(item.pageId) && pageIds.has(item.pageId))
      || titles.has(String(item.title || '').trim().toLowerCase())) {
      item.status = 'published'
      changed = true
    }
  }
  if (!changed) return
  const counts = { total: queue.items.length, pending: 0, published: 0, skipped: 0 }
  for (const item of queue.items) {
    if (item.status === 'published') counts.published += 1
    else if (item.status === 'skipped') counts.skipped += 1
    else counts.pending += 1
  }
  queue.counts = counts
  queue.updatedAt = new Date().toISOString()
  await fs.writeFile(queueFile, `${JSON.stringify(queue, null, 2)}\n`)
}

export async function importExternalBatch({
  root = ROOT,
  inboxDir = path.join(root, 'content-inbox'),
  queueFile = path.join(root, 'data', 'wiki_queue.json'),
  files = [],
  dryRun = false,
  strictCefr = true,
  verifyCli = false,
  repairPackPath = null,
  fetchPageImpl = fetchWikipediaParsePage,
  collectPhotosImpl = collectTwoTierArticlePhotos,
  renderGateFn = undefined,
} = {}) {
  let targetFiles = Array.isArray(files) ? [...files] : []
  if (!targetFiles.length) {
    try {
      const entries = await fs.readdir(inboxDir)
      targetFiles = entries
        .filter(name => name.endsWith('.json') && !name.startsWith('.'))
        .sort()
        .map(name => path.join(inboxDir, name))
    } catch {
      targetFiles = []
    }
  }

  const cachePath = path.join(inboxDir, STUDIO_CACHE_FILENAME)
  let studioCache = {}
  let hasStudioCache = false
  try {
    studioCache = JSON.parse(await fs.readFile(cachePath, 'utf8')) || {}
    hasStudioCache = true
  } catch {
    studioCache = {}
  }

  const existing = await readWikiCatalog(root)
  const seenPageIds = new Set(existing.stories.map(s => s.sourcePageId))
  const seenUrls = new Set(existing.stories.map(s => normalizeUrl(s.sourceUrl)).filter(Boolean))
  const seenTitles = new Set(existing.stories.map(s => normalizeTitle(s.title)).filter(Boolean))
  const usedImages = new Set()
  for (const s of existing.stories) {
    for (const p of s.pages || []) if (p?.image) usedImages.add(p.image)
  }

  const accepted = []
  const skippedDuplicates = []
  const rejected = []

  for (const file of targetFiles) {
    let items
    try {
      const raw = await fs.readFile(file, 'utf8')
      items = parseExternalBatchJson(raw)
    } catch (err) {
      rejected.push({ file: path.basename(file), title: '(parse error)', reason: err.message })
      continue
    }

    for (const item of items) {
      const label = item?.title || item?.wikipediaTitle || item?.variants?.['B1-B2']?.headline || '(untitled)'
      const incomingUrl = normalizeUrl(item?.sourceUrl)
      const incomingTitle = normalizeTitle(item?.title || item?.variants?.['B1-B2']?.headline)

      if ((Number.isSafeInteger(item?.sourcePageId) && seenPageIds.has(item.sourcePageId))
        || (incomingUrl && seenUrls.has(incomingUrl))
        || (incomingTitle && seenTitles.has(incomingTitle))) {
        skippedDuplicates.push({ file: path.basename(file), title: label, reason: 'already_published_or_duplicate' })
        continue
      }

      let story = null
      if (isPreHydratedWikiStory(item)) {
        const { errors: proseErrors, issues: proseIssues } = validateVariantsProse(item.levelVariants, { strictCefr, sourceTitle: item.sourceTitle || item.title })
        if (proseErrors.length) {
          rejected.push({ file: path.basename(file), title: label, wikipediaTitle: extractWikiTitle(item), reason: proseErrors.join(' | '), issues: proseIssues })
          continue
        }
        const contract = validateStoryContract(item, { requirePhotoPerPage: true, enforceMaxChars: true })
        if (!contract.ok) {
          rejected.push({ file: path.basename(file), title: label, wikipediaTitle: extractWikiTitle(item), reason: `contract_failed:${contract.errors.join(',')}`, issues: contract.errors.map(e => ({ level: 'ALL', page: null, field: 'contract', code: 'contract_failed', message: e })) })
          continue
        }
        const gate = validateWikiStory(item)
        if (!gate.accepted) {
          rejected.push({ file: path.basename(file), title: label, wikipediaTitle: extractWikiTitle(item), reason: `schema_gate:${gate.errors.join(',')}`, issues: gate.errors.map(e => ({ level: 'ALL', page: null, field: 'schema', code: 'schema_gate', message: e })) })
          continue
        }
        story = item
      } else {
        try {
          const wikiKey = extractWikiTitle(item).trim().toLowerCase()
          const cachedPhotos = studioCache[wikiKey]?.photos || null
          const res = await hydrateExternalDraft(item, { usedImages, strictCefr, cachedPhotos, fetchPageImpl, collectPhotosImpl })
          if (!res.ok) {
            rejected.push({ file: path.basename(file), title: label, wikipediaTitle: extractWikiTitle(item), reason: res.reason, issues: res.issues || [{ level: 'ALL', page: null, field: 'draft', code: 'hydrate_failed', message: res.reason }] })
            continue
          }
          story = res.story
        } catch (err) {
          rejected.push({ file: path.basename(file), title: label, reason: err.message })
          continue
        }
      }

      // Post-hydration deduplication (pageId, URL, title, and cross-story image uniqueness)
      const storyUrl = normalizeUrl(story.sourceUrl)
      const storyTitleNorm = normalizeTitle(story.title)
      const storyImages = (story.pages || []).map(p => p.image).filter(Boolean)
      if (seenPageIds.has(story.sourcePageId) || (storyUrl && seenUrls.has(storyUrl)) || (storyTitleNorm && seenTitles.has(storyTitleNorm))) {
        skippedDuplicates.push({ file: path.basename(file), title: story.title, reason: 'duplicate_source_or_title' })
        continue
      }
      if (storyImages.some(img => usedImages.has(img))) {
        rejected.push({ file: path.basename(file), title: story.title, reason: 'reused_image_across_catalog' })
        continue
      }

      seenPageIds.add(story.sourcePageId)
      if (storyUrl) seenUrls.add(storyUrl)
      if (storyTitleNorm) seenTitles.add(storyTitleNorm)
      for (const img of storyImages) usedImages.add(img)
      accepted.push(story)
    }
  }

  let catalogTotal = existing.stories.length
  let dictAccepted = accepted
  let verifiedLayoutGate = null
  if (accepted.length > 0) {
    const sharedGate = await runSharedPublishGate(root, accepted, {
      allowReplace: false,
      duplicateMode: 'skip',
      cefrGateFn: () => ({ ok: true }),
      ...(renderGateFn ? { renderGateFn } : {}),
    })
    verifiedLayoutGate = sharedGate.layoutGate || null
    for (const dup of (sharedGate.skippedDuplicates || [])) {
      skippedDuplicates.push({
        file: dup.story?.sourceTitle || dup.story?.title || '(duplicate)',
        title: dup.story?.title || '',
        wikipediaTitle: dup.story?.sourceTitle || '',
        reason: dup.reason,
      })
    }
    for (const rej of sharedGate.rejected) {
      rejected.push({
        file: rej.story?.sourceTitle || rej.story?.title || '(shared-gate)',
        title: rej.story?.title || '',
        wikipediaTitle: rej.story?.sourceTitle || '',
        reason: rej.reason,
        issues: [{
          level: 'GATE',
          page: null,
          field: 'sharedGate',
          code: rej.reason.split(':')[0],
          message: rej.reason,
          details: rej.details,
        }],
      })
    }
    dictAccepted = [...sharedGate.accepted]
    accepted.length = 0
    accepted.push(...dictAccepted)
  }
  if (!dryRun && dictAccepted.length > 0) {
    // Re-read latest catalog immediately before atomic write to prevent concurrent-publish duplicates
    const latestCatalog = await readWikiCatalog(root)
    const latestPageIds = new Set(latestCatalog.stories.map(s => s.sourcePageId))
    const latestUrls = new Set(latestCatalog.stories.map(s => normalizeUrl(s.sourceUrl)).filter(Boolean))
    const latestTitles = new Set(latestCatalog.stories.map(s => normalizeTitle(s.title)).filter(Boolean))
    const latestImages = new Set()
    for (const s of latestCatalog.stories) {
      for (const p of s.pages || []) if (p?.image) latestImages.add(p.image)
    }
    const finalAccepted = []
    for (const st of dictAccepted) {
      const stUrl = normalizeUrl(st.sourceUrl)
      const stTitle = normalizeTitle(st.title)
      const stImages = (st.pages || []).map(p => p.image).filter(Boolean)
      if (latestPageIds.has(st.sourcePageId) || (stUrl && latestUrls.has(stUrl)) || (stTitle && latestTitles.has(stTitle))) {
        skippedDuplicates.push({ file: '(concurrent-recheck)', title: st.title, reason: 'concurrent_catalog_duplicate' })
        continue
      }
      if (stImages.some(img => latestImages.has(img))) {
        rejected.push({ file: '(concurrent-recheck)', title: st.title, reason: 'concurrent_reused_image' })
        continue
      }
      finalAccepted.push(st)
    }

    if (finalAccepted.length > 0) {
      verifyCandidateBindingBeforeWrite(finalAccepted, verifiedLayoutGate)
      const writeRes = await appendWikiStories(root, finalAccepted)
      catalogTotal = writeRes.total
      await markQueuePublished(queueFile, finalAccepted)
      if (hasStudioCache) {
        let cachePruned = false
        for (const s of finalAccepted) {
          const key = String(s.sourceTitle || s.title || '').trim().toLowerCase()
          if (key && key in studioCache) {
            delete studioCache[key]
            cachePruned = true
          }
        }
        if (cachePruned) {
          await fs.writeFile(cachePath, `${JSON.stringify(studioCache, null, 2)}\n`).catch(() => {})
        }
      }
      await verifyWikiRelease(root)
      if (verifyCli) {
        execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'lore-verify.mjs')], { cwd: root, stdio: 'inherit' })
      }
    }
    accepted.length = 0
    accepted.push(...finalAccepted)
  }

  const repairPack = rejected.length > 0
    ? {
        generatedAt: new Date().toISOString(),
        instruction: 'Fix ONLY the failing fields/pages listed in issues while preserving passing levels and grounded source facts.',
        items: rejected,
      }
    : null
  if (repairPack && repairPackPath) {
    await fs.mkdir(path.dirname(repairPackPath), { recursive: true })
    await fs.writeFile(repairPackPath, `${JSON.stringify(repairPack, null, 2)}\n`)
  }

  return {
    filesScanned: targetFiles.length,
    imported: accepted.length,
    skippedDuplicates: skippedDuplicates.length,
    rejected: rejected.length,
    dryRun,
    catalogTotal,
    repairPack,
    details: { accepted: accepted.map(s => s.title), skippedDuplicates, rejected },
  }
}

async function main() {
  const args = process.argv.slice(2)
  const dryRun = args.includes('--dry-run')
  const fileArgs = args
    .filter(a => a.startsWith('--file='))
    .map(a => path.resolve(ROOT, a.slice('--file='.length)))
  const summary = await importExternalBatch({
    root: ROOT,
    inboxDir: DEFAULT_INBOX,
    files: fileArgs,
    dryRun,
    verifyCli: !dryRun,
  })
  console.log(JSON.stringify(summary, null, 2))
  if (summary.filesScanned === 0) {
    console.log('No JSON batch files found in content-inbox/. Drop a batch file and re-run: npm run import:batch')
  }
  if (summary.rejected > 0 && summary.imported === 0) {
    process.exitCode = 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error('[import:batch] ERROR:', err.message)
    process.exitCode = 1
  })
}
