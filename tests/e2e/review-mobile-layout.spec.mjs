import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'

const VIEWPORTS = [
  { width: 320, height: 568 },
  { width: 375, height: 667 },
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
]

const SEEDED_WORDS = [
  {
    id: 'spontaneous',
    word: 'spontaneous',
    photoUrl: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="teal"/></svg>',
    displayWord: 'spontaneous',
    pos: 'adjective',
    ipa: '/spɒnˈteɪ.ni.əs/',
    cefr: 'B2',
    definition: 'Not planned.',
    meaning: 'Not planned.',
    vietnamese: 'tự phát, không có kế hoạch trước',
    contextSentence: 'Their decision to travel across the country was completely spontaneous and joyful.',
    storyTitle: 'Everyday Decisions',
    savedAt: '2026-12-01T10:00:00.000Z',
    due: '2026-12-01T10:00:00.000Z',
  },
]

const SCREENSHOT_DIR = process.env.REVIEW_SCREENSHOT_DIR || ''
const SCREENSHOT_TAG = process.env.REVIEW_SCREENSHOT_TAG || 'run'

async function maybeCapture(page, vp, side) {
  if (!SCREENSHOT_DIR) return
  if (vp.width !== 375 && vp.width !== 390) return
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true })
  const filePath = path.join(SCREENSHOT_DIR, `review-${SCREENSHOT_TAG}-${vp.width}x${vp.height}-${side}.png`)
  await page.screenshot({ path: filePath })
}

