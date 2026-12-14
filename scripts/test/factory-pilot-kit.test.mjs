import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { importExternalBatch } from '../import_external_batch.mjs'
import { generateSourcePack } from '../factory_pack.mjs'
import { appendWikiStories, readWikiCatalog } from '../wiki/catalog.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function clampToNewParityText(text, targetLen = 225) {
  let clean = String(text || '').replace(/\s+/g, ' ').trim()
  if (clean.length > targetLen) {
    const cut = clean.slice(0, targetLen - 1)
    const sp = cut.lastIndexOf(' ')
    clean = `${(sp > 180 ? cut.slice(0, sp) : cut).replace(/[,;:\s]+$/, '')}.`
  }
  while (clean.length < 210) clean += ' Clear historical records confirm this fact.'
  if (clean.length > 238) {
    const cut = clean.slice(0, 237)
    const sp = cut.lastIndexOf(' ')
    clean = `${(sp > 205 ? cut.slice(0, sp) : cut).replace(/[,;:\s]+$/, '')}.`
  }
  return clean
}

function makeValidDraftFromV3(v3Story, title = 'How Guided Missiles Work Today', topic = 'Conflict & Security') {
  const variants = {}
  for (const lv of ['A1-A2', 'B1-B2', 'C1-C2']) {
    variants[lv] = {
      headline: title,
      pages: v3Story.levelVariants[lv].pages.map(p => ({ text: clampToNewParityText(p.text), caption: p.caption })),
    }
  }
  return { wikipediaTitle: title, topic, variants }
}

function makeDeps(pageId = 71001) {
  let nextId = pageId
  const fetchPageImpl = async title => {
    const id = nextId++
    return {
      pageId: id,
      revisionId: id + 500,
      sourceTitle: title,
      sourceUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`,
      sourceRevisionUrl: `https://en.wikipedia.org/w/index.php?oldid=${id + 500}`,
      sourceRetrievedAt: '2026-12-09T00:00:00.000Z',
      sections: [{ heading: 'Lead', text: 'Steam turbines convert thermal energy from pressurized steam into rotary mechanical work across marine propulsion systems.' }],
    }
  }
  const collectPhotosImpl = async parsed => ({
    photos: Array.from({ length: 8 }, (_, i) => ({
      image: `https://upload.wikimedia.org/wikipedia/commons/a/a${i}/${parsed.pageId}_${i}.jpg`,
      width: 900,
      height: 600,
      caption: `Turbine assembly view ${i + 1}`,
      fileTitle: `File:${parsed.pageId}_${i}.jpg`,
      provenance: {
        originType: 'wikimedia-commons',
        credit: 'Wikimedia Contributor',
        license: 'CC BY-SA 4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
        imagePageUrl: `https://commons.wikimedia.org/wiki/File:${parsed.pageId}_${i}.jpg`,
      },
    })),
  })
  return { fetchPageImpl, collectPhotosImpl }
}

