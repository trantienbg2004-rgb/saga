import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'

const ALL_VIEWPORTS = [
  { name: '320x460', width: 320, height: 460, twoCol: false },
  { name: '375x553', width: 375, height: 553, twoCol: false },
  { name: '414x620', width: 414, height: 620, twoCol: false },
  { name: '390x664', width: 390, height: 664, twoCol: false },
  { name: '430x740', width: 430, height: 740, twoCol: false },
  { name: '320x568', width: 320, height: 568, twoCol: false },
  { name: '360x800', width: 360, height: 800, twoCol: false },
  { name: '390x844', width: 390, height: 844, twoCol: false },
  { name: '414x736', width: 414, height: 736, twoCol: false },
  { name: '430x932', width: 430, height: 932, twoCol: false },
  { name: '844x390', width: 844, height: 390, twoCol: true },
  { name: '768x1024', width: 768, height: 1024, twoCol: false },
  { name: '1440x900', width: 1440, height: 900, twoCol: true },
]

const WEBKIT_PORTRAIT_NAMES = new Set([
  '320x460', '375x553', '414x620', '390x664', '430x740',
  '320x568', '390x844', '414x736', '430x932',
])

const LEVELS = [
  { key: 'A1-A2', aria: 'Level A (A1-A2 Beginner)' },
  { key: 'B1-B2', aria: 'Level B (B1-B2 Intermediate)' },
  { key: 'C1-C2', aria: 'Level C (C1-C2 Advanced)' },
]

function loadCatalogCount() {
  const manifest = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'public', 'wiki-reader', 'manifest.json'), 'utf8'))
  return Number(manifest.total || 14)
}

async function blockAuthRequests(ctx) {
  await ctx.route('**/*', (route) => {
    const u = route.request().url()
    if (u.includes('firebase') || u.includes('identitytoolkit') || u.includes('securetoken') || u.includes('accounts.google.com')) {
      return route.abort()
    }
    return route.continue()
  })
}

async function waitForStoryAndImage(page) {
  await page.waitForSelector('.story-layer:not(.outgoing) .article-text .word-token', { timeout: 20_000 })
  await page.waitForFunction(() => {
    const img = document.querySelector('.story-layer:not(.outgoing) img.hero-photo')
    return !img || (img.complete && img.naturalWidth > 0)
  }, { timeout: 15_000 }).catch(() => {})
  await page.waitForTimeout(120)
}

