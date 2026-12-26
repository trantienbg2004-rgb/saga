import { test, expect } from '@playwright/test'
import fs from 'node:fs'

const VIEWPORTS = [
  { name: 'mobile-360', width: 360, height: 740, isMobile: true },
  { name: 'mobile-390', width: 390, height: 844, isMobile: true },
  { name: 'desktop-1280', width: 1280, height: 800, isMobile: false },
]

function attachErrorMonitors(page) {
  const pageErrors = []
  const consoleErrors = []
  const failedAssetRequests = []

  page.on('pageerror', err => {
    pageErrors.push(String(err?.message || err))
  })
  page.on('console', msg => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text())
    }
  })
  page.on('response', res => {
    const url = res.url()
    if ((url.includes('/wiki-reader/') || url.includes('/dict/')) && res.status() >= 400) {
      failedAssetRequests.push(`${res.status()} ${url}`)
    }
  })

  return {
    assertZeroErrors() {
      expect(pageErrors, `Uncaught page errors: ${pageErrors.join(' | ')}`).toEqual([])
      expect(consoleErrors, `Console errors: ${consoleErrors.join(' | ')}`).toEqual([])
      expect(
        failedAssetRequests,
        `Failed /wiki-reader/* or /dict/* requests: ${failedAssetRequests.join(' | ')}`
      ).toEqual([])
    },
  }
}

async function waitForStoryReady(page) {
  const activeLayer = page.locator('.story-layer:not(.outgoing)')
  await expect(activeLayer.locator('.article-text .word-token').first()).toBeVisible({ timeout: 20_000 })

  const heroImg = activeLayer.locator('.article-media img.hero-photo')
  await expect(heroImg).toBeVisible({ timeout: 20_000 })
  await page.waitForFunction(() => {
    const img = document.querySelector('.story-layer:not(.outgoing) .article-media img.hero-photo')
    return Boolean(img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0)
  }, { timeout: 20_000 })

  // Let ResizeObserver + layoutPages settle on first paint
  await page.waitForTimeout(250)
}

async function measureHeroPhoto(page) {
  return page.evaluate(() => {
    const img = document.querySelector('.story-layer:not(.outgoing) .article-media img.hero-photo')
    const media = document.querySelector('.story-layer:not(.outgoing) .article-media')
    if (!img || !media) return null
      const imgRect = img.getBoundingClientRect()
      const mediaRect = media.getBoundingClientRect()
      const naturalRatio = img.naturalWidth / img.naturalHeight
      const renderedRatio = imgRect.width / imgRect.height
      return {
        complete: img.complete,
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
        renderedWidth: imgRect.width,
        renderedHeight: imgRect.height,
        mediaWidth: mediaRect.width,
        mediaHeight: mediaRect.height,
        naturalRatio,
        renderedRatio,
        ratioDiff: Math.abs(renderedRatio - naturalRatio),
      }
  })
}

