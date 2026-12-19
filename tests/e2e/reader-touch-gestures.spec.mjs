import { test, expect } from '@playwright/test'

async function blockAuthRequests(ctx) {
  await ctx.route('**/*', (route) => {
    const u = route.request().url()
    if (u.includes('firebase') || u.includes('identitytoolkit') || u.includes('securetoken') || u.includes('accounts.google.com')) {
      return route.abort()
    }
    return route.continue()
  })
}

async function waitForReady(page) {
  await page.waitForSelector('.story-layer:not(.outgoing) .article-text .word-token', { timeout: 20_000 })
  await page.waitForTimeout(150)
}

async function dispatchTouchSwipe(page, selector, startX, startY, endX, endY, { steps = 6, stepDelayMs = 18, track = false } = {}) {
  return page.evaluate(
    async ({ sel, sx, sy, ex, ey, nSteps, delay, track }) => {
      const target = document.querySelector(sel)
      if (!target) throw new Error(`Missing touch target: ${sel}`)

      let usePointerFallback = false
      const fire = (type, x, y, changedOnly = false) => {
        if (!usePointerFallback) {
          try {
            const touch = new Touch({
              identifier: 1,
              target,
              clientX: x,
              clientY: y,
              pageX: x,
              pageY: y,
              screenX: x,
              screenY: y,
            })
            const ev = new TouchEvent(type, {
              bubbles: true,
              cancelable: true,
              touches: changedOnly ? [] : [touch],
              targetTouches: changedOnly ? [] : [touch],
              changedTouches: [touch],
            })
            target.dispatchEvent(ev)
            return
          } catch {
            usePointerFallback = true
          }
        }
        const pType = type === 'touchstart' ? 'pointerdown' : type === 'touchmove' ? 'pointermove' : 'pointerup'
        target.dispatchEvent(new PointerEvent(pType, {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          pointerType: 'touch',
          isPrimary: true,
          clientX: x,
          clientY: y,
        }))
      }

      fire('touchstart', sx, sy, false)
      for (let i = 1; i <= nSteps; i++) {
        await new Promise((r) => setTimeout(r, delay))
        const x = sx + ((ex - sx) * i) / nSteps
        const y = sy + ((ey - sy) * i) / nSteps
        fire('touchmove', x, y, false)
      }
      await new Promise((r) => setTimeout(r, delay))
      const surface = target.closest('.page-surface')
      const left = () => surface.getBoundingClientRect().left
      const positions = track ? [left()] : []
      fire('touchend', ex, ey, true)
      if (!track) return
      // Sample only the outgoing page; the incoming page legitimately starts on the right.
      while (surface.isConnected && surface.style.opacity === '0' && positions.length < 60) {
        positions.push(left())
        await new Promise(requestAnimationFrame)
      }
      return positions
    },
    { sel: selector, sx: startX, sy: startY, ex: endX, ey: endY, nSteps: steps, delay: stepDelayMs, track }
  )
}

