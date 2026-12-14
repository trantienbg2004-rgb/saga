import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from '@playwright/test'

function getExpectedCatalogTotal() {
  const manifestPath = path.resolve('public/wiki-reader/manifest.json')
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  return Number(manifest?.total || 0)
}

async function runBoundedCatalogSweep({
  catalogTotal,
  timeoutMs = 360_000,
  readCurrentKey,
  advance,
  onStory,
}) {
  if (!Number.isFinite(catalogTotal) || catalogTotal < 1) {
    throw new Error(`Invalid catalog total for traversal: ${catalogTotal}`)
  }
  const deadline = Date.now() + timeoutMs
  const seenStories = new Set()
  let prevStoryKey = null

  for (let step = 0; step < catalogTotal; step++) {
    if (Date.now() > deadline) {
      throw new Error(`Catalog sweep exceeded ${timeoutMs}ms timeout at step ${step} (${seenStories.size}/${catalogTotal} stories)`)
    }
    const storyKey = await readCurrentKey(step)
    if (prevStoryKey !== null && storyKey === prevStoryKey) {
      throw new Error(`No-progress loop: Reader stuck on "${storyKey}" at step ${step} (${seenStories.size}/${catalogTotal})`)
    }
    if (seenStories.has(storyKey)) {
      throw new Error(`Premature cycle: revisited "${storyKey}" at ${seenStories.size}/${catalogTotal}`)
    }
    seenStories.add(storyKey)
    prevStoryKey = storyKey

    await onStory(storyKey, step)

    if (seenStories.size >= catalogTotal) break
    await advance(storyKey)
  }
  return seenStories
}

const VIEWPORTS = [
  { name: 'mobile-375x667', width: 375, height: 667 },
  { name: 'mobile-414x736', width: 414, height: 736 },
  { name: 'desktop-1280x800', width: 1280, height: 800 },
]

const LEVELS = [
  { key: 'A', ariaLabel: 'Level A (A1-A2 Beginner)' },
  { key: 'B', ariaLabel: 'Level B (B1-B2 Intermediate)' },
  { key: 'C', ariaLabel: 'Level C (C1-C2 Advanced)' },
]

const THEMES = ['paper', 'ft', 'sepia', 'night']

const TARGET_STORIES = [
  { id: 'apple', pattern: /apple/i },
  { id: 'motivation', pattern: /motivation/i },
  { id: 'china', pattern: /china/i },
]

async function waitForSpreadReady(page) {
  const active = page.locator('.story-layer:not(.outgoing)')
  await expect(active.locator('.article-text .word-token').first()).toBeVisible({ timeout: 20_000 })
  await page.waitForFunction(() => {
    const layer = document.querySelector('.story-layer:not(.outgoing)')
    if (!layer) return false
    const surf = layer.querySelector('.page-surface')
    const phase = surf?.getAttribute('data-level-phase')
    if (phase && phase !== 'in' && phase !== 'idle') return false
    const card = layer.querySelector('section.reading-card')
    if (card && Number(getComputedStyle(card).opacity) < 0.99) return false
    const img = layer.querySelector('.article-media img.hero-photo')
    return Boolean(img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0)
  }, { timeout: 20_000 })
  const settled = await page.evaluate(async () => {
    const snap = () => {
      const layer = document.querySelector('.story-layer:not(.outgoing)')
      const pr = layer?.querySelector('.page-control')?.getBoundingClientRect()
      const mr = layer?.querySelector('.article-media')?.getBoundingClientRect()
      return { pagerTop: pr?.top ?? 0, mediaH: mr?.height ?? 0 }
    }
    const start = performance.now()
    let prev = snap()
    while (performance.now() - start < 2000) {
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      const cur = snap()
      if (Math.abs(cur.pagerTop - prev.pagerTop) <= 0.5 && Math.abs(cur.mediaH - prev.mediaH) <= 0.5) return { ok: true }
      prev = cur
    }
    return { ok: false, last: prev }
  })
  if (!settled.ok) {
    throw new Error(`Spread geometry failed to stabilize within 2000ms: ${JSON.stringify(settled.last)}`)
  }
}

