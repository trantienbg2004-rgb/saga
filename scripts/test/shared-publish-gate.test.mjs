import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runSharedPublishGate } from '../lib/sharedPublishGate.mjs'

function makeValidStory(overrides = {}) {
  const makePages = (text, caption = 'Stone bridge over river') => Array.from({ length: 4 }, (_, i) => ({
    text,
    image: `https://upload.wikimedia.org/wikipedia/commons/a/ab/Bridge_${i + 1}.jpg`,
    caption,
    imageWidth: 800,
    imageHeight: 600,
    imageProvenance: {
      author: 'Ada',
      credit: 'Photo by Ada',
      license: 'CC BY-SA 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
      imagePageUrl: `https://commons.wikimedia.org/wiki/File:Bridge_${i + 1}.jpg`,
      sourceImageUrl: `https://commons.wikimedia.org/wiki/File:Bridge_${i + 1}.jpg`,
    },
  }))
  const txtA = 'This old stone bridge crosses a wide river near a quiet town every morning. Many local travelers walk across it to reach the busy central market, meet friends, and trade fresh farm goods safely with their neighbors.'
  const txtB = 'Constructed in the nineteenth century, this sturdy stone arch bridge carries daily travelers across the wide valley river while connecting rural mountain farms to regional markets and busy coastal trading ports.'
  const txtC = 'Engineered with durable granite arches, the historic viaduct sustained regional commerce across multiple generations despite seasonal floods, heavy wagon traffic, and shifting overland trade routes across the province.'
  const pagesB = makePages(txtB)
  return {
    id: 'saga-wiki:90001',
    title: 'How Stone Bridges Shaped River Towns',
    sourceTitle: 'Stone Bridge',
    sourcePageId: 90001,
    sourceUrl: 'https://en.wikipedia.org/wiki/Stone_Bridge',
    rights: { textAllowed: true, license: 'CC BY-SA 4.0' },
    pages: pagesB,
    levelVariants: {
      'A1-A2': { headline: 'How Stone Bridges Helped River Towns', pages: makePages(txtA) },
      'B1-B2': { headline: 'How Stone Bridges Shaped River Towns', pages: pagesB },
      'C1-C2': { headline: 'Engineering Heritage of River Stone Bridges', pages: makePages(txtC) },
    },
    ...overrides,
  }
}

function makeTempRoot(existingStories = [], contentHash = 'hash-v1') {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'saga-shared-gate-'))
  const wikiDir = path.join(tmp, 'public', 'wiki-reader')
  fs.mkdirSync(wikiDir, { recursive: true })
  fs.writeFileSync(path.join(wikiDir, 'manifest.json'), JSON.stringify({ total: existingStories.length, contentHash }))
  if (existingStories.length > 0) {
    fs.writeFileSync(path.join(wikiDir, '0000.json'), JSON.stringify(existingStories))
  }
  return tmp
}

const passCefr = () => ({ ok: true, failures: [] })
const passDict = async (_r, stories) => ({ accepted: stories, rejected: [] })
const passRender = async () => ({ ok: true })

