/**
 * SAGA V3 Content-UI Contract â€” Single Source of Truth (v3.3.0)
 *
 * Immutable design law (Section E1 / E1.3):
 * - Typography (font-size, line-height) and media-stage budget scale ONLY with
 *   viewport/container dimensions, zoom, and safe-area insets.
 * - They NEVER vary by CEFR Level (A1-A2 / B1-B2 / C1-C2), page index, or
 *   story character/word count. Within the same viewport, computed font-size
 *   and line-height across A/B/C and across pages MUST have delta = 0px.
 * - Content length balance across A/B/C is governed strictly by the per-level
 *   character/grapheme and companion word budgets below, NOT by CSS font hacks.
 */

export const V3_CONTENT_UI_CONTRACT_VERSION = '3.3.0'

export const V3_LEVELS = Object.freeze(['A1-A2', 'B1-B2', 'C1-C2'])

export const V3_PAGE_COUNT_BOUNDS = Object.freeze({
  min: 4,
  max: 10,
})

// cardFloorVersion 3 is written by the live publisher; 2 by external import and by articles from before 2026-12-26.
export const V3_NEW_CARD_MIN = 8
export const minimumReaderPages = story =>
  story?.cardFloorVersion >= 3 ? V3_NEW_CARD_MIN : story?.cardFloorVersion === 2 ? 5 : V3_PAGE_COUNT_BOUNDS.min

export const V3_HEADLINE_BOUNDS = Object.freeze({
  minChars: 8,
  maxChars: 44,
})

export const V3_CAPTION_BOUNDS = Object.freeze({
  minChars: 6,
  maxChars: 64,
})

/**
 * Per-level visible character (grapheme) & companion word budgets.
 * Primary layout driver: visible grapheme length (200..285 legacy ceiling,
 * unified 225..265 target across A/B/C so difficulty comes from vocabulary/style, not length).
 */
export const V3_NEW_BATCH_MIN_CHARS = 200 // F4: old 205
export const V3_NEW_BATCH_MAX_CHARS = 285 // the longest page proven to fit 320x568 without scrolling
export const V3_NEW_BATCH_MAX_LEVEL_DIFF_CHARS = 60 // each level sizes its own photo, so two lines of difference leave no gap

export const V3_LEVEL_BUDGETS = Object.freeze({
  'A1-A2': Object.freeze({
    page1: Object.freeze({ minChars: V3_NEW_BATCH_MIN_CHARS, targetMinChars: 225, targetMaxChars: 265, maxChars: 285, minWords: 30, maxWords: 58 }),
    continuation: Object.freeze({ minChars: V3_NEW_BATCH_MIN_CHARS, targetMinChars: 225, targetMaxChars: 265, maxChars: 285, minWords: 30, maxWords: 58 }),
  }),
  'B1-B2': Object.freeze({
    page1: Object.freeze({ minChars: V3_NEW_BATCH_MIN_CHARS, targetMinChars: 225, targetMaxChars: 265, maxChars: 285, minWords: 28, maxWords: 54 }),
    continuation: Object.freeze({ minChars: V3_NEW_BATCH_MIN_CHARS, targetMinChars: 225, targetMaxChars: 265, maxChars: 285, minWords: 28, maxWords: 54 }),
  }),
  'C1-C2': Object.freeze({
    page1: Object.freeze({ minChars: V3_NEW_BATCH_MIN_CHARS, targetMinChars: 225, targetMaxChars: 265, maxChars: 285, minWords: 24, maxWords: 50 }),
    continuation: Object.freeze({ minChars: V3_NEW_BATCH_MIN_CHARS, targetMinChars: 225, targetMaxChars: 265, maxChars: 285, minWords: 24, maxWords: 50 }),
  }),
})

export const V3_NEW_BATCH_PARITY = Object.freeze({
  minChars: V3_NEW_BATCH_MIN_CHARS,
  targetMinChars: 225,
  targetMaxChars: 265,
  maxChars: V3_NEW_BATCH_MAX_CHARS,
  maxLevelDiffChars: V3_NEW_BATCH_MAX_LEVEL_DIFF_CHARS,
})

