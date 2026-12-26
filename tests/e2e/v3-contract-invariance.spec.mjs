import { test, expect } from '@playwright/test'

const BASE_URL = process.env.SAGA_E2E_URL || '/'

const MAX_DELTA_PX = 0.01

const VIEWPORTS = [
  { name: 'phone-320x568', width: 320, height: 568, mode: 'portrait-small', minBodyPx: 16, maxBodyPx: 16.5 },
  { name: 'phone-360x800', width: 360, height: 800, mode: 'portrait', minBodyPx: 16, maxBodyPx: 22.5 },
  { name: 'landscape-844x390', width: 844, height: 390, mode: 'landscape', minBodyPx: 15, maxBodyPx: 17 },
  { name: 'tablet-768x1024', width: 768, height: 1024, mode: 'tablet', minBodyPx: 17.5, maxBodyPx: 18.5 },
  { name: 'desktop-1440x900', width: 1440, height: 900, mode: 'desktop', minBodyPx: 17.5, maxBodyPx: 19.01 },
]

function makeSvgBuffer(w, h, color, label) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="100%" height="100%" fill="${color}"/><text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" fill="#fff" font-size="24" font-family="serif">${label}</text></svg>`
}

const IMG_PORTRAIT = 'https://upload.wikimedia.org/wikipedia/commons/saga-boundary-portrait.jpg'
const IMG_LANDSCAPE = 'https://upload.wikimedia.org/wikipedia/commons/saga-boundary-landscape.jpg'
const IMG_SQUARE = 'https://upload.wikimedia.org/wikipedia/commons/saga-boundary-square.jpg'
const IMG_BROKEN = 'https://upload.wikimedia.org/wikipedia/commons/saga-boundary-broken.jpg'

const TEST_PROV = {
  credit: 'SAGA Fixture Archive',
  license: 'CC BY-SA 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
  imageAttribution: 'SAGA Fixture Archive (CC BY-SA 4.0)',
  imagePageUrl: 'https://commons.wikimedia.org/wiki/File:BoundaryFixture.jpg',
  sourceImageUrl: 'https://en.wikipedia.org/wiki/Renaissance',
  originType: 'wikimedia-commons',
}

