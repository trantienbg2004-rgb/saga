import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WIKI_DIR = path.join(ROOT, 'public', 'wiki-reader')

export const LAYOUT_GATE_VIEWPORTS = [
  { name: '320x568', width: 320, height: 568 },
  { name: '360x800', width: 360, height: 800 },
  { name: '844x390', width: 844, height: 390 },
  { name: '768x1024', width: 768, height: 1024 },
  { name: '1440x900', width: 1440, height: 900 },
]

export const LAYOUT_GATE_LEVELS = [
  { key: 'A1-A2', ariaLabel: 'Level A (A1-A2 Beginner)' },
  { key: 'B1-B2', ariaLabel: 'Level B (B1-B2 Intermediate)' },
  { key: 'C1-C2', ariaLabel: 'Level C (C1-C2 Advanced)' },
]

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
}

export async function startStaticDistServer(distDir) {
  if (!distDir || !fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error(`Layout gate requires built dist/index.html (missing at ${distDir})`)
  }
  const resolvedRoot = path.resolve(distDir)
  const server = http.createServer((req, res) => {
    const rawPath = (req.url || '/').split('?')[0]
    let relPath = decodeURIComponent(rawPath).replace(/^\/+/, '')
    if (!relPath) relPath = 'index.html'
    let filePath = path.resolve(resolvedRoot, relPath)
    if (!filePath.startsWith(resolvedRoot)) {
      res.statusCode = 403
      res.end('Forbidden')
      return
    }
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(resolvedRoot, 'index.html')
    }
    const ext = path.extname(filePath).toLowerCase()
    res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream')
    fs.createReadStream(filePath).pipe(res)
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const addr = server.address()
  return {
    server,
    url: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise(resolve => server.close(() => resolve())),
  }
}

export function getCatalogLayoutTargets(wikiDir = WIKI_DIR, { v2SampleLimit = 8, targetStoryIds = null } = {}) {
  const files = fs.readdirSync(wikiDir).filter(f => /^\d{4}\.json$/.test(f)).sort()
  const filterSet = targetStoryIds ? new Set(targetStoryIds) : null
  const v3Stories = []
  const v2Ranked = []

  for (const f of files) {
    const parsed = JSON.parse(fs.readFileSync(path.join(wikiDir, f), 'utf8'))
    const arts = Array.isArray(parsed) ? parsed : [parsed]
    for (const art of arts) {
      if (filterSet && !filterSet.has(art.id)) continue
      const ver = Number(art.editorialVersion || 0)
      const lv = art.levelVariants || {}
      const expectedPagesByLevel = {}
      let maxTextLen = 0
      let maxHeadlineLen = 0
      let maxCaptionLen = 0
      for (const lvKey of ['A1-A2', 'B1-B2', 'C1-C2']) {
        const obj = lv[lvKey] || lv[lvKey[0]]
        if (!obj) continue
        expectedPagesByLevel[lvKey] = Array.isArray(obj.pages) ? obj.pages.length : 0
        maxHeadlineLen = Math.max(maxHeadlineLen, String(obj.headline || obj.title || art.title || '').length)
        for (const p of obj.pages || []) {
          maxTextLen = Math.max(maxTextLen, String(p.text || p.body || '').length)
          maxCaptionLen = Math.max(maxCaptionLen, String(p.caption || '').length)
        }
      }
      const entry = {
        id: art.id,
        readerId: art.sourceUrl || art.sourceTitle,
        title: art.title,
        sourceTitle: art.sourceTitle,
        shard: f,
        isV3: ver >= 3 || art.editorialVersion === 'v3' || art.editorialProfile === 'lore-cards-v3',
        expectedPagesByLevel,
        riskScore: maxTextLen + maxHeadlineLen * 2 + maxCaptionLen,
        maxTextLen,
        maxHeadlineLen,
      }
      if (entry.isV3 || filterSet) v3Stories.push(entry)
      else v2Ranked.push(entry)
    }
  }

  v2Ranked.sort((a, b) => b.riskScore - a.riskScore)
  return {
    v3Stories,
    v2HighRiskSample: filterSet ? [] : v2Ranked.slice(0, v2SampleLimit),
  }
}

export async function waitForSettledReaderState(page, { expectedPage = 1, expectedLevelAria = null, timeoutMs = 8000 } = {}) {
  const deadline = Date.now() + timeoutMs
  await page.locator('[data-story-slot="0"] .word-token').first().waitFor({ state: 'visible', timeout: Math.max(1000, deadline - Date.now()) })
  await page.evaluate(() => document.fonts?.ready)
  await page.waitForFunction(({ p, aria }) => {
    const layer = document.querySelector('[data-story-slot="0"]')
    if (!layer) return false
    const pager = layer.querySelector('.page-control')
    if (Number(pager?.getAttribute('data-page-num') || 1) !== p) return false
    if (aria) {
      const radio = document.querySelector(`[role="radio"][aria-label="${aria}"]`)
      if (radio && radio.getAttribute('aria-checked') !== 'true') return false
    }
    const surf = layer.querySelector('.page-surface')
    const phase = surf?.getAttribute('data-level-phase')
    if (phase && phase !== 'in' && phase !== 'idle') return false
    const card = layer.querySelector('.reading-card')
    if (card && Number(getComputedStyle(card).opacity) < 0.99) return false
    const img = layer.querySelector('img.hero-photo')
    if (layer.querySelector('.hero-media-loading') || (img && !(img.complete && img.naturalWidth > 0))) return false
    return true
  }, { p: expectedPage, aria: expectedLevelAria }, { timeout: Math.max(1000, deadline - Date.now()) }).catch(async error => {
    const state = await page.evaluate(() => {
      const layer = document.querySelector('[data-story-slot="0"]')
      const img = layer?.querySelector('img.hero-photo')
      return {page: layer?.querySelector('.page-control')?.dataset.pageNum,
        level: layer?.querySelector('[aria-checked="true"]')?.getAttribute('aria-label'),
        phase: layer?.querySelector('.page-surface')?.dataset.levelPhase,
        loading: Boolean(layer?.querySelector('.hero-media-loading')), width: img?.naturalWidth}
    }).catch(() => null)
    throw new Error('Reader not settled: ' + JSON.stringify({expectedPage,expectedLevelAria,state}), {cause:error})
  })

  const settled = await page.evaluate(async (maxWait) => {
    const snap = () => {
      const layer = document.querySelector('[data-story-slot="0"]')
      const frame = layer?.querySelector('.page-surface')
      const textEl = layer?.querySelector('.article-text, .saga-frame__body')
      const pager = layer?.querySelector('.page-control')
      const img = layer?.querySelector('img.hero-photo')
      let lastLineBottom = 0
      if (textEl) {
        const w = document.createTreeWalker(textEl, NodeFilter.SHOW_TEXT)
        let n
        const r = document.createRange()
        while ((n = w.nextNode())) {
          if (!n.nodeValue?.trim()) continue
          r.selectNodeContents(n)
          for (const rc of r.getClientRects()) if (rc.height > 0) lastLineBottom = Math.max(lastLineBottom, rc.bottom)
        }
      }
      const pr = pager?.getBoundingClientRect()
      const ir = img?.getBoundingClientRect()
      return {
        frameScrollY: frame ? frame.scrollHeight - frame.clientHeight : 0,
        lastLineBottom,
        pagerTop: pr?.top ?? 0,
        imgBottom: ir?.bottom ?? 0,
      }
    }
    const start = performance.now()
    let prev = snap()
    while (performance.now() - start < maxWait) {
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      const cur = snap()
      const stable =
        Math.abs(cur.lastLineBottom - prev.lastLineBottom) <= 0.5 &&
        Math.abs(cur.pagerTop - prev.pagerTop) <= 0.5 &&
        Math.abs(cur.imgBottom - prev.imgBottom) <= 0.5 &&
        cur.frameScrollY === prev.frameScrollY
      if (stable) return { ok: true }
      prev = cur
    }
    return { ok: false, last: prev }
  }, Math.max(1000, deadline - Date.now()))

  if (!settled.ok) {
    throw new Error(`Reader geometry failed to stabilize before ${timeoutMs}ms timeout`)
  }
}

async function measureCurrentPage(page) {
  return page.evaluate(() => {
    const layer = document.querySelector('[data-story-slot="0"]')
    const frame = layer?.querySelector('.page-surface, .saga-frame')
    const h1 = layer?.querySelector('.post-head h1')
    const img = layer?.querySelector('img.hero-photo')
    const caption = layer?.querySelector('.lore-photo-caption')
    const textEl = layer?.querySelector('.article-text, .saga-frame__body')
    const pager = layer?.querySelector('.page-control')
    const bottomNav = document.querySelector('.bottom-nav')

    const rect = el => {
      if (!el) return null
      const b = el.getBoundingClientRect()
      return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, width: b.width, height: b.height }
    }

    const textRect = rect(textEl)
    const pagerRect = rect(pager)
    const mediaRect = rect(layer?.querySelector('.article-media'))
    const imgRect = rect(img)
    const capRect = rect(caption)
    const navRect = rect(bottomNav)
    const readerMode = document.querySelector('.app-shell')?.getAttribute('data-reader-mode') || 'portrait'
    const navIsSideRail = Boolean(navRect && navRect.width < 120 && navRect.height > 200)

    const frameRect = rect(frame)
    const frameOvY = frame ? getComputedStyle(frame).overflowY : 'visible'
    const frameCanScroll = frameOvY === 'auto' || frameOvY === 'scroll'
    const cardEl = layer?.querySelector('.reading-card')
    const cardOvY = cardEl ? getComputedStyle(cardEl).overflowY : 'visible'
    const cardCanScroll = cardOvY === 'auto' || cardOvY === 'scroll'

    let lastLineBottom = 0
    const measureLastLine = () => {
      let maxB = 0
      if (textEl) {
        const walker = document.createTreeWalker(textEl, NodeFilter.SHOW_TEXT)
        let node
        const range = document.createRange()
        while ((node = walker.nextNode())) {
          if (!node.nodeValue || !node.nodeValue.trim()) continue
          range.selectNodeContents(node)
          for (const r of range.getClientRects()) {
            if (r.height > 0) maxB = Math.max(maxB, r.bottom)
          }
        }
      }
      return maxB
    }
    lastLineBottom = measureLastLine()

    // Harmonized natural scroll reachability + elementFromPoint tap verification:
    // if content scrolls inside an intended scroller, scroll to bottom, verify last glyph line
    // is reachable above pagerTop AND the last word token is not intercepted by pager/overlay, then reset.
    const cardScrollOverflowY = cardEl ? Math.max(0, cardEl.scrollHeight - cardEl.clientHeight) : 0
    let scrolledLastLineBottom = lastLineBottom
    let lastWordTapBlocked = false
    const checkLastWordHit = () => {
      const words = layer?.querySelectorAll('.reading-card .word-token')
      const lastW = words && words.length ? words[words.length - 1] : null
      if (!lastW) return false
      const wr = lastW.getBoundingClientRect()
      if (wr.width <= 0 || wr.height <= 0) return true
      const cx = Math.min(window.innerWidth - 2, Math.max(2, wr.left + wr.width / 2))
      const cy = Math.min(window.innerHeight - 2, Math.max(2, wr.top + wr.height / 2))
      const hit = document.elementFromPoint(cx, cy)
      return !hit || !(hit === lastW || lastW.contains(hit) || Boolean(hit.closest('.reading-card')))
    }

    if (frame && frameCanScroll && frame.scrollHeight - frame.clientHeight > 2) {
      const prevSt = frame.scrollTop
      frame.scrollTop = frame.scrollHeight
      scrolledLastLineBottom = measureLastLine()
      lastWordTapBlocked = checkLastWordHit()
      frame.scrollTop = prevSt
    } else if (cardEl && cardCanScroll && cardScrollOverflowY > 2) {
      const prevSt = cardEl.scrollTop
      cardEl.scrollTop = cardEl.scrollHeight
      scrolledLastLineBottom = measureLastLine()
      lastWordTapBlocked = checkLastWordHit()
      cardEl.scrollTop = prevSt
    } else {
      lastWordTapBlocked = checkLastWordHit()
    }

    const naturalRatio = img && img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 0
    const renderedRatio = imgRect && imgRect.height > 0 ? imgRect.width / imgRect.height : 0

    return {
      pageNum: Number(pager?.getAttribute('data-page-num') || 1),
      pageTotal: Number(pager?.getAttribute('data-page-total') || 1),
      docOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      frameScrollOverflowY: frame ? frame.scrollHeight - frame.clientHeight : 0,
      cardScrollOverflowY,
      frameCanScroll,
      cardCanScroll,
      surfaceBottom: frameRect?.bottom ?? 0,
      textWords: (textEl?.innerText || '').trim().split(/\s+/).filter(Boolean).length,
      lastLineBottom,
      scrolledLastLineBottom,
      lastWordTapBlocked,
      pagerTop: pagerRect?.top ?? 0,
      pagerBottom: pagerRect?.bottom ?? 0,
      navTop: navRect?.top ?? 99999,
      photoArea: naturalRatio && renderedRatio
        ? Math.round(Math.min(imgRect.width / naturalRatio, imgRect.height) ** 2 * naturalRatio) : 0,
      imgBottom: imgRect?.bottom ?? 0,
      mediaRight: mediaRect?.right ?? 0,
      capTop: capRect?.top ?? 0,
      capBottom: capRect?.bottom ?? 0,
      textTop: textRect?.top ?? 0,
      textLeft: textRect?.left ?? 0,
      readerMode,
      navIsSideRail,
      hasImage: Boolean(imgRect && imgRect.width > 0 && imgRect.height > 0),
      imgLoaded: Boolean(!img || (img.complete && img.naturalWidth > 0)),
      aspectDelta: naturalRatio && renderedRatio ? Math.abs(naturalRatio - renderedRatio) : 0,
      headlineText: (h1?.innerText || '').trim(),
    }
  })
}