async function measureActivePage(page, twoCol) {
  return page.evaluate((isTwoCol) => {
    const vw = window.innerWidth
    const layer = document.querySelector('.story-layer:not(.outgoing)')
    const surf = layer?.querySelector('.page-surface')
    const h1 = layer?.querySelector('.post-head h1')
    const media = layer?.querySelector('.article-media:not(.article-media-empty)')
    const img = layer?.querySelector('img.hero-photo')
    const cap = layer?.querySelector('.article-media .lore-photo-caption')
    const card = layer?.querySelector('.reading-card')
    const text = layer?.querySelector('.reading-card .article-text')
    const pager = layer?.querySelector('.page-control')
    const nav = document.querySelector('.bottom-nav')
    const words = layer?.querySelectorAll('.reading-card .word-token')
    const lastWord = words && words.length ? words[words.length - 1] : null

    const sr = surf?.getBoundingClientRect()
    const mr = media?.getBoundingClientRect()
    const ir = img?.getBoundingClientRect()
    const pr = pager?.getBoundingClientRect()
    const nr = nav?.getBoundingClientRect()

    const stageSymDelta = sr ? Math.abs(sr.left - (vw - sr.right)) : 0
    const imgReady = Boolean(img && img.complete && img.naturalWidth > 0 && ir && ir.width > 0)
    const imgTargetCenter = isTwoCol && mr ? (mr.left + mr.width / 2) : vw / 2
    const imgCenterDelta = imgReady ? Math.abs((ir.left + ir.width / 2) - imgTargetCenter) : null

    const activeDots = layer?.querySelectorAll('.page-control .dots span.active') || []
    const lastWordBottom = lastWord ? lastWord.getBoundingClientRect().bottom : 0
    const pagerTop = pr?.top || 0
    const topbar = layer?.querySelector('.lore-reader-topbar')
    const topbarRect = topbar?.getBoundingClientRect()
    const h1Rect = h1?.getBoundingClientRect()
    const cr = cap?.getBoundingClientRect()
    const tr = text?.getBoundingClientRect()
    const tightWrap = layer?.querySelector('.lore-photo-tight-wrap')
    const imgCs = img ? getComputedStyle(img) : null
    const wrapCs = tightWrap ? getComputedStyle(tightWrap) : null
    const naturalRatio = imgReady ? img.naturalWidth / img.naturalHeight : 0
    const renderedRatio = imgReady && ir.height ? ir.width / ir.height : 0

    return {
      vw,
      layoutFit: document.querySelector('.app-shell')?.getAttribute('data-layout-fit') || 'fit',
      horizOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      surfaceScrollOverflow: surf ? surf.scrollHeight - surf.clientHeight : 0,
      bottomClearance: lastWordBottom && pagerTop ? pagerTop - lastWordBottom : 99,
      stageSymDelta,
      imgReady,
      imgH: ir ? ir.height : 0,
      imgBottom: ir ? ir.bottom : 0,
      imgIsPortrait: imgReady ? img.naturalHeight > img.naturalWidth : false,
      imgCenterDelta,
      aspectDelta: imgReady ? Math.abs(renderedRatio - naturalRatio) : 0,
      imgOutlineW: imgCs?.outlineWidth || '0px',
      imgOutlineStyle: imgCs?.outlineStyle || 'none',
      wrapOutlineW: wrapCs?.outlineWidth || '0px',
      wrapOutlineStyle: wrapCs?.outlineStyle || 'none',
      imgBorderTopW: imgCs?.borderTopWidth || '0px',
      imgBoxShadow: imgCs?.boxShadow || 'none',
      wrapBoxShadow: wrapCs?.boxShadow || 'none',
      topPad: topbarRect && h1Rect ? h1Rect.top - topbarRect.bottom : 0,
      titleGap: h1Rect && ir ? ir.top - h1Rect.bottom : 0,
      capTop: cr ? cr.top : 0,
      capToTextGap: cr && tr ? tr.top - cr.bottom : 0,
      h1FontPx: h1 ? parseFloat(getComputedStyle(h1).fontSize) : 0,
      h1LinePx: h1 ? parseFloat(getComputedStyle(h1).lineHeight) : 0,
      bodyFontPx: text ? parseFloat(getComputedStyle(text).fontSize) : 0,
      bodyLinePx: text ? parseFloat(getComputedStyle(text).lineHeight) : 0,
      capFontPx: cap ? parseFloat(getComputedStyle(cap).fontSize) : 0,
      capLinePx: cap ? parseFloat(getComputedStyle(cap).lineHeight) : 0,
      surfBottom: sr?.bottom || 0,
      pagerTop,
      pagerBottom: pr?.bottom || 0,
      navTop: nr?.top || window.innerHeight,
      isTwoColLayout: isTwoCol,
      activeDotCount: activeDots.length,
      cardOverflowX: card ? card.scrollWidth - card.clientWidth : 0,
    }
  }, twoCol)
}