async function measureSpread(page) {
  return page.evaluate(() => {
    const layer = document.querySelector('.story-layer:not(.outgoing)')
    const surface = layer?.querySelector('.page-surface')
    const h1 = layer?.querySelector('.post-head h1')
    const media = layer?.querySelector('.article-media')
    const figure = layer?.querySelector('figure.photo-figure')
    const img = layer?.querySelector('img.hero-photo')
    const caption = layer?.querySelector('.lore-photo-caption')
    const card = layer?.querySelector('section.reading-card')
    const textEl = layer?.querySelector('.article-text')
    const pager = layer?.querySelector('.page-control')
    const levelGroup = layer?.querySelector('.saga-level-segmented, [role="radiogroup"]')
    const topicLabel = layer?.querySelector('.saga-toolbar-story')
    const audioBtn = layer?.querySelector('.saga-toolbar-audio')
    const navReadLabel = document.querySelector('.bottom-nav button:first-child span')?.textContent?.trim() || ''
    const pageNum = Number(pager?.getAttribute('data-page-num') || 1)
    const pageTotal = Number(pager?.getAttribute('data-page-total') || 1)
    const pagerVisibleText = (pager?.innerText || '').trim()
    const r = el => {
      if (!el) return null
      const b = el.getBoundingClientRect()
      return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, width: b.width, height: b.height }
    }
    const imgRect = r(img)
    const figRect = r(figure)
    const mediaRect = r(media)
    const surfRect = r(surface)
    const capRect = r(caption)
    const cardRect = r(card)
    const textRect = r(textEl)
    const pagerRect = r(pager)
    const captionGap = capRect && imgRect ? Math.max(0, capRect.top - imgRect.bottom) : 6
    const captionSpace = capRect ? capRect.height + captionGap : 24
    const photoStageH = mediaRect ? Math.max(1, mediaRect.height - captionSpace) : 0
    const stageW = mediaRect ? mediaRect.width : 0
    const naturalRatio = img && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 0
    const renderedRatio = imgRect && imgRect.height ? imgRect.width / imgRect.height : 0

    // Measure actual last visible text line bottom via Range.getClientRects() (never container height)
    let lastVisibleLineBottom = 0
    let lastTextLineBottom = 0
    if (textEl && cardRect) {
      const walker = document.createTreeWalker(textEl, NodeFilter.SHOW_TEXT)
      let node
      const range = document.createRange()
      while ((node = walker.nextNode())) {
        if (!node.nodeValue || !node.nodeValue.trim()) continue
        range.selectNodeContents(node)
        for (const rect of range.getClientRects()) {
          if (rect.height > 0) {
            lastTextLineBottom = Math.max(lastTextLineBottom, rect.bottom)
            if (rect.top < cardRect.bottom) {
              lastVisibleLineBottom = Math.max(lastVisibleLineBottom, Math.min(rect.bottom, cardRect.bottom))
            }
          }
        }
      }
    }
    const deadBottomGap = pagerRect && lastVisibleLineBottom > 0
      ? +(pagerRect.top - lastVisibleLineBottom).toFixed(1)
      : 0

    const surfCs = surface ? getComputedStyle(surface) : null
    const surfaceOverflowY = surfCs?.overflowY || 'visible'
    const surfaceScrollOverflowY = surface ? Math.max(0, surface.scrollHeight - surface.clientHeight) : 0
    let scrolledLastLineBottom = lastTextLineBottom
    if (surface && surfaceScrollOverflowY > 2 && (surfaceOverflowY === 'auto' || surfaceOverflowY === 'scroll')) {
      const prevSt = surface.scrollTop
      surface.scrollTop = surface.scrollHeight
      const words = layer?.querySelectorAll('.reading-card .word-token')
      const lastW = words && words.length ? words[words.length - 1] : null
      if (lastW) scrolledLastLineBottom = lastW.getBoundingClientRect().bottom
      surface.scrollTop = prevSt
    }

    return {
      title: h1?.textContent?.trim() || '',
      hasH1: Boolean(h1 && h1.getBoundingClientRect().height > 0),
      pageNum: pageNum || 1,
      pageTotal: pageTotal || 1,
      surface: surfRect,
      surfaceOverflowY,
      surfaceScrollOverflowY,
      scrolledLastLineBottom,
      media: mediaRect,
      figure: figRect,
      photoStageH,
      stageW,
      img: imgRect,
      caption: capRect,
      captionVisible: Boolean(capRect && capRect.height >= 12 && capRect.bottom <= (mediaRect?.bottom || 0) + 1),
      card: cardRect,
      text: textRect,
      lastTextLineBottom,
      lastVisibleLineBottom,
      deadBottomGap,
      cardScrollHeight: card?.scrollHeight || 0,
      cardClientHeight: card?.clientHeight || 0,
      cardIsScrollable: Boolean(card?.classList.contains('is-scrollable')),
      levelGroupRect: r(levelGroup),
      topicLabelRect: r(topicLabel),
      audioBtnRect: r(audioBtn),
      navReadLabel,
      pager: pagerRect,
      pagerVisibleText,
      naturalWidth: img?.naturalWidth || 0,
      naturalHeight: img?.naturalHeight || 0,
      naturalRatio,
      renderedRatio,
      ratioDiff: Math.abs(renderedRatio - naturalRatio),
      fillRatio: stageW && photoStageH && imgRect
        ? Math.max(imgRect.width / stageW, imgRect.height / photoStageH)
        : 0,
      horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      readerMode: document.querySelector('.app-shell')?.getAttribute('data-reader-mode') || 'portrait',
    }
  })
}

