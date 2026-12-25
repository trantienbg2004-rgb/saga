import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { buildPinnedSourceEvidence } from '../prepare-topic-pack.mjs'
import { pruneStaleWikiIndexes } from '../build-reader-index.mjs'
import { FIXED_E3_CANARY_IDS, detectGitE3Scope, isContentOnlyChange, selectE3Scope } from '../lib/e3ScopeSelector.mjs'
import { ingestContentInbox } from '../ingest-content-inbox.mjs'

test('pruneStaleWikiIndexes removes old catalog-index-*.json files and keeps only manifest.catalogIndex', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-prune-idx-'))
  try {
    const wikiDir = path.join(tmp, 'public', 'wiki-reader')
    await fs.mkdir(wikiDir, { recursive: true })
    await fs.writeFile(path.join(wikiDir, 'manifest.json'), JSON.stringify({ catalogIndex: 'catalog-index-111111111111.json' }))
    await fs.writeFile(path.join(wikiDir, 'catalog-index-111111111111.json'), '{}')
    await fs.writeFile(path.join(wikiDir, 'catalog-index-000000000000.json'), '{}')
    await fs.writeFile(path.join(wikiDir, 'catalog-index-aaaaaaaaaaaa.json'), '{}')

    const removed = await pruneStaleWikiIndexes(tmp)
    assert.deepEqual(removed.sort(), ['catalog-index-000000000000.json', 'catalog-index-aaaaaaaaaaaa.json'])
    const remaining = await fs.readdir(wikiDir)
    assert.deepEqual(remaining.sort(), ['catalog-index-111111111111.json', 'manifest.json'])
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
})

test('e3ScopeSelector picks pr-fast (changed + 5 canaries) on content-only diffs and full on code/CSS diffs', () => {
  const stories = [
    ...FIXED_E3_CANARY_IDS.map((url, i) => ({ id: `saga-wiki:${i}`, sourceUrl: url })),
    { id: 'saga-wiki:999', sourceUrl: 'https://en.wikipedia.org/wiki/Compass' },
    { id: 'saga-wiki:998', sourceUrl: 'https://en.wikipedia.org/wiki/Sheep' },
  ]

  assert.equal(isContentOnlyChange(['public/wiki-reader/0001.json', 'public/wiki-reader/manifest.json']), true)
  assert.equal(isContentOnlyChange(['public/wiki-reader/0001.json', 'src/App.css']), false)

  const fast = selectE3Scope({
    changedFiles: ['public/wiki-reader/0001.json'],
    changedStoryIds: ['https://en.wikipedia.org/wiki/Compass'],
    stories,
  })
  assert.equal(fast.mode, 'pr-fast')
  assert.equal(fast.ids.length, 6)
  assert.ok(fast.ids.includes('https://en.wikipedia.org/wiki/Compass'))
  assert.ok(!fast.ids.includes('https://en.wikipedia.org/wiki/Sheep'))

  const full = selectE3Scope({
    changedFiles: ['src/App.jsx', 'public/wiki-reader/0001.json'],
    changedStoryIds: ['https://en.wikipedia.org/wiki/Compass'],
    stories,
  })
  assert.equal(full.mode, 'full')
  assert.equal(full.ids.length, stories.length)

  const fallback = detectGitE3Scope({ baseRef: 'refs/heads/non-existent-merge-base-999', headRef: 'HEAD' })
  assert.equal(fallback.mode, 'full')
  assert.equal(fallback.reason, 'git-diff-fallback-full')
  assert.ok(fallback.ids.length >= 14)
})

test('ingestContentInbox accepts valid stories, blocks failed stories, and writes structured failure reports without polluting catalog', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-inbox-'))
  try {
    const inbox = path.join(tmp, 'content-inbox')
    await fs.mkdir(inbox, { recursive: true })
    await fs.writeFile(
      path.join(inbox, 'batch-pass.json'),
      JSON.stringify({ articles: [{ id: 'saga-wiki:1', sourceUrl: 'https://en.wikipedia.org/wiki/Compass', title: 'Compass' }] }),
    )
    await fs.writeFile(
      path.join(inbox, 'batch-fail.json'),
      JSON.stringify({ articles: [{ id: 'saga-wiki:2', sourceUrl: 'https://en.wikipedia.org/wiki/Bad', title: 'Bad Story' }] }),
    )

    const appended = []
    const res = await ingestContentInbox({
      rootDir: tmp,
      publishGateFn: async (_root, items) => {
        if (items[0].id === 'saga-wiki:1') return { ok: true, accepted: items, rejected: [] }
        return { ok: false, accepted: [], rejected: [{ story: items[0], reason: 'A1-A2:page-1:char_under_205' }] }
      },
      appendFn: async (_root, accepted) => { appended.push(...accepted) },
      pruneFn: async () => [],
      verifyFn: async () => ({ total: 1, ready: true }),
    })

    assert.equal(res.accepted.length, 1)
    assert.equal(res.rejected.length, 1)
    assert.equal(appended.length, 1)
    assert.equal(appended[0].id, 'saga-wiki:1')

    // Passing file moved to processed/, failing file stayed out of catalog and generated report
    const processedFiles = await fs.readdir(path.join(inbox, 'processed'))
    assert.deepEqual(processedFiles, ['batch-pass.json'])
    const reportJson = JSON.parse(await fs.readFile(path.join(inbox, 'reports', 'batch-fail.report.json'), 'utf8'))
    assert.equal(reportJson.rejectedCount, 1)
    assert.match(reportJson.rejected[0].reason, /char_under_205/)
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
})