const WORST_CASE_V3_STORY = {
  id: 'saga-wiki:999999',
  title: 'Renaissance—Literally Rebuilding All Europe!',
  sourceTitle: 'Boundary Stress Fixture',
  sourceUrl: 'https://en.wikipedia.org/wiki/Renaissance',
  sourceName: 'English Wikipedia',
  publisher: 'Wikipedia contributors',
  sourcePageId: 999999,
  sourceRevisionId: 1388604400,
  sourceRevisionUrl: 'https://en.wikipedia.org/w/index.php?oldid=1388604400',
  sourceRetrievedAt: '2026-12-10T00:00:00.000Z',
  contentType: 'wiki',
  readingKind: 'full',
  editorialVersion: 2,
  readerLayoutVersion: 4,
  cardFloorVersion: 2,
  editorialProfile: 'lore-cards-v3',
  category: 'Culture',
  publishedAt: '2026-12-10T00:00:00.000Z',
  license: 'CC BY-SA 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
  attribution: 'Adapted from English Wikipedia contributors.',
  levelVariants: {
    'A1-A2': {
      headline: 'Renaissance—Literally Rebuilding All Europe!',
      pages: [
        {
          text: 'The Renaissance—literally meaning rebirth—brought fresh art, bright books, and bold science to busy cities across Europe. Painters and builders studied old stone ruins and made new works for everyone to see in open squares. Students still visit these famous halls today.',
          image: IMG_PORTRAIT,
          caption: 'Portrait of a Young Woman by Sandro Botticelli, Florence c. 1480',
          imageWidth: 800,
          imageHeight: 1200,
        },
        {
          text: 'Text-only continuation page testing centered editorial measure without any image box. Every word remains crisp, readable, and easy to tap on every viewport width from small phones to wide desktop monitors, ending cleanly with the word lighthouse.',
          image: IMG_BROKEN,
          caption: 'Missing archival photo fallback test.',
        },
        {
          text: 'Landscape painting scenes also helped travelers remember distant mountains, bridges, and quiet harbors. Artists mixed natural colors by hand and painted careful light across water and stone walls for local townspeople.',
          image: IMG_LANDSCAPE,
          caption: 'Wide panoramic landscape study from Florence',
          imageWidth: 1200,
          imageHeight: 675,
        },
        {
          text: 'Square woodcuts and printed maps traveled quickly on ships and carts. Even small workshops could print hundreds of clean sheets in a single week, sharing practical knowledge with curious readers everywhere.',
          image: IMG_SQUARE,
          caption: 'Square archival woodcut print from Venice.',
          imageWidth: 900,
          imageHeight: 900,
        },
      ],
    },
    'B1-B2': {
      headline: 'Renaissance—Literally Rebuilding All Europe!',
      pages: [
        {
          text: 'The Renaissance—literally a cultural rebirth—reshaped European architecture, empirical science, and civic scholarship across competing city-states. Patrons funded libraries, workshops, and observatories that connected classical manuscripts with practical modern invention.',
          image: IMG_PORTRAIT,
          caption: 'Portrait of a Young Woman by Sandro Botticelli, Florence c. 1480',
          imageWidth: 800,
          imageHeight: 1200,
        },
        {
          text: 'Without an accompanying photograph, this continuation card verifies that text-only prose centers cleanly across landscape and desktop viewports while maintaining identical font size, line height, and comfortable line measure ending with the word compass.',
          image: IMG_BROKEN,
          caption: 'Missing archival photo fallback test.',
        },
        {
          text: 'Landscape studies reflected new geometric perspective techniques developed in northern Italy. Painters calculated vanishing points carefully so distant hills, bridges, and city towers appeared proportionate and lifelike.',
          image: IMG_LANDSCAPE,
          caption: 'Wide panoramic landscape study from Florence',
          imageWidth: 1200,
          imageHeight: 675,
        },
        {
          text: 'Movable-type printing presses accelerated the circulation of essays, anatomical diagrams, and astronomical charts. Scholars debated evidence across borders faster than handwritten copying had ever permitted.',
          image: IMG_SQUARE,
          caption: 'Square archival woodcut print from Venice.',
          imageWidth: 900,
          imageHeight: 900,
        },
      ],
    },
    'C1-C2': {
      headline: 'Renaissance—Literally Rebuilding All Europe!',
      pages: [
        {
          text: 'The Renaissance—literally an intellectual resuscitation—reconfigured European historiography, optical geometry, and civic philanthropy across rival municipalities. Polymaths synthesized philological manuscripts with experimental cartography, inaugurating enduring epistemic institutions.',
          image: IMG_PORTRAIT,
          caption: 'Portrait of a Young Woman by Sandro Botticelli, Florence c. 1480',
          imageWidth: 800,
          imageHeight: 1200,
        },
        {
          text: 'This imageless continuation verifies that multi-column layouts collapse gracefully into a centered single-column editorial measure without empty left-column reservations, preserving invariant typography through the concluding word observatory.',
          image: IMG_BROKEN,
          caption: 'Missing archival photo fallback test.',
        },
        {
          text: 'Linear perspective formalized mathematical correspondence between architectural space and visual perception. Draftsmen applied trigonometric ratios to render receding colonnades and atmospheric horizons with unprecedented precision.',
          image: IMG_LANDSCAPE,
          caption: 'Wide panoramic landscape study from Florence',
          imageWidth: 1200,
          imageHeight: 675,
        },
        {
          text: 'Typographic standardization transformed scholarly verification by disseminating identical treatises simultaneously across universities. Unprecedented textual reproducibility catalyzed modern peer critique and empirical accountability.',
          image: IMG_SQUARE,
          caption: 'Square archival woodcut print from Venice.',
          imageWidth: 900,
          imageHeight: 900,
        },
      ],
    },
  },
  pages: [],
  glossary: {},
}
for (const lv of Object.values(WORST_CASE_V3_STORY.levelVariants)) {
  lv.pages.push({ ...lv.pages[3], image: IMG_SQUARE.replace('square','detail'), caption: 'Detail of the archival print' })
  for (const p of lv.pages) {
    if (p.image) p.imageProvenance = TEST_PROV
  }
}
WORST_CASE_V3_STORY.pages = WORST_CASE_V3_STORY.levelVariants['B1-B2'].pages