export function validatePageEvidence(variants, evidence) {
  const errors = []
  const known = evidence === undefined ? null : new Set(Array.isArray(evidence) ? evidence.map(row => row?.id) : [])
  const lists = V3_LEVELS.map(level => variants?.[level]?.pages || [])
  if (lists.some(list => !Array.isArray(list) || !list.length)) return ['Missing pages for evidence check']
  for (let i = 0; i < Math.max(...lists.map(list => list.length)); i++) {
    const citations = lists.map(list => list[i]?.evidenceIds)
    if (citations.some(ids => !Array.isArray(ids) || !ids.length ||
        ids.some(id => typeof id !== 'string' || !id.trim() || (known && !known.has(id))))) {
      errors.push('Invalid evidence on page ' + (i + 1))
    } else if (!citations[0].some(id => citations.every(ids => ids.includes(id)))) {
      errors.push('Cross-level evidence mismatch on page ' + (i + 1))
    }
  }
  return errors
}

/**
 * Enforces the unified new-article length & A/B/C parity contract across all
 * publish/import flows (auto-wiki-publish, Content Inbox, external import, V2):
 * - Same page count (4..10) and matching photo sequence across A1-A2, B1-B2, C1-C2
 * - Every page (including the last page) within 200..285 visible graphemes
 * - Max spread across A/B/C on the same page <= 60 visible graphemes
 */
export function validateNewBatchLengthParity(story, {
  minChars = V3_NEW_BATCH_PARITY.minChars,
  maxChars = V3_NEW_BATCH_PARITY.maxChars,
  maxLevelDiffChars = V3_NEW_BATCH_PARITY.maxLevelDiffChars,
} = {}) {
  const errors = []
  const variants = story?.levelVariants
  if (!variants || typeof variants !== 'object') return errors
  const pageLists = V3_LEVELS.map(lv => {
    if (!variants[lv] || !Array.isArray(variants[lv].pages)) {
      errors.push(`new_batch_parity:missing_level(${lv})`)
      return []
    }
    return variants[lv].pages
  })
  const counts = pageLists.map(p => p.length)
  if (counts.some(c => c < minimumReaderPages(story) || c > V3_PAGE_COUNT_BOUNDS.max)) {
    errors.push(`new_batch_parity:page_count_out_of_bounds(${counts.join('/')})`)
  }
  if (new Set(counts).size > 1) {
    errors.push(`new_batch_parity:page_count_mismatch(${counts.join('/')})`)
  }
  const pageCount = Math.max(...counts, 0)
  for (let i = 0; i < pageCount; i++) {
    const lens = []
    const imgs = []
    for (let li = 0; li < V3_LEVELS.length; li++) {
      const lv = V3_LEVELS[li]
      const page = pageLists[li][i]
      if (!page) continue
      const len = countVisibleGraphemes(page.text || '')
      lens.push(len)
      imgs.push(String(page.image || '').trim())
      if (len < minChars) {
        errors.push(`new_batch_length:${lv}:page-${i + 1}:char_under_${minChars}(${len})`)
      }
      if (len > maxChars) {
        errors.push(`new_batch_length:${lv}:page-${i + 1}:char_over_${maxChars}(${len})`)
      }
    }
    if (lens.length === V3_LEVELS.length) {
      const diff = Math.max(...lens) - Math.min(...lens)
      if (diff > maxLevelDiffChars) {
        errors.push(`new_batch_parity:page-${i + 1}:level_diff_${diff}_over_${maxLevelDiffChars}(${lens.join('/')})`)
      }
      if (imgs.some(Boolean) && new Set(imgs).size > 1) {
        errors.push(`new_batch_parity:page-${i + 1}:image_order_mismatch`)
      }
    }
  }
  return errors
}

/**
 * Viewport-only typography & media-stage ceilings/floors.
 * Enforced in src/styles/reader-responsive.css and verified by E2.2 E2E invariance gates.
 */