test.describe('Reader Touch Gestures (Chromium & WebKit, hasTouch: true)', () => {
  for (const vp of [
    { name: 'short-414x620', width: 414, height: 620 },
    { name: 'tall-390x844', width: 390, height: 844 },
  ]) {
    test(`[${vp.name}] horizontal swipe, diagonal swipe, vertical swipe, end-card swipe, tap lookup & modal lock`, async ({ browser }) => {
      test.setTimeout(90_000)
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, hasTouch: true })
      await blockAuthRequests(ctx)
      const page = await ctx.newPage()
      await page.goto('/', { waitUntil: 'domcontentloaded' })
      await waitForReady(page)

      const story0Title = (await page.locator('.story-layer:not(.outgoing) .post-head h1').first().textContent() || '').trim()
      const cx = Math.round(vp.width * 0.5)
      const cy = Math.round(vp.height * 0.55)

      // 1. Slow horizontal swipe left -> page 2 (story unchanged)
      await dispatchTouchSwipe(page, '.story-layer:not(.outgoing) .reading-card', cx + 80, cy, cx - 80, cy, { steps: 8, stepDelayMs: 20 })
      await page.waitForFunction(() => Number(document.querySelector('.story-layer:not(.outgoing) .page-control')?.getAttribute('data-page-num') || '0') === 2, null, { timeout: 5000 })
      expect((await page.locator('.story-layer:not(.outgoing) .post-head h1').first().textContent() || '').trim()).toBe(story0Title)

      // 2. Quick short horizontal flick right -> back to page 1
      await dispatchTouchSwipe(page, '.story-layer:not(.outgoing) .reading-card', cx - 30, cy, cx + 30, cy, { steps: 3, stepDelayMs: 8 })
      await page.waitForFunction(() => Number(document.querySelector('.story-layer:not(.outgoing) .page-control')?.getAttribute('data-page-num') || '0') === 1, null, { timeout: 5000 })

      // 3. ~20-degree diagonal horizontal swipe left -> still locks X and goes to page 2
      await dispatchTouchSwipe(page, '.story-layer:not(.outgoing) .reading-card', cx + 70, cy, cx - 70, cy - 35, { steps: 6, stepDelayMs: 16 })
      await page.waitForFunction(() => Number(document.querySelector('.story-layer:not(.outgoing) .page-control')?.getAttribute('data-page-num') || '0') === 2, null, { timeout: 5000 })

      // 4. Vertical swipe up -> next story (page resets to 1)
      await dispatchTouchSwipe(page, '.story-layer:not(.outgoing) .reading-card', cx, cy + 90, cx, cy - 90, { steps: 7, stepDelayMs: 18 })
      await page.waitForFunction(
        (prev) => {
          const el = document.querySelector('.story-layer:not(.outgoing) .post-head h1')
          return el && el.textContent.trim() !== prev
        },
        story0Title,
        { timeout: 5000 }
      )
      const story1Title = (await page.locator('.story-layer:not(.outgoing) .post-head h1').first().textContent() || '').trim()
      expect(story1Title).not.toBe(story0Title)

      // 5. Quick vertical flick down -> previous story
      await dispatchTouchSwipe(page, '.story-layer:not(.outgoing) .reading-card', cx, cy - 35, cx, cy + 35, { steps: 3, stepDelayMs: 8 })
      await page.waitForFunction(
        (prev) => {
          const el = document.querySelector('.story-layer:not(.outgoing) .post-head h1')
          return el && el.textContent.trim() === prev
        },
        story0Title,
        { timeout: 5000 }
      )

      // 6. Navigate to end-card and vertical swipe up -> advances to next story
      for (let i = 0; i < 12; i++) {
        if ((await page.locator('.story-layer:not(.outgoing) .story-end').count()) > 0) break
        await page.locator('.story-layer:not(.outgoing) .page-arrow-next').click()
        await page.waitForTimeout(60)
      }
      await expect(page.locator('.story-layer:not(.outgoing) .story-end')).toBeVisible()
      await dispatchTouchSwipe(page, '.story-layer:not(.outgoing) .story-end', cx, cy + 70, cx, cy - 70, { steps: 6, stepDelayMs: 16 })
      await page.waitForFunction(
        (prev) => {
          const el = document.querySelector('.story-layer:not(.outgoing) .post-head h1')
          return el && el.textContent.trim() !== prev
        },
        story0Title,
        { timeout: 5000 }
      )

      // 7. Tap word -> opens dictionary; while dictionary open, swipe does not change page
      await page.locator('.story-layer:not(.outgoing) .word-token').first().tap()
      await expect(page.locator('.dictionary-sheet')).toBeVisible({ timeout: 5000 })
      const pageBeforeModalSwipe = await page.locator('.story-layer:not(.outgoing) .page-control').getAttribute('data-page-num')
      await dispatchTouchSwipe(page, '.story-layer:not(.outgoing) .reading-card', cx + 80, cy, cx - 80, cy, { steps: 6, stepDelayMs: 16 })
      await page.waitForTimeout(200)
      expect(await page.locator('.story-layer:not(.outgoing) .page-control').getAttribute('data-page-num')).toBe(pageBeforeModalSwipe)

      // Close dictionary and verify controls (< >, A/B/C, LISTEN, bottom nav)
      await page.locator('.dictionary-sheet .dict-close-btn').tap()
      await expect(page.locator('.dictionary-sheet')).toBeHidden({ timeout: 5000 })
      await page.locator('.story-layer:not(.outgoing) button[role="radio"][aria-label="Level C (C1-C2 Advanced)"]').tap()
      await expect(page.locator('.story-layer:not(.outgoing) button[role="radio"][aria-label="Level C (C1-C2 Advanced)"]')).toHaveAttribute('aria-checked', 'true')
      await page.waitForTimeout(200)
      await page.locator('.story-layer:not(.outgoing) .page-arrow-next').tap()
      await expect(page.locator('.story-layer:not(.outgoing) .page-control')).toHaveAttribute('data-page-num', '2')
      await page.locator('.story-layer:not(.outgoing) .saga-toolbar-audio').tap()
      await page.locator('.bottom-nav button', { hasText: 'Words' }).tap()
      await expect(page.locator('.saga-tab-panel--words')).toBeVisible()

      await ctx.close()
    })
  }

  test('Regression: horizontal swipe still works even when .page-surface has forced vertical overflow', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true })
    await blockAuthRequests(ctx)
    const page = await ctx.newPage()
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await waitForReady(page)

    // Force artificial vertical overflow on .page-surface (simulating extreme OS font scaling)
    await page.evaluate(() => {
      const surf = document.querySelector('.story-layer:not(.outgoing) .page-surface')
      const spacer = document.createElement('div')
      spacer.style.height = '600px'
      spacer.style.flexShrink = '0'
      surf.appendChild(spacer)
    })
    const isOverflowing = await page.evaluate(() => {
      const surf = document.querySelector('.story-layer:not(.outgoing) .page-surface')
      return surf.scrollHeight > surf.clientHeight + 2
    })
    expect(isOverflowing).toBe(true)

    // Horizontal swipe must STILL advance from page 1 to page 2!
    await dispatchTouchSwipe(page, '.story-layer:not(.outgoing) .reading-card', 280, 450, 100, 450, { steps: 6, stepDelayMs: 16 })
    await page.waitForFunction(() => Number(document.querySelector('.story-layer:not(.outgoing) .page-control')?.getAttribute('data-page-num') || '0') === 2, null, { timeout: 5000 })

    await ctx.close()
  })
})

