import { test, expect } from '@playwright/test'

async function waitForReaderReady(page) {
  await page.waitForSelector('.story-layer:not(.outgoing) .article-text .word-token', { timeout: 20_000 })
  await page.waitForFunction(() => {
    const layer = document.querySelector('.story-layer:not(.outgoing)')
    if (!layer || layer.querySelector('.hero-media-loading')) return false
    const img = layer.querySelector('img.hero-photo')
    return !img || (img.complete && img.naturalWidth > 0)
  }, { timeout: 15_000 }).catch(() => {})
  await page.waitForTimeout(250)
}

async function measureCaptionLossless(page, requiredSubstring = '') {
  return page.evaluate(sub => {
    const cap = document.querySelector('.story-layer:not(.outgoing) .lore-photo-caption')
    if (!cap) return { present: false }
    const cs = getComputedStyle(cap)
    const r = cap.getBoundingClientRect()
    const text = (cap.textContent || '').trim()
    let subVisible = true
    if (sub) {
      const idx = text.indexOf(sub)
      if (idx === -1) {
        subVisible = false
      } else if (cap.firstChild && cap.firstChild.nodeType === Node.TEXT_NODE) {
        const range = document.createRange()
        range.setStart(cap.firstChild, idx)
        range.setEnd(cap.firstChild, idx + sub.length)
        const sr = range.getBoundingClientRect()
        subVisible = sr.width > 0 && sr.height > 0 && sr.right <= window.innerWidth + 1 && sr.right <= r.right + 2
      }
    }
    const isClipped =
      cs.whiteSpace === 'nowrap' ||
      cs.textOverflow === 'ellipsis' ||
      cap.scrollWidth > cap.clientWidth + 2 ||
      cap.scrollHeight > cap.clientHeight + 2 ||
      !subVisible
    return {
      present: true,
      text,
      whiteSpace: cs.whiteSpace,
      textOverflow: cs.textOverflow,
      overflow: cs.overflow,
      scrollWidth: cap.scrollWidth,
      clientWidth: cap.clientWidth,
      scrollHeight: cap.scrollHeight,
      clientHeight: cap.clientHeight,
      subVisible,
      isClipped,
    }
  }, requiredSubstring)
}