export const V3_VIEWPORT_TYPOGRAPHY = Object.freeze({
  phoneSmall: Object.freeze({
    query: '(max-width: 359px)',
    bodyMinPx: 16,
    bodyMaxPx: 16,
    bodyLineHeight: 1.48,
    titleMinPx: 20,
    titleMaxPx: 20,
    titleLineHeight: 1.24,
    captionPx: 12.5,
    captionLineHeight: 1.32,
    mediaHeightCss: 'clamp(164px, 31vh, 192px)',
  }),
  phoneStandard: Object.freeze({
    query: '(min-width: 360px) and (max-width: 767px)',
    bodyMinPx: 17.5,
    bodyMaxPx: 25,
    bodyLineHeight: 1.54,
    titleMinPx: 22.5,
    titleMaxPx: 29,
    titleLineHeight: 1.22,
    captionPx: 14.5,
    captionLineHeight: 1.36,
    mediaHeightCss: 'clamp(200px, 34vh, 300px)',
  }),
  tabletPortrait: Object.freeze({
    query: '(min-width: 768px) and (max-width: 959px) and (min-height: 521px)',
    bodyMinPx: 18,
    bodyMaxPx: 18,
    bodyLineHeight: 1.58,
    titleMinPx: 25,
    titleMaxPx: 25,
    titleLineHeight: 1.22,
    captionPx: 13.5,
    captionLineHeight: 1.35,
    proseMaxCh: 60,
    mediaHeightCss: 'clamp(260px, 34vh, 340px)',
  }),
  compactLandscape: Object.freeze({
    query: '(min-width: 600px) and (max-height: 520px)',
    bodyMinPx: 15,
    bodyMaxPx: 16.5,
    bodyLineHeight: 1.48,
    titleMinPx: 17,
    titleMaxPx: 20,
    titleLineHeight: 1.22,
    captionPx: 12.5,
    captionLineHeight: 1.3,
    proseMaxCh: 58,
  }),
  desktop: Object.freeze({
    query: '(min-width: 960px) and (min-height: 521px)',
    bodyMinPx: 17.5,
    bodyMaxPx: 19,
    bodyLineHeight: 1.6,
    titleMinPx: 24,
    titleMaxPx: 28,
    titleLineHeight: 1.22,
    captionPx: 13.5,
    captionLineHeight: 1.36,
    proseMaxCh: 60,
    mediaHeightCss: 'clamp(300px, 50vh, 420px)',
  }),
  invariants: Object.freeze({
    maxLevelStyleDeltaPx: 0.01,
    phoneBodyFloorPx: 15,
    phoneLineHeightFloor: 1.45,
    desktopBodyCeilingPx: 19,
    desktopTitleCeilingPx: 28,
    desktopCaptionCeilingPx: 14,
    desktopProseMeasureMinCh: 55,
    desktopProseMeasureMaxCh: 65,
  }),
})

export function countVisibleGraphemes(value) {
  const s = String(value || '').trim()
  if (!s) return 0
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const seg = new Intl.Segmenter('en', { granularity: 'grapheme' })
    let count = 0
    for (const _ of seg.segment(s)) count++
    return count
  }
  return Array.from(s).length
}

export function countContractWords(value) {
  return String(value || '').trim().split(/\s+/).filter(Boolean).length
}

/**
 * Evaluates a single V3 story's editorial length & structural compliance against
 * V3_CONTENT_UI_CONTRACT (independent of photo provenance/CEFR gates).
 */