async function assertNoViewportOverflow(page, contextLabel) {
  const metrics = await page.evaluate(() => {
    const doc = document.documentElement
    const shell = document.querySelector('.app-shell')
    const reader = document.querySelector('.story-layer:not(.outgoing) .reader-gesture')
    const card = document.querySelector('.story-layer:not(.outgoing) .reading-card')
    const text = document.querySelector('.story-layer:not(.outgoing) .article-text')
    const pager = document.querySelector('.story-layer:not(.outgoing) .page-control')
    const surface = document.querySelector('.story-layer:not(.outgoing) .page-surface')

    const readerRect = reader?.getBoundingClientRect()
    const surfaceRect = surface?.getBoundingClientRect()
    const cardRect = card?.getBoundingClientRect()
    const textRect = text?.getBoundingClientRect()
    const pagerRect = pager?.getBoundingClientRect()
    const isScrollableSurface = Boolean(
      surface && surface.scrollHeight > surface.clientHeight + 2 && getComputedStyle(surface).overflowY === 'auto'
    )
    const isDenseFallback = Boolean(
      surface?.classList.contains('saga-page--dense') ||
      surface?.classList.contains('page-density-dense') ||
      surface?.classList.contains('page-density-dense-tight') ||
      (card?.classList.contains('is-scrollable') && !/A1-A2/i.test(reader?.dataset?.readingLevel || ''))
    )

    return {
      docScrollWidth: doc.scrollWidth,
      docClientWidth: doc.clientWidth,
      shellScrollWidth: shell ? shell.scrollWidth : 0,
      shellClientWidth: shell ? shell.clientWidth : 0,
      surfaceBottom: surfaceRect ? surfaceRect.bottom : 0,
      isScrollableSurface,
      cardScrollHeight: card ? card.scrollHeight : 0,
      cardClientHeight: card ? card.clientHeight : 0,
      cardBottom: cardRect ? cardRect.bottom : 0,
      isDenseFallback,
      isScrollableCard: Boolean(card && card.scrollHeight > card.clientHeight + 2 && getComputedStyle(card).overflowY === 'auto'),
      textBottom: textRect ? textRect.bottom : 0,
      pagerTop: pagerRect ? pagerRect.top : 0,
      pagerBottom: pagerRect ? pagerRect.bottom : 0,
      readerBottom: readerRect ? readerRect.bottom : 0,
    }
  })

  expect(
    metrics.docScrollWidth,
    `[${contextLabel}] Horizontal overflow on documentElement (${metrics.docScrollWidth} > ${metrics.docClientWidth})`
  ).toBeLessThanOrEqual(metrics.docClientWidth)

  expect(
    metrics.shellScrollWidth,
    `[${contextLabel}] Horizontal overflow on .app-shell (${metrics.shellScrollWidth} > ${metrics.shellClientWidth})`
  ).toBeLessThanOrEqual(metrics.shellClientWidth + 1)

  expect(
    metrics.pagerBottom,
    `[${contextLabel}] Pagination bar clipped below reader container (${metrics.pagerBottom} > ${metrics.readerBottom + 2})`
  ).toBeLessThanOrEqual(metrics.readerBottom + 2)

  if (metrics.surfaceBottom > 0 && metrics.pagerTop > 0) {
    expect(
      metrics.surfaceBottom,
      `[${contextLabel}] Content scroll surface overlaps pagination bar (${metrics.surfaceBottom} > ${metrics.pagerTop + 1})`
    ).toBeLessThanOrEqual(metrics.pagerTop + 1)
  }

  if (metrics.isScrollableSurface) {
    // Unified Title+Photo+Caption+Body scroll container: must not nest a second scrollable reading-card
    expect(metrics.isScrollableCard, `[${contextLabel}] Nested scrollable reading-card inside scrollable page-surface`).toBe(false)
    const reach = await page.evaluate(() => {
      const surf = document.querySelector('.story-layer:not(.outgoing) .page-surface')
      const pager = document.querySelector('.story-layer:not(.outgoing) .page-control')
      if (!surf || !pager) return { ok: true }
      const prev = surf.scrollTop
      surf.scrollTop = surf.scrollHeight
      const toks = surf.querySelectorAll('.article-text .word-token')
      const last = toks[toks.length - 1]
      const ok = !last || (last.getBoundingClientRect().bottom <= surf.getBoundingClientRect().bottom + 2 && last.getBoundingClientRect().bottom <= pager.getBoundingClientRect().top + 2)
      surf.scrollTop = prev
      return { ok }
    })
    expect(reach.ok, `[${contextLabel}] Last word must be reachable via unified page-surface scroll above pager`).toBe(true)
  } else {
    if (metrics.cardBottom > 0 && metrics.pagerTop > 0) {
      expect(
        metrics.cardBottom,
        `[${contextLabel}] Reading card overlaps pagination bar (${metrics.cardBottom} > ${metrics.pagerTop + 1})`
      ).toBeLessThanOrEqual(metrics.pagerTop + 1)
    }

    if (!metrics.isDenseFallback && !metrics.isScrollableCard) {
      if (metrics.textBottom > 0 && metrics.pagerTop > 0) {
        expect(
          metrics.textBottom,
          `[${contextLabel}] Article text overlaps pagination bar (${metrics.textBottom} > ${metrics.pagerTop + 1})`
        ).toBeLessThanOrEqual(metrics.pagerTop + 1)
      }
      if (metrics.cardClientHeight > 0) {
        expect(
          metrics.cardScrollHeight,
          `[${contextLabel}] Vertical card overflow (${metrics.cardScrollHeight} > ${metrics.cardClientHeight + 2})`
        ).toBeLessThanOrEqual(metrics.cardClientHeight + 2)
      }
    }
  }
}

async function swipeReaderHorizontal(page, direction /* 'next' | 'prev' */) {
  await page.evaluate(dir => {
    const target = document.querySelector('.story-layer:not(.outgoing) .reader-gesture')
    if (!target) throw new Error('Missing active .reader-gesture element')
    const rect = target.getBoundingClientRect()
    const y = Math.round(rect.top + rect.height * 0.52)
    const startX = dir === 'next' ? Math.round(rect.left + rect.width * 0.82) : Math.round(rect.left + rect.width * 0.18)
    const midX = Math.round(rect.left + rect.width * 0.5)
    const endX = dir === 'next' ? Math.round(rect.left + rect.width * 0.14) : Math.round(rect.left + rect.width * 0.86)

    const makeTouch = x => new Touch({
      identifier: 1,
      target,
      clientX: x,
      clientY: y,
      pageX: x,
      pageY: y,
      screenX: x,
      screenY: y,
    })

    const tStart = makeTouch(startX)
    const tMid = makeTouch(midX)
    const tEnd = makeTouch(endX)

    target.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [tStart], targetTouches: [tStart], changedTouches: [tStart] }))
    target.dispatchEvent(new TouchEvent('touchmove', { bubbles: true, cancelable: true, touches: [tMid], targetTouches: [tMid], changedTouches: [tMid] }))
    target.dispatchEvent(new TouchEvent('touchmove', { bubbles: true, cancelable: true, touches: [tEnd], targetTouches: [tEnd], changedTouches: [tEnd] }))
    target.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [tEnd] }))
  }, direction)
  // Respect the 280ms swipe gesture cooldown and 270ms page-enter animation
  await page.waitForTimeout(360)
}

