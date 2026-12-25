import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { importExternalBatch, parseExternalBatchJson } from '../import_external_batch.mjs'
import { prepareStudioBatch, STUDIO_CACHE_FILENAME, STUDIO_PROMPT_FILENAME } from '../prepare_studio_batch.mjs'
import { readWikiCatalog } from '../wiki/catalog.mjs'
import { verifyWikiRelease } from '../build-reader-index.mjs'

const sha256 = s => createHash('sha256').update(s).digest('hex')

function makeMockStory({ pageId = 90001, title = 'How Canal Locks Link Two Oceans', imageUrl = 'https://upload.wikimedia.org/wikipedia/commons/a/a1/Canal_Test.jpg' } = {}) {
  const sourceUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`
  const sourceRevisionUrl = `https://en.wikipedia.org/w/index.php?oldid=${pageId + 100}`
  const excerpt = 'Engineers built a large canal across the narrow strip of land to connect two oceans for cargo ships and global trade.'
  const evidence = [{ id: 'P1', hash: sha256(excerpt), excerpt, heading: 'Lead' }]
  const makePages = prose => Array.from({ length: 5 }, (_, i) => ({
    text: `${prose} Part ${i + 1} adds clear facts.`,
    image: `https://upload.wikimedia.org/wikipedia/commons/a/a${i}/Canal_Test_${i}.jpg`,
    imageWidth: 800,
    imageHeight: 600,
    caption: `Canal lock chamber photo ${i + 1}`,
    imageProvenance: {
      credit: 'Wikimedia Commons Contributor',
      license: 'CC BY-SA 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
      imagePageUrl: `https://commons.wikimedia.org/wiki/File:Canal_Test_${i}.jpg`,
      sourceImageUrl: sourceUrl,
      sourceRevisionUrl,
      evidence: { sourcePageId: pageId, sourceRevisionId: pageId + 100, pageIndex: i, fileTitle: `File:Canal_Test_${i}.jpg` },
    },
    evidenceIds: ['P1'],
  }))
  const a1 = makePages('Workers built a big water road for ships across the narrow land. Boats move fast between two oceans and carry food and goods to busy towns. People save time and fuel on long sea trips.')
  const b1 = makePages('Engineers designed a major waterway to link two oceans across a narrow strip of land. Large cargo ships pass through concrete locks instead of sailing around distant southern coasts.')
  const c1 = makePages('Civil engineers built an interoceanic waterway whose hydraulic lock chambers reshaped global maritime logistics. Cargo vessels avoided long southern routes and crossed continents faster.')
  return {
    id: `saga-wiki:${pageId}`,
    title,
    sourceTitle: title,
    sourceUrl,
    sourceName: 'English Wikipedia',
    publisher: 'Wikipedia contributors',
    sourcePageId: pageId,
    sourceRevisionId: pageId + 100,
    sourceRevisionUrl,
    sourceRetrievedAt: '2026-12-01T00:00:00.000Z',
    contentType: 'wiki',
    readingKind: 'full',
    editorialVersion: 2,
    readerLayoutVersion: 4,
    cardFloorVersion: 2,
    editorialProfile: 'lore-cards-v2',
    category: 'History & Geography',
    publishedAt: '2026-12-01T12:00:00.000Z',
    license: 'CC BY-SA 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    attribution: 'Adapted from English Wikipedia contributors under CC BY-SA 4.0.',
    levelVariants: {
      'A1-A2': { headline: title, pages: a1 },
      'B1-B2': { headline: title, pages: b1 },
      'C1-C2': { headline: title, pages: c1 },
    },
    pages: b1,
    sourceEvidence: evidence,
    editorialState: 'Source-grounded automated checks',
  }
}

test('parseExternalBatchJson strips markdown fences and accepts array or { articles } wrapper', () => {
  const arr = parseExternalBatchJson('```json\n{"articles":[{"wikipediaTitle":"Test"}]}\n```')
  assert.equal(arr.length, 1)
  assert.equal(arr[0].wikipediaTitle, 'Test')
})