test.describe('Reader Responsive Geometry & Cross-Browser Invariants', () => {
  test('13-viewport (Chromium) / 9-portrait (WebKit) symmetry, photo centering, end-card dot & A/B/C invariance', async ({ browser }, testInfo) => {
    test.setTimeout(240_000)
    const isWebKit = testInfo.project.name === 'webkit-geometry'
    const viewports = isWebKit
      ? ALL_VIEWPORTS.filter((v) => WEBKIT_PORTRAIT_NAMES.has(v.name))
      : ALL_VIEWPORTS

    const bodyFontsByViewport = {}

    for (const vp of viewports) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } })
      await blockAuthRequests(ctx)
      const page = await ctx.newPage()
      await page.goto('/', { waitUntil: 'domcontentloaded' })
      await waitForStoryAndImage(page)

      const levelMetrics = []
      for (const lv of LEVELS) {
        await page.locator(`.story-layer:not(.outgoing) button[role="radio"][aria-label="${lv.aria}"]`).click()
        await page.waitForTimeout(80)
        const m = await measureActivePage(page, vp.twoCol)
        levelMetrics.push(m)
        expect(m.horizOverflow, `${vp.name} ${lv.key}: horizontal overflow`).toBeLessThanOrEqual(1)
        expect(m.stageSymDelta, `${vp.name} ${lv.key}: stage horizontal symmetry`).toBeLessThanOrEqual(2)
        expect(m.activeDotCount, `${vp.name} ${lv.key}: exactly 1 active dot`).toBe(1)
        expect(m.surfBottom, `${vp.name} ${lv.key}: surface does not overlap pager`).toBeLessThanOrEqual(m.pagerTop + 2)
        if (!vp.twoCol) {
          expect(m.pagerBottom, `${vp.name} ${lv.key}: pager does not overlap bottom nav`).toBeLessThanOrEqual(m.navTop + 2)
          if (m.layoutFit === 'too-short') {
            expect(m.bodyFontPx, `${vp.name} ${lv.key}: too-short keeps >=15px readable font`).toBeGreaterThanOrEqual(15)
            expect(m.bodyLinePx / m.bodyFontPx, `${vp.name} ${lv.key}: too-short keeps >=1.45 line-height`).toBeGreaterThanOrEqual(1.445)
            if (m.imgReady) expect(m.imgH, `${vp.name} ${lv.key}: too-short keeps >=96px photo`).toBeGreaterThanOrEqual(96)
            const reachable = await page.evaluate(() => {
              const s = document.querySelector('.story-layer:not(.outgoing) .page-surface')
              const p = document.querySelector('.story-layer:not(.outgoing) .page-control')
              const ws = document.querySelectorAll('.story-layer:not(.outgoing) .reading-card .word-token')
              const lw = ws[ws.length - 1]
              if (!s || !p || !lw) return true
              s.scrollTop = s.scrollHeight
              return lw.getBoundingClientRect().bottom <= p.getBoundingClientRect().top + 2
            })
            expect(reachable, `${vp.name} ${lv.key}: last word reachable by scroll on too-short screen`).toBe(true)
          } else {
            expect(m.surfaceScrollOverflow, `${vp.name} ${lv.key}: zero-scroll fit`).toBeLessThanOrEqual(2)
            expect(m.bottomClearance, `${vp.name} ${lv.key}: bottom clearance >= 8px`).toBeGreaterThanOrEqual(8)
          }
        }
        if (m.imgReady) {
          expect(m.imgCenterDelta, `${vp.name} ${lv.key}: image centered`).toBeLessThanOrEqual(1)
          expect(m.aspectDelta, `${vp.name} ${lv.key}: image aspect ratio intact`).toBeLessThanOrEqual(0.03)
          expect(m.imgOutlineW === '0px' || m.imgOutlineStyle === 'none', `${vp.name} ${lv.key}: no image outline`).toBe(true)
          expect(m.wrapOutlineW === '0px' || m.wrapOutlineStyle === 'none', `${vp.name} ${lv.key}: no wrap outline`).toBe(true)
          expect(m.imgBorderTopW, `${vp.name} ${lv.key}: no image border`).toBe('0px')
          expect(m.imgBoxShadow, `${vp.name} ${lv.key}: no image shadow`).toBe('none')
          expect(m.wrapBoxShadow, `${vp.name} ${lv.key}: no wrap shadow`).toBe('none')
        }
      }

      const [mA, mB, mC] = levelMetrics
      expect(Math.abs(mA.bodyFontPx - mB.bodyFontPx), `${vp.name} A/B body font delta`).toBeLessThanOrEqual(0.01)
      expect(Math.abs(mB.bodyFontPx - mC.bodyFontPx), `${vp.name} B/C body font delta`).toBeLessThanOrEqual(0.01)
      expect(Math.abs(mA.bodyLinePx - mB.bodyLinePx), `${vp.name} A/B body lh delta`).toBeLessThanOrEqual(0.01)
      expect(Math.abs(mA.h1FontPx - mB.h1FontPx), `${vp.name} A/B h1 font delta`).toBeLessThanOrEqual(0.01)
      bodyFontsByViewport[vp.name] = mA.bodyFontPx

      // Check decoded portrait & landscape photo centering
      let checkedAny = mA.imgReady
      for (let s = 0; s < 14 && !checkedAny; s++) {
        await page.evaluate(() => document.activeElement?.blur?.())
        await page.keyboard.press('ArrowDown')
        await page.waitForTimeout(200)
        await waitForStoryAndImage(page)
        const ms = await measureActivePage(page, vp.twoCol)
        if (ms.imgReady) {
          expect(ms.imgCenterDelta, `${vp.name} story#${s}: image centered`).toBeLessThanOrEqual(1)
          checkedAny = true
        }
      }
      expect(checkedAny, `${vp.name}: at least one decoded image checked`).toBe(true)

      // End-card centering + last active dot
      for (let i = 0; i < 15; i++) {
        if ((await page.locator('.story-layer:not(.outgoing) .story-end').count()) > 0) break
        await page.locator('.story-layer:not(.outgoing) .page-arrow-next').click()
        await page.waitForTimeout(70)
      }
      await page.waitForTimeout(100)

      const endMetrics = await page.evaluate(() => {
        const vw = window.innerWidth
        const end = document.querySelector('.story-layer:not(.outgoing) .story-end')
        const pager = document.querySelector('.story-layer:not(.outgoing) .page-control')
        const er = end?.getBoundingClientRect()
        const pr = pager?.getBoundingClientRect()
        const activeDots = document.querySelectorAll('.story-layer:not(.outgoing) .page-control .dots span.active')
        const allDots = document.querySelectorAll('.story-layer:not(.outgoing) .page-control .dots span')
        return {
          present: Boolean(end),
          endCenterDelta: er ? Math.abs((er.left + er.width / 2) - vw / 2) : 999,
          overlapsPager: er && pr ? er.bottom > pr.top + 2 : false,
          activeDotCount: activeDots.length,
          isLastDotActive: allDots.length > 0 && allDots[allDots.length - 1].classList.contains('active'),
        }
      })

      expect(endMetrics.present, `${vp.name}: end-card reached`).toBe(true)
      expect(endMetrics.endCenterDelta, `${vp.name}: end-card centered`).toBeLessThanOrEqual(1)
      expect(endMetrics.overlapsPager, `${vp.name}: end-card does not overlap pager`).toBe(false)
      expect(endMetrics.activeDotCount, `${vp.name}: end-card has 1 active dot`).toBe(1)
      expect(endMetrics.isLastDotActive, `${vp.name}: end-card highlights last dot`).toBe(true)

      await ctx.close()
    }

    if (bodyFontsByViewport['320x568'] && bodyFontsByViewport['414x736']) {
      expect(bodyFontsByViewport['414x736']).toBeGreaterThan(bodyFontsByViewport['320x568'] + 2)
    }
    if (bodyFontsByViewport['320x568'] && bodyFontsByViewport['430x932']) {
      expect(bodyFontsByViewport['430x932']).toBeGreaterThan(bodyFontsByViewport['320x568'] + 2)
    }
  })

  const PORTRAIT_ZERO_SCROLL_VIEWPORTS = ALL_VIEWPORTS.filter((v) => !v.twoCol && v.name !== '320x460')
  const WEBKIT_ZERO_SCROLL_NAMES = new Set(['320x568', '375x553', '414x620', '390x844'])

  for (const vp of PORTRAIT_ZERO_SCROLL_VIEWPORTS) {
    test(`Zero-Scroll Fit [${vp.name}]: 231/231 pages fit with >=8px bottom clearance`, async ({ browser }, testInfo) => {
      test.skip(testInfo.project.name === 'webkit-geometry' && !WEBKIT_ZERO_SCROLL_NAMES.has(vp.name), 'WebKit runs critical Safari heights')
      const totalStories = loadCatalogCount()
      test.setTimeout(Math.max(180_000, totalStories * 15_000))
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } })
      await blockAuthRequests(ctx)
      const page = await ctx.newPage()
      await page.goto('/', { waitUntil: 'domcontentloaded' })
      await waitForStoryAndImage(page)

      const seenTitles = new Set()
      let checkedPages = 0
      const failures = []

      for (let s = 0; s < totalStories + 2 && seenTitles.size < totalStories; s++) {
        const title = (await page.locator('.story-layer:not(.outgoing) .post-head h1').first().textContent() || '').replace(/\s+/g, ' ').trim()
        if (title && !seenTitles.has(title)) {
          seenTitles.add(title)
          for (const lv of LEVELS) {
            await page.locator(`.story-layer:not(.outgoing) button[role="radio"][aria-label="${lv.aria}"]`).click()
            await page.waitForTimeout(80)
            for (let b = 0; b < 8; b++) {
              const pNum = Number(await page.locator('.story-layer:not(.outgoing) .page-control').getAttribute('data-page-num') || '1')
              if (pNum <= 1) break
              await page.locator('.story-layer:not(.outgoing) .page-arrow-prev').click()
              await page.waitForTimeout(60)
            }
            const pTotal = Number(await page.locator('.story-layer:not(.outgoing) .page-control').getAttribute('data-page-total') || '0')
            for (let p = 1; p <= pTotal; p++) {
              if (p > 1) {
                await page.locator('.story-layer:not(.outgoing) .page-arrow-next').click()
                await page.waitForFunction(
                  (targetP) => Number(document.querySelector('.story-layer:not(.outgoing) .page-control')?.getAttribute('data-page-num') || '0') === targetP,
                  p,
                  { timeout: 10_000 }
                )
                await page.waitForTimeout(50)
              }
              const m = await page.evaluate(() => {
                const layer = document.querySelector('.story-layer:not(.outgoing)')
                const surf = layer?.querySelector('.page-surface')
                const pager = layer?.querySelector('.page-control')
                const words = layer?.querySelectorAll('.reading-card .word-token')
                const lastWord = words && words.length ? words[words.length - 1] : null
                const pr = pager?.getBoundingClientRect()
                const lastWordBottom = lastWord ? lastWord.getBoundingClientRect().bottom : 0
                return {
                  scrollOverflow: surf ? surf.scrollHeight - surf.clientHeight : 999,
                  clearance: lastWordBottom && pr ? pr.top - lastWordBottom : -99,
                }
              })
              checkedPages++
              if (m.scrollOverflow > 2) {
                failures.push(`${vp.name}|${title}|${lv.key}|p${p}: scrollOverflow=${m.scrollOverflow}`)
              }
              if (m.clearance < 8) {
                failures.push(`${vp.name}|${title}|${lv.key}|p${p}: clearance=${m.clearance.toFixed(1)}<8`)
              }
            }
          }
        }
        await page.evaluate(() => document.activeElement?.blur?.())
        await page.keyboard.press('ArrowDown')
        await page.waitForFunction(
          (prev) => {
            const el = document.querySelector('.story-layer:not(.outgoing) .post-head h1')
            return el && el.textContent.replace(/\s+/g, ' ').trim() !== prev
          },
          title,
          { timeout: 5000 }
        ).catch(() => {})
      }

      await ctx.close()
      expect(seenTitles.size, `${vp.name}: audited all ${totalStories} stories`).toBe(totalStories)
      expect(checkedPages, `${vp.name}: checked all 231 pages`).toBeGreaterThanOrEqual(231)
      expect(failures, `${vp.name} zero-scroll/clearance failures`).toEqual([])
    })
  }

  test('Phone width sweep (320, 360, 375, 390, 414, 430, 480px) maintains symmetry and zero overflow', async ({ page }) => {
    const widths = [320, 360, 375, 390, 414, 430, 480]
    await page.setViewportSize({ width: 320, height: 736 })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await waitForStoryAndImage(page)

    for (const w of widths) {
      await page.setViewportSize({ width: w, height: 736 })
      await page.waitForTimeout(150)
      const m = await measureActivePage(page, false)
      expect(m.horizOverflow, `sweep ${w}px: zero horizontal overflow`).toBeLessThanOrEqual(1)
      expect(m.stageSymDelta, `sweep ${w}px: stage symmetry <= 2px`).toBeLessThanOrEqual(2)
      if (m.imgReady) {
        expect(m.imgCenterDelta, `sweep ${w}px: image centered <= 1px`).toBeLessThanOrEqual(1)
      }
    }
  })

  test('Same-width height continuity sweep (390px x 600..900px) has zero abrupt breakpoint jumps', async ({ page }) => {
    const heights = [600, 640, 680, 681, 720, 760, 761, 800, 844, 900]
    await page.setViewportSize({ width: 390, height: 600 })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await waitForStoryAndImage(page)

    const samples = {}
    for (const h of heights) {
      await page.setViewportSize({ width: 390, height: h })
      await page.waitForTimeout(120)
      const m = await measureActivePage(page, false)
      samples[h] = m
      expect(m.horizOverflow, `390x${h}: horizontal overflow`).toBeLessThanOrEqual(1)
      expect(m.surfaceScrollOverflow, `390x${h}: zero-scroll fit`).toBeLessThanOrEqual(2)
      expect(m.bottomClearance, `390x${h}: clearance >= 8`).toBeGreaterThanOrEqual(8)
    }

    for (const [h1, h2] of [[680, 681], [760, 761]]) {
      const a = samples[h1]
      const b = samples[h2]
      expect(Math.abs(b.bodyFontPx - a.bodyFontPx), `390x${h1}->${h2} body jump`).toBeLessThanOrEqual(0.1)
      expect(Math.abs(b.h1FontPx - a.h1FontPx), `390x${h1}->${h2} h1 jump`).toBeLessThanOrEqual(0.2)
      expect(Math.abs(b.imgH - a.imgH), `390x${h1}->${h2} imgH jump`).toBeLessThanOrEqual(3)
      expect(Math.abs(b.bottomClearance - a.bottomClearance), `390x${h1}->${h2} clearance jump`).toBeLessThanOrEqual(4)
    }
  })

  test('Visual integrity, anti-fake-whitespace & boundary aspect ratios (portrait 2:3, landscape 16:9, square 1:1, 44c headline, 285c body)', async ({ page }) => {
    const svg = (w, h, color) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="100%" height="100%" fill="${color}"/></svg>`
    await page.route('https://upload.wikimedia.org/wikipedia/commons/saga-adapt-*.jpg', async (route) => {
      const u = route.request().url()
      const body = u.includes('portrait') ? svg(800, 1200, '#5a4a3a') : u.includes('landscape') ? svg(1200, 675, '#3b5249') : svg(900, 900, '#4f445c')
      await route.fulfill({ status: 200, contentType: 'image/svg+xml', body })
    })
    const prov = {
      credit: 'SAGA Fixture',
      license: 'CC BY-SA 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
      imageAttribution: 'SAGA Fixture (CC BY-SA 4.0)',
      imagePageUrl: 'https://commons.wikimedia.org/wiki/File:AdaptFixture.jpg',
      sourceImageUrl: 'https://en.wikipedia.org/wiki/Renaissance',
      originType: 'wikimedia-commons',
    }
    const maxHeadline = 'Exploring Ancient Mountain Trade Routes Here' // 44c boundary
    const maxBody = 'Careful archival records show how coastal towns rebuilt stone harbors after winter storms. Engineers measured tides each morning, strengthened wooden docks with iron bolts, and kept safe sea lanes open for merchants carrying grain, timber, salt, and tools.' // ~258c
    const makePages = () => [
      { text: maxBody, image: 'https://upload.wikimedia.org/wikipedia/commons/saga-adapt-portrait.jpg', caption: 'Portrait archival stone harbor gate', imageWidth: 800, imageHeight: 1200, imageProvenance: prov },
      { text: maxBody, image: 'https://upload.wikimedia.org/wikipedia/commons/saga-adapt-landscape.jpg', caption: 'Wide landscape coastal survey view', imageWidth: 1200, imageHeight: 675, imageProvenance: prov },
      { text: maxBody, image: 'https://upload.wikimedia.org/wikipedia/commons/saga-adapt-square.jpg', caption: 'Square harbor map detail', imageWidth: 900, imageHeight: 900, imageProvenance: prov },
      { text: maxBody, image: 'https://upload.wikimedia.org/wikipedia/commons/saga-adapt-square.jpg', caption: 'Fourth archival harbor stone view', imageWidth: 900, imageHeight: 900, imageProvenance: prov },
    ]
    const story = {
      id: 'saga-wiki:999888',
      title: maxHeadline,
      sourceTitle: 'Adaptive Boundary Fixture',
      sourceUrl: 'https://en.wikipedia.org/wiki/Renaissance',
      sourceName: 'English Wikipedia',
      publisher: 'Wikipedia contributors',
      sourcePageId: 999888,
      sourceRevisionId: 1388604401,
      sourceRevisionUrl: 'https://en.wikipedia.org/w/index.php?oldid=1388604401',
      sourceRetrievedAt: '2026-12-10T00:00:00.000Z',
      contentType: 'wiki',
      readingKind: 'full',
      editorialVersion: 2,
      readerLayoutVersion: 4,
      cardFloorVersion: 2,
      editorialProfile: 'lore-cards-v3',
      category: 'History & Geography',
      publishedAt: '2026-12-10T00:00:00.000Z',
      license: 'CC BY-SA 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
      attribution: 'Adapted from English Wikipedia.',
      levelVariants: {
        'A1-A2': { headline: maxHeadline, pages: makePages() },
        'B1-B2': { headline: maxHeadline, pages: makePages() },
        'C1-C2': { headline: maxHeadline, pages: makePages() },
      },
      pages: makePages(),
      glossary: {},
    }
    await page.route('**/wiki-reader/manifest.json*', r => r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        feedType: 'wiki',
        editorialVersion: 2,
        ready: true,
        targetStories: 200,
        targetPerTopic: 15,
        targetMet: false,
        total: 1,
        chunks: 1,
        withVerifiedPhoto: 1,
        verifiedImageCount: 4,
        byTopic: { 'History & Geography': 1 },
        archives: [],
        contentHash: 'adapt0000002',
        catalogIndex: 'catalog-index-000000000002.json',
        catalogIndexVersion: 3,
        updatedAt: '2099-01-01T00:00:00.000Z',
      }),
    }))
    await page.route('**/wiki-reader/catalog-index-000000000002.json*', r => r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ version: 3, contentHash: 'adapt0000002', total: 1, entries: [{ id: story.sourceUrl, sourcePageId: story.sourcePageId, shard: '0000', category: story.category, publisher: story.publisher, publishedAt: story.publishedAt, contentType: 'wiki', title: story.title }] }),
    }))
    await page.route('**/wiki-reader/0000.json*', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([story]) }))

    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await waitForStoryAndImage(page)

    for (const [vpW, vpH] of [[320, 568], [390, 844], [430, 932]]) {
      await page.setViewportSize({ width: vpW, height: vpH })
      for (const lv of LEVELS) {
        await page.locator(`.story-layer:not(.outgoing) button[role="radio"][aria-label="${lv.aria}"]`).click()
        await page.waitForTimeout(100)
        while (Number(await page.locator('.story-layer:not(.outgoing) .page-control').getAttribute('data-page-num') || '1') > 1) {
          await page.locator('.story-layer:not(.outgoing) .page-arrow-prev').click()
          await page.waitForTimeout(60)
        }
        for (let p = 1; p <= 3; p++) {
          if (p > 1) {
            await page.locator('.story-layer:not(.outgoing) .page-arrow-next').click()
            await waitForStoryAndImage(page)
          }
          const m = await measureActivePage(page, false)
          const renderedWords = await page.evaluate(() => [...document.querySelectorAll('.story-layer:not(.outgoing) .reading-card .word-token')].map(el => el.textContent).join(' '))
          expect(renderedWords, `${vpW}x${vpH} ${lv.key} p${p}: preserves final word`).toContain('tools')
          expect(m.surfaceScrollOverflow, `${vpW}x${vpH} ${lv.key} p${p}: zero scroll`).toBeLessThanOrEqual(2)
          expect(m.bottomClearance, `${vpW}x${vpH} ${lv.key} p${p}: clearance >= 8`).toBeGreaterThanOrEqual(8)
          expect(m.aspectDelta, `${vpW}x${vpH} ${lv.key} p${p}: zero distortion`).toBeLessThanOrEqual(0.03)
          expect(m.imgOutlineW === '0px' || m.imgOutlineStyle === 'none', `${vpW}x${vpH} ${lv.key} p${p}: zero photo outline`).toBe(true)
          expect(m.wrapOutlineW === '0px' || m.wrapOutlineStyle === 'none', `${vpW}x${vpH} ${lv.key} p${p}: zero wrap outline`).toBe(true)
          expect(m.imgBorderTopW, `${vpW}x${vpH} ${lv.key} p${p}: zero photo border`).toBe('0px')
          expect(m.imgBoxShadow, `${vpW}x${vpH} ${lv.key} p${p}: zero photo shadow`).toBe('none')
          expect(m.capTop - m.imgBottom, `${vpW}x${vpH} ${lv.key} p${p}: caption hugs photo`).toBeLessThanOrEqual(10)
          expect(m.capTop - m.imgBottom, `${vpW}x${vpH} ${lv.key} p${p}: caption does not overlap photo`).toBeGreaterThanOrEqual(-1)
          // Anti-fake-whitespace guards: never inflate top padding, title gap, or caption-to-text gap
          expect(m.topPad, `${vpW}x${vpH} ${lv.key} p${p}: no fake top pad`).toBeLessThanOrEqual(20)
          expect(m.titleGap, `${vpW}x${vpH} ${lv.key} p${p}: no fake title gap`).toBeLessThanOrEqual(20)
          expect(m.capToTextGap, `${vpW}x${vpH} ${lv.key} p${p}: no fake cap-to-text gap`).toBeLessThanOrEqual(22)
        }
      }
    }
  })

  test('BUG-003: zero ResizeObserver pageerrors across level and page switches', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } })
    await blockAuthRequests(ctx)
    const page = await ctx.newPage()
    const roErrors = []
    page.on('pageerror', err => {
      if (/ResizeObserver/i.test(err.message)) roErrors.push(err.message)
    })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await waitForStoryAndImage(page)
    for (const lv of LEVELS) {
      await page.locator(`.story-layer:not(.outgoing) button[role="radio"][aria-label="${lv.aria}"]`).click()
      await page.waitForTimeout(120)
      await page.locator('.story-layer:not(.outgoing) .page-arrow-next').click()
      await page.waitForTimeout(120)
    }
    expect(roErrors).toEqual([])
    await ctx.close()
  })

  test('BUG-006: Read toolbar buttons expand invisible >=44px hit-area without overlap', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } })
    await blockAuthRequests(ctx)
    const page = await ctx.newPage()
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await waitForStoryAndImage(page)
    const hitAreas = await page.evaluate(() => {
      const layer = document.querySelector('.story-layer:not(.outgoing)')
      const segs = [...layer.querySelectorAll('.saga-level-seg')]
      const audio = layer.querySelector('.saga-toolbar-audio')
      const measure = (el) => {
        const r = el.getBoundingClientRect()
        const cs = getComputedStyle(el, '::before')
        const leftOff = parseFloat(cs.left) || 0
        const rightOff = parseFloat(cs.right) || 0
        const h = parseFloat(cs.height) || r.height
        return {
          label: el.getAttribute('aria-label'),
          left: r.left + leftOff,
          right: r.right - rightOff,
          width: (r.right - rightOff) - (r.left + leftOff),
          height: h,
        }
      }
      return { segs: segs.map(measure), audio: measure(audio) }
    })
    expect(hitAreas.audio.height).toBeGreaterThanOrEqual(44)
    expect(hitAreas.audio.width).toBeGreaterThanOrEqual(44)
    for (const s of hitAreas.segs) {
      expect(s.height).toBeGreaterThanOrEqual(44)
    }
    // Non-overlapping horizontal hit intervals between adjacent A, B, C
    expect(hitAreas.segs[0].right).toBeLessThanOrEqual(hitAreas.segs[1].left + 0.5)
    expect(hitAreas.segs[1].right).toBeLessThanOrEqual(hitAreas.segs[2].left + 0.5)
    await ctx.close()
  })
})