test.describe('SAGA End-to-End QA Suite', () => {
  test('Check 1 — Clean load, zero errors, and zero "Wikipedia" copy on loading & empty states', async ({ browser }) => {
    // 1A. Verify loading skeleton state never mentions "Wikipedia"
    const loadingCtx = await browser.newContext({ viewport: { width: 390, height: 844 } })
    const loadingPage = await loadingCtx.newPage()
    let releaseManifest
    const manifestHold = new Promise(resolve => { releaseManifest = resolve })
    await loadingPage.route('**/wiki-reader/manifest.json*', async route => {
      await manifestHold
      await route.continue()
    })
    await loadingPage.goto('/', { waitUntil: 'domcontentloaded' })
    const skeleton = loadingPage.locator('.feed-skeleton')
    await expect(skeleton).toBeVisible({ timeout: 10_000 })
    const skeletonText = await skeleton.innerText()
    expect(skeletonText).not.toMatch(/wikipedia/i)
    releaseManifest()
    await waitForStoryReady(loadingPage)
    await loadingCtx.close()

    // 1B. Verify empty/error state never mentions "Wikipedia"
    const emptyCtx = await browser.newContext({ viewport: { width: 390, height: 844 } })
    const emptyPage = await emptyCtx.newPage()
    await emptyPage.route('**/wiki-reader/manifest.json*', route =>
      route.fulfill({ status: 500, contentType: 'application/json', body: '{}' })
    )
    await emptyPage.goto('/', { waitUntil: 'domcontentloaded' })
    const emptyBox = emptyPage.locator('.feed-empty')
    await expect(emptyBox).toBeVisible({ timeout: 10_000 })
    const emptyText = await emptyBox.innerText()
    expect(emptyText).not.toMatch(/wikipedia/i)
    await emptyCtx.close()

    // 1C. Verify clean real load across Mobile 360, Mobile 390, and Desktop 1280
    for (const vp of VIEWPORTS) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } })
      const page = await ctx.newPage()
      const monitor = attachErrorMonitors(page)

      await page.goto('/', { waitUntil: 'domcontentloaded' })
      await waitForStoryReady(page)
      monitor.assertZeroErrors()

      await ctx.close()
    }
  })

  for (const vp of VIEWPORTS) {
    test(`Check 2 & Check 3 [${vp.name} ${vp.width}x${vp.height}] — Page-1 photo parity across A/B/C, centered dots, full pagination & zero overflow`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      const monitor = attachErrorMonitors(page)

      await page.goto('/', { waitUntil: 'domcontentloaded' })
      await waitForStoryReady(page)

      // Check 2: Page-1 photo integrity & CEFR A / B / C switching parity
      const levelExpectations = [
        { ariaLabel: 'Level A (A1-A2 Beginner)', storageValue: 'A1-A2' },
        { ariaLabel: 'Level B (B1-B2 Intermediate)', storageValue: 'B1-B2' },
        { ariaLabel: 'Level C (C1-C2 Advanced)', storageValue: 'C1-C2' },
      ]

      const photoHeights = []
      for (const lvl of levelExpectations) {
        const radio = page.locator(`.story-layer:not(.outgoing) button[role="radio"][aria-label="${lvl.ariaLabel}"]`)
        await expect(radio).toBeVisible()
        await radio.click()
        await expect(radio).toHaveAttribute('aria-checked', 'true')

        await expect.poll(() => page.evaluate(() => localStorage.getItem('saga-reading-level'))).toBe(lvl.storageValue)

        await waitForStoryReady(page)
        const photo = await measureHeroPhoto(page)
        expect(photo, `[${vp.name} ${lvl.storageValue}] Page 1 photo must be rendered`).not.toBeNull()
        expect(photo.complete).toBe(true)
        expect(photo.naturalWidth).toBeGreaterThan(0)
        expect(photo.renderedWidth).toBeGreaterThan(0)
        expect(photo.renderedHeight).toBeGreaterThan(0)
        expect(
          photo.renderedWidth,
          `[${vp.name} ${lvl.storageValue}] Photo width out of bounds (${photo.renderedWidth} vs container ${photo.mediaWidth})`
        ).toBeGreaterThanOrEqual(140)
        expect(photo.renderedWidth).toBeLessThanOrEqual(photo.mediaWidth + 2)

        photoHeights.push(photo.renderedHeight)
        await assertNoViewportOverflow(page, `${vp.name} level=${lvl.storageValue} page=1`)
      }

      const maxPhotoH = Math.max(...photoHeights)
      const minPhotoH = Math.min(...photoHeights)
      expect(
        minPhotoH,
        `[${vp.name}] Page-1 photo height too small: ${photoHeights.map(h => h.toFixed(1)).join(', ')}`
      ).toBeGreaterThan(100)
      expect(
        maxPhotoH - minPhotoH,
        `[${vp.name}] Page-1 photo height drifted excessively across CEFR levels A/B/C: ${photoHeights.map(h => h.toFixed(1)).join(', ')}`
      ).toBeLessThanOrEqual(90)

      // Switch back to Level B for full pagination walk
      await page.locator('.story-layer:not(.outgoing) button[role="radio"][aria-label="Level B (B1-B2 Intermediate)"]').click()
      await waitForStoryReady(page)

      // Check 3: Centered pagination dots + single-row dot count matches page total (no visible X/Y text)
      const pager = page.locator('.story-layer:not(.outgoing) .page-control')
      const pageNumAttr = Number(await pager.getAttribute('data-page-num'))
      const totalPages = Number(await pager.getAttribute('data-page-total'))
      expect(pageNumAttr).toBe(1)
      expect(totalPages).toBeGreaterThanOrEqual(2)
      expect((await pager.innerText()).trim()).toBe('')

      const dotAudit = await page.evaluate(() => {
        const shell = document.querySelector('.app-shell')
        const dots = document.querySelector('.story-layer:not(.outgoing) .page-control .dots')
        const spans = dots ? dots.querySelectorAll('span') : []
        const shellRect = shell.getBoundingClientRect()
        const dotsRect = dots.getBoundingClientRect()
        const shellCenterX = shellRect.left + shellRect.width / 2
        const dotsCenterX = dotsRect.left + dotsRect.width / 2
        return {
          count: spans.length,
          activeIndex: [...spans].findIndex(s => s.classList.contains('active')),
          centerDeltaPx: Math.abs(dotsCenterX - shellCenterX),
        }
      })

      expect(dotAudit.count).toBe(Math.min(totalPages, 11))
      expect(dotAudit.activeIndex).toBe(0)
      expect(
        dotAudit.centerDeltaPx,
        `[${vp.name}] Pagination dots are off-center by ${dotAudit.centerDeltaPx.toFixed(2)}px`
      ).toBeLessThanOrEqual(3)

      // Walk through EVERY page of the story (swipe on mobile, arrow button on desktop)
      for (let expectedPage = 2; expectedPage <= totalPages; expectedPage++) {
        if (vp.isMobile) {
          await swipeReaderHorizontal(page, 'next')
        } else {
          await page.locator('.story-layer:not(.outgoing) .page-arrow-next').click()
          await page.waitForTimeout(320)
        }

        await expect(page.locator('.story-layer:not(.outgoing) .page-control')).toHaveAttribute('data-page-num', String(expectedPage))
        await assertNoViewportOverflow(page, `${vp.name} page=${expectedPage}/${totalPages}`)
      }

      // Navigate back 1 page to verify bidirectional navigation works
      if (vp.isMobile) {
        await swipeReaderHorizontal(page, 'prev')
      } else {
        await page.locator('.story-layer:not(.outgoing) .page-arrow-prev').click()
        await page.waitForTimeout(320)
      }
      await expect(page.locator('.story-layer:not(.outgoing) .page-control')).toHaveAttribute('data-page-num', String(totalPages - 1))

      monitor.assertZeroErrors()
    })
  }

  test('Check 4 [desktop-1280] — 3-tab shell width & bottom nav width stay identical (0px delta) across Read, Words, Review', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const monitor = attachErrorMonitors(page)

    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await waitForStoryReady(page)

    const measureShell = () => page.evaluate(() => {
      const shell = document.querySelector('.app-shell')
      const nav = document.querySelector('.bottom-nav')
      return {
        shellWidth: Math.round(shell.getBoundingClientRect().width),
        navWidth: Math.round(nav.getBoundingClientRect().width),
      }
    })

    const readDims = await measureShell()
    expect(readDims.shellWidth).toBeGreaterThan(320)
    expect(Math.abs(readDims.navWidth - readDims.shellWidth)).toBeLessThanOrEqual(2)

    await page.locator('.bottom-nav button', { hasText: 'Words' }).click()
    await expect(page.locator('.section-header h1')).toContainText('Saved words')
    const wordsDims = await measureShell()
    expect(wordsDims.shellWidth).toBe(readDims.shellWidth)
    expect(wordsDims.navWidth).toBe(readDims.navWidth)

    await page.locator('.bottom-nav button', { hasText: 'Review' }).click()
    await expect(page.locator('.section-header h1')).toContainText('Daily review')
    const reviewDims = await measureShell()
    expect(reviewDims.shellWidth).toBe(readDims.shellWidth)
    expect(reviewDims.navWidth).toBe(readDims.navWidth)

    await page.locator('.bottom-nav button', { hasText: 'Read' }).click()
    await waitForStoryReady(page)
    const backReadDims = await measureShell()
    expect(backReadDims.shellWidth).toBe(readDims.shellWidth)
    expect(backReadDims.navWidth).toBe(readDims.navWidth)

    monitor.assertZeroErrors()
  })

  for (const vp of [
    { name: 'mobile-390', width: 390, height: 844 },
    { name: 'desktop-1280', width: 1280, height: 800 },
  ]) {
    test(`Check 5 [${vp.name}] — Dictionary lookup, tap-a-meaning-to-save, Words/Review sync & saved-only terracotta highlight`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      const monitor = attachErrorMonitors(page)

      await page.goto('/', { waitUntil: 'domcontentloaded' })
      await waitForStoryReady(page)

      // Pick a lowercase alphabetic content word (4+ letters) on Page 1 that resolves to a meaning row
      const candidateIndices = await page.evaluate(() => {
        const tokens = [...document.querySelectorAll('.story-layer:not(.outgoing) .article-text .word-token')]
        const out = []
        for (let i = 0; i < tokens.length; i++) {
          const raw = (tokens[i].textContent || '').trim()
          if (/^[a-z]{4,}$/.test(raw) && !tokens[i].classList.contains('known')) {
            out.push({ index: i, text: raw })
          }
        }
        return out
      })
      expect(candidateIndices.length).toBeGreaterThanOrEqual(2)

      let savedTokenInfo = null
      let chosenDefinition = ''

      for (const cand of candidateIndices.slice(0, 8)) {
        const tokenLocator = page.locator('.story-layer:not(.outgoing) .article-text .word-token').nth(cand.index)
        await tokenLocator.click()

        const sheet = page.locator('.dictionary-sheet[role="dialog"]')
        await expect(sheet).toBeVisible()
        // Wait for loading state to finish
        await expect(sheet.locator('.dict-status-note')).toHaveCount(0, { timeout: 10_000 })

        const meaningRows = sheet.locator('.dict-sense-tappable')
        const rowCount = await meaningRows.count()
        if (rowCount > 0) {
          const targetRow = meaningRows.first()
          const rowText = (await targetRow.innerText()).trim()
          expect(rowText.length).toBeGreaterThan(2)

          // Extract exact English definition text from either Tier 1 or Tier 2 row
          chosenDefinition = await targetRow.evaluate(el => {
            const tier2Def = el.querySelector('.dict-sense-def')
            if (tier2Def) return tier2Def.textContent.trim()
            const en = el.querySelector('.dict-en-meaning')
            if (en) return en.textContent.trim()
            return el.textContent.trim()
          })

          // Tap the meaning row to save it
          await targetRow.click()
          await expect(targetRow).toHaveClass(/is-saved/)
          await expect(targetRow.locator('.dict-sense-bookmark-btn')).toHaveAttribute('aria-pressed', 'true')

          savedTokenInfo = cand
          break
        }

        // If this word had no local definition, close and try next candidate
        await sheet.locator('.dict-close-btn').click()
        await expect(sheet).toHaveCount(0)
      }

      expect(savedTokenInfo, 'Expected at least one Page-1 word to resolve dictionary meanings').not.toBeNull()

      // Verify localStorage dailyLoreWords stores the saved word + selected meaning
      // Saving is asynchronous, so wait for the write instead of reading storage at once.
      await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('dailyLoreWords') || '[]').length)).toBeGreaterThanOrEqual(1)
      const storedWords = await page.evaluate(() => JSON.parse(localStorage.getItem('dailyLoreWords') || '[]'))
      expect(storedWords.length).toBeGreaterThanOrEqual(1)
      const savedEntry = storedWords.find(item => item.definition === chosenDefinition)
      expect(savedEntry, `Expected dailyLoreWords to contain saved definition "${chosenDefinition}"`).toBeTruthy()
      const savedWordKey = savedEntry.word

      // Close dictionary sheet
      await page.locator('.dictionary-sheet .dict-close-btn').click()
      await expect(page.locator('.dictionary-sheet')).toHaveCount(0)

      // Verify word appears in Words tab
      await page.locator('.bottom-nav button', { hasText: 'Words' }).click()
      await expect(page.locator('.saved-list .saved-item .saved-word-open', { hasText: new RegExp(`^${savedWordKey}$`, 'i') })).toBeVisible()

      // Verify word appears in Review tab and reveals its saved definition on card tap
      await page.locator('.bottom-nav button', { hasText: 'Review' }).click()
      const reviewCard = page.locator('.cloze-card')
      await expect(reviewCard).toBeVisible()
      await reviewCard.click()
      await expect(reviewCard).toHaveAttribute('data-revealed', 'true')
      await expect(reviewCard.locator('.review-word')).toHaveText(new RegExp(`^${savedWordKey}$`, 'i'))
      await expect(reviewCard.locator('.review-meaning')).toContainText(chosenDefinition)

      // Return to Read tab and verify saved-only #7C1D24 ink highlight vs normal ink (#282522)
      await page.locator('.bottom-nav button', { hasText: 'Read' }).click()
      await waitForStoryReady(page)
      // Move pointer away from article text so :hover does not tint unsaved words
      await page.mouse.move(0, 0)

      const colorAudit = await page.evaluate(savedIdx => {
        const tokens = [...document.querySelectorAll('.story-layer:not(.outgoing) .article-text .word-token')]
        const savedEl = tokens[savedIdx]
        const unsavedEl = tokens.find((el, idx) => idx !== savedIdx && !el.classList.contains('known'))
        return {
          savedHasKnownClass: savedEl ? savedEl.classList.contains('known') : false,
          savedColor: savedEl ? getComputedStyle(savedEl).color : null,
          unsavedColor: unsavedEl ? getComputedStyle(unsavedEl).color : null,
        }
      }, savedTokenInfo.index)

      expect(colorAudit.savedHasKnownClass).toBe(true)
      expect(colorAudit.savedColor).toBe('rgb(124, 29, 36)') // #7C1D24 archival crimson
      expect(colorAudit.unsavedColor).toBe('rgb(20, 20, 20)') // #141414 normal ink

      monitor.assertZeroErrors()
    })
  }
})