test('importExternalBatch validates, deduplicates idempotently, rejects invalid items, and passes verifyWikiRelease', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-import-test-'))
  const inboxDir = path.join(tmpRoot, 'content-inbox')
  await fs.mkdir(inboxDir, { recursive: true })

  const validStory = makeMockStory({ pageId: 90001, title: 'How Canal Locks Link Two Oceans' })
  // Negative control: 234/242/301 (diff=67 > 60, C1-C2 > 285) MUST be rejected and never written to catalog.
  const parityFailStory = makeMockStory({ pageId: 90002, title: 'How Legacy Drift Fails Parity Gate' })
  parityFailStory.levelVariants['A1-A2'].pages.forEach((p, i) => {
    p.text = `Workers built a big water road for ships across the narrow land. Boats move fast between two oceans and carry food and goods to busy towns. People save time and fuel every day on long sea trips across the sea. Part ${i + 1} adds clear facts.`
  })
  parityFailStory.levelVariants['B1-B2'].pages.forEach((p, i) => {
    p.text = `Engineers designed an ambitious waterway to link two major oceans across a narrow strip of land. Large cargo vessels pass through concrete locks instead of sailing around distant southern coasts, saving shipping time. Part ${i + 1} adds clear facts.`
  })
  parityFailStory.levelVariants['C1-C2'].pages.forEach((p, i) => {
    p.text = `Civil engineers constructed a monumental interoceanic waterway whose hydraulic lock chambers transformed global maritime logistics. Transcontinental shipping corridors shrank dramatically as large vessels bypassed treacherous southern capes. Part ${i + 1} adds clear historical facts from company archives.`
  })
  parityFailStory.pages = parityFailStory.levelVariants['B1-B2'].pages
  const invalidShort = {
    wikipediaTitle: 'Too Short Article',
    topic: 'History & Geography',
    variants: { 'A1-A2': { headline: 'Short', pages: [{ text: 'Too short.' }] } },
  }
  const batchPath = path.join(inboxDir, 'batch-01.json')
  await fs.writeFile(batchPath, JSON.stringify({ articles: [validStory, parityFailStory, invalidShort] }, null, 2))

  // 1. Dry-run validates without writing catalog
  const passRender = async () => ({ ok: true })
  const dry = await importExternalBatch({ root: tmpRoot, inboxDir, dryRun: true, strictCefr: false, renderGateFn: passRender })
  assert.equal(dry.imported, 1, JSON.stringify(dry.details?.rejected))
  assert.equal(dry.rejected, 2)
  assert.ok(
    (dry.details?.rejected || []).some(r => r.title === parityFailStory.title && String(r.reason).includes('char_over_285') && String(r.reason).includes('_over_60(')),
    `Expected parityFailStory rejected for the length parity breach, got ${JSON.stringify(dry.details?.rejected)}`
  )
  assert.equal((await readWikiCatalog(tmpRoot)).stories.length, 0)

  // 2. Real import merges valid story, rejects invalid & parity-failing stories, and passes verifyWikiRelease
  const live = await importExternalBatch({ root: tmpRoot, inboxDir, dryRun: false, strictCefr: false, renderGateFn: passRender })
  assert.equal(live.imported, 1)
  assert.equal(live.rejected, 2)
  assert.equal(live.catalogTotal, 1)
  const verified = await verifyWikiRelease(tmpRoot)
  assert.equal(verified.total, 1)
  assert.equal(verified.ready, true)

  // 3. Re-running the same batch is 100% idempotent (skips duplicate, still rejects parityFailStory + invalidShort)
  const second = await importExternalBatch({ root: tmpRoot, inboxDir, dryRun: false, strictCefr: false, renderGateFn: passRender })
  assert.equal(second.imported, 0)
  assert.equal(second.skippedDuplicates, 1)
  assert.equal(second.catalogTotal, 1)

  await fs.rm(tmpRoot, { recursive: true, force: true })
})

