import fs from 'node:fs'
import path from 'node:path'

export const WIKI_DIR = path.resolve(process.cwd(), 'public', 'wiki-reader')

export function loadActiveCatalogManifest() {
  const manifest = JSON.parse(fs.readFileSync(path.join(WIKI_DIR, 'manifest.json'), 'utf8'))
  const idx = JSON.parse(fs.readFileSync(path.join(WIKI_DIR, manifest.catalogIndex), 'utf8'))
  const shards = fs.readdirSync(WIKI_DIR).filter((f) => /^\d{4}\.json$/.test(f)).sort()
  const stories = []
  for (const shard of shards) {
    const parsed = JSON.parse(fs.readFileSync(path.join(WIKI_DIR, shard), 'utf8'))
    for (const s of Array.isArray(parsed) ? parsed : [parsed]) {
      stories.push(s)
    }
  }
  return { manifest, idx, shards, stories }
}

export async function advanceStory(page, id) {
  await page.evaluate(() => document.activeElement?.blur?.())
  await page.keyboard.press('ArrowDown')
  await page.waitForFunction(prev => {
    const active = document.querySelector('[data-story-slot="0"]')
    return active?.dataset.storyId && active.dataset.storyId !== prev && active.querySelector('.word-token') !== null
  }, id, { timeout: 5000 }).catch(async error => {
    const current = await page.locator('[data-story-slot="0"]').evaluate(el => ({
      id: el.dataset.storyId, index: el.dataset.storyIndex, next: !!document.querySelector('[data-story-slot="+1"]'),
      dialog: !!document.querySelector('[role="dialog"]'),
    }))
    throw new Error(`Reader failed to advance from ${id}: ${JSON.stringify(current)}`, { cause: error })
  })
}