test('topic pack extracts verbatim UTF-8 evidence from a pinned revision with reproducible hashes', () => {
  const page = {
    pageId: 42,
    sourceRevisionId: 12345,
    sourceRevisionUrl: 'https://en.wikipedia.org/w/index.php?oldid=12345',
    paragraphDetails: [
      { sectionIndex: 0, heading: 'Lead', text: 'An octopus has three hearts and eight arms. Its circulation system serves its gills and body through separate blood flows.' },
      { sectionIndex: 0, heading: 'Lead', text: 'A second lead paragraph offers background and context about the animal and its marine environment.' },
      { sectionIndex: 2, heading: 'Behaviour', text: 'Experiments have documented octopus learning and successful container opening in controlled conditions.' },
    ],
  }
  const out = buildPinnedSourceEvidence(page, { maxExcerpts: 3, maxChars: 160 })
  assert.deepEqual(out.sourceEvidence.map(x => x.id), ['P1', 'P2', 'P3'])
  assert.deepEqual(out.sourceEvidenceLocations.map(x => x.paragraphIndex), [0, 2, 1])
  for (let i = 0; i < out.sourceEvidence.length; i++) {
    const row = out.sourceEvidence[i]
    const location = out.sourceEvidenceLocations[i]
    assert.equal(page.paragraphDetails[location.paragraphIndex].text.slice(0, 160), row.excerpt)
    assert.equal(row.hash, createHash('sha256').update(row.excerpt, 'utf8').digest('hex'))
  }
  assert.throws(() => buildPinnedSourceEvidence({ ...page, sourceRevisionUrl: 'https://en.wikipedia.org/w/index.php?oldid=1' }), /revision identity/)
  assert.throws(() => buildPinnedSourceEvidence({ ...page, paragraphDetails: [] }), /no usable verbatim evidence/)
})

test('ingestContentInbox enforces <=285 chars/page and <=60 chars A/B/C length parity on new batches', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-inbox-parity-'))
  try {
    const inbox = path.join(tmp, 'content-inbox')
    await fs.mkdir(inbox, { recursive: true })
    const makePages = (txt) => Array.from({ length: 5 }, () => ({ text: txt, image: 'https://upload.wikimedia.org/wikipedia/commons/a.jpg', caption: 'Archival scene.' }))
    const balanced220 = 'A'.repeat(220)
    const skewed275 = 'B'.repeat(275)
    const over285 = 'C'.repeat(286)

    await fs.writeFile(
      path.join(inbox, 'batch-parity.json'),
      JSON.stringify({
        articles: [
          {
            id: 'saga-wiki:ok',
            sourceUrl: 'https://en.wikipedia.org/wiki/Ok',
            title: 'Ok Story',
            levelVariants: {
              'A1-A2': { headline: 'Ok', pages: makePages(balanced220) },
              'B1-B2': { headline: 'Ok', pages: makePages('B'.repeat(228)) },
              'C1-C2': { headline: 'Ok', pages: makePages('C'.repeat(235)) },
            },
          },
          {
            id: 'saga-wiki:skew',
            sourceUrl: 'https://en.wikipedia.org/wiki/Skew',
            title: 'Skew Story',
            levelVariants: {
              'A1-A2': { headline: 'Skew', pages: makePages('A'.repeat(214)) },
              'B1-B2': { headline: 'Skew', pages: makePages(balanced220) },
              'C1-C2': { headline: 'Skew', pages: makePages(skewed275) },
            },
          },
          {
            id: 'saga-wiki:over',
            sourceUrl: 'https://en.wikipedia.org/wiki/Over',
            title: 'Over Story',
            levelVariants: {
              'A1-A2': { headline: 'Over', pages: makePages(balanced220) },
              'B1-B2': { headline: 'Over', pages: makePages(balanced220) },
              'C1-C2': { headline: 'Over', pages: makePages(over285) },
            },
          },
        ],
      }),
    )

    const appended = []
    const res = await ingestContentInbox({
      rootDir: tmp,
      publishGateFn: async (_root, items) => ({ ok: true, accepted: items, rejected: [] }),
      appendFn: async (_root, accepted) => { appended.push(...accepted) },
      pruneFn: async () => [],
      verifyFn: async () => ({ total: 1, ready: true }),
    })

    assert.equal(res.accepted.length, 1)
    assert.equal(res.accepted[0].id, 'saga-wiki:ok')
    assert.equal(res.rejected.length, 2)
    assert.match(res.rejected[0].reason, /new_batch_parity:page-1:level_diff_61_over_60/)
    assert.match(res.rejected[1].reason, /new_batch_length:C1-C2:page-1:char_over_285/)
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
})