test('prepareStudioBatch + importExternalBatch reuse .studio-cache.json photos and mark wiki_queue published', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-studio-flow-'))
  const inboxDir = path.join(tmpRoot, 'content-inbox')
  const dataDir = path.join(tmpRoot, 'data')
  const queueFile = path.join(dataDir, 'wiki_queue.json')
  await fs.mkdir(dataDir, { recursive: true })
  await fs.writeFile(queueFile, JSON.stringify({
    items: [{ title: 'Panama Canal', topic: 'History & Geography', pageId: 77701, status: 'pending' }],
  }, null, 2))

  const mockParsed = {
    pageId: 77701,
    sourceRevisionId: 77801,
    sourceTitle: 'Panama Canal',
    sourceUrl: 'https://en.wikipedia.org/wiki/Panama_Canal',
    sourceRevisionUrl: 'https://en.wikipedia.org/w/index.php?oldid=77801',
    sections: [{ heading: 'Lead', text: 'The Panama Canal is an artificial 82 km waterway in Panama that connects the Atlantic Ocean with the Pacific Ocean.' }],
  }
  const mockPhotos = Array.from({ length: 5 }, (_, i) => ({
    url: `https://upload.wikimedia.org/wikipedia/commons/c/c${i}/Panama_Lock_${i}.jpg`,
    width: 800,
    height: 600,
    caption: `Miraflores lock chamber view ${i + 1}.`,
    fileTitle: `File:Panama_Lock_${i}.jpg`,
    provenance: {
      originType: 'wikipedia-embedded',
      credit: 'Wikimedia Commons Contributor',
      license: 'CC BY-SA 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
      imagePageUrl: `https://commons.wikimedia.org/wiki/File:Panama_Lock_${i}.jpg`,
    },
  }))

  const prep = await prepareStudioBatch({
    root: tmpRoot,
    queueFile,
    inboxDir,
    count: 1,
    maxPages: 5,
    pixelCheck: false,
    fetchPageImpl: async () => mockParsed,
    collectPhotosImpl: async () => ({ photos: mockPhotos }),
  })
  assert.equal(prep.preparedCount, 1)
  const promptText = await fs.readFile(path.join(inboxDir, STUDIO_PROMPT_FILENAME), 'utf8')
  assert.match(promptText, /wikipediaTitle: "Panama Canal"/)
  assert.match(promptText, /pageCount: 5/)
  assert.match(promptText, /IMG_4/)

  const baseText = 'Workers built a big water road for ships across the narrow land. Boats move fast between two oceans and carry food and goods to busy towns. People save time and fuel every day on long sea trips.'
  const makeDraftPages = () => Array.from({ length: 5 }, (_, i) => ({ text: `${baseText} Page ${i + 1} adds clear facts.` }))
  await fs.writeFile(path.join(inboxDir, 'batch-studio.json'), JSON.stringify([{
    wikipediaTitle: 'Panama Canal',
    topic: 'History & Geography',
    variants: {
      'A1-A2': { headline: 'How the Panama Canal Joins Two Oceans', pages: makeDraftPages() },
      'B1-B2': { headline: 'Inside the Engineering of the Panama Canal', pages: makeDraftPages() },
      'C1-C2': { headline: 'Hydraulic Locks and the Panama Canal', pages: makeDraftPages() },
    },
  }], null, 2))

  let collectCalled = 0
  const imported = await importExternalBatch({
    root: tmpRoot,
    inboxDir,
    queueFile,
    dryRun: false,
    strictCefr: false,
    fetchPageImpl: async () => mockParsed,
    collectPhotosImpl: async () => { collectCalled += 1; return { photos: [] } },
    renderGateFn: async () => ({ ok: true }),
  })
  assert.equal(imported.filesScanned, 1, 'must ignore .studio-cache.json dotfile')
  assert.equal(imported.imported, 1, JSON.stringify(imported.details?.rejected))
  assert.equal(collectCalled, 0, 'must reuse pre-verified photos from .studio-cache.json')

  const updatedQueue = JSON.parse(await fs.readFile(queueFile, 'utf8'))
  assert.equal(updatedQueue.items[0].status, 'published')
  const updatedCache = JSON.parse(await fs.readFile(path.join(inboxDir, STUDIO_CACHE_FILENAME), 'utf8'))
  assert.equal(Object.keys(updatedCache).length, 0)

  await fs.rm(tmpRoot, { recursive: true, force: true })
})