test.describe('Adaptive reading comfort: viewport extremes', () => {
  for (const viewport of [{width:320,height:568}, {width:430,height:932}]) {
    test(`Text stays above navigation across levels at ${viewport.width}x${viewport.height}`, async ({page}) => {
      await page.setViewportSize(viewport)
      await page.goto('/', {waitUntil:'domcontentloaded'})
      await waitForStoryReady(page)
      const active = page.locator('.story-layer:not(.outgoing)')
      for (const level of ['Level A (A1-A2 Beginner)', 'Level B (B1-B2 Intermediate)', 'Level C (C1-C2 Advanced)']) {
        await active.getByRole('radio', {name:level,exact:true}).click()
        await expect(active.getByRole('radio', {name:level,exact:true})).toHaveAttribute('aria-checked','true')
        await page.waitForTimeout(350)
        await assertNoViewportOverflow(page, `${viewport.width}x${viewport.height} ${level}`)
        const total = Number(await active.locator('.page-control').getAttribute('data-page-total'))
        expect(total).toBeGreaterThan(1)
        expect(total).toBeLessThanOrEqual(40)
      }
      // Walk the advanced version with navigation controls, checking each screen.
      const curNum = Number(await active.locator('.page-control').getAttribute('data-page-num'))
      const total = Number(await active.locator('.page-control').getAttribute('data-page-total'))
      for (let i = curNum; i < total; i++) {
        await active.getByRole('button', {name:'Next page',exact:true}).click()
        await expect(active.locator('.page-control')).toHaveAttribute('data-page-num', String(i + 1))
        await page.waitForTimeout(320)
        await assertNoViewportOverflow(page, `${viewport.width}x${viewport.height} advanced page ${i+1}`)
      }
    })
  }
})
/* Dynamic visual regression against the live catalog (first 2 stories from
   manifest.json), checking usable space, photo integrity, and zero overflow. */