async function mockBoundaryCatalog(page) {
  await page.route('https://upload.wikimedia.org/wikipedia/commons/saga-boundary-*.jpg', async (route) => {
    const u = route.request().url()
    if (u.includes('broken')) {
      return route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not Found' })
    }
    const svg = u.includes('portrait')
      ? makeSvgBuffer(800, 1200, '#5a4a3a', 'Portrait 2:3')
      : u.includes('landscape')
        ? makeSvgBuffer(1200, 675, '#3b5249', 'Landscape 16:9')
        : makeSvgBuffer(900, 900, '#4f445c', 'Square 1:1')
    await route.fulfill({ status: 200, contentType: 'image/svg+xml', body: svg })
  })
  await page.route('**/wiki-reader/manifest.json*', async (route) => {
    await route.fulfill({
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
        byTopic: { Culture: 1 },
        archives: [],
        contentHash: 'boundary000000',
        catalogIndex: 'catalog-index-000000000001.json',
        catalogIndexVersion: 3,
        updatedAt: '2099-01-01T00:00:00.000Z',
      }),
    })
  })
  await page.route('**/wiki-reader/catalog-index-000000000001.json*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        version: 3,
        contentHash: 'boundary000000',
        total: 1,
        entries: [
          {
            id: WORST_CASE_V3_STORY.sourceUrl,
            sourcePageId: WORST_CASE_V3_STORY.sourcePageId,
            shard: '0000',
            category: WORST_CASE_V3_STORY.category,
            publisher: WORST_CASE_V3_STORY.publisher,
            publishedAt: WORST_CASE_V3_STORY.publishedAt,
            contentType: 'wiki',
            title: WORST_CASE_V3_STORY.title,
          },
        ],
      }),
    })
  })
  await page.route('**/wiki-reader/0000.json*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([WORST_CASE_V3_STORY]),
    })
  })
}

async function readComputedTypography(page) {
  return page.evaluate(() => {
    const h1 = document.querySelector('[data-story-slot="0"] .post-head h1')
    const body = document.querySelector('[data-story-slot="0"] .reading-card .article-text')
    const cap = document.querySelector('[data-story-slot="0"] .article-media .lore-photo-caption')
    const media = document.querySelector('[data-story-slot="0"] .article-media:not(.article-media-empty)')
    const card = document.querySelector('[data-story-slot="0"] .reading-card')
    const surface = document.querySelector('[data-story-slot="0"] .page-surface')
    const cs = (el) => (el ? getComputedStyle(el) : null)
    const parsePx = (v) => (v ? parseFloat(v) : null)
    const h1Cs = cs(h1)
    const bodyCs = cs(body)
    const capCs = cs(cap)
    const cardCs = cs(card)
    return {
      h1Size: parsePx(h1Cs?.fontSize),
      h1LH: parsePx(h1Cs?.lineHeight),
      h1Truncated: h1
        ? h1Cs.textOverflow === 'ellipsis' ||
          h1Cs.whiteSpace === 'nowrap' ||
          (h1Cs.overflow !== 'visible' && (h1.scrollHeight > h1.clientHeight + 2 || h1.scrollWidth > h1.clientWidth + 2))
        : false,
      h1LineClamp: h1Cs?.webkitLineClamp || 'none',
      bodySize: parsePx(bodyCs?.fontSize),
      bodyLH: parsePx(bodyCs?.lineHeight),
      capSize: parsePx(capCs?.fontSize),
      capLH: parsePx(capCs?.lineHeight),
      capTruncated: cap ? cap.scrollHeight > cap.clientHeight + 1 || cap.scrollWidth > cap.clientWidth + 1 : false,
      mediaH: media ? media.getBoundingClientRect().height : null,
      maskImage: cardCs?.webkitMaskImage || cardCs?.maskImage || 'none',
      horizOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      surfaceOverflowX: surface ? surface.scrollWidth - surface.clientWidth : 0,
      pageKind: surface?.getAttribute('data-page-kind'),
    }
  })
}