export function evaluateV3ContentUiContract(story) {
  const errors = []
  if (!story || typeof story !== 'object') {
    return { ok: false, version: V3_CONTENT_UI_CONTRACT_VERSION, errors: ['missing-story'] }
  }
  for (const level of V3_LEVELS) {
    const variant = story.levelVariants?.[level]
    const pages = variant?.pages
    if (!variant || !Array.isArray(pages)) {
      errors.push(`${level}:missing-variant`)
      continue
    }
    const hLen = countVisibleGraphemes(variant.headline)
    if (hLen < V3_HEADLINE_BOUNDS.minChars || hLen > V3_HEADLINE_BOUNDS.maxChars) {
      errors.push(`${level}:headline-chars(${hLen} not in ${V3_HEADLINE_BOUNDS.minChars}..${V3_HEADLINE_BOUNDS.maxChars})`)
    }
    if (pages.length < minimumReaderPages(story) || pages.length > V3_PAGE_COUNT_BOUNDS.max) {
      errors.push(`${level}:page-count(${pages.length} not in ${minimumReaderPages(story)}..${V3_PAGE_COUNT_BOUNDS.max})`)
    }
    const levelBudget = V3_LEVEL_BUDGETS[level]
    pages.forEach((page, idx) => {
      const slot = idx === 0 ? levelBudget.page1 : levelBudget.continuation
      const cLen = countVisibleGraphemes(page?.text)
      const wLen = countContractWords(page?.text)
      if (cLen < slot.minChars || cLen > slot.maxChars) {
        errors.push(`${level}:page-${idx + 1}:chars(${cLen} not in ${slot.minChars}..${slot.maxChars})`)
      }
      if (wLen < slot.minWords || wLen > slot.maxWords) {
        errors.push(`${level}:page-${idx + 1}:words(${wLen} not in ${slot.minWords}..${slot.maxWords})`)
      }
      if (page?.image) {
        const capLen = countVisibleGraphemes(page?.caption)
        if (capLen < V3_CAPTION_BOUNDS.minChars || capLen > V3_CAPTION_BOUNDS.maxChars) {
          errors.push(`${level}:page-${idx + 1}:caption-chars(${capLen} not in ${V3_CAPTION_BOUNDS.minChars}..${V3_CAPTION_BOUNDS.maxChars})`)
        }
      }
    })
  }
  return {
    ok: errors.length === 0,
    version: V3_CONTENT_UI_CONTRACT_VERSION,
    errors,
  }
}

const TYPICAL_PAGE_CHARS = 250 // 235-character page plus the unfilled end of its last line
const TALL_LINE_HEIGHT = 1.6
const clampNum = (v, min, max) => Math.min(max, Math.max(min, v))
const lerpNum = (a, b, t) => a + (b - a) * clampNum(t, 0, 1)
const round1 = (v) => Math.round(v * 10) / 10
const round2 = (v) => Math.round(v * 100) / 100
const round3 = (v) => Math.round(v * 1000) / 1000

/**
 * Computes chrome dimensions strictly from (width, appHeight, mode) so chrome
 * never oscillates with .page-surface height.
 */
export function computeAdaptiveReaderChrome({ width, appHeight, mode = 'portrait' } = {}) {
  const w = Math.max(240, Number(width) || 390)
  const h = Math.max(240, Number(appHeight) || 844)

  if (mode === 'scroll-fallback') {
    return { navH: 44, topbarH: 30, pagerH: 36, sidePad: 10 }
  }
  if (mode === 'compact-landscape') {
    return { navH: 60, topbarH: 36, pagerH: 40, sidePad: 18 }
  }
  if (mode === 'desktop') {
    return {
      navH: 58,
      topbarH: 42,
      pagerH: 44,
      sidePad: Math.round(clampNum(w * 0.04, 24, 48)),
    }
  }
  if (w >= 768) {
    return { navH: 58, topbarH: 42, pagerH: 44, sidePad: 24 }
  }
  const tNav = clampNum((w - 315) / 70, 0, 1) * clampNum((h - 555) / 160, 0, 1)
  const tTop = clampNum((h - 568) / 140, 0, 1)
  const tPag = clampNum((h - 568) / 120, 0, 1)
  const tPad = clampNum((w - 320) / 110, 0, 1)
  return {
    navH: Math.round(lerpNum(44, 58, tNav)),
    topbarH: Math.round(lerpNum(30, 40, tTop)),
    pagerH: Math.round(lerpNum(36, 44, tPag)),
    sidePad: Math.round(lerpNum(8, 20, tPad)),
  }
}

/**
 * Unified continuous adaptive layout calculator driven strictly by viewport/stage
 * dimensions and mode â€” never by CEFR level, page index, or story text.
 */