const readPublic = name => JSON.parse(fs.readFileSync(new URL('../../public/wiki-reader/'+name,import.meta.url),'utf8'))
const normalizeVisual = value => String(value||'').replace(/\s+/g,' ').replace(/\s+([.,!?;:])/g,'$1').trim()
const liveManifest = readPublic('manifest.json')
const liveIndex = readPublic(liveManifest.catalogIndex)
const visualCases = liveIndex.entries.slice(0, 2).map((entry, idx) => ({
  name: `catalog-${idx + 1}`,
  id: entry.id,
}))
for (const article of visualCases) {
  for (const vp of [{width:1366,height:768},{width:390,height:844},{width:430,height:932}]) {
    test(`Visual regression: ${article.name} ${vp.width}x${vp.height}, A/B/C every page`,async({page},testInfo)=>{
      test.setTimeout(120_000)
      await page.setViewportSize(vp)
      const manifest=readPublic('manifest.json')
      const index=readPublic(manifest.catalogIndex)
      const entry=index.entries.find(x=>x.id===article.id)
      expect(entry).toBeTruthy()
      const source=readPublic(entry.shard+'.json').find(x=>x.sourceUrl===article.id)
      expect(source).toBeTruthy()
      const isV4 = source.readerLayoutVersion === 4 || source.editorialProfile === 'lore-cards-v2' || source.editorialProfile === 'lore-cards-v3'
      await page.route('**/wiki-reader/manifest.json*',r=>r.fulfill({json:{...manifest,total:1,withVerifiedPhoto:1}}))
      await page.route('**/wiki-reader/'+manifest.catalogIndex+'*',r=>r.fulfill({json:{...index,total:1,entries:[entry]}}))
      await page.goto('/',{waitUntil:'domcontentloaded'})
      await waitForStoryReady(page)
      const active=page.locator('.story-layer:not(.outgoing)')
      for(const [level,label] of [['A1-A2','A (A1-A2 Beginner)'],['B1-B2','B (B1-B2 Intermediate)'],['C1-C2','C (C1-C2 Advanced)']]){
        await active.getByRole('radio',{name:'Level '+label,exact:true}).click()
        await expect(active.getByRole('radio',{name:'Level '+label,exact:true})).toHaveAttribute('aria-checked','true')
        await waitForStoryReady(page)
        await expect(active.locator('.page-control')).toHaveAttribute('data-page-num', '1')
        const total=Number(await active.locator('.page-control').getAttribute('data-page-total'))
        if (isV4) {
          expect(total).toBe(source.levelVariants[level].pages.length)
        }
        const texts=[]
        for(let i=1;i<=total;i++){
          await expect(active.locator('.page-control')).toHaveAttribute('data-page-num', String(i))
          await page.waitForTimeout(300)
          const visibleMedia=active.locator('.article-media:not(.article-media-empty)')
          if(await visibleMedia.count()){
            const photo=visibleMedia.locator('img.hero-photo')
            await expect(photo).toBeVisible({timeout:15_000})
            await expect.poll(()=>photo.evaluate(img=>img.complete&&img.naturalWidth>0)).toBe(true)
          }
          await assertNoViewportOverflow(page,`${article.name} ${level} page ${i}`)
          texts.push((await active.locator('.article-text > .article-paragraph').allTextContents()).join(' '))
          await page.screenshot({path:testInfo.outputPath(`${article.name}-${level}-${vp.width}x${vp.height}-${i}.png`)})
          if(i<total) await active.getByRole('button',{name:'Next page',exact:true}).click()
        }
        expect(normalizeVisual(texts.join(' '))).toEqual(normalizeVisual(source.levelVariants[level].pages.map(p=>p.text).join(' ')))
        for(let i=total;i>1;i--){
          await active.getByRole('button',{name:'Previous page',exact:true}).click()
          await expect(active.locator('.page-control')).toHaveAttribute('data-page-num', String(i - 1))
          await page.waitForTimeout(200)
        }
      }
    })
  }
}