test.describe('Review tab mobile card layout', () => {
  for (const vp of VIEWPORTS) {
    test(`Review front and back fit cleanly without clipping at ${vp.width}x${vp.height}`, async ({ page }) => {
      await page.setViewportSize(vp)
      await page.addInitScript((words) => {
        try {
          window.localStorage.setItem('dailyLoreWords', JSON.stringify(words))
        } catch {
          // ignore
        }
      }, SEEDED_WORDS)

      await page.goto('/', { waitUntil: 'domcontentloaded' })
      const title = page.locator('[data-story-slot="0"] .post-head h1').first()
      await expect(title).toHaveCSS('text-align', 'left')
      await expect(title).toHaveCSS('text-wrap-style', 'auto')
      await expect(title).toHaveCSS('word-spacing', '0px')
      await page.locator('.bottom-nav button', { hasText: 'Review' }).click()

      const reviewCard = page.locator('.cloze-card')
      await expect(reviewCard).toBeVisible({ timeout: 15_000 })
      await page.waitForTimeout(600)

      await maybeCapture(page, vp, 'front')

      const photo = reviewCard.locator('.cloze-face--front img')
      await expect(photo).toHaveCSS('object-fit', 'contain')
      expect((await photo.boundingBox()).height).toBeGreaterThan(vp.height * 0.28)

      const frontMetrics = await page.evaluate(() => {
        const header = document.querySelector('.saga-tab-panel--review .section-header')
        const stage = document.querySelector('.saga-tab-panel--review .review-stage')
        const card = document.querySelector('.cloze-card')
        const frontFace = document.querySelector('.cloze-face--front')
        const actions = document.querySelector('.soft-review-actions')
        const nav = document.querySelector('.bottom-nav')
        const prompt = document.querySelector('.cloze-prompt')

        const hr = header?.getBoundingClientRect()
        const sr = stage?.getBoundingClientRect()
        const cr = card?.getBoundingClientRect()
        const fr = frontFace?.getBoundingClientRect()
        const ar = actions?.getBoundingClientRect()
        const nr = nav?.getBoundingClientRect()
        const pr = prompt?.getBoundingClientRect()

        return {
          vh: window.innerHeight,
          headerBottom: hr?.bottom ?? 0,
          stageTop: sr?.top ?? 0,
          stageBottom: sr?.bottom ?? 0,
          cardTop: cr?.top ?? 0,
          cardBottom: cr?.bottom ?? 0,
          cardHeight: cr?.height ?? 0,
          frontTop: fr?.top ?? 0,
          frontBottom: fr?.bottom ?? 0,
          actionsTop: ar?.top ?? 0,
          actionsBottom: ar?.bottom ?? 0,
          navTop: nr?.top ?? 0,
          promptBottom: pr?.bottom ?? 0,
        }
      })

      expect(frontMetrics.cardTop).toBeGreaterThanOrEqual(frontMetrics.headerBottom - 1)
      expect(frontMetrics.cardBottom).toBeLessThanOrEqual(frontMetrics.actionsTop + 1)
      expect(frontMetrics.actionsBottom).toBeLessThanOrEqual(frontMetrics.navTop + 1)
      expect(frontMetrics.navTop - frontMetrics.actionsBottom).toBeLessThan(32)
      await expect(reviewCard.locator('.cloze-face--back')).toBeHidden()
      expect(frontMetrics.promptBottom).toBeLessThanOrEqual(frontMetrics.frontBottom + 1)

      const availableBetweenHeaderAndActions = frontMetrics.actionsTop - frontMetrics.headerBottom
      expect(frontMetrics.cardHeight).toBeGreaterThanOrEqual(availableBetweenHeaderAndActions * 0.7)

      // Flip card to back face
      const flip = page.getByRole('button', { name: 'Flip card' })
      await expect(flip).toBeVisible()
      expect((await flip.boundingBox()).y).toBeGreaterThanOrEqual(frontMetrics.cardBottom - 1)
      if (vp.width >= 1000) expect((await reviewCard.boundingBox()).width).toBeGreaterThan(520)
      await flip.click()
      await expect(reviewCard).toHaveAttribute('data-revealed', 'true')
      await page.waitForTimeout(550)

      await maybeCapture(page, vp, 'back')

      const backMetrics = await page.evaluate(() => {
        const backFace = document.querySelector('.cloze-face--back')
        const answer = document.querySelector('.cloze-face--back .cloze-card-answer')
        const meaning = document.querySelector('.cloze-face--back .review-meaning')
        const actions = document.querySelector('.soft-review-actions')
        const nav = document.querySelector('.bottom-nav')

        const br = backFace?.getBoundingClientRect()
        const ansRect = answer?.getBoundingClientRect()
        const mr = meaning?.getBoundingClientRect()
        const ar = actions?.getBoundingClientRect()
        const nr = nav?.getBoundingClientRect()

        return {
          backTop: br?.top ?? 0,
          backBottom: br?.bottom ?? 0,
          backHeight: br?.height ?? 0,
          answerClientHeight: answer?.clientHeight ?? 0,
          answerScrollHeight: answer?.scrollHeight ?? 0,
          answerBottom: ansRect?.bottom ?? 0,
          meaningBottom: mr?.bottom ?? 0,
          meaningTop: mr?.top ?? 0,
          actionsTop: ar?.top ?? 0,
          navTop: nr?.top ?? 0,
          meaningText: meaning?.textContent?.trim() ?? '',
        }
      })

      await expect(reviewCard.locator('.cloze-face--front')).toBeHidden()
      await expect(reviewCard).not.toContainText(SEEDED_WORDS[0].vietnamese)
      await expect(page.getByRole('button', { name: 'Got it' })).toBeVisible()
      await expect(reviewCard.locator('.cloze-face--back img')).toHaveCSS('object-fit', 'contain')
      expect(backMetrics.backBottom - backMetrics.meaningBottom).toBeLessThan(backMetrics.backHeight * 0.2)
      expect(backMetrics.meaningText).toContain('Not planned.')
      expect(backMetrics.backBottom).toBeLessThanOrEqual(backMetrics.actionsTop + 1)
      expect(backMetrics.actionsTop).toBeLessThanOrEqual(backMetrics.navTop)
      // Ensure meaning is not clipped below the visible back card face
      expect(backMetrics.meaningBottom).toBeLessThanOrEqual(backMetrics.backBottom + 1)
      // And ensure answer container itself doesn't clip content without scroll
      expect(backMetrics.answerScrollHeight).toBeLessThanOrEqual(backMetrics.answerClientHeight + 2)
    })
  }
})