for (const target of ['img.hero-photo', '.word-token']) {
  test(`Swiping left from ${target} never springs back before the page changes`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true })
    try {
      await blockAuthRequests(ctx)
      const page = await ctx.newPage()
      await page.goto('/', { waitUntil: 'domcontentloaded' })
      await waitForReady(page)
      const selector = '[data-story-slot="0"] ' + target
      const start = page.locator(selector).first()
      await expect(start).toBeVisible()
      await page.locator('[data-story-slot="0"] img.hero-photo').evaluate(async img => {
        await document.fonts.ready
        await img.decode()
        await Promise.all(document.querySelector('[data-story-slot="0"]').getAnimations({ subtree: true })
          .filter(anim => Number.isFinite(anim.effect.getComputedTiming().endTime)).map(anim => anim.finished))
      })
      const box = await page.locator(selector).evaluateAll(nodes => {
        const chosen = nodes.find(node => node.getBoundingClientRect().right > 245) || nodes[0]
        chosen.setAttribute('data-swipe-origin', '')
        return chosen.getBoundingClientRect().toJSON()
      })
      const x = box.x + box.width / 2
      const y = box.y + box.height / 2
      const initial = await page.locator('[data-story-slot="0"] .page-surface').boundingBox()
      const positions = await dispatchTouchSwipe(page, '[data-swipe-origin]', x, y, Math.max(2, x - 160), y, { steps: 10, track: true })
      expect(positions[0]).toBeLessThan(initial.x - 60)
      expect(positions.length).toBeGreaterThan(2)
      expect(Math.max(...positions)).toBeLessThanOrEqual(positions[0] + 1)
      await expect(page.locator('[data-story-slot="0"] .page-control')).toHaveAttribute('data-page-num', '2')
    } finally {
      await ctx.close()
    }
  })
}