async function selectLevel(page, ariaLabel) {
  const radio = page.locator(`.story-layer:not(.outgoing) button[role="radio"][aria-label="${ariaLabel}"]`)
  await expect(radio).toBeVisible({ timeout: 10_000 })
  await radio.click()
  await expect(radio).toHaveAttribute('aria-checked', 'true')
  await waitForSpreadReady(page)
}

async function advancePage(page) {
  await page.evaluate(() => document.activeElement?.blur?.())
  await page.keyboard.press('ArrowRight')
  await waitForSpreadReady(page)
}

async function rewindToPageOne(page) {
  await page.evaluate(() => document.activeElement?.blur?.())
  for (let i = 0; i < 10; i++) {
    const num = await page.locator('.story-layer:not(.outgoing) .page-control').getAttribute('data-page-num').catch(() => '1')
    if (String(num).trim() === '1') break
    await page.keyboard.press('ArrowLeft')
    await page.waitForTimeout(130)
  }
  await waitForSpreadReady(page)
}

async function nextStory(page, prevTitle = '') {
  await page.evaluate(() => document.activeElement?.blur?.())
  await page.keyboard.press('ArrowDown')
  if (prevTitle) {
    await page.waitForFunction(prev => {
      const h1 = document.querySelector('.story-layer:not(.outgoing) .post-head h1')
      const cur = (h1?.textContent || '').trim()
      return Boolean(cur && cur !== prev)
    }, prevTitle, { timeout: 8000 }).catch(() => {})
  } else {
    await page.waitForTimeout(480)
  }
  await waitForSpreadReady(page)
}