export async function runLayoutGate({
  sharedBrowser = null,
  root = ROOT,
  distDir = null,
  wikiDir = null,
  targetStoryIds = null,
  viewports = LAYOUT_GATE_VIEWPORTS,
  includeV2Sample = true,
  includeBoundary = true,
  screenshotsDir = null,
  timeoutMs = 8000,
} = {}) {
  const startedAt = Date.now()
  const resolvedDistDir = distDir || path.join(root, 'dist')
  const resolvedWikiDir = wikiDir || path.join(root, 'public', 'wiki-reader')
  const { v3Stories, v2HighRiskSample } = getCatalogLayoutTargets(resolvedWikiDir, { targetStoryIds })

  if (targetStoryIds && targetStoryIds.length > 0 && v3Stories.length !== targetStoryIds.length) {
    const found = new Set(v3Stories.map(s => s.id))
    const missing = targetStoryIds.filter(id => !found.has(id))
    throw new Error(`Staged layout gate missing target story IDs in catalog: ${missing.join(', ')}`)
  }

  const byReaderId = new Map([...v3Stories, ...(includeV2Sample ? v2HighRiskSample : [])].map(s => [s.readerId, s]))

  const srv = await startStaticDistServer(resolvedDistDir)
  const browser = sharedBrowser || await chromium.launch({ headless: true })
  const results = []
  const boundaryResults = []
  const missingCoverage = []

  try {
    const v3Ids = new Set(v3Stories.map(s => s.id))
    const v2CheckViewports = new Set(['320x568', '375x560', '390x844'])

    for (const vp of viewports) {
      const wantedIds = new Set([
        ...v3Ids,
        ...(includeV2Sample && v2CheckViewports.has(vp.name) ? v2HighRiskSample.map(s => s.id) : []),
      ])
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } })
      await ctx.route('**/*', route => {
        const u = route.request().url()
        if (u.includes('firebase') || u.includes('identitytoolkit') || u.includes('securetoken') || u.includes('accounts.google.com')) {
          return route.abort()
        }
        return route.continue()
      })
      const page = await ctx.newPage()
      await page.goto(srv.url, { waitUntil: 'networkidle' })
      await waitForSettledReaderState(page, { expectedPage: 1, timeoutMs })

      const auditedIds = new Set()
      const maxSteps = Math.max(70, wantedIds.size * 3)
      for (let step = 0; step < maxSteps && auditedIds.size < wantedIds.size; step++) {
        const readerId = await page.locator('[data-story-slot="0"]').getAttribute('data-story-id')
        const target = byReaderId.get(readerId)
        if (target && wantedIds.has(target.id) && !auditedIds.has(target.id)) {
          auditedIds.add(target.id)
          for (const lv of LAYOUT_GATE_LEVELS) {
            await page.getByRole('radio', { name: lv.ariaLabel }).click()
            // The level indicator changes before the new pages commit. Do not rewind the outgoing level.
            await page.locator('[data-story-slot="0"] [data-reading-level="' + lv.key + '"] [data-level-phase="idle"]').waitFor({timeout: timeoutMs})
            const pager = page.locator('[data-story-slot="0"] .page-control')
            for (let back = 0; back < target.expectedPagesByLevel[lv.key] && Number(await pager.getAttribute('data-page-num')) > 1; back++) {
              await pager.locator('.page-arrow-prev').click()
            }
            await waitForSettledReaderState(page, { expectedPage: 1, expectedLevelAria: lv.ariaLabel, timeoutMs })
            let cur = await measureCurrentPage(page)
            const expectedPages = target.expectedPagesByLevel[lv.key] || cur.pageTotal
            if (cur.pageTotal !== expectedPages) {
              missingCoverage.push({ id: target.id, viewport: vp.name, level: lv.key, reason: `pageTotal_mismatch(${cur.pageTotal}!=${expectedPages})` })
            }
            for (let p = 1; p <= cur.pageTotal; p++) {
              if (p > 1) {
                await page.locator('[data-story-slot="0"] .page-control button').last().click()
                await waitForSettledReaderState(page, { expectedPage: p, expectedLevelAria: lv.ariaLabel, timeoutMs })
              }
              const m = p === 1 ? cur : await measureCurrentPage(page)
              const overflowPx = Number((m.scrolledLastLineBottom - m.pagerTop).toFixed(1))
              const issues = []
              const isTwoCol = m.readerMode === 'desktop' || m.readerMode === 'compact-landscape'
              const hasIntendedScroller = m.frameCanScroll || (isTwoCol && m.cardCanScroll)
              const maxAllowedScrollY = vp.width <= 359 || vp.height <= 420 ? 180 : 120
              const effectiveScrollOverflowY = Math.max(m.frameScrollOverflowY, m.cardScrollOverflowY || 0)
              if (m.docOverflowX > 1) issues.push(`docOverflowX=${m.docOverflowX}`)
              if (m.surfaceBottom > m.pagerTop + 2) issues.push(`surfaceOverlapPager=+${(m.surfaceBottom - m.pagerTop).toFixed(1)}px`)
              if (m.frameScrollOverflowY > 2 && !hasIntendedScroller) issues.push(`unscrollableOverflowY=${m.frameScrollOverflowY}`)
              if (effectiveScrollOverflowY > maxAllowedScrollY) issues.push(`excessiveScrollOverflowY=${effectiveScrollOverflowY}>${maxAllowedScrollY}`)
              if (m.textWords === 0) issues.push('emptyText')
              if (overflowPx > 2) issues.push(`unreachableTextBelowPager=+${overflowPx}px`)
              if (m.lastWordTapBlocked) issues.push('lastWordTapBlocked')
              if (!m.navIsSideRail && m.pagerBottom > m.navTop + 2) issues.push('pagerOverlapNav')
              if (target.isV3 && !m.hasImage) issues.push('missingImage')
              if (m.hasImage && !m.imgLoaded) issues.push('imgNotLoaded')
              if (m.hasImage && m.aspectDelta > 0.08) issues.push(`aspectDelta=${m.aspectDelta.toFixed(3)}`)
              if (m.hasImage && m.capTop > 0 && m.imgBottom > m.capTop + 2) issues.push('imgOverlapCaption')
              if (m.hasImage && !isTwoCol && m.capBottom > 0 && m.capBottom > m.textTop + 2) issues.push('captionOverlapText')
              if (m.hasImage && isTwoCol && m.mediaRight > 0 && m.textLeft > 0 && m.mediaRight > m.textLeft + 2) issues.push('mediaOverlapTextCol')
              results.push({
                id: target.id,
                title: target.sourceTitle || target.title,
                isV3: target.isV3,
                viewport: vp.name,
                level: lv.key,
                page: p,
                pageTotal: cur.pageTotal,
                photoArea: m.photoArea,
                overflowPx,
                status: issues.length ? 'FAIL' : 'PASS',
                issues,
              })
              if (screenshotsDir && issues.length > 0) {
                fs.mkdirSync(screenshotsDir, { recursive: true })
                const slug = (target.sourceTitle || target.title).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 20)
                await page.screenshot({ path: path.join(screenshotsDir, `gate_fail_${slug}_${lv.key}_p${p}_${vp.name}.png`) })
              }
            }
          }
        }
        if (auditedIds.size < wantedIds.size) {
          await page.evaluate(() => document.activeElement?.blur())
          await page.keyboard.press('ArrowDown')
          await page.waitForFunction(prev => {
            const id = document.querySelector('[data-story-slot="0"]')?.dataset.storyId
            return id && id !== prev
          }, readerId, { timeout: timeoutMs })
          await page.locator('[data-story-slot="0"] .post-head h1').waitFor({ state: 'visible', timeout: 10000 })
        }
      }
      for (const id of wantedIds) {
        if (!auditedIds.has(id)) {
          missingCoverage.push({ id, viewport: vp.name, reason: 'story_not_reached_in_reader' })
        }
      }
      console.error(`[layout-gate] ${vp.name}: audited ${auditedIds.size}/${wantedIds.size} stories`)
      await ctx.close()
    }

    if (includeBoundary) {
      for (const vp of [{ name: '320x568', width: 320, height: 568 }, { name: '375x560', width: 375, height: 560 }]) {
        const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } })
        await ctx.route('**/*', route => {
          const u = route.request().url()
          if (u.includes('firebase') || u.includes('identitytoolkit') || u.includes('securetoken') || u.includes('accounts.google.com')) return route.abort()
          return route.continue()
        })
        const page = await ctx.newPage()
        await page.goto(srv.url, { waitUntil: 'networkidle' })
        await waitForSettledReaderState(page, { expectedPage: 1, timeoutMs })
        const wideText = 'Widespread manufacturing transformations fundamentally restructured global communication infrastructure throughout twentieth-century industrial economies, compelling municipal authorities to modernize transportation corridors and regulatory frameworks across densely populated metropolitan regions.'
        const m = await page.evaluate(({ hText, bodyText }) => {
          const layer = document.querySelector('[data-story-slot="0"]')
          const h1 = layer.querySelector('.post-head h1')
          const body = layer.querySelector('.article-text, .saga-frame__body')
          const pager = layer.querySelector('.page-control')
          h1.innerText = hText
          body.innerText = bodyText
          let lastLineBottom = 0
          const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
          let node
          const range = document.createRange()
          while ((node = walker.nextNode())) {
            if (!node.nodeValue || !node.nodeValue.trim()) continue
            range.selectNodeContents(node)
            for (const r of range.getClientRects()) {
              if (r.height > 0) lastLineBottom = Math.max(lastLineBottom, r.bottom)
            }
          }
          return {
            overflowPx: Number((lastLineBottom - pager.getBoundingClientRect().top).toFixed(1)),
          }
        }, { hText: 'How Industrial Change Transformed Modern Cities', bodyText: wideText.slice(0, 285) })
        boundaryResults.push({ viewport: vp.name, charLen: 285, overflowPx: m.overflowPx, status: m.overflowPx <= 2 ? 'PASS' : 'FAIL' })
        await ctx.close()
      }
    }

    const failed = results.filter(r => r.status === 'FAIL')
    const boundaryFailed = boundaryResults.filter(r => r.status === 'FAIL')
    return {
      ok: results.length > 0 && failed.length === 0 && boundaryFailed.length === 0 && missingCoverage.length === 0,
      v3Count: v3Stories.length,
      v2SampleCount: includeV2Sample ? v2HighRiskSample.length : 0,
      totalChecks: results.length,
      passedChecks: results.length - failed.length,
      photoAreas: results.map(({id, viewport, level, page, photoArea}) => ({id, viewport, level, page, photoArea})),
      failedCount: failed.length,
      missingCoverage,
      failed,
      boundaryResults,
      durationMs: Date.now() - startedAt,
    }
  } finally {
    if (!sharedBrowser) await browser.close()
    await srv.close()
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = await runLayoutGate({
    screenshotsDir: process.env.LAYOUT_GATE_SCREENSHOTS || null,
  })
  console.log(JSON.stringify(res, null, 2))
  if (!res.ok) process.exitCode = 1
}