function assertLevelInvariance(samples, label) {
  const base = samples.A
  for (const lvl of ['B', 'C', 'A_return']) {
    const cur = samples[lvl]
    expect(Math.abs(cur.bodySize - base.bodySize), `${label} ${lvl} bodySize delta`).toBeLessThanOrEqual(MAX_DELTA_PX)
    expect(Math.abs(cur.bodyLH - base.bodyLH), `${label} ${lvl} bodyLH delta`).toBeLessThanOrEqual(MAX_DELTA_PX)
    expect(Math.abs(cur.h1Size - base.h1Size), `${label} ${lvl} h1Size delta`).toBeLessThanOrEqual(MAX_DELTA_PX)
    expect(Math.abs(cur.h1LH - base.h1LH), `${label} ${lvl} h1LH delta`).toBeLessThanOrEqual(MAX_DELTA_PX)
    if (base.capSize != null && cur.capSize != null) {
      expect(Math.abs(cur.capSize - base.capSize), `${label} ${lvl} capSize delta`).toBeLessThanOrEqual(MAX_DELTA_PX)
    }
    if (base.mediaH != null && cur.mediaH != null) {
      // Phones give the photo whatever this level's text leaves, so it may move by a line or two.
      const allowed = /^phone/.test(label) ? 2 * base.bodyLH + 0.5 : 0.5
      expect(Math.abs(cur.mediaH - base.mediaH), `${label} ${lvl} mediaH delta`).toBeLessThanOrEqual(allowed)
    }
  }
}