function assertSpreadInvariants(m, label, levelKey, { vpName, targetId } = {}) {
  expect(m.horizontalOverflow, `${label}: horizontal overflow`).toBe(false)
  expect(m.surface, `${label}: surface missing`).not.toBeNull()
  expect(m.media, `${label}: article-media missing`).not.toBeNull()
  expect(m.figure, `${label}: figure missing`).not.toBeNull()
  expect(m.img, `${label}: img missing`).not.toBeNull()
  expect(m.card, `${label}: reading-card missing`).not.toBeNull()
  expect(m.pager, `${label}: pager missing`).not.toBeNull()

  // 1. Portrait / landscape containment: image can NEVER exceed media stage & media stage hugs image tightly (no hollow wings)
  expect(m.img.height, `${label}: img height ${m.img.height} > media height ${m.media.height}`).toBeLessThanOrEqual(m.media.height + 1)
  expect(m.img.height, `${label}: img height ${m.img.height} > photoStageH ${m.photoStageH}`).toBeLessThanOrEqual(m.photoStageH + 2)
  const expectedMediaH = m.img.height + (m.caption ? m.caption.height + 8 : 0)
  expect(m.media.height - expectedMediaH, `${label}: hollow space inside article-media (${m.media.height} vs ${expectedMediaH})`).toBeLessThanOrEqual(12)

  // 2. Zero thumbnail crushing: image fills >= 92% of stage height OR stage width
  expect(m.fillRatio, `${label}: image crushed (fillRatio=${m.fillRatio.toFixed(3)})`).toBeGreaterThanOrEqual(0.92)

  // 3. Zero cropping / aspect-ratio distortion + tight figure frame
  expect(m.ratioDiff, `${label}: aspect ratio distorted (diff=${m.ratioDiff.toFixed(4)})`).toBeLessThanOrEqual(0.04)
  expect(Math.abs(m.figure.width - m.img.width), `${label}: figure width padding`).toBeLessThanOrEqual(2)
  expect(Math.abs(m.figure.height - m.img.height), `${label}: figure height padding`).toBeLessThanOrEqual(2)

  // 4. Unified main H1 appears on all pages (1..N)
  expect(m.hasH1, `${label}: H1 must appear on Page ${m.pageNum}`).toBe(true)

  // 5. Caption & prose simultaneously visible above pagination bar (mode-aware P vs L/D)
  const isTwoCol = m.readerMode === 'desktop' || m.readerMode === 'compact-landscape'
  if (m.caption) {
    expect(m.captionVisible, `${label}: caption clipped or invisible`).toBe(true)
    expect(m.caption.top, `${label}: caption overlaps photo`).toBeGreaterThanOrEqual(m.figure.bottom - 1)
    if (!isTwoCol) {
      expect(m.card.top, `${label}: prose overlaps caption`).toBeGreaterThanOrEqual(m.caption.bottom - 2)
    } else {
      expect(m.card.left, `${label}: right text column overlaps left media column`).toBeGreaterThanOrEqual(m.caption.right - 2)
    }
  }
  expect(m.card.height, `${label}: prose container collapsed (<100px)`).toBeGreaterThanOrEqual(100)
  // Verify scrollport boundary AND true reachability when overflowing (never allow overflow-y: hidden/clip)
  expect(m.surface.bottom, `${label}: page surface overlaps pager`).toBeLessThanOrEqual(m.pager.top + 1.5)
  if (m.surfaceScrollOverflowY > 2) {
    expect(['auto', 'scroll'].includes(m.surfaceOverflowY), `${label}: overflowing .page-surface must be scrollable (got overflow-y=${m.surfaceOverflowY})`).toBe(true)
    expect(m.scrolledLastLineBottom, `${label}: last line unreachable above pager after scrolling`).toBeLessThanOrEqual(m.pager.top + 2)
  } else {
    expect(m.lastTextLineBottom, `${label}: non-scrolling prose overlaps pager`).toBeLessThanOrEqual(m.pager.top + 2)
  }

  // 5b. Single-row dot pagination ONLY: zero visible numeric X/Y text inside .page-control
  expect(m.pagerVisibleText, `${label}: visible numeric text "${m.pagerVisibleText}" inside .page-control`).toBe('')

  // 6. Zero mid-line clipping, zero scroll, and ZERO false bottom-line fade on ALL Level A pages
  // AND explicitly on Apple 3/6 (C), 4/6 (C), 5/6 (B), 6/6 (C)
  const isStrictAppleSpread = targetId === 'apple' && (
    (levelKey === 'C' && [3, 4, 6].includes(m.pageNum))
    || (levelKey === 'B' && m.pageNum === 5)
  )
  if (levelKey === 'A' || isStrictAppleSpread) {
    expect(m.cardIsScrollable, `${label}: must NOT trigger .is-scrollable bottom fade`).toBe(false)
    expect(
      m.cardScrollHeight,
      `${label}: prose overflows/clips (scrollH=${m.cardScrollHeight} > clientH=${m.cardClientHeight})`
    ).toBeLessThanOrEqual(m.cardClientHeight + 2)
    expect(
      m.lastTextLineBottom,
      `${label}: last line clips past card bottom (${m.lastTextLineBottom.toFixed(1)} > ${m.card.bottom.toFixed(1)})`
    ).toBeLessThanOrEqual(m.card.bottom + 1.5)
  }

  // 6b. Top-bar clearance (>= 12px between level selector and category label) & clean Read nav label
  if (m.levelGroupRect && m.topicLabelRect) {
    const gapLeft = m.topicLabelRect.left - m.levelGroupRect.right
    expect(gapLeft, `${label}: topbar level-to-category gap ${gapLeft.toFixed(1)}px < 12px`).toBeGreaterThanOrEqual(12)
  }
  if (m.topicLabelRect && m.audioBtnRect) {
    const gapRight = m.audioBtnRect.left - m.topicLabelRect.right
    expect(gapRight, `${label}: topbar category-to-listen gap ${gapRight.toFixed(1)}px < 12px`).toBeGreaterThanOrEqual(12)
  }
  expect(m.navReadLabel, `${label}: bottom nav label stuck at "${m.navReadLabel}"`).toBe('Read')

  // 7. Dead-Space Ceiling (both-sided geometric lock on mobile viewports)
  if (vpName === 'mobile-414x736') {
    if (levelKey === 'A' && ((targetId === 'apple' && [4, 5, 6].includes(m.pageNum)) || (targetId === 'motivation' && m.pageNum === 2))) {
      expect(m.deadBottomGap, `${label}: deadBottomGap ${m.deadBottomGap}px > 105px`).toBeLessThanOrEqual(105)
    }
    if (levelKey === 'C' && targetId === 'china' && [2, 3, 4].includes(m.pageNum)) {
      expect(m.deadBottomGap, `${label}: deadBottomGap ${m.deadBottomGap}px > 105px`).toBeLessThanOrEqual(105)
    }
  }
  if (vpName === 'mobile-375x667') {
    if (levelKey === 'A' && ((targetId === 'apple' && [4, 5, 6].includes(m.pageNum)) || (targetId === 'motivation' && m.pageNum === 2))) {
      expect(m.deadBottomGap, `${label}: deadBottomGap ${m.deadBottomGap}px > 95px`).toBeLessThanOrEqual(95)
    }
    if (levelKey === 'C' && targetId === 'china' && [2, 3, 4].includes(m.pageNum)) {
      expect(m.deadBottomGap, `${label}: deadBottomGap ${m.deadBottomGap}px > 95px`).toBeLessThanOrEqual(95)
    }
  }
}

