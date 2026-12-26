import { test, expect } from '@playwright/test'

test.afterEach(async ({page}) => {
  // WebKit may still be prefetching the next shard when the assertions finish.
  await page.unrouteAll({behavior:'wait'})
})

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
  await expect(page.getByLabel('Word forms')).toContainText('carried out')
  await expect(page.getByRole('link',{name:/Cambridge Dictionary/})).toBeVisible()
  await page.getByRole('button',{name:'Save meaning',exact:true}).first().click()
  await expect(page.getByRole('button',{name:'Remove saved meaning'}).first()).toBeVisible()
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('dailyLoreWords') || '[]').length)).toBe(1)
  await page.evaluate(() => {
    const clear = IDBObjectStore.prototype.clear
    IDBObjectStore.prototype.clear = function () {
      const request = clear.call(this)
      if (this.name === 'senses') throw new DOMException('Storage full', 'QuotaExceededError')
      return request
    }
  })
  await page.getByRole('button',{name:'Remove saved meaning'}).first().click()
  await expect(page.getByRole('alert')).toContainText('could not be saved')
  await page.reload()
  await page.getByRole('button',{name:'Words',exact:true}).click()
  await expect(page.getByText('carry out',{exact:true}).first()).toBeVisible()
  expect(ai).toEqual([])
})

for (const total of [9, 10]) test('Reader navigates all ' + total + ' pages in each level', async ({page}) => {
  test.setTimeout(90000)
  await page.setViewportSize({width:390,height:844})
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.hostname !== '127.0.0.1') return route.abort()
    if (!/wiki-reader\/\d{4,}\.json$/.test(url.pathname)) return route.continue()
    const response = await route.fetch()
    const data = await response.json()
    // Pager fixture only. Never write expanded stories into the real catalog.
    for (const row of data) {
      for (const variant of Object.values(row.levelVariants)) {
        const pages = variant.pages
        variant.pages = Array.from({length: total}, (_,i) => pages[i % pages.length])
      }
      row.pages = row.levelVariants['B1-B2'].pages
    }
    await route.fulfill({response, json:data})
  })
  await page.goto('/')
  const layer = page.locator('[data-story-slot="0"]')
  const pager = layer.locator('.page-control')
  for (const key of ['A1-A2','B1-B2','C1-C2']) {
    await layer.getByRole('radio',{name: new RegExp(key)}).click()
    await layer.locator('[data-reading-level="' + key + '"] [data-level-phase="idle"]').waitFor()
    await expect(pager).toHaveAttribute('data-page-total', String(total))
    const reverse = key === 'B1-B2'
    for (let i = 0; i < total; i++) {
      if (i) await pager.locator(reverse ? '.page-arrow-prev' : '.page-arrow-next').click()
      await expect(pager).toHaveAttribute('data-page-num', String(reverse ? total-i : i+1))
      await expect(layer.locator('.article-text .word-token').first()).toBeVisible()
    }
  }
})
