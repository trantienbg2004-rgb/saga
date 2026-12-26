import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  DEFAULT_ARTICLE_CHECKPOINT_TTL_MS,
  deleteArticleCheckpoint,
  isArticleCheckpointEnabled,
  readArticleCheckpoint,
  writeArticleCheckpoint,
} from '../wiki/phase3RepairHelpers.mjs'
import {
  buildSingleLevelPrompt,
  generateLoreCardsV2ThreeStep,
  isNonContentInfraError,
} from '../publish_wiki_batch.mjs'

function makeMockPhotos() {
  return Array.from({ length: 5 }, (_, i) => ({
    imageId: `IMG_${i}`,
    url: `https://upload.wikimedia.org/wikipedia/commons/test_${i}.jpg`,
    fileTitle: `File:Test_${i}.jpg`,
    wikiCaption: `Historical photo ${i + 1}`,
    caption: `Historical photo ${i + 1}`,
    sectionIndex: i === 0 ? 0 : 1,
    sectionHeading: i === 0 ? 'Lead' : 'History',
    isLeadImage: i === 0,
    width: 1000,
    height: 750,
    provenance: {
      originType: 'wikipedia-embedded',
      license: 'CC BY-SA 4.0',
      credit: 'Wikimedia Contributor',
      imagePageUrl: `https://commons.wikimedia.org/wiki/File:Test_${i}.jpg`,
      sourceImageUrl: `https://upload.wikimedia.org/wikipedia/commons/test_${i}.jpg`,
    },
  }))
}

function makeMockBlueprint() {
  const factSheet = [
    { id: 'F1', claim: 'Fact one about the canal.', evidenceIds: ['P1'], hasUncertainty: false },
    { id: 'F2', claim: 'Fact two about the builders.', evidenceIds: ['P2'], hasUncertainty: false },
  ]
  const outline = Array.from({ length: 5 }, (_, i) => ({
    pageIndex: i,
    focus: `Moment ${i + 1}`,
    factIds: [i % 2 === 0 ? 'F1' : 'F2'],
    imageId: `IMG_${i}`,
    imageReason: `Shows moment ${i + 1}`,
  }))
  const levelPlans = {
    'A1-A2': { readerObjective: 'Simple story', selectedFactIds: ['F1', 'F2'], depthNotes: 'Simple words' },
    'B1-B2': { readerObjective: 'Clear story', selectedFactIds: ['F1', 'F2'], depthNotes: 'Clear flow' },
    'C1-C2': { readerObjective: 'Deep story', selectedFactIds: ['F1', 'F2'], depthNotes: 'Precise style' },
  }
  return { factSheet, outline, sharedCoreFactIds: ['F1', 'F2'], levelPlans }
}

function makeLevelPages(level) {
  return Array.from({ length: 5 }, (_, i) => ({
    pageIndex: i,
    headline: `${level} Card ${i + 1}`,
    imageId: `IMG_${i}`,
    caption: `Verified scene number ${i + 1}`,
    text: `Engineers built this waterway across steep hills in 1892, and local crews moved heavy stone blocks every morning. Boats soon carried grain and timber between busy river towns across the whole region.`,
    evidenceIds: [i % 2 === 0 ? 'P1' : 'P2'],
  }))
}

