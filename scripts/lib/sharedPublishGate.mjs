import fs from 'node:fs'
import path from 'node:path'
import { validateStoryContract, isTruncatedCaptionPhrase, HEADLINE_MAX_CHARS, CAPTION_MAX_CHARS } from './storyContract.mjs'
import { minimumReaderPages, V3_PAGE_COUNT_BOUNDS, validatePageEvidence, evaluateV3ContentUiContract, validateNewBatchLengthParity } from '../../src/lib/v3ContentUiContract.js'
import { evaluateAbsoluteCEFRGate } from '../wiki/cefrProfiler.mjs'
import { validateBatchDictionaryPreflight } from './dictionaryPreflightGate.mjs'
import { verifyStagedCandidateLayout } from './stagedLayoutGate.mjs'

const brokenEncoding = /\uFFFD|\p{L}\?\p{L}/u

function normUrl(u) {
  return String(u || '').trim().toLowerCase().replace(/\/+$/, '')
}

function normTitle(t) {
  return String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

export function readCatalogSnapshot(rootDir) {
  const wikiDir = path.join(rootDir, 'public', 'wiki-reader')
  const manifestPath = path.join(wikiDir, 'manifest.json')
  if (!fs.existsSync(manifestPath)) {
    return { manifest: null, contentHash: null, stories: [] }
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  const stories = []
  for (const f of fs.readdirSync(wikiDir)) {
    if (!/^\d+\.json$/.test(f)) continue
    const parsed = JSON.parse(fs.readFileSync(path.join(wikiDir, f), 'utf8'))
    for (const s of (Array.isArray(parsed) ? parsed : [parsed])) {
      if (s && s.id) stories.push(s)
    }
  }
  return { manifest, contentHash: manifest?.contentHash || null, stories }
}

/**
 * Unified pure-Node.js pre-publish gate shared by auto-wiki-publish and factory:ingest.
 * Runs all 8 mandatory checks on an isolated candidate batch before any catalog mutation.
 */
export async function runSharedPublishGate(rootDir, candidates, {
  expectedContentHash = undefined,
  allowReplace = false,
  duplicateMode = 'reject',
  skipDict = false,
  enforceMaxChars = true,
  enforceContract = true,
  enforceNewBatchParity = true,
  cefrGateFn = evaluateAbsoluteCEFRGate,
  dictGateFn = validateBatchDictionaryPreflight,
  renderGateFn = verifyStagedCandidateLayout,
} = {}) {
  const snapshot = readCatalogSnapshot(rootDir)
  if (expectedContentHash !== undefined && expectedContentHash !== null && snapshot.contentHash !== expectedContentHash) {
    return {
      ok: false,
      revisionConflict: true,
      snapshotHash: snapshot.contentHash,
      accepted: [],
      rejected: (candidates || []).map(story => ({
        story,
        reason: `catalog_revision_conflict: expected=${expectedContentHash} actual=${snapshot.contentHash}`,
      })),
    }
  }

  const seenIds = new Set(snapshot.stories.map(s => s.id).filter(Boolean))
  const seenPageIds = new Set(snapshot.stories.map(s => s.sourcePageId).filter(v => v != null))
  const seenUrls = new Set(snapshot.stories.map(s => normUrl(s.sourceUrl)).filter(Boolean))
  const seenTitles = new Set(snapshot.stories.map(s => normTitle(s.title)).filter(Boolean))

  const preAccepted = []
  const rejected = []
  const skippedDuplicates = []

  for (const story of (candidates || [])) {
    const issues = []
    const dupIssues = []
    const srcUrl = String(story?.sourceUrl || '').trim()

    // 7. Dedupe (checked first when duplicateMode === 'skip' so concurrent/existing duplicates are skipped, never overwritten)
    if (!allowReplace) {
      if (story?.id && seenIds.has(story.id)) dupIssues.push(`duplicate_id:${story.id}`)
      if (story?.sourcePageId != null && seenPageIds.has(story.sourcePageId)) dupIssues.push(`duplicate_page_id:${story.sourcePageId}`)
      if (normUrl(srcUrl) && seenUrls.has(normUrl(srcUrl))) dupIssues.push(`duplicate_source_url:${srcUrl}`)
      if (normTitle(story?.title) && seenTitles.has(normTitle(story.title))) dupIssues.push(`duplicate_title:${story.title}`)
    }
    if (dupIssues.length > 0 && duplicateMode === 'skip') {
      skippedDuplicates.push({ story, reason: dupIssues.join(' | '), issues: dupIssues })
      continue
    }
    issues.push(...dupIssues)

    // 1. Schema & structural integrity (V3 photo-per-page enforces full validateStoryContract incl. dimensions on every page)
    if (enforceContract) {
      const isV3 = story?.editorialLayout === 'lore-cards-v2' || Number(story?.schemaVersion || 0) >= 3 || Object.values(story?.levelVariants || {}).some(v => (v?.pages || []).filter(p => p?.image).length >= 3)
      if (isV3) {
        const contract = validateStoryContract(story, { enforceMaxChars, requirePhotoDimensions: true })
        if (!contract.ok) issues.push(...contract.errors)
        if (enforceMaxChars && story?.editorialProfile === 'lore-cards-v3') {
          const uiContract = evaluateV3ContentUiContract(story)
          if (!uiContract.ok) issues.push(...uiContract.errors.map(e => `v3_ui_contract:${e}`))
        }
      } else {
        for (const [lv, data] of Object.entries(story?.levelVariants || {})) {
          const h = String(data?.headline || '').trim()
          if (!h) issues.push(`${lv}:missing-headline`)
          else if (enforceMaxChars && h.length > HEADLINE_MAX_CHARS) issues.push(`${lv}:headline-too-long(${h.length}>${HEADLINE_MAX_CHARS})`)
          const pages = Array.isArray(data?.pages) ? data.pages : []
          if (pages.length < minimumReaderPages(story) || pages.length > V3_PAGE_COUNT_BOUNDS.max) issues.push(`${lv}:page-count(${pages.length})`)
        }
      }
      if (enforceNewBatchParity) {
        const parityErrors = validateNewBatchLengthParity(story)
        if (story.editorialProfile === 'lore-cards-v3') {
          issues.push(...validatePageEvidence(story.levelVariants, story.sourceEvidence || []))
        }
        if (parityErrors.length) issues.push(...parityErrors)
      }
    }

    // 2. Source provenance
    if (!/^https?:\/\//i.test(srcUrl) || !String(story?.sourceTitle || story?.title || '').trim()) {
      issues.push('missing_source_provenance')
    }
    if (story?.rights?.textAllowed === false) {
      issues.push('source_rights_disallowed')
    }

    // 3. Image provenance & license + 4. Caption completeness
    const lvMap = story?.levelVariants || {}
    for (const [lv, data] of Object.entries(lvMap)) {
      const pages = Array.isArray(data?.pages) ? data.pages : []
      if (brokenEncoding.test(data?.headline)) issues.push(`${lv}:headline_encoding`)
      pages.forEach((p, idx) => {
        if (brokenEncoding.test(p?.text) || brokenEncoding.test(p?.caption)) issues.push(`${lv}:page-${idx + 1}:broken_encoding`)
        if (!p?.image) return
        const cap = String(p?.caption || '').trim()
        if (!cap) issues.push(`${lv}:page-${idx + 1}:missing_caption`)
        else {
          if (cap.length > CAPTION_MAX_CHARS) issues.push(`${lv}:page-${idx + 1}:caption_over_44`)
          if (isTruncatedCaptionPhrase(cap)) issues.push(`${lv}:page-${idx + 1}:caption_truncated`)
        }
        const prov = p?.imageProvenance || story?.imageProvenance || null
        const lic = String(prov?.license || p?.license || '').trim()
        const credit = String(prov?.credit || prov?.author || p?.credit || '').trim()
        const imgSrc = String(prov?.sourceImageUrl || prov?.imagePageUrl || story?.sourceUrl || '').trim()
        if (!lic || !credit || !/^https?:\/\//i.test(imgSrc)) {
          issues.push(`${lv}:page-${idx + 1}:missing_image_provenance`)
        }
      })
    }

    // 5. CEFR & editorial contract
    const abs = cefrGateFn(story)
    if (abs && abs.ok === false) {
      issues.push(...(abs.failures || abs.errors || ['cefr_gate_failed']))
    }

    if (issues.length > 0) {
      rejected.push({ story, reason: issues.join(' | '), issues })
      continue
    }

    if (!allowReplace) {
      if (story?.id) seenIds.add(story.id)
      if (story?.sourcePageId != null) seenPageIds.add(story.sourcePageId)
      if (normUrl(srcUrl)) seenUrls.add(normUrl(srcUrl))
      if (normTitle(story?.title)) seenTitles.add(normTitle(story.title))
    }
    preAccepted.push(story)
  }

  // 6. Dictionary / IPA + 8. Projected catalog integrity
  let accepted = preAccepted
  if (!skipDict && preAccepted.length > 0) {
    const dictRes = await dictGateFn(rootDir, preAccepted)
    accepted = dictRes.accepted || []
    for (const r of (dictRes.rejected || [])) {
      rejected.push({ story: r.story, reason: r.reason, issues: [r.reason], details: r.details })
    }
  }

  // 9. Rendered Layout Gate (isolated staging, settled-state, fail-closed)
  let layoutGate = null
  if (accepted.length > 0) {
    try {
      layoutGate = await renderGateFn({ root: rootDir, candidates: accepted })
    } catch (err) {
      const msg = `rendered_layout_gate_error:${err?.message || err}`
      for (const s of accepted) {
        rejected.push({ story: s, reason: msg, issues: [msg] })
      }
      accepted = []
      layoutGate = { ok: false, error: msg }
    }
    if (layoutGate && layoutGate.ok === false && accepted.length > 0) {
      const failedById = new Map()
      for (const f of (layoutGate.failed || [])) {
        if (!failedById.has(f.id)) failedById.set(f.id, [])
        failedById.get(f.id).push(`${f.viewport}:${f.level}:p${f.page}:${(f.issues || []).join(',')}`)
      }
      for (const m of (layoutGate.missingCoverage || [])) {
        if (!failedById.has(m.id)) failedById.set(m.id, [])
        failedById.get(m.id).push(`missing_coverage:${m.viewport || ''}:${m.reason}`)
      }
      const nextAccepted = []
      for (const s of accepted) {
        const reasons = failedById.get(s.id)
        if (reasons && reasons.length > 0) {
          const msg = `rendered_layout_gate_failed:${reasons.slice(0, 3).join('; ')}`
          rejected.push({ story: s, reason: msg, issues: [msg] })
        } else if (failedById.size === 0) {
          const msg = `rendered_layout_gate_failed:${layoutGate.error || 'unsettled_or_incomplete'}`
          rejected.push({ story: s, reason: msg, issues: [msg] })
        } else {
          nextAccepted.push(s)
        }
      }
      accepted = nextAccepted
    }
  }

  return {
    ok: rejected.length === 0,
    revisionConflict: false,
    snapshotHash: snapshot.contentHash,
    accepted,
    rejected,
    skippedDuplicates,
    layoutGate,
  }
}