test('Shared Node.js Gate dry-run: valid candidate passes, 6 fault injections blocked, mixed batch preserves catalog, revision conflict detected', async () => {
  const existing = makeValidStory({ id: 'saga-wiki:1', sourcePageId: 1, title: 'Existing Story', sourceUrl: 'https://en.wikipedia.org/wiki/Existing' })
  const root = makeTempRoot([existing], 'hash-v1')

  // 1. Valid candidate PASS
  const valid = makeValidStory()
  const r1 = await runSharedPublishGate(root, [valid], { expectedContentHash: 'hash-v1', cefrGateFn: passCefr, dictGateFn: passDict, renderGateFn: passRender })
  assert.equal(r1.ok, true)
  assert.equal(r1.accepted.length, 1)

  // 2. Truncated caption blocked
  const badCap = makeValidStory({ id: 'saga-wiki:90002', sourcePageId: 90002, title: 'Truncated Cap Story', sourceUrl: 'https://en.wikipedia.org/wiki/Cap' })
  badCap.levelVariants['A1-A2'].pages[0].caption = 'Detail of an Eastern Han mural showing two'
  const r2 = await runSharedPublishGate(root, [badCap], { cefrGateFn: passCefr, dictGateFn: passDict })
  assert.equal(r2.ok, false)
  assert.ok(r2.rejected[0].reason.includes('caption_truncated'))

  // 3. Dictionary/IPA error blocked
  const r3 = await runSharedPublishGate(root, [makeValidStory()], {
    cefrGateFn: passCefr,
    dictGateFn: async (_r, stories) => ({ accepted: [], rejected: stories.map(s => ({ story: s, reason: 'missing_ipa:testword' })) }),
  })
  assert.equal(r3.ok, false)
  assert.ok(r3.rejected[0].reason.includes('missing_ipa'))

  // 4. Duplicate blocked
  const dup = makeValidStory({ id: 'saga-wiki:1', sourcePageId: 1 })
  const r4 = await runSharedPublishGate(root, [dup], { cefrGateFn: passCefr, dictGateFn: passDict })
  assert.equal(r4.ok, false)
  assert.ok(r4.rejected[0].reason.includes('duplicate_'))

  // 5. Invalid provenance blocked
  const badProv = makeValidStory({ sourceUrl: 'not-a-url' })
  const r5 = await runSharedPublishGate(root, [badProv], { cefrGateFn: passCefr, dictGateFn: passDict })
  assert.equal(r5.ok, false)
  assert.ok(r5.rejected[0].reason.includes('missing_source_provenance'))

  // 6. CEFR/schema error blocked
  const r6 = await runSharedPublishGate(root, [makeValidStory()], {
    cefrGateFn: () => ({ ok: false, failures: ['A1-A2:fkgl_too_high'] }),
    dictGateFn: passDict,
  })
  assert.equal(r6.ok, false)
  assert.ok(r6.rejected[0].reason.includes('fkgl_too_high'))

  // 7. Mixed PASS/FAIL batch isolates failure and preserves existing catalog
  const mixedPass = makeValidStory({ id: 'saga-wiki:90010', sourcePageId: 90010, title: 'Clean Mixed Story', sourceUrl: 'https://en.wikipedia.org/wiki/Clean_Mixed' })
  const r7 = await runSharedPublishGate(root, [mixedPass, badCap], { cefrGateFn: passCefr, dictGateFn: passDict, renderGateFn: passRender })
  assert.equal(r7.accepted.length, 1)
  assert.equal(r7.rejected.length, 1)
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'public', 'wiki-reader', 'manifest.json'), 'utf8')).total, 1)

  // 8. Catalog revision conflict detected
  const r8 = await runSharedPublishGate(root, [valid], { expectedContentHash: 'hash-v1'.replace('v1', 'stale'), cefrGateFn: passCefr, dictGateFn: passDict, renderGateFn: passRender })
  assert.equal(r8.ok, false)
  assert.equal(r8.revisionConflict, true)

  // 9. Non-Gemini / external candidate exceeding 285 chars per page is blocked unconditionally
  const over285 = makeValidStory({ id: 'saga-wiki:90011', sourcePageId: 90011, title: 'Over 285 Story', sourceUrl: 'https://en.wikipedia.org/wiki/Over_285' })
  over285.levelVariants['B1-B2'].pages[0].text = 'Short first sentence here. Second short sentence adds clear facts. Third short sentence gives more detail. Fourth short sentence brings more context. Fifth short sentence keeps going. Sixth short sentence adds extra words. Seventh short sentence pushes total characters past two hundred eighty five!'
  const r9 = await runSharedPublishGate(root, [over285], { cefrGateFn: passCefr, dictGateFn: passDict, renderGateFn: passRender })
  assert.equal(r9.ok, false)
  assert.match(r9.rejected[0].reason, /285|too[-_]long|chars/i)

  // 10. Default rendered layout gate FAILS CLOSED when built dist/ is missing
  const r10 = await runSharedPublishGate(root, [valid], { cefrGateFn: passCefr, dictGateFn: passDict })
  assert.equal(r10.ok, false)
  assert.equal(r10.accepted.length, 0)
  assert.ok(r10.rejected[0].reason.includes('rendered_layout_gate_error'))

  // 11. Rendered layout gate overflow or missing coverage blocks candidate
  const r11 = await runSharedPublishGate(root, [valid], {
    cefrGateFn: passCefr,
    dictGateFn: passDict,
    renderGateFn: async () => ({
      ok: false,
      failed: [{ id: valid.id, viewport: '320x568', level: 'C1-C2', page: 2, issues: ['textOverlapPager=+12.0px'] }],
      missingCoverage: [],
    }),
  })
  assert.equal(r11.ok, false)
  assert.equal(r11.accepted.length, 0)
  assert.ok(r11.rejected[0].reason.includes('rendered_layout_gate_failed'))

  // 12. Real dictionary preflight rejects otherwise valid >=25w candidate whose words the dictionary cannot resolve & leaves catalog untouched
  const repoDict = path.resolve('public', 'dict')
  if (fs.existsSync(repoDict)) {
    fs.symlinkSync(repoDict, path.join(root, 'public', 'dict'), 'junction')
    const badDict = makeValidStory({ id: 'saga-wiki:90012', sourcePageId: 90012, title: 'Bad Dict Story', sourceUrl: 'https://en.wikipedia.org/wiki/Bad_Dict' })
    for (const page of badDict.levelVariants['C1-C2'].pages) page.text = page.text.replace(/\b[a-z]{6,}\b/g, w => [...w].reverse().join(''))
    const r12 = await runSharedPublishGate(root, [badDict], { cefrGateFn: passCefr, renderGateFn: passRender })
    assert.equal(r12.ok, false)
    assert.match(r12.rejected[0].reason, /^dict_article_missing_rate_exceeded/)
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'public', 'wiki-reader', 'manifest.json'), 'utf8')).total, 1)
  }

  fs.rmSync(root, { recursive: true, force: true })
})

test('Shared gate catches damaged apostrophes and replacement characters, not genuine questions', async () => {
  const story = makeValidStory()
  const pages = story.levelVariants['C1-C2'].pages
  pages[0].text = "Where is Australia's bridge? It crosses a river."
  pages[1].text = 'Australia?s bridge crosses a river.'
  pages[2].caption = 'Stone bridge over r\uFFFDver'
  const result = await runSharedPublishGate(makeTempRoot([]), [story], { cefrGateFn: passCefr, dictGateFn: passDict, renderGateFn: passRender })
  assert.deepEqual(result.rejected[0].issues.filter(i => i.endsWith(':broken_encoding')), ['C1-C2:page-2:broken_encoding', 'C1-C2:page-3:broken_encoding'])
})