export function computeAdaptiveReaderLayout({
  width,
  appHeight,
  availHeight,
  stageWidth,
  mode = 'portrait',
} = {}) {
  const w = Math.max(240, Number(width) || 390)
  const h = Math.max(240, Number(appHeight) || 844)
  const chrome = computeAdaptiveReaderChrome({ width: w, appHeight: h, mode })
  const avH = Math.max(
    180,
    Number(availHeight) || (mode === 'compact-landscape'
      ? h - (chrome.topbarH + 6) - (chrome.pagerH + 2) - 12
      : h - chrome.navH - (chrome.topbarH + 6) - (chrome.pagerH + 2) - 4)
  )
  const stW = Math.max(200, Number(stageWidth) || (Math.min(w, 640) - chrome.sidePad * 2 - 8))

  if (mode === 'scroll-fallback') {
    return {
      ...chrome,
      titleSize: 17,
      titleLineHeight: 1.18,
      bodySize: 15,
      bodyLineHeight: 1.45,
      captionSize: 11.5,
      captionLineHeight: 1.24,
      padTop: 4,
      titleGap: 4,
      captionGap: 4,
      mediaGap: 6,
      bottomClearance: 10,
      photoMaxH: 120,
      mediaMaxH: 156,
      fitStatus: 'too-short',
    }
  }

  if (mode === 'compact-landscape') {
    const bodySize = round2(clampNum(w * 0.019, 15, 16.5))
    const titleSize = round2(clampNum(w * 0.022, 17, 20))
    const photoMaxH = Math.round(clampNum(avH - 42, 140, 270))
    return {
      ...chrome,
      titleSize,
      titleLineHeight: 1.22,
      bodySize,
      bodyLineHeight: 1.48,
      captionSize: 12.5,
      captionLineHeight: 1.3,
      padTop: 4,
      titleGap: 6,
      captionGap: 6,
      mediaGap: 0,
      bottomClearance: 10,
      photoMaxH,
      mediaMaxH: Math.round(avH),
      fitStatus: 'fit',
    }
  }

  if (mode === 'desktop') {
    const bodySize = round2(clampNum(w * 0.0135, 17.5, 19))
    const titleSize = round2(clampNum(w * 0.021, 24, 28))
    const photoMaxH = Math.round(clampNum(avH * 0.58, 260, 420))
    return {
      ...chrome,
      titleSize,
      titleLineHeight: 1.22,
      bodySize,
      bodyLineHeight: 1.6,
      captionSize: 13.5,
      captionLineHeight: 1.36,
      padTop: 8,
      titleGap: 10,
      captionGap: 8,
      mediaGap: 10,
      bottomClearance: 16,
      photoMaxH,
      mediaMaxH: Math.round(photoMaxH + 46),
      fitStatus: 'fit',
    }
  }

  if (w >= 768) {
    const photoMaxH = Math.round(clampNum(avH * 0.44, 240, 400))
    return {
      ...chrome,
      titleSize: 25,
      titleLineHeight: 1.22,
      bodySize: 18,
      bodyLineHeight: 1.58,
      captionSize: 13.5,
      captionLineHeight: 1.35,
      padTop: 14,
      titleGap: 12,
      captionGap: 6,
      mediaGap: 14,
      bottomClearance: 16,
      photoMaxH,
      mediaMaxH: Math.round(photoMaxH + 46),
      fitStatus: 'fit',
    }
  }

  // Portrait phone: continuous bilinear interpolation + vertical budget
  const sW = clampNum((w - 320) / 110, 0, 1)
  const sH = clampNum((avH - 420) / 340, 0, 1)
  const sHCurve = sH * (1.35 - 0.35 * sH)
  const sShort = clampNum((420 - avH) / 85, 0, 1)
  const sWide = clampNum((w - 360) / 70, 0, 1)
  const sTall = clampNum((avH - 430) / 155, 0, 1)
  const sBoost = sWide * sWide * (3 - 2 * sWide) * sTall

  const rawBody = Math.min(21.0, lerpNum(16.0, 19.35, 0.68 * sW + 0.32 * sH) + 2.25 * sBoost)
  const baseBody = Math.max(15, Math.min(rawBody, lerpNum(15.8, 21.0, sHCurve) + 2.8 * sBoost) - 0.8 * sShort)
  const baseLineHeight = Math.max(1.45, lerpNum(1.45, 1.54, sH) + 0.025 * sBoost - 0.01 * sShort)
  const rawTitle = Math.min(28.2, lerpNum(18.0, 26.2, 0.56 * sW + 0.44 * sH) + 3.3 * sBoost)
  let titleSize = round2(rawTitle - 1.5 * sShort)
  const titleLineHeight = round3(lerpNum(1.15, 1.22, sH))
  const captionSize = round2(lerpNum(11.8, 14.2, 0.60 * sW + 0.40 * sH) - 0.8 * sShort)
  const captionLineHeight = round3(lerpNum(1.24, 1.36, sH))

  let padTop = round1(lerpNum(6.5, 14, sH))
  let titleGap = round1(lerpNum(2, 12, sH))
  const captionGap = round1(lerpNum(3, 6, sH))
  let mediaGap = round1(lerpNum(4, 14, sH))
  const bottomClearance = round1(lerpNum(14, 20, sH))

  let estTitleH = 2 * titleSize * titleLineHeight
  const estCaptionH = 1.35 * captionSize * captionLineHeight + captionGap
  // A 3:2 photo stops growing at the column width, so a tall screen would leave the
  // rest blank. Give that height to the type: the size at which a typical page fills it.
  const typeSpace = Math.max(0, avH - estTitleH - estCaptionH - stW / 1.5 - padTop - titleGap - mediaGap - bottomClearance)
  const fillBody = Math.sqrt(typeSpace * stW / (TYPICAL_PAGE_CHARS * 0.51 * TALL_LINE_HEIGHT))
  const bodySize = round2(clampNum(fillBody, baseBody, Math.min(baseBody * 1.28, 25)))
  // Keep the headline clearly above enlarged body type.
  titleSize = round2(Math.max(titleSize, Math.min(titleSize * 1.13, bodySize * 1.14)))
  estTitleH = 2 * titleSize * titleLineHeight
  // Past the type ceiling, very tall screens spread what is left through leading and gaps.
  const spare = clampNum((fillBody / bodySize - 1) / 0.2, 0, 1)
  const bodyLineHeight = round3(lerpNum(baseLineHeight, TALL_LINE_HEIGHT, (bodySize / baseBody - 1) / 0.1) + 0.1 * spare)
  padTop = round1(padTop + 4 * spare)
  titleGap = round1(titleGap + 6 * spare)
  mediaGap = round1(mediaGap + 6 * spare)
  const charsPerLine = Math.max(24, stW / (bodySize * 0.51))
  const worstLines = Math.min(9, 285 / charsPerLine + 0.8)
  const estBodyH = worstLines * bodySize * bodyLineHeight
  const rawPhotoH = avH - estTitleH - estCaptionH - estBodyH - padTop - titleGap - mediaGap - bottomClearance
  const photoFloor = Math.round(lerpNum(96, 150, clampNum((avH - 395) / 48, 0, 1)))
  // Only the space left by the text limits a portrait photo; its width limits a wide one.
  const photoCeil = Math.round(avH * 0.78)
  const fitStatus = (rawPhotoH < Math.min(photoFloor, 132) || avH < 395) ? 'too-short' : 'fit'
  const photoMaxH = Math.round(clampNum(rawPhotoH, photoFloor, Math.max(photoFloor, photoCeil)))
  const mediaMaxH = Math.round(photoMaxH + Math.ceil(2 * captionSize * captionLineHeight) + captionGap + 4)

  return {
    ...chrome,
    titleSize,
    titleLineHeight,
    bodySize,
    bodyLineHeight,
    captionSize,
    captionLineHeight,
    padTop,
    titleGap,
    captionGap,
    mediaGap,
    bottomClearance,
    photoFloor,
    photoCeil: Math.max(photoFloor, photoCeil),
    photoMaxH,
    mediaMaxH,
    fitStatus,
  }
}

/**
 * Computes the shared per-page photo height budget from the tallest non-image
 * content height across all three CEFR levels (A/B/C) on the same page.
 */
export function computeSharedPagePhotoMaxH({ availHeight, maxNonImageHeight, layout } = {}) {
  if (!layout || !(availHeight > 0) || !(maxNonImageHeight > 0)) {
    return layout?.photoMaxH || 220
  }
  const overhead = (layout.padTop || 0)
    + (layout.titleGap || 0)
    + (layout.captionGap || 0)
    + (layout.mediaGap || 0)
    + (layout.bottomClearance || 16)
  const raw = Math.floor(availHeight - maxNonImageHeight - overhead)
  // A page of long words can wrap to one more line than estimated: the photo gives way, down to 132px.
  const floor = Math.min(132, layout.photoFloor ?? layout.photoMaxH ?? 120)
  const ceil = Math.max(floor, layout.photoCeil ?? layout.photoMaxH ?? 420)
  return Math.round(clampNum(raw, floor, ceil))
}