test.describe('SAGA Unified App Shell & State-Aware Reader Contract (A1–A5)', () => {
  test('A1 & A2 — Full-bleed seamless shell & 4-tab parity (Read, Words empty/populated, Review, Profile) across Portrait, Landscape & Desktop', async ({ page }) => {
    const viewports = [
      { name: 'portrait-360x800', width: 360, height: 800, expectMode: 'portrait' },
      { name: 'landscape-844x390', width: 844, height: 390, expectMode: 'compact-landscape' },
      { name: 'desktop-1440x900', width: 1440, height: 900, expectMode: 'desktop' },
    ]

    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.goto('/', { waitUntil: 'domcontentloaded' })
      await waitForReaderReady(page)

      const tabSnapshots = {}
      for (const tabLabel of ['Read', 'Words', 'Review', 'Profile']) {
        if (tabLabel !== 'Read') {
          await page.locator('.bottom-nav button', { hasText: tabLabel }).click()
          await page.waitForTimeout(220)
        }
        const m = await page.evaluate(() => {
          const shell = document.querySelector('.app-shell')
          const nav = document.querySelector('.bottom-nav')
          const gesture = document.querySelector('.story-layer:not(.outgoing) .reader-gesture')
          const empty = document.querySelector('.saga-tab-panel .empty')
          const scs = getComputedStyle(shell)
          const gcs = gesture ? getComputedStyle(gesture) : null
          const sr = shell.getBoundingClientRect()
          const nr = nav.getBoundingClientRect()
          const er = empty ? empty.getBoundingClientRect() : null
          return {
            mode: shell.getAttribute('data-reader-mode'),
            activeTab: shell.getAttribute('data-active-tab'),
            shellW: Math.round(sr.width),
            navW: Math.round(nr.width),
            navH: Math.round(nr.height),
            borderLeft: scs.borderLeftWidth,
            borderRight: scs.borderRightWidth,
            gestureRadius: gcs ? gcs.borderTopLeftRadius : '0px',
            gestureBorder: gcs ? gcs.borderTopWidth : '0px',
            emptyCenterX: er ? Math.round(er.left + er.width / 2) : null,
            overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
          }
        })
        tabSnapshots[tabLabel] = m
        expect(m.mode, `${vp.name} ${tabLabel}: data-reader-mode`).toBe(vp.expectMode)
        expect(m.shellW, `${vp.name} ${tabLabel}: full-bleed shell width`).toBeGreaterThanOrEqual(vp.width - 2)
        expect(m.borderLeft, `${vp.name} ${tabLabel}: no left handset rail`).toBe('0px')
        expect(m.borderRight, `${vp.name} ${tabLabel}: no right handset rail`).toBe('0px')
        expect(m.gestureRadius, `${vp.name} ${tabLabel}: no floating rounded box`).toBe('0px')
        expect(m.gestureBorder, `${vp.name} ${tabLabel}: no outer card border`).toBe('0px')
        expect(m.overflowX, `${vp.name} ${tabLabel}: zero horizontal overflow`).toBe(false)
      }

      // All 4 tabs share identical shell & nav dimensions
      for (const tabLabel of ['Words', 'Review', 'Profile']) {
        expect(tabSnapshots[tabLabel].shellW, `${vp.name} ${tabLabel} shellW parity`).toBe(tabSnapshots.Read.shellW)
        expect(tabSnapshots[tabLabel].navW, `${vp.name} ${tabLabel} navW parity`).toBe(tabSnapshots.Read.navW)
      }

      // Words empty state centered on the full usable content plane (PO negative fixture)
      if (vp.expectMode === 'desktop') {
        expect(Math.abs(tabSnapshots.Words.emptyCenterX - vp.width / 2), 'Desktop empty Words centered').toBeLessThanOrEqual(24)
      }
    }

    // Populated Words state on desktop 1440x900
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.locator('.bottom-nav button', { hasText: 'Read' }).click()
    await waitForReaderReady(page)
    await page.locator('.story-layer:not(.outgoing) .article-text .word-token').first().click()
    await page.waitForSelector('.dictionary-sheet', { timeout: 10_000 })
    const saveBtn = page.locator('.dictionary-sheet button').filter({ hasText: /Save/i }).first()
    if (await saveBtn.count()) {
      await saveBtn.click()
      await page.waitForTimeout(200)
    }
    await page.keyboard.press('Escape')
    await page.locator('.bottom-nav button', { hasText: 'Words' }).click()
    await page.waitForTimeout(220)
    const popM = await page.evaluate(() => ({
      shellW: Math.round(document.querySelector('.app-shell').getBoundingClientRect().width),
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
    }))
    expect(popM.shellW).toBeGreaterThanOrEqual(1438)
    expect(popM.overflowX).toBe(false)
  })

  test('A3 — End-card ("That\'s the short version.") & error state span full width and center cleanly on Desktop, Landscape & Portrait', async ({ page, browser }) => {
    for (const vp of [
      { name: 'desktop-1440x900', width: 1440, height: 900 },
      { name: 'landscape-844x390', width: 844, height: 390 },
      { name: 'portrait-360x800', width: 360, height: 800 },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.goto('/', { waitUntil: 'domcontentloaded' })
      await waitForReaderReady(page)

      // Verify normal article page is classified as article-media-text
      const initialKind = await page.locator('.story-layer:not(.outgoing) .page-surface').getAttribute('data-page-kind')
      expect(initialKind, `${vp.name}: article page kind`).toBe('article-media-text')

      // Advance to closing end-card
      for (let i = 0; i < 10; i++) {
        const kind = await page.locator('.story-layer:not(.outgoing) .page-surface').getAttribute('data-page-kind')
        if (kind === 'end-card') break
        await page.locator('.story-layer:not(.outgoing) .page-arrow-next').click()
        await page.waitForTimeout(220)
      }

      const endMetrics = await page.evaluate(() => {
        const surf = document.querySelector('.story-layer:not(.outgoing) .page-surface')
        const end = surf?.querySelector('.story-end')
        const h2 = end?.querySelector('h2')
        const pager = document.querySelector('.story-layer:not(.outgoing) .page-control')
        const sr = surf.getBoundingClientRect()
        const er = end.getBoundingClientRect()
        const pr = pager.getBoundingClientRect()
        return {
          pageKind: surf.getAttribute('data-page-kind'),
          heading: h2?.textContent?.trim() || '',
          surfCenterX: sr.left + sr.width / 2,
          endCenterX: er.left + er.width / 2,
          surfCenterY: sr.top + sr.height / 2,
          endCenterY: er.top + er.height / 2,
          endBottom: er.bottom,
          pagerTop: pr.top,
        }
      })

      expect(endMetrics.pageKind, `${vp.name}: end-card pageKind`).toBe('end-card')
      expect(endMetrics.heading).toContain("That's the short version.")
      expect(Math.abs(endMetrics.endCenterX - endMetrics.surfCenterX), `${vp.name}: end-card horizontally centered`).toBeLessThanOrEqual(24)
      expect(Math.abs(endMetrics.endCenterY - endMetrics.surfCenterY), `${vp.name}: end-card vertically centered`).toBeLessThanOrEqual(48)
      expect(endMetrics.endBottom, `${vp.name}: end-card above pager`).toBeLessThanOrEqual(endMetrics.pagerTop + 2)
    }

    // Error state classification & centering when catalog fails to load in a fresh context
    const errCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const errPage = await errCtx.newPage()
    await errPage.route('**/wiki-reader/**', route => route.abort())
    await errPage.goto('/', { waitUntil: 'domcontentloaded' })
    await errPage.waitForSelector('.feed-empty[data-page-kind="error"]', { timeout: 15_000 })
    const errM = await errPage.evaluate(() => {
      const el = document.querySelector('.feed-empty[data-page-kind="error"]')
      const r = el.getBoundingClientRect()
      return {
        centerX: r.left + r.width / 2,
        hasRetry: Boolean(el.querySelector('button')),
      }
    })
    expect(Math.abs(errM.centerX - 720)).toBeLessThanOrEqual(24)
    expect(errM.hasRetry).toBe(true)
    await errCtx.close()
  })

  test('A4 & A5 — Lossless Renaissance caption ("Botticelli") at 360x800 + negative clipping fixture', async ({ page }) => {
    const renaissanceCaption = 'Portrait of a Young Woman by Sandro Botticelli'

    await page.setViewportSize({ width: 360, height: 800 })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await waitForReaderReady(page)

    // Inject the exact Botticelli caption and measure synchronously before background preload re-renders
    const good = await page.evaluate(cap => {
      const layer = document.querySelector('.story-layer:not(.outgoing)')
      const capEl = layer.querySelector('.lore-photo-caption')
      if (!capEl) return { present: false }
      capEl.textContent = cap
      void capEl.offsetHeight
      const cs = getComputedStyle(capEl)
      const r = capEl.getBoundingClientRect()
      const idx = cap.indexOf('Botticelli')
      let subVisible = false
      if (idx !== -1 && capEl.firstChild?.nodeType === Node.TEXT_NODE) {
        const range = document.createRange()
        range.setStart(capEl.firstChild, idx)
        range.setEnd(capEl.firstChild, idx + 'Botticelli'.length)
        const sr = range.getBoundingClientRect()
        subVisible = sr.width > 0 && sr.height > 0 && sr.right <= window.innerWidth + 1 && sr.right <= r.right + 2
      }
      return {
        present: true,
        text: capEl.textContent.trim(),
        whiteSpace: cs.whiteSpace,
        textOverflow: cs.textOverflow,
        subVisible,
        isClipped: cs.whiteSpace === 'nowrap' || cs.textOverflow === 'ellipsis' || capEl.scrollWidth > capEl.clientWidth + 2 || capEl.scrollHeight > capEl.clientHeight + 2 || !subVisible,
      }
    }, renaissanceCaption)
    expect(good.present).toBe(true)
    expect(good.text).toBe(renaissanceCaption)
    expect(good.whiteSpace).not.toBe('nowrap')
    expect(good.textOverflow).not.toBe('ellipsis')
    expect(good.subVisible, '"Botticelli" must be pixel-visible at 360x800').toBe(true)
    expect(good.isClipped, 'Caption must not be clipped').toBe(false)

    // Negative fixture: force nowrap + ellipsis clipping and prove our validator catches it
    await page.evaluate(cap => {
      const capEl = document.querySelector('.story-layer:not(.outgoing) .lore-photo-caption')
      capEl.textContent = cap
      capEl.style.whiteSpace = 'nowrap'
      capEl.style.overflow = 'hidden'
      capEl.style.textOverflow = 'ellipsis'
      capEl.style.maxWidth = '140px'
    }, renaissanceCaption)
    const bad = await measureCaptionLossless(page, 'Botticelli')
    expect(bad.isClipped, 'Negative fixture MUST detect clipped caption').toBe(true)
  })

  test('A5 — Continuous viewport & breakpoint +/-1 sweep (320..1920 + scroll-fallback)', async ({ page }) => {
    const errors = []
    page.on('pageerror', e => errors.push(String(e)))
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await waitForReaderReady(page)

    const cases = [
      [320, 568, 'portrait'],
      [360, 800, 'portrait'],
      [375, 667, 'portrait'],
      [390, 655, 'portrait'],
      [414, 736, 'portrait'],
      [430, 932, 'portrait'],
      [575, 560, 'portrait'],
      [599, 450, 'portrait'],
      [600, 450, 'compact-landscape'],
      [667, 375, 'compact-landscape'],
      [768, 1024, 'portrait'],
      [820, 1180, 'portrait'],
      [844, 390, 'compact-landscape'],
      [932, 430, 'compact-landscape'],
      [959, 700, 'portrait'],
      [960, 521, 'desktop'],
      [1024, 768, 'desktop'],
      [1280, 800, 'desktop'],
      [1366, 768, 'desktop'],
      [1440, 900, 'desktop'],
      [1920, 1080, 'desktop'],
      [640, 300, 'scroll-fallback'],
    ]

    for (const [w, h, expectMode] of cases) {
      await page.setViewportSize({ width: w, height: h })
      await expect(page.locator('.app-shell'), `${w}x${h}: mode`).toHaveAttribute('data-reader-mode', expectMode, { timeout: 3000 })
      const m = await page.evaluate(() => {
        const surf = document.querySelector('.story-layer:not(.outgoing) .page-surface')
        return {
          overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
          surfOverflowX: surf ? surf.scrollWidth > surf.clientWidth + 1 : false,
          hasPager: Boolean(document.querySelector('.story-layer:not(.outgoing) .page-control')),
        }
      })
      expect(m.overflowX, `${w}x${h}: overflowX`).toBe(false)
      expect(m.surfOverflowX, `${w}x${h}: page-surface horizontal overflow`).toBe(false)
      expect(m.hasPager, `${w}x${h}: pager visible`).toBe(true)
    }
    expect(errors).toEqual([])
  })

  test('A5 — 320x568 dense C uses unified .page-surface scroll, >=150px media height, proportionate zoom icon, title spacing & <=2px pager drift', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await waitForReaderReady(page)
    await page.locator('.story-layer:not(.outgoing) button[role="radio"][aria-label="Level C (C1-C2 Advanced)"]').click()
    await waitForReaderReady(page)

    const measure = () => page.evaluate(() => {
      const layer = document.querySelector('.story-layer:not(.outgoing)')
      const topbar = layer?.querySelector('.lore-reader-topbar')
      const h1 = layer?.querySelector('.post-head h1')
      const surf = layer?.querySelector('.page-surface')
      const card = layer?.querySelector('.reading-card')
      const img = layer?.querySelector('img.hero-photo')
      const zoom = layer?.querySelector('.lore-photo-zoom-trigger')
      const pager = layer?.querySelector('.page-control')
      return {
        titleGap: topbar && h1 ? +(h1.getBoundingClientRect().top - topbar.getBoundingClientRect().bottom).toFixed(1) : 0,
        imgH: img ? Math.round(img.getBoundingClientRect().height) : 0,
        zoomW: zoom ? Math.round(zoom.getBoundingClientRect().width) : 0,
        surfOverflowY: surf ? getComputedStyle(surf).overflowY : '',
        surfBottom: surf ? Math.round(surf.getBoundingClientRect().bottom) : 0,
        cardNestedScroll: Boolean(card && card.scrollHeight > card.clientHeight + 2 && getComputedStyle(card).overflowY === 'auto'),
        pagerTop: pager ? Math.round(pager.getBoundingClientRect().top) : 0,
        overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      }
    })

    const p1 = await measure()
    expect(p1.titleGap, 'Title must breathe below topbar hairline (>=6px)').toBeGreaterThanOrEqual(6)
    expect(p1.imgH, '320x568 dense C photo must not be crushed to thumbnail (>=150px)').toBeGreaterThanOrEqual(150)
    expect(p1.zoomW, 'Zoom badge must be restrained (<=24px visual width)').toBeLessThanOrEqual(24)
    expect(p1.surfOverflowY, 'Unified .page-surface must own vertical scroll').toBe('auto')
    expect(p1.surfBottom, 'Scroll surface must sit above pager').toBeLessThanOrEqual(p1.pagerTop + 1)
    expect(p1.cardNestedScroll, 'No nested reading-card scroll').toBe(false)
    expect(p1.overflowX).toBe(false)

    // Verify lightbox trigger still works cleanly on click
    await page.locator('.story-layer:not(.outgoing) .lore-photo-zoom-trigger').click()
    await expect(page.locator('.lore-lightbox[role="dialog"]')).toBeVisible({ timeout: 5000 })
    const close = page.getByRole('button', { name: 'Close enlarged photograph' })
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Tab')
    await expect(close).toBeFocused()
    await expect(page.locator('.story-layer:not(.outgoing) .page-control')).toHaveAttribute('data-page-num', '1')
    await page.keyboard.press('Escape')
    await expect(page.locator('.lore-lightbox')).toHaveCount(0)
    await expect(page.locator('.story-layer:not(.outgoing) .lore-photo-zoom-trigger')).toBeFocused()

    await page.locator('.story-layer:not(.outgoing) .page-arrow-next').click()
    await waitForReaderReady(page)
    const p2 = await measure()
    expect(Math.abs(p2.pagerTop - p1.pagerTop), '320x568 p1->p2 pager drift <= 2px').toBeLessThanOrEqual(2)

    await page.locator('.story-layer:not(.outgoing) .page-arrow-prev').click()
    await waitForReaderReady(page)
    const p1Back = await measure()
    expect(Math.abs(p1Back.pagerTop - p2.pagerTop), '320x568 p2->p1 pager drift <= 2px').toBeLessThanOrEqual(2)
  })
})