test('per-pageId checkpointing: write, read, 48h TTL expiry, version/photoSig invalidation, delete, and env flag', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-ckpt-'))
  try {
    assert.equal(DEFAULT_ARTICLE_CHECKPOINT_TTL_MS, 48 * 3600_000)
    assert.equal(isArticleCheckpointEnabled(), true)

    await writeArticleCheckpoint(tmpDir, '12345', {
      sourceVersionToken: 'rev-1',
      photoSig: 'sig-a',
      blueprint: { factSheet: [] },
    })
    const loaded = await readArticleCheckpoint(tmpDir, '12345', { sourceVersionToken: 'rev-1', photoSig: 'sig-a' })
    assert.ok(loaded)
    assert.equal(loaded.pageId, '12345')

    // Expired (>48h) returns null and deletes stale file
    const futureMs = Date.now() + DEFAULT_ARTICLE_CHECKPOINT_TTL_MS + 60_000
    const expired = await readArticleCheckpoint(tmpDir, '12345', { nowMs: futureMs, sourceVersionToken: 'rev-1', photoSig: 'sig-a' })
    assert.equal(expired, null)
    const afterExpire = await fs.readdir(tmpDir)
    assert.equal(afterExpire.length, 0)

    // Mismatched sourceVersionToken invalidates
    await writeArticleCheckpoint(tmpDir, '12345', { sourceVersionToken: 'rev-1', photoSig: 'sig-a' })
    assert.equal(await readArticleCheckpoint(tmpDir, '12345', { sourceVersionToken: 'rev-2', photoSig: 'sig-a' }), null)

    // Mismatched photoSig invalidates
    await writeArticleCheckpoint(tmpDir, '12345', { sourceVersionToken: 'rev-1', photoSig: 'sig-a' })
    assert.equal(await readArticleCheckpoint(tmpDir, '12345', { sourceVersionToken: 'rev-1', photoSig: 'sig-b' }), null)

    // Delete removes file
    await writeArticleCheckpoint(tmpDir, '12345', { sourceVersionToken: 'rev-1', photoSig: 'sig-a' })
    assert.equal(await deleteArticleCheckpoint(tmpDir, '12345'), true)
    assert.equal(await deleteArticleCheckpoint(tmpDir, '12345'), false)

    // Env flag disables read/write
    process.env.SAGA_ARTICLE_CHECKPOINT = '0'
    assert.equal(isArticleCheckpointEnabled(), false)
    assert.equal(await writeArticleCheckpoint(tmpDir, '999', { sourceVersionToken: 'rev-1' }), null)
    assert.equal(await readArticleCheckpoint(tmpDir, '999'), null)
  } finally {
    delete process.env.SAGA_ARTICLE_CHECKPOINT
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('generateLoreCardsV2ThreeStep resumes from checkpoint after 503 abort without re-calling completed steps', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-resume-'))
  try {
    const photos = makeMockPhotos()
    const source = {
      pageId: 7771,
      sourceTitle: 'Grand Canal',
      sourceUrl: 'https://en.wikipedia.org/wiki/Grand_Canal',
      sourceRevisionId: 9001,
      sourceRevisionUrl: 'https://en.wikipedia.org/w/index.php?oldid=9001',
      sourceRetrievedAt: new Date().toISOString(),
      textLicense: 'CC BY-SA 4.0',
      textLicenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    }
    const evidence = [
      { id: 'P1', sectionIndex: 0, heading: 'Lead', text: 'Engineers built this waterway in 1892.' },
      { id: 'P2', sectionIndex: 1, heading: 'History', text: 'Boats carried grain and timber across towns.' },
    ]
    const bp = makeMockBlueprint()

    let run1Calls = 0
    await assert.rejects(
      () => generateLoreCardsV2ThreeStep({
        source,
        topic: 'History',
        evidence,
        verifiedPhotos: photos,
        checkpointDir: tmpDir,
        checkpointKey: '7771', minCards: 5,
        sourceVersionToken: '9001',
        photoSig: 'abc123',
        invokeGemini: async (_prompt, opts) => {
          run1Calls++
          if (opts.role === 'blueprint') return { model: 'gemini-3.5-flash-lite', draft: bp }
          if (run1Calls === 2) return { model: 'gemini-3.5-flash-lite', draft: { headline: 'How Stone Locks Carried Grain', pages: makeLevelPages('A1-A2'), glossary: [] } }
          const err = new Error('Gemini HTTP 503: high demand')
          err.status = 503
          err.isUnavailable = true
          throw err
        },
      }),
      /503/
    )
    assert.equal(run1Calls, 4)

    // Checkpoint should exist with blueprint + A1-A2 cached
    const saved = await readArticleCheckpoint(tmpDir, '7771', { sourceVersionToken: '9001', photoSig: 'abc123' })
    assert.ok(saved?.blueprint)
    assert.ok(saved.modelsUsed.includes('gemini-3.5-flash-lite'))
    assert.ok(saved?.variants?.['A1-A2'])
    assert.equal(saved?.variants?.['B1-B2'], undefined)

    // Second run should NOT call blueprint or A1-A2 again; only B1-B2 + C1-C2 (plus any repair)
    const rolesCalled = []
    let activeLevelCalls = 0
    let maxActiveLevelCalls = 0
    const res2 = await generateLoreCardsV2ThreeStep({
      source,
      topic: 'History',
      evidence,
      verifiedPhotos: photos,
      checkpointDir: tmpDir,
      checkpointKey: '7771', minCards: 5,
      sourceVersionToken: '9001',
      photoSig: 'abc123',
      maxRepairsPerLevel: 0,
      invokeGemini: async (_prompt, opts) => {
        rolesCalled.push(opts.role)
        activeLevelCalls++
        maxActiveLevelCalls = Math.max(maxActiveLevelCalls, activeLevelCalls)
        try {
          await new Promise(resolve => setTimeout(resolve, 10))
          const lvl = opts.role === 'single_level' && rolesCalled.length === 1 ? 'B1-B2' : 'C1-C2'
          return { model: 'gemini-3.1-flash-lite', draft: { headline: 'Why Builders Carved Steep Hills', pages: makeLevelPages(lvl), glossary: [] } }
        } finally {
          activeLevelCalls--
        }
      },
    })
    assert.equal(rolesCalled.includes('blueprint'), false)
    assert.equal(res2.geminiCalls, 2)
    assert.equal(maxActiveLevelCalls, 2)
    assert.ok(res2.modelsUsed.includes('gemini-3.5-flash-lite'))
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('isNonContentInfraError excludes infra/empty-blueprint/wikimedia_throttled from safety_streak_limit', () => {
  const e503 = Object.assign(new Error('Gemini HTTP 503: overloaded'), { status: 503 })
  const e429 = Object.assign(new Error('Too Many Requests'), { status: 429 })
  const eReset = new Error('fetch failed: ECONNRESET')
  const eBlueprint = Object.assign(new Error('Empty shared blueprint outline (0 pages)'), { kind: 'invalid_response' })
  const eWiki = Object.assign(new Error('wikimedia_throttled'), { kind: 'wikimedia_throttled' })
  const eContent = new Error('Story failed catalog gate: missing caption')

  assert.equal(isNonContentInfraError(e503), true)
  assert.equal(isNonContentInfraError(e429), true)
  assert.equal(isNonContentInfraError(eReset), true)
  assert.equal(isNonContentInfraError(eBlueprint), true)
  assert.equal(isNonContentInfraError(eWiki), true)
  assert.equal(isNonContentInfraError(eContent), false)
})

test('buildSingleLevelPrompt includes explicit fact citation mapping and A1-A2 char guard unless disabled', () => {
  const bp = makeMockBlueprint()
  const source = { sourceTitle: 'Grand Canal', pageId: 7771, sourceRevisionId: 9001 }
  const evidence = [
    { id: 'P1', sectionIndex: 0, heading: 'Lead', text: 'Engineers built this waterway in 1892.' },
    { id: 'P2', sectionIndex: 1, heading: 'History', text: 'Boats carried grain and timber across towns.' },
  ]

  const promptOn = buildSingleLevelPrompt(source, 'History', evidence, bp, bp.outline, 'A1-A2')
  assert.match(promptOn, /REQUIRED FACT CITATIONS.*F1->\[P1\], F2->\[P2\]/)
  assert.match(promptOn, /ensure every card reaches at least 225 characters/)
  const live = { ...bp, factSheet: { coreFacts: bp.factSheet } }
  assert.match(buildSingleLevelPrompt(source, 'History', evidence, live, bp.outline, 'A1-A2'), /REQUIRED FACT CITATIONS.*F1->\[P1\], F2->\[P2\]/)

  process.env.SAGA_PROMPT_YIELD_FIXES = '0'
  try {
    const promptOff = buildSingleLevelPrompt(source, 'History', evidence, bp, bp.outline, 'A1-A2')
    assert.doesNotMatch(promptOff, /REQUIRED FACT CITATIONS/)
    assert.doesNotMatch(promptOff, /ensure every card reaches at least 225 characters/)
  } finally {
    delete process.env.SAGA_PROMPT_YIELD_FIXES
  }
})