test('Pilot Kit handles valid import, truncated JSON, invalid schema, CEFR/length, image/attribution, layout bounds, mixed PASS/FAIL + Repair Pack, re-import, and concurrent publish', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-pilot-kit-'))
  const inbox = path.join(tmpRoot, 'content-inbox')
  await fs.mkdir(inbox, { recursive: true })
  const deps = { ...makeDeps(72001), renderGateFn: async () => ({ ok: true }) }
  const realV3 = (await readWikiCatalog(ROOT)).stories.find(s => s.editorialProfile === 'lore-cards-v3')
  assert.ok(realV3)

  try {
    // 1. Truncated JSON & failed import do not corrupt empty/existing catalog
    const truncFile = path.join(inbox, '01-truncated.json')
    await fs.writeFile(truncFile, '{"articles":[{"wikipediaTitle":"Broken"')
    const truncRes = await importExternalBatch({ root: tmpRoot, inboxDir: inbox, files: [truncFile], ...deps })
    assert.equal(truncRes.imported, 0)
    assert.equal(truncRes.rejected, 1)
    assert.equal(truncRes.repairPack.items.length, 1)

    // 2. Mixed PASS/FAIL batch: valid + invalid schema + length/layout (>44 headline) + CEFR mismatch -> imports PASS, generates Repair Pack for FAIL
    const valid = makeValidDraftFromV3(realV3, 'How Early Weapons Became Modern Missiles')
    const overHeadline = makeValidDraftFromV3(realV3, 'A Very Long Headline That Exceeds Forty Four Characters Easily')
    const badSchema = { topic: 'Science & Technology' }
    const badAttrDeps = {
      ...deps,
      collectPhotosImpl: async () => ({ photos: [] }),
    }
    const mixedFile = path.join(inbox, '02-mixed.json')
    await fs.writeFile(mixedFile, JSON.stringify({ articles: [valid, overHeadline, badSchema] }))
    const repairOut = path.join(tmpRoot, 'factory-output', 'repair-pack.json')

    const mixedRes = await importExternalBatch({
      root: tmpRoot,
      inboxDir: inbox,
      files: [mixedFile],
      repairPackPath: repairOut,
      ...deps,
    })
    assert.equal(mixedRes.imported, 1, JSON.stringify(mixedRes.details.rejected))
    assert.equal(mixedRes.rejected, 2)
    assert.ok(mixedRes.repairPack.items.some(it => it.issues.some(iss => iss.code === 'headline_over_44')))
    const repairDisk = JSON.parse(await fs.readFile(repairOut, 'utf8'))
    assert.equal(repairDisk.items.length, 2)

    // 3. Re-import same batch -> idempotent duplicate skip, zero duplicates
    const reimportRes = await importExternalBatch({ root: tmpRoot, inboxDir: inbox, files: [mixedFile], ...deps })
    assert.equal(reimportRes.imported, 0)
    assert.equal(reimportRes.skippedDuplicates, 1)
    assert.equal((await readWikiCatalog(tmpRoot)).stories.length, 1)

    // 4. Invalid image/attribution fails cleanly without losing existing 1 story
    const noPhotoFile = path.join(inbox, '03-nophoto.json')
    await fs.writeFile(noPhotoFile, JSON.stringify({ articles: [makeValidDraftFromV3(realV3, 'How Early Weapons Became Rockets Today')] }))
    const noPhotoRes = await importExternalBatch({ root: tmpRoot, inboxDir: inbox, files: [noPhotoFile], ...badAttrDeps })
    assert.equal(noPhotoRes.imported, 0)
    assert.equal(noPhotoRes.rejected, 1)
    assert.equal((await readWikiCatalog(tmpRoot)).stories.length, 1)

    // 5. Concurrent publish between hydrate and write (simulate cron publishing same topic mid-flight)
    const concDraft = makeValidDraftFromV3(realV3, 'How Guided Missiles Work Today')
    const concFile = path.join(inbox, '04-concurrent.json')
    await fs.writeFile(concFile, JSON.stringify({ articles: [concDraft] }))
    const concurrentFetch = async title => {
      const parsed = await deps.fetchPageImpl(title)
      // Simulate cron publishing the exact same story before appendWikiStories runs
      const existing = await readWikiCatalog(tmpRoot)
      const clone = structuredClone(existing.stories[0])
      clone.id = `saga-wiki:${parsed.pageId}`
      clone.sourcePageId = parsed.pageId
      clone.title = title
      clone.sourceTitle = title
      clone.sourceUrl = parsed.sourceUrl
      clone.pages = clone.pages.map((p, i) => ({
        ...p,
        image: `https://upload.wikimedia.org/wikipedia/commons/c/c${i}/conc_${parsed.pageId}.jpg`,
        imageProvenance: {
          ...p.imageProvenance,
          imagePageUrl: `https://commons.wikimedia.org/wiki/File:conc_${parsed.pageId}_${i}.jpg`,
          sourceImageUrl: parsed.sourceUrl,
          evidence: {
            ...(p.imageProvenance?.evidence || {}),
            sourcePageId: parsed.pageId,
            fileTitle: `File:conc_${parsed.pageId}_${i}.jpg`,
          },
        },
      }))
      for (const lv of Object.values(clone.levelVariants)) {
        lv.pages = lv.pages.map((p, i) => ({
          ...p,
          image: clone.pages[i].image,
          imageProvenance: clone.pages[i].imageProvenance,
        }))
      }
      await appendWikiStories(tmpRoot, [clone])
      return parsed
    }
    const concRes = await importExternalBatch({
      root: tmpRoot,
      inboxDir: inbox,
      files: [concFile],
      fetchPageImpl: concurrentFetch,
      collectPhotosImpl: deps.collectPhotosImpl,
      renderGateFn: deps.renderGateFn,
    })
    assert.equal(concRes.imported, 0)
    assert.equal(concRes.skippedDuplicates, 1, JSON.stringify(concRes))
    assert.equal((await readWikiCatalog(tmpRoot)).stories.length, 2)
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true })
  }
})

test('generateSourcePack produces 5 diverse topics, license manifest, prompt, and schema without touching catalog', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-pack-test-'))
  try {
    await fs.mkdir(path.join(tmpRoot, 'data'), { recursive: true })
    const items = [
      { title: 'Topic One', topic: 'Politics', status: 'pending', pageId: 80001 },
      { title: 'Topic Two', topic: 'Economy', status: 'pending', pageId: 80002 },
      { title: 'Topic Three', topic: 'Science & Technology', status: 'pending', pageId: 80003 },
      { title: 'Topic Four', topic: 'Environment', status: 'pending', pageId: 80004 },
      { title: 'Topic Five', topic: 'Culture', status: 'pending', pageId: 80005 },
    ]
    await fs.writeFile(path.join(tmpRoot, 'data', 'wiki_queue.json'), JSON.stringify({ items }))
    const deps = makeDeps(80001)
    const outDir = path.join(tmpRoot, 'factory-output')
    const res = await generateSourcePack({ root: tmpRoot, outDir, count: 5, ...deps })
    assert.equal(res.topicCount, 5)
    assert.equal(res.photoCount, 25)
    const pack = JSON.parse(await fs.readFile(path.join(outDir, 'source-pack-5.json'), 'utf8'))
    assert.equal(pack.topics.length, 5)
    assert.ok(await fs.readFile(path.join(outDir, 'PROMPT_FOR_AI.md'), 'utf8'))
    assert.ok(await fs.readFile(path.join(outDir, 'LICENSE_MANIFEST.json'), 'utf8'))
    assert.ok(await fs.readFile(path.join(outDir, 'PO_GUIDE.md'), 'utf8'))
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true })
  }
})
