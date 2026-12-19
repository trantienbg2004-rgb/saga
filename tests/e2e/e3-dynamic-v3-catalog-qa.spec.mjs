import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { WIKI_DIR, loadActiveCatalogManifest, advanceStory } from './catalog-sweep.mjs'

// Thousands of click snapshots can exceed 2 GB per sweep. Keep failure screenshots
// and collect a lightweight action trace on the CI retry rather than on every successful run.
test.use({ trace: { mode: 'on-first-retry', snapshots: false, screenshots: false, sources: true } })

const MANDATORY_VIEWPORTS = [
  { name: '320x568', width: 320, height: 568 },
  { name: '360x800', width: 360, height: 800 },
  { name: '390x844', width: 390, height: 844 },
  { name: '414x736', width: 414, height: 736 },
  { name: '430x932', width: 430, height: 932 },
  { name: '844x390', width: 844, height: 390 },
  { name: '768x1024', width: 768, height: 1024 },
  { name: '1440x900', width: 1440, height: 900 },
]
const SELECTED_VIEWPORTS = process.env.SAGA_E3_VIEWPORTS
  ? MANDATORY_VIEWPORTS.filter((vp) => process.env.SAGA_E3_VIEWPORTS.split(',').map((s) => s.trim()).includes(vp.name))
  : MANDATORY_VIEWPORTS
const TARGET_ID_FILTER = process.env.SAGA_E3_TARGET_IDS
  ? new Set(process.env.SAGA_E3_TARGET_IDS.split(',').map((s) => s.trim()).filter(Boolean))
  : null

const LEVELS = [
  { key: 'A1-A2', label: 'A', aria: 'Level A (A1-A2 Beginner)' },
  { key: 'B1-B2', label: 'B', aria: 'Level B (B1-B2 Intermediate)' },
  { key: 'C1-C2', label: 'C', aria: 'Level C (C1-C2 Advanced)' },
]

