import { test, expect } from '@playwright/test'

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'wait' })
})

test('reopening offers the half-read story once and returns to the same page', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort())
  const active = page.locator('[data-story-slot="0"]')
  const prompt = page.getByRole('complementary', { name: 'Continue reading' })
  await page.goto('/')
  await expect(active.locator('.word-token').first()).toBeVisible()
  await expect(prompt).toHaveCount(0)
  const id = await active.getAttribute('data-story-id')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  const text = active.locator('.article-text')
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('saga_resume_reading_v1'))?.page)).toBe(2)
  const words = await text.first().textContent()

  await page.reload()
  await expect(prompt).toContainText('You stopped on page 3')
  await expect(active).not.toHaveAttribute('data-story-id', id)
  await prompt.getByRole('button', { name: 'Continue', exact: true }).click()
  await expect(prompt).toHaveCount(0)
  await expect(active).toHaveAttribute('data-story-id', id)
  await expect(text.first()).toHaveText(words)

  await page.reload()
  await prompt.getByRole('button', { name: 'Not now' }).click()
  await expect(prompt).toHaveCount(0)
  await page.reload()
  await expect(active.locator('.word-token').first()).toBeVisible()
  await expect(prompt).toHaveCount(0)
})