test.describe('Read Geometric Invariants — iOS 15 Safe Full-Catalog Proof & Dead-Space Ceiling', () => {
  for (const vp of VIEWPORTS) {
    test(`[${vp.name}] full audit of Apple (1/6..6/6), Motivation (1/5..5/5), China (1/5..5/5) + all 17 catalog stories`, async ({ page }) => {
      test.setTimeout(420_000)
      await page.setViewportSize({ width: vp.width, height: vp.height })
      const errors = []
      page.on('pageerror', err => errors.push(String(err)))

      await page.goto('/', { waitUntil: 'domcontentloaded' })
      await waitForSpreadReady(page)

      const perStoryPageImgHeights = new Map()
      const pagerTops = []
      const foundTargets = new Set()
      let fullAuditedCount = 0
      const catalogTotal = getExpectedCatalogTotal()
      const recordImgH = (storyKey, pNum, imgH) => {
        const k = `${storyKey}#p${pNum}`
        if (!perStoryPageImgHeights.has(k)) perStoryPageImgHeights.set(k, [])
        perStoryPageImgHeights.get(k).push(imgH)
      }

      const seenStories = await runBoundedCatalogSweep({
        catalogTotal,
        timeoutMs: 360_000,
        readCurrentKey: async step => {
          await selectLevel(page, LEVELS[0].ariaLabel)
          await rewindToPageOne(page)
          const p1A = await measureSpread(page)
          return p1A.title || `story-${step}`
        },
        advance: prevKey => nextStory(page, prevKey),
        onStory: async (storyKey, step) => {
          const matchedTarget = TARGET_STORIES.find(t => t.pattern.test(storyKey))
          if (matchedTarget || (foundTargets.size === 0 && step < 3)) {
            if (matchedTarget) foundTargets.add(matchedTarget.id)
            fullAuditedCount++
            const targetId = matchedTarget?.id || undefined
            for (const lvl of LEVELS) {
              await selectLevel(page, lvl.ariaLabel)
              await rewindToPageOne(page)
              const first = await measureSpread(page)
              assertSpreadInvariants(first, `${vp.name} | ${storyKey} | ${lvl.key} p1/${first.pageTotal}`, lvl.key, { vpName: vp.name, targetId })
              recordImgH(storyKey, 1, first.img.height)
              pagerTops.push(first.pager.top)

              for (let p = 2; p <= first.pageTotal; p++) {
                await advancePage(page)
                const pm = await measureSpread(page)
                assertSpreadInvariants(pm, `${vp.name} | ${storyKey} | ${lvl.key} p${pm.pageNum}/${pm.pageTotal}`, lvl.key, { vpName: vp.name, targetId })
                recordImgH(storyKey, pm.pageNum, pm.img.height)
                pagerTops.push(pm.pager.top)
              }
            }
          } else {
            // Catalog-wide sweep across all remaining stories: ALL Level A pages (1..N) + Level B Page 1 & Level C Page 1 (readCurrentKey already placed us on Level A Page 1)
            const a1 = await measureSpread(page)
            assertSpreadInvariants(a1, `${vp.name} | ${storyKey} | A p1/${a1.pageTotal}`, 'A', { vpName: vp.name })
            recordImgH(storyKey, 1, a1.img.height)
            pagerTops.push(a1.pager.top)
            for (let p = 2; p <= a1.pageTotal; p++) {
              await advancePage(page)
              const ap = await measureSpread(page)
              assertSpreadInvariants(ap, `${vp.name} | ${storyKey} | A p${ap.pageNum}/${ap.pageTotal}`, 'A', { vpName: vp.name })
              recordImgH(storyKey, ap.pageNum, ap.img.height)
              pagerTops.push(ap.pager.top)
            }

            await selectLevel(page, LEVELS[1].ariaLabel)
            await rewindToPageOne(page)
            const b1 = await measureSpread(page)
            assertSpreadInvariants(b1, `${vp.name} | ${storyKey} | B p1/${b1.pageTotal}`, 'B', { vpName: vp.name })
            recordImgH(storyKey, 1, b1.img.height)
            pagerTops.push(b1.pager.top)

            await selectLevel(page, LEVELS[2].ariaLabel)
            await rewindToPageOne(page)
            const c1 = await measureSpread(page)
            assertSpreadInvariants(c1, `${vp.name} | ${storyKey} | C p1/${c1.pageTotal}`, 'C', { vpName: vp.name })
            recordImgH(storyKey, 1, c1.img.height)
            pagerTops.push(c1.pager.top)

            // Verify revisiting Level A reproduces the exact same cached photo height (<=1px drift).
            await selectLevel(page, LEVELS[0].ariaLabel)
            await rewindToPageOne(page)
            const a1Revisit = await measureSpread(page)
            expect(
              Math.abs(a1Revisit.img.height - a1.img.height),
              `${vp.name} | ${storyKey}: revisit Level A p1 photo height drift`
            ).toBeLessThanOrEqual(1.0)
          }
        },
      })

      expect(seenStories.size, `${vp.name}: must sweep all ${catalogTotal} catalog stories`).toBe(catalogTotal)
      expect(fullAuditedCount, `${vp.name}: must full-audit at least 3 active catalog stories`).toBeGreaterThanOrEqual(Math.min(3, catalogTotal))

      for (const [key, heights] of perStoryPageImgHeights.entries()) {
        for (const h of heights) {
          expect(h, `${vp.name} ${key}: per-level photo height must stay visible (>=96px)`).toBeGreaterThanOrEqual(96)
        }
      }
      const pagerDrift = Math.max(...pagerTops) - Math.min(...pagerTops)
      expect(pagerDrift, `${vp.name}: Pagination bar drifted by ${pagerDrift.toFixed(2)}px`).toBeLessThanOrEqual(2.0)
      expect(errors, `${vp.name}: uncaught page errors`).toEqual([])
    })
  }

  test('All 4 paper themes (Paper, FT Pink, Sepia, Night) maintain zero overflow and <=2px stage stability', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await waitForSpreadReady(page)

    const mediaHeights = []
    for (const theme of THEMES) {
      await page.evaluate(t => { document.documentElement.dataset.theme = t }, theme)
      await page.waitForTimeout(100)
      const m = await measureSpread(page)
      assertSpreadInvariants(m, `theme=${theme}`, 'B', { vpName: 'mobile-375x667' })
      mediaHeights.push(m.media.height)
    }
    const drift = Math.max(...mediaHeights) - Math.min(...mediaHeights)
    expect(drift, `Theme switch drifted Media Stage by ${drift.toFixed(2)}px`).toBeLessThanOrEqual(2.0)
  })

  test('Catalog traversal helper scales to enlarged catalog, stops on cycle, and fails on stuck Reader or timeout', async () => {
    // 1. Enlarged 75-article catalog traverses all 75 without hardcoded 52-step cutoff
    let idx = 0
    const enlarged = await runBoundedCatalogSweep({
      catalogTotal: 75,
      readCurrentKey: async () => `Story-${idx}`,
      advance: async () => { idx += 1 },
      onStory: async () => {},
    })
    expect(enlarged.size).toBe(75)

    // 2. Stuck Reader (no-progress after advance) MUST throw instead of passing
    await expect(runBoundedCatalogSweep({
      catalogTotal: 10,
      readCurrentKey: async () => 'Stuck-Story',
      advance: async () => {},
      onStory: async () => {},
    })).rejects.toThrow(/No-progress loop/)

    // 3. Premature cycle (3/10) MUST throw instead of silently passing
    const cycleList = ['A', 'B', 'C', 'A', 'B']
    let cIdx = 0
    await expect(runBoundedCatalogSweep({
      catalogTotal: 10,
      readCurrentKey: async () => cycleList[cIdx],
      advance: async () => { cIdx += 1 },
      onStory: async () => {},
    })).rejects.toThrow(/Premature cycle/)

    // 4. Bounded timeout enforcement
    await expect(runBoundedCatalogSweep({
      catalogTotal: 5,
      timeoutMs: -1,
      readCurrentKey: async () => 'Any',
      advance: async () => {},
      onStory: async () => {},
    })).rejects.toThrow(/exceeded/)
  })
})