test.describe('Permanent DOM-Geometry CI Gate (Uncropped Uniform Archival Photo, 5-8 Pages, Dense Text & Zero-Overflow Lock)', () => {
  for (const vp of [
    { name: 'mobile-375', width: 375, height: 667 },
    { name: 'mobile-414', width: 414, height: 736 },
    { name: 'desktop-1280', width: 1280, height: 800 },
  ]) {
    test(`DOM-Geometry Lock [${vp.name}] across articles, A/B/C tiers, and all pages`, async ({ page }) => {
      test.setTimeout(120_000)
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.goto('/', { waitUntil: 'domcontentloaded' })
      await waitForStoryReady(page)

      const storiesToCheck = Math.min(2, liveIndex.entries.length)
      for (let s = 0; s < storiesToCheck; s++) {
        const active = page.locator('.story-layer:not(.outgoing)')
        for (const label of ['A (A1-A2 Beginner)', 'B (B1-B2 Intermediate)', 'C (C1-C2 Advanced)']) {
          await active.getByRole('radio', { name: 'Level ' + label, exact: true }).click()
          await expect(active.getByRole('radio', { name: 'Level ' + label, exact: true })).toHaveAttribute('aria-checked', 'true')
          await page.waitForTimeout(200)

          // Ensure we start at page 1/N after switching CEFR level
          for (let back = 0; back < 10; back++) {
            const cur = Number(await active.locator('.page-control').getAttribute('data-page-num'))
            if (cur <= 1) break
            await active.getByRole('button', { name: 'Previous page', exact: true }).click()
            await page.waitForTimeout(150)
          }
          await waitForStoryReady(page)

          const total = Number(await active.locator('.page-control').getAttribute('data-page-total'))
          expect(total, `[${vp.name} story=${s + 1} ${label}] page count must be 5..10`).toBeGreaterThanOrEqual(5)
          expect(total, `[${vp.name} story=${s + 1} ${label}] page count must be 5..10`).toBeLessThanOrEqual(10)

          for (let p = 1; p <= total; p++) {
            await expect(active.locator('.page-control')).toHaveAttribute('data-page-num', String(p))
            await expect(active.locator('img.hero-photo, img.saga-photo').first()).toBeVisible({ timeout: 15_000 })
            await expect.poll(() => active.locator('img.hero-photo, img.saga-photo').first().evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true)
            await page.waitForTimeout(180)

            const dom = await page.evaluate(() => {
              const layer = document.querySelector('.story-layer:not(.outgoing)')
              const mediaEmpty = Boolean(layer?.querySelector('.article-media.article-media-empty'))
              const img = layer?.querySelector('img.hero-photo, img.saga-photo')
              const container = layer?.querySelector('.article-media, .saga-frame__media')
              const frame = layer?.querySelector('.lore-photo-tight-wrap, .photo-figure.lore-photo-figure, .saga-frame__media')
              const listen = document.querySelector('.saga-toolbar-audio')
              const cardEl = layer?.querySelector('section.reading-card')
              const textEl = layer?.querySelector('.article-text, .saga-frame__body')
              const pagerEl = layer?.querySelector('.page-control')
              const bodyText = (textEl?.textContent || '').trim()
              const imgRect = img?.getBoundingClientRect()
              const containerRect = container?.getBoundingClientRect()
              const frameRect = frame?.getBoundingClientRect()
              const listenRect = listen?.getBoundingClientRect()
              const cardRect = cardEl?.getBoundingClientRect()
              const textRect = textEl?.getBoundingClientRect()
              const pagerRect = pagerEl?.getBoundingClientRect()
              const imgStyle = img ? getComputedStyle(img) : null
              const frameStyle = frame ? getComputedStyle(frame) : null
              return {
                mediaEmpty,
                hasImg: Boolean(img),
                complete: Boolean(img?.complete),
                naturalWidth: img?.naturalWidth || 0,
                imgWidth: imgRect?.width || 0,
                imgHeight: imgRect?.height || 0,
                frameWidth: frameRect?.width || 0,
                frameHeight: frameRect?.height || 0,
                containerWidth: containerRect?.width || 0,
                imgObjectFit: imgStyle?.objectFit || '',
                imgRadius: imgStyle?.borderRadius || '',
                frameRadius: frameStyle?.borderRadius || '',
                frameShadow: frameStyle?.boxShadow || '',
                frameBg: frameStyle?.backgroundColor || '',
                scrollWidth: document.documentElement.scrollWidth,
                innerWidth: window.innerWidth,
                listenRight: listenRect?.right || 0,
                listenWidth: listenRect?.width || 0,
                wordCount: bodyText.split(/\s+/).filter(Boolean).length,
                charCount: bodyText.length,
                cardBottom: cardRect?.bottom || 0,
                cardScrollable: Boolean(cardEl && (cardEl.classList.contains('is-scrollable') || cardEl.scrollHeight > cardEl.clientHeight + 2)),
                textBottom: textRect?.bottom || 0,
                textTop: textRect?.top || 0,
                pagerTop: pagerRect?.top || 0,
              }
            })

            const tag = `[${vp.name} story=${s + 1} ${label} p=${p}/${total}]`
            expect(dom.mediaEmpty, `${tag} text-only page forbidden`).toBe(false)
            expect(dom.hasImg, `${tag} missing <img>`).toBe(true)
            expect(dom.complete, `${tag} image not complete`).toBe(true)
            expect(dom.naturalWidth, `${tag} naturalWidth < 400`).toBeGreaterThanOrEqual(400)
            expect(dom.imgObjectFit, `${tag} photo must use object-fit: contain (no cropping)`).toBe('contain')
            expect(Math.abs(dom.frameWidth - dom.imgWidth), `${tag} extra horizontal frame padding (${dom.frameWidth} vs ${dom.imgWidth})`).toBeLessThanOrEqual(2)
            expect(Math.abs(dom.frameHeight - dom.imgHeight), `${tag} extra vertical frame padding (${dom.frameHeight} vs ${dom.imgHeight})`).toBeLessThanOrEqual(2)
            expect(dom.imgRadius, `${tag} img borderRadius != 0px`).toBe('0px')
            expect(dom.frameRadius, `${tag} frame borderRadius != 0px`).toBe('0px')
            expect(dom.frameShadow, `${tag} frame boxShadow != none`).toBe('none')
            expect(dom.frameBg, `${tag} frame background must be transparent (no letterbox bars)`).toBe('rgba(0, 0, 0, 0)')

            expect(dom.scrollWidth, `${tag} horizontal overflow`).toBeLessThanOrEqual(dom.innerWidth)
            expect(dom.listenWidth, `${tag} LISTEN button clipped`).toBeGreaterThan(20)
            expect(dom.listenRight, `${tag} LISTEN button overflows right edge`).toBeLessThanOrEqual(dom.innerWidth)
            expect(dom.wordCount, `${tag} sparse page < 20 words`).toBeGreaterThanOrEqual(20)
            const minChars = p === total ? 160 : 185
            expect(dom.charCount, `${tag} sparse page < ${minChars} chars`).toBeGreaterThanOrEqual(minChars)
            if (dom.cardBottom > 0) {
              expect(dom.cardBottom, `${tag} prose card overlaps pagination`).toBeLessThanOrEqual(dom.pagerTop + 1)
            }
            if (label.startsWith('A') || !dom.cardScrollable) {
              expect(dom.textBottom, `${tag} text overlaps pagination`).toBeLessThanOrEqual(dom.pagerTop + 1)
            }
            const visibleBottom = dom.cardBottom > 0 ? Math.min(dom.textBottom, dom.cardBottom) : dom.textBottom
            const availableBelow = Math.max(1, dom.pagerTop - dom.textTop)
            const fillRatio = (visibleBottom - dom.textTop) / availableBelow
            expect(fillRatio, `${tag} bottom whitespace too large (fillRatio=${fillRatio.toFixed(2)})`).toBeGreaterThanOrEqual(0.30)

            if (p < total) await active.getByRole('button', { name: 'Next page', exact: true }).click()
          }
        }
        if (s + 1 < storiesToCheck) {
          await active.getByRole('button', { name: 'Next story', exact: true }).click().catch(async () => {
            await page.keyboard.press('ArrowDown')
          })
          await waitForStoryReady(page)
        }
      }
    })
  }
})

