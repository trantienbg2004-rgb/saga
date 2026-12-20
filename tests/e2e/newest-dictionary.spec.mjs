import { test, expect } from '@playwright/test'

test('Newest can open the latest indexed story; phrase lookup and saving stay local', async ({page}) => {
  await page.setViewportSize({width: 375, height: 667})
  const ai = []
  const stories = new Map()
  let latest
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (/generativelanguage|openai|groq/.test(url.hostname)) ai.push(url.hostname)
    if (url.hostname !== '127.0.0.1') return route.abort()
    if (!/wiki-reader\/(catalog-index[^/]*|\d{4,})\.json$/.test(url.pathname)) return route.continue()
    const response = await route.fetch()
    const data = await response.json()
    if (Array.isArray(data)) {
      for (const row of data) {
        stories.set(row.sourceUrl, row)
        for (const variant of Object.values(row.levelVariants)) {
          variant.pages[0].text = 'They carried out a test. ' + variant.pages[0].text.slice(25)
        }
      }
    } else latest = data.entries.sort((a,b) => Date.parse(b.publishedAt)-Date.parse(a.publishedAt))[0]
    await route.fulfill({response, json: data})
  })
  await page.goto('/')
  await page.getByRole('button',{name:'Newest',exact:true}).click()
  const dialog = page.getByRole('dialog',{name:'Newest'})
  const first = dialog.locator(':scope > button').first()
  await expect(first).toContainText(latest.title)
  await first.click()
  await expect(dialog).not.toBeVisible()
  const layer = page.locator('.story-layer:not(.outgoing)')
  const titles = Object.values(stories.get(latest.id).levelVariants).map(v => v.headline)
  await expect.poll(async () => titles.includes((await layer.locator('h1').first().textContent()).trim())).toBe(true)
  await layer.getByRole('button',{name:'carried out',exact:true}).first().click()
  await expect(page.locator('.dict-head-title-wrap')).toContainText(/carry out/i)
  await expect(page.getByRole('link',{name:/Cambridge Dictionary/})).toBeVisible()
  await page.getByRole('button',{name:'Save meaning',exact:true}).first().click()
  await expect(page.getByRole('button',{name:'Remove saved meaning'}).first()).toBeVisible()
  await page.reload()
  await page.getByRole('button',{name:'Words',exact:true}).click()
  await expect(page.getByText('carry out',{exact:true}).first()).toBeVisible()
  expect(ai).toEqual([])
})