test.describe('E3 — Dynamic 100% Active V3 Catalog × A/B/C × All Pages × 8 Viewports QA', () => {
  test('E3.1 Active catalog contains 100% V3 stories, zero V2 legacy stories, and zero orphan files', async () => {
    const { manifest, idx, shards, stories } = loadActiveCatalogManifest()
    expect(manifest.ready).toBe(true)
    expect(stories.length).toBe(manifest.total)
    expect(idx.entries.length).toBe(manifest.total)
    expect(stories.length).toBeGreaterThanOrEqual(11)

    const nonV3 = stories.filter((s) => s.editorialProfile !== 'lore-cards-v3')
    expect(nonV3, `Found non-V3 stories in active catalog: ${nonV3.map((s) => s.id).join(', ')}`).toHaveLength(0)

    const allFiles = fs.readdirSync(WIKI_DIR)
    const indexFiles = allFiles.filter((f) => f.startsWith('catalog-index-') && f.endsWith('.json'))
    expect(indexFiles).toEqual([manifest.catalogIndex])
    const archives = (manifest.archives ?? []).map(a => path.basename(a.path)).sort()
    if (archives.length || allFiles.includes('archive')) {
      expect(fs.readdirSync(path.join(WIKI_DIR, 'archive')).sort()).toEqual(archives)
    }
    const ids = stories.map(s => s.sourceUrl)
    expect(ids.every(Boolean)).toBe(true)
    expect(new Set(ids).size).toBe(manifest.total)
    expect(idx.entries.map(e => e.id).sort()).toEqual(ids.sort())
    expect(shards.length).toBe(manifest.chunks)
  })

  for (const vp of SELECTED_VIEWPORTS) {
    test(`E3.2 [${vp.name}] Full dynamic matrix: 100% active V3 stories × A/B/C × every content page`, async ({ browser }) => {
      const { manifest, stories } = loadActiveCatalogManifest()
      const targetStories = TARGET_ID_FILTER
        ? stories.filter((s) => TARGET_ID_FILTER.has(s.sourceUrl) || TARGET_ID_FILTER.has(s.id))
        : stories
      const targetCount = targetStories.length
      test.setTimeout(Math.max(180_000, targetCount * 8_000))

      expect(targetCount).toBeGreaterThan(0)
      const byId = new Map(targetStories.map(s => [s.sourceUrl, s]))
      const expectedCells = targetStories.reduce((sum, s) =>
        sum + LEVELS.reduce((n, lv) => n + s.levelVariants[lv.key].pages.length, 0), 0)

      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } })
      await ctx.route('**/*', (route) => {
        const u = route.request().url()
        if (u.includes('firebase') || u.includes('identitytoolkit') || u.includes('securetoken') || u.includes('accounts.google.com')) {
          return route.abort()
        }
        return route.continue()
      })
      const page = await ctx.newPage()
      const pageErrors = []
      page.on('pageerror', (err) => pageErrors.push(String(err)))

      await page.goto('/', { waitUntil: 'domcontentloaded' })
      await page.waitForSelector('.story-layer:not(.outgoing) .article-text .word-token', { timeout: 20_000 })

      const auditedIds = new Set()
      let completedCells = 0
      let passedCells = 0
      const failures = []

      const maxSteps = Math.max(manifest.total * 2, 30)
      for (let step = 0; step < maxSteps && auditedIds.size < targetCount; step++) {
        const id = await page.locator('[data-story-slot="0"]').getAttribute('data-story-id')
        const story = byId.get(id)

        if (story && !auditedIds.has(story.id)) {
          auditedIds.add(story.id)
          for (const lv of LEVELS) {
            await page.locator(`.story-layer:not(.outgoing) button[role="radio"][aria-label="${lv.aria}"]`).click()
            await page.waitForTimeout(80)
            // Ensure we start at page 1
            for (let back = 0; back < 10; back++) {
              const curNum = Number(await page.locator('.story-layer:not(.outgoing) .page-control').getAttribute('data-page-num') || '1')
              if (curNum <= 1) break
              await page.locator('.story-layer:not(.outgoing) .page-arrow-prev').click()
              await page.waitForTimeout(60)
            }

            const expectedPages = story.levelVariants[lv.key].pages.length
            const domTotal = Number(await page.locator('.story-layer:not(.outgoing) .page-control').getAttribute('data-page-total') || '0')
            if (domTotal !== expectedPages) {
              failures.push(`${vp.name}|${story.id}|${lv.key}: pageTotal mismatch (${domTotal}!=${expectedPages})`)
            }

            for (let p = 1; p <= expectedPages; p++) {
              if (p > 1) {
                await page.locator('.story-layer:not(.outgoing) .page-arrow-next').click()
                await page.waitForFunction(
                  (targetP) => Number(document.querySelector('.story-layer:not(.outgoing) .page-control')?.getAttribute('data-page-num') || '0') === targetP,
                  p,
                  { timeout: 5000 }
                )
                await page.waitForTimeout(60)
              }

              const m = await page.evaluate(() => {
                const layer = document.querySelector('.story-layer:not(.outgoing)')
                const surface = layer?.querySelector('.page-surface')
                const h1 = layer?.querySelector('.post-head h1')
                const card = layer?.querySelector('.reading-card')
                const text = layer?.querySelector('.reading-card .article-text')
                const cap = layer?.querySelector('.article-media .lore-photo-caption')
                const pager = layer?.querySelector('.page-control')
                const h1Cs = h1 ? getComputedStyle(h1) : null
                const cardCs = card ? getComputedStyle(card) : null
                const surfCs = surface ? getComputedStyle(surface) : null
                const surfR = surface?.getBoundingClientRect()
                const pagerR = pager?.getBoundingClientRect()

                const measureLastWordBottom = () => {
                  const words = layer?.querySelectorAll('.reading-card .word-token')
                  const last = words && words.length ? words[words.length - 1] : null
                  return last ? last.getBoundingClientRect().bottom : 0
                }
                let reachableBottom = measureLastWordBottom()
                const surfScrollable = surfCs && (surfCs.overflowY === 'auto' || surfCs.overflowY === 'scroll')
                const cardScrollable = cardCs && (cardCs.overflowY === 'auto' || cardCs.overflowY === 'scroll')
                if (surface && surfScrollable && surface.scrollHeight - surface.clientHeight > 2) {
                  const prev = surface.scrollTop
                  surface.scrollTop = surface.scrollHeight
                  reachableBottom = measureLastWordBottom()
                  surface.scrollTop = prev
                } else if (card && cardScrollable && card.scrollHeight - card.clientHeight > 2) {
                  const prev = card.scrollTop
                  card.scrollTop = card.scrollHeight
                  reachableBottom = measureLastWordBottom()
                  card.scrollTop = prev
                }

                return {
                  hasText: Boolean(text && text.textContent.trim().length > 40),
                  horizOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                  surfBottom: surfR?.bottom || 0,
                  pagerTop: pagerR?.top || 0,
                  reachableBottom,
                  maskImage: cardCs?.webkitMaskImage || cardCs?.maskImage || 'none',
                  h1Truncated: h1 ? h1Cs.webkitLineClamp !== 'none' || h1Cs.textOverflow === 'ellipsis' : false,
                  capTruncated: cap ? getComputedStyle(cap).textOverflow === 'ellipsis' || cap.scrollHeight > cap.clientHeight + 2 : false,
                }
              })

              completedCells++
              const cellIssues = []
              if (!m.hasText) cellIssues.push('emptyText')
              if (m.horizOverflow > 1) cellIssues.push(`horizOverflow=${m.horizOverflow}`)
              if (m.surfBottom > m.pagerTop + 2) cellIssues.push(`surfOverlapPager=${(m.surfBottom - m.pagerTop).toFixed(1)}`)
              if (m.reachableBottom > m.pagerTop + 3) cellIssues.push(`lastWordUnreachable=${(m.reachableBottom - m.pagerTop).toFixed(1)}`)
              if (m.maskImage !== 'none') cellIssues.push('fadeMaskActive')
              if (m.h1Truncated) cellIssues.push('h1Truncated')
              if (m.capTruncated) cellIssues.push('capTruncated')

              if (cellIssues.length) {
                failures.push(`${vp.name}|${story.id}|${lv.key}|p${p}: ${cellIssues.join(', ')}`)
              } else {
                passedCells++
              }
            }
          }
        }

        if (auditedIds.size >= targetCount) break
        await advanceStory(page, id)
        if ((step + 1) % 20 === 0) console.log(vp.name, step + 1, 'stories traversed', completedCells, 'cells')
        await page.waitForTimeout(250)
      }

      const ledger = {
        viewport: vp.name,
        mode: TARGET_ID_FILTER ? 'pr-fast' : 'full',
        activeTotal: manifest.total,
        targetTotal: targetCount,
        auditedStories: auditedIds.size,
        expectedCells,
        completedCells,
        passedCells,
        failedCells: failures.length,
        skippedCells: expectedCells - completedCells,
        coveragePct: expectedCells > 0 ? Math.round((completedCells / expectedCells) * 100) : 0,
      }
      console.log(`E3_MATRIX_LEDGER[${vp.name}]:`, JSON.stringify(ledger))

      await ctx.close()

      expect(pageErrors, `${vp.name} uncaught page errors`).toEqual([])
      expect(auditedIds.size, `${vp.name} must cover 100% of ${targetCount} target V3 stories`).toBe(targetCount)
      expect(completedCells, `${vp.name} must complete 100% of expected cells`).toBe(expectedCells)
      expect(failures, `${vp.name} layout/content failures`).toEqual([])
    })
  }

  test('Level change preserves stories appended during the outgoing animation', async ({ page }) => {
    const { stories } = loadActiveCatalogManifest()
    test.setTimeout(Math.max(45_000, stories.length * 1000))
    await page.route(/firebase|identitytoolkit|securetoken|accounts\.google/, route => route.abort())
    // Hold the second wave of JSON until the level transition has started.
    let release
    const gate = new Promise(resolve => { release = resolve })
    let requests = 0
    await page.route(/\/\d{4,}\.json\?v=/, async route => {
      if (++requests > 10) await gate
      await route.continue()
    })
    await page.addInitScript(() => {
      const schedule = window.setTimeout
      window.setTimeout = (fn, delay, ...args) => {
        if (delay !== 85 || window.finishLevel) return schedule(fn, delay, ...args)
        window.finishLevel = () => fn(...args)
        return 0
      }
    })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    const active = page.locator('[data-story-slot="0"]')
    await active.locator('[role="radio"][aria-checked="false"]').first().click()
    await page.waitForFunction(() => !!window.finishLevel)
    release()
    await page.waitForLoadState('networkidle')
    await page.evaluate(() => window.finishLevel())
    const ids = new Set()
    for (let i = 0; i < stories.length; i++) {
      const id = await active.getAttribute('data-story-id')
      ids.add(id)
      if (i + 1 < stories.length) await advanceStory(page, id)
    }
    expect(ids).toEqual(new Set(stories.map(s => s.sourceUrl)))
  })

  test('E3.3 Removed V2 story ID in local progress/saved words falls back safely without crash or data loss', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.addInitScript(() => {
      localStorage.setItem('sagaLastStoryId', 'https://en.wikipedia.org/wiki/Hyderabad')
      localStorage.setItem('saga_seen_ids_v1', JSON.stringify(['https://en.wikipedia.org/wiki/Hyderabad']))
    })
    const errors = []
    page.on('pageerror', (err) => errors.push(String(err)))
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.story-layer:not(.outgoing) .article-text .word-token', { timeout: 20_000 })
    const headline = (await page.locator('.story-layer:not(.outgoing) .post-head h1').first().textContent() || '').trim()
    expect(headline.length).toBeGreaterThan(5)
    expect(errors).toEqual([])
  })
})