test('Guest theme changes keep dictionary pronunciation legible at 320px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await waitForStoryReady(page)
  await page.locator('.bottom-nav button', { hasText: 'Profile' }).click()
  await page.locator('.profile-tone-btn').last().click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'night')
  await page.locator('.bottom-nav button', { hasText: 'Read' }).click()
  const tokens = page.locator('[data-story-slot="0"] .word-token')
  for (let i = 0; i < 8; i++) {
    await tokens.nth(i).click()
    const sheet = page.locator('.dictionary-sheet')
    await expect(sheet).toBeVisible()
    await expect(sheet.locator('.dict-status-note')).toHaveCount(0)
    const ipa = sheet.locator('.dict-ipa')
    if (await ipa.count()) {
      await expect(ipa).toHaveCSS('color', 'rgb(196, 191, 182)')
      const badge = sheet.locator('.dict-cefr-badge')
      if (await badge.count()) await expect(badge).toHaveCSS('border-top-width', '0px')
      await sheet.getByRole('button', { name: 'Save meaning', exact: true }).first().click()
      await sheet.locator('.dict-close-btn').click()
      await expect(tokens.nth(i)).toHaveCSS('color', 'rgb(217, 107, 115)')
      await expect(tokens.nth(i)).toHaveCSS('opacity', '1')
      return
    }
    await sheet.locator('.dict-close-btn').click()
  }
  throw Error('No pronunciation available in the first eight words')
})