test.describe('E2 — V3 Content-UI Contract & Strict Viewport-Only Invariance', () => {
  for (const vp of VIEWPORTS) {
    test(`E2.1/E2.2 ${vp.name}: delta=0px across A/B/C/A & p1/p2, lossless title/caption, no fade mask, no horizontal overflow`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await mockBoundaryCatalog(page)
      await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' })
      await page.waitForSelector('[data-story-slot="0"] .article-text', { timeout: 15000 })

      const samples = {}
      for (const [key, label] of [['A', 'A'], ['B', 'B'], ['C', 'C'], ['A_return', 'A']]) {
        await page.locator('[data-story-slot="0"] .level-segment-btn, [data-story-slot="0"] button').filter({ hasText: new RegExp(`^${label}$`) }).first().click()
        await page.waitForTimeout(180)
        const s = await readComputedTypography(page)
        samples[key] = s
        expect(s.bodySize, `${vp.name} ${key} bodySize floor`).toBeGreaterThanOrEqual(vp.minBodyPx)
        expect(s.bodySize, `${vp.name} ${key} bodySize ceiling`).toBeLessThanOrEqual(vp.maxBodyPx)
        expect(s.bodyLH / s.bodySize, `${vp.name} ${key} line-height floor`).toBeGreaterThanOrEqual(1.45)
        expect(s.h1Truncated, `${vp.name} ${key} headline must not truncate`).toBe(false)
        expect(s.h1LineClamp, `${vp.name} ${key} headline must not line-clamp`).toBe('none')
        expect(s.capTruncated, `${vp.name} ${key} caption must not truncate`).toBe(false)
        expect(s.maskImage, `${vp.name} ${key} no fade mask`).toBe('none')
        expect(s.horizOverflow, `${vp.name} ${key} no page horizontal overflow`).toBeLessThanOrEqual(1)
        expect(s.surfaceOverflowX, `${vp.name} ${key} no surface horizontal overflow`).toBeLessThanOrEqual(1)
      }
      assertLevelInvariance(samples, vp.name)

      // Advance to page 2 (broken photo -> article-text-only) and verify identical typography + centered full-width layout
      await page.locator('[data-story-slot="0"] .page-arrow-next').click()
      await page.waitForFunction(
        () => document.querySelector('[data-story-slot="0"] .page-surface')?.getAttribute('data-page-kind') === 'article-text-only',
        { timeout: 5000 }
      )
      const p2 = await readComputedTypography(page)
      expect(p2.pageKind).toBe('article-text-only')
      expect(Math.abs(p2.bodySize - samples.A.bodySize), `${vp.name} p2 bodySize delta`).toBeLessThanOrEqual(MAX_DELTA_PX)
      expect(Math.abs(p2.bodyLH - samples.A.bodyLH), `${vp.name} p2 bodyLH delta`).toBeLessThanOrEqual(MAX_DELTA_PX)
      expect(Math.abs(p2.h1Size - samples.A.h1Size), `${vp.name} p2 h1Size delta`).toBeLessThanOrEqual(MAX_DELTA_PX)
      expect(p2.h1Truncated).toBe(false)
    })
  }

  test('E2.2 Negative Control: invariance gate FAILS when Level C font-size is mutated by +1px', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 })
    await mockBoundaryCatalog(page)
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('[data-story-slot="0"] .article-text', { timeout: 15000 })

    // Deliberately inject an illegal level-dependent font-size hack
    await page.addStyleTag({
      content: '[data-reading-level="C1-C2"] .reading-card .article-text { font-size: 18px !important; }',
    })

    const samples = {}
    for (const [key, label] of [['A', 'A'], ['B', 'B'], ['C', 'C'], ['A_return', 'A']]) {
      await page.locator('[data-story-slot="0"] .level-segment-btn, [data-story-slot="0"] button').filter({ hasText: new RegExp(`^${label}$`) }).first().click()
      await page.waitForTimeout(150)
      samples[key] = await readComputedTypography(page)
    }

    let caught = false
    try {
      assertLevelInvariance(samples, 'negative-control')
    } catch {
      caught = true
    }
    expect(caught, 'Invariance gate MUST fail on level-based font mutation').toBe(true)
  })

  test('E1.1 #5 Interactive Last Word: scroll to bottom on 320x568 C, physically click final word, open & close dictionary cleanly', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 })
    await mockBoundaryCatalog(page)
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('[data-story-slot="0"] .article-text', { timeout: 15000 })
    await page.locator('[data-story-slot="0"] .level-segment-btn, [data-story-slot="0"] button').filter({ hasText: /^C$/ }).first().click()
    await page.waitForTimeout(200)

    const pagerBefore = await page.locator('[data-story-slot="0"] .page-control').boundingBox()

    // Scroll unified .page-surface to bottom so the final word is fully above pager
    const scrollDiag = await page.evaluate(() => {
      const surface = document.querySelector('[data-story-slot="0"] .page-surface')
      if (!surface) return null
      const before = { sh: surface.scrollHeight, ch: surface.clientHeight, ovY: getComputedStyle(surface).overflowY, st: surface.scrollTop }
      surface.scrollTop = surface.scrollHeight
      return { before, afterSt: surface.scrollTop }
    })
    await page.waitForTimeout(150)

    const lastWord = page.locator('[data-story-slot="0"] .reading-card .word-token').last()
    const lastWordBox = await lastWord.boundingBox()
    expect(lastWordBox).not.toBeNull()
    expect(lastWordBox.y + lastWordBox.height, `scrollDiag=${JSON.stringify(scrollDiag)}`).toBeLessThanOrEqual(pagerBefore.y + 2)

    await lastWord.click()
    const sheet = page.locator('.dictionary-sheet, .word-sheet, [role="dialog"]').first()
    await expect(sheet).toBeVisible({ timeout: 5000 })

    // Close dictionary sheet and verify pager did not drift and scroll is not locked
    const closeBtn = sheet.locator('button[aria-label*="Close"], button[aria-label*="close"], .sheet-close, .close-btn').first()
    if (await closeBtn.count()) {
      await closeBtn.click()
    } else {
      await page.keyboard.press('Escape')
    }
    await expect(sheet).toBeHidden({ timeout: 5000 })
    const pagerAfter = await page.locator('[data-story-slot="0"] .page-control').boundingBox()
    expect(Math.abs(pagerAfter.y - pagerBefore.y)).toBeLessThanOrEqual(2)
  })
})
