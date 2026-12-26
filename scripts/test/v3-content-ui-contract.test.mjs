import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runSharedPublishGate } from '../lib/sharedPublishGate.mjs'
import {
  V3_CONTENT_UI_CONTRACT_VERSION,
  V3_LEVELS,
  V3_HEADLINE_BOUNDS,
  V3_CAPTION_BOUNDS,
  V3_LEVEL_BUDGETS,
  V3_VIEWPORT_TYPOGRAPHY,
  computeAdaptiveReaderChrome,
  computeAdaptiveReaderLayout,
  computeSharedPagePhotoMaxH,
  validateNewBatchLengthParity,
  countVisibleGraphemes,
  evaluateV3ContentUiContract,
} from '../../src/lib/v3ContentUiContract.js'

function makeLegalPage(text, caption = 'Clear documentary archival photograph view') {
  return {
    text,
    image: 'https://upload.wikimedia.org/wikipedia/commons/test.jpg',
    caption,
  }
}

function makeLegalStory({
  headline = 'How Modern Science Shaped Global History',
  textA = 'People around the world watched carefully as new tools changed daily work and travel. Small towns grew into busy ports, and families shared fresh ideas across long distances. These simple steps slowly built the connected world that millions of readers know today.',
  textB = 'Across several centuries, rapid advances in engineering transformed everyday commerce and public communication. Regional workshops evolved into coordinated networks, allowing communities to exchange reliable knowledge across distant borders and reshape modern civic life.',
  textC = 'Throughout consecutive eras, methodological breakthroughs in empirical inquiry fundamentally reconfigured institutional governance and international trade. Decentralized guilds coalesced into enduring epistemic networks that accelerated technological diffusion across continents.',
  caption = 'Archival photograph documenting early craft.',
} = {}) {
  return {
    id: 'test-v3-boundary',
    editorialProfile: 'lore-cards-v3',
    levelVariants: {
      'A1-A2': { headline, pages: [1, 2, 3, 4, 5].map(() => makeLegalPage(textA, caption)) },
      'B1-B2': { headline, pages: [1, 2, 3, 4, 5].map(() => makeLegalPage(textB, caption)) },
      'C1-C2': { headline, pages: [1, 2, 3, 4, 5].map(() => makeLegalPage(textC, caption)) },
    },
  }
}

test('V3_CONTENT_UI_CONTRACT defines strict viewport-only ceilings/floors', () => {
  assert.equal(V3_CONTENT_UI_CONTRACT_VERSION, '3.3.0')
  assert.ok(V3_VIEWPORT_TYPOGRAPHY.phoneSmall.bodyMinPx >= 16)
  assert.ok(V3_VIEWPORT_TYPOGRAPHY.phoneSmall.bodyLineHeight >= 1.45)
  assert.ok(V3_VIEWPORT_TYPOGRAPHY.desktop.bodyMaxPx <= 19)
  assert.ok(V3_VIEWPORT_TYPOGRAPHY.desktop.titleMaxPx <= 28)
  assert.ok(V3_VIEWPORT_TYPOGRAPHY.desktop.proseMaxCh >= 55 && V3_VIEWPORT_TYPOGRAPHY.desktop.proseMaxCh <= 65)
  assert.equal(V3_VIEWPORT_TYPOGRAPHY.invariants.maxLevelStyleDeltaPx, 0.01)
  for (const level of V3_LEVELS) {
    assert.equal(V3_LEVEL_BUDGETS[level].page1.maxChars, 285)
    assert.equal(V3_LEVEL_BUDGETS[level].continuation.maxChars, 285)
  }
})

test('evaluateV3ContentUiContract accepts legal boundary story and rejects over-limit stories', () => {
  const legal = makeLegalStory()
  const resLegal = evaluateV3ContentUiContract(legal)
  assert.equal(resLegal.ok, true, `Expected legal story to pass, got: ${resLegal.errors.join(', ')}`)

  const overHeadline = makeLegalStory({ headline: 'A'.repeat(V3_HEADLINE_BOUNDS.maxChars + 1) })
  const resH = evaluateV3ContentUiContract(overHeadline)
  assert.equal(resH.ok, false)
  assert.ok(resH.errors.some((e) => e.includes('headline-chars')))

  const overCaption = makeLegalStory({ caption: 'C'.repeat(V3_CAPTION_BOUNDS.maxChars + 1) })
  const resCap = evaluateV3ContentUiContract(overCaption)
  assert.equal(resCap.ok, false)
  assert.ok(resCap.errors.some((e) => e.includes('caption-chars')))

  const overText = makeLegalStory({ textC: `${'Renaissance—literally '.repeat(14)}end.` })
  assert.ok(countVisibleGraphemes(overText.levelVariants['C1-C2'].pages[0].text) > 285)
  const resText = evaluateV3ContentUiContract(overText)
  assert.equal(resText.ok, false)
  assert.ok(resText.errors.some((e) => e.includes('C1-C2:page-1:chars')))
})

test('All active production V3 stories pass V3_CONTENT_UI_CONTRACT', () => {
  const dir = path.resolve(process.cwd(), 'public', 'wiki-reader')
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
  const idx = JSON.parse(fs.readFileSync(path.join(dir, manifest.catalogIndex), 'utf8'))
  const shardCache = new Map()
  let v3Count = 0
  const failures = []
  for (const entry of idx.entries || []) {
    const file = `${entry.shard}.json`
    if (!shardCache.has(file)) {
      shardCache.set(file, JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')))
    }
    const story = shardCache.get(file).find((s) => s.sourceUrl === entry.id || s.sourcePageId === entry.sourcePageId || s.id === entry.id)
    if (story?.editorialProfile === 'lore-cards-v3') {
      v3Count++
      const res = evaluateV3ContentUiContract(story)
      if (!res.ok) failures.push(`${story.id}: ${res.errors.join('; ')}`)
    }
  }
  assert.ok(v3Count >= 11, `Expected at least 11 V3 stories, found ${v3Count}`)
  assert.deepEqual(failures, [], `V3 stories failed contract: ${failures.join('\n')}`)
})

test('runSharedPublishGate accepts legal V3 candidate and rejects over-limit V3 candidate with zero catalog leakage', async () => {
  const dir = path.resolve(process.cwd(), 'public', 'wiki-reader')
  const manifestBefore = fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')
  const shard0 = JSON.parse(fs.readFileSync(path.join(dir, '0000.json'), 'utf8'))
  const template = structuredClone(shard0[0])

  const normalizeToParity = (text) => {
    let s = String(text || '').replace(/\s+/g, ' ').trim()
    if (s.length > 228) {
      const cut = s.slice(0, 227)
      const sp = cut.lastIndexOf(' ')
      s = `${(sp > 205 ? cut.slice(0, sp) : cut).replace(/[,;:\s]+$/, '')}.`
    }
    while (s.length < 212) s += ' Local records confirm this event clearly.'
    if (s.length > 236) {
      const cut = s.slice(0, 235)
      const sp = cut.lastIndexOf(' ')
      s = `${(sp > 205 ? cut.slice(0, sp) : cut).replace(/[,;:\s]+$/, '')}.`
    }
    return s
  }

  const makeCandidate = (idNum, textOverride = null) => {
    const c = structuredClone(template)
    c.id = `saga-wiki:${idNum}`
    c.sourcePageId = idNum
    c.sourceUrl = `https://en.wikipedia.org/wiki/Contract_Gate_Test_${idNum}`
    c.title = `How Contract Gate Story ${idNum} Works`
    for (const lv of Object.keys(c.levelVariants)) {
      c.levelVariants[lv].headline = c.title
      c.levelVariants[lv].pages = c.levelVariants[lv].pages.map(p => ({ ...p, text: normalizeToParity(p.text) }))
      if (textOverride) c.levelVariants[lv].pages[0].text = textOverride
    }
    c.pages = structuredClone(c.levelVariants['B1-B2'].pages)
    return c
  }

  const legalCand = makeCandidate(888001)
  const overLimitCand = makeCandidate(888002, `${'Overlong contract stress sentence '.repeat(12)}end.`)
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'saga-v3-gate-'))
  try {
    fs.cpSync(dir, path.join(tmpRoot, 'public', 'wiki-reader'), { recursive: true })
    const res = await runSharedPublishGate(tmpRoot, [legalCand, overLimitCand], {
      skipDict: true,
      cefrGateFn: () => ({ ok: true }),
      renderGateFn: async () => ({ ok: true }),
    })
    assert.equal(res.accepted.length, 1, `Expected legal candidate accepted, got rejected: ${JSON.stringify(res.rejected.map(r => r.reason))}`)
    assert.equal(res.accepted[0].id, legalCand.id)
    assert.equal(res.rejected.length, 1)
    assert.equal(res.rejected[0].story.id, overLimitCand.id)
    assert.ok(String(res.rejected[0].reason).includes('text-too-long') || String(res.rejected[0].reason).includes('v3_ui_contract'))
    // Verify zero leakage into live catalog
    assert.equal(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'), manifestBefore)
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('computeAdaptiveReaderLayout scales continuously across 320..430 widths and 568..932 heights without abrupt jumps', () => {
  for (const w of [320, 360, 390, 430]) {
    let prev = null
    for (let h = 568; h <= 932; h++) {
      const cur = computeAdaptiveReaderLayout({ width: w, appHeight: h, mode: 'portrait' })
      assert.ok(cur.bodySize >= 15, `${w}x${h} bodySize=${cur.bodySize}`)
      assert.ok(cur.bodyLineHeight >= 1.45, `${w}x${h} bodyLH=${cur.bodyLineHeight}`)
      assert.equal(cur.fitStatus, 'fit', `${w}x${h} should fit`)
      assert.ok(cur.photoMaxH >= 150, `${w}x${h} photoMaxH=${cur.photoMaxH}`)
      if (prev) {
        assert.ok(Math.abs(cur.bodySize - prev.bodySize) <= 0.08, `${w}x${h} body jump`)
        assert.ok(Math.abs(cur.titleSize - prev.titleSize) <= 0.08, `${w}x${h} title jump`)
        assert.ok(Math.abs(cur.photoMaxH - prev.photoMaxH) <= 2, `${w}x${h} photoMaxH jump`)
      }
      prev = cur
    }
  }

  const shortPhone = computeAdaptiveReaderLayout({ width: 320, appHeight: 460, mode: 'portrait' })
  assert.equal(shortPhone.fitStatus, 'too-short')
  assert.ok(shortPhone.bodySize >= 15)
  assert.ok(shortPhone.bodyLineHeight >= 1.45)

  const chromeSmall = computeAdaptiveReaderChrome({ width: 320, appHeight: 568, mode: 'portrait' })
  const chromeLarge = computeAdaptiveReaderChrome({ width: 430, appHeight: 932, mode: 'portrait' })
  assert.ok(chromeLarge.navH >= chromeSmall.navH)
  assert.ok(chromeLarge.pagerH >= chromeSmall.pagerH)

  const layout7Plus = computeAdaptiveReaderLayout({ width: 414, appHeight: 716, mode: 'portrait' })
  const avail7Plus = 716 - layout7Plus.navH - (layout7Plus.topbarH + 6) - (layout7Plus.pagerH + 2) - 4
  const shortPagePhotoH = computeSharedPagePhotoMaxH({ availHeight: avail7Plus, maxNonImageHeight: 220, layout: layout7Plus })
  const densePagePhotoH = computeSharedPagePhotoMaxH({ availHeight: avail7Plus, maxNonImageHeight: 380, layout: layout7Plus })
  assert.ok(shortPagePhotoH > layout7Plus.photoMaxH, `shorter page should expand photoMaxH (${shortPagePhotoH} > ${layout7Plus.photoMaxH})`)
  assert.ok(shortPagePhotoH <= layout7Plus.photoCeil, `photoMaxH capped by photoCeil (${shortPagePhotoH} <= ${layout7Plus.photoCeil})`)
  assert.ok(densePagePhotoH >= 132 && densePagePhotoH <= layout7Plus.photoFloor, 'a dense page takes height from the photo, never below 132px')
})

test('validateNewBatchLengthParity enforces 200..285 chars, <=60 A/B/C diff, matching page count and photo order', () => {
  const mkText = (targetLen) => {
    const base = 'Clear historical evidence shows how builders shaped stone bridges across wide river valleys for trade and travel. '
    let out = base
    while (out.length < targetLen) out += 'Local records confirm steady progress across each season. '
    return out.slice(0, targetLen - 1).trimEnd() + '.'
  }
  const exactLen = (n) => {
    let s = mkText(n)
    while (s.length < n) s = s.slice(0, -1) + 'a.'
    return s.slice(0, n)
  }
  const makeStory = (lens, imgs = ['https://example.org/1.jpg', 'https://example.org/2.jpg', 'https://example.org/3.jpg', 'https://example.org/4.jpg']) => ({
    id: 'saga-wiki:parity-test',
    levelVariants: {
      'A1-A2': { pages: imgs.map((image, i) => ({ text: exactLen(lens[0]), image, caption: `Cap ${i}` })) },
      'B1-B2': { pages: imgs.map((image, i) => ({ text: exactLen(lens[1]), image, caption: `Cap ${i}` })) },
      'C1-C2': { pages: imgs.map((image, i) => ({ text: exactLen(lens[2]), image, caption: `Cap ${i}` })) },
    },
  })

  // Exact boundary 200..260 (diff === 60) passes
  assert.deepEqual(validateNewBatchLengthParity(makeStory([200, 215, 260])), [])
  // Exact ceiling 225..285 (diff === 60) passes
  assert.deepEqual(validateNewBatchLengthParity(makeStory([225, 245, 285])), [])
  // Under 200 rejected
  assert.ok(validateNewBatchLengthParity(makeStory([199, 215, 220])).some(e => e.includes('char_under_200')))
  // Over 285 rejected
  assert.ok(validateNewBatchLengthParity(makeStory([240, 250, 286])).some(e => e.includes('char_over_285')))
  // Diff === 61 rejected
  assert.ok(validateNewBatchLengthParity(makeStory([210, 225, 271])).some(e => e.includes('level_diff_61_over_60')))
  // Page count mismatch rejected
  const badCount = makeStory([220, 220, 220])
  badCount.levelVariants['C1-C2'].pages.pop()
  assert.ok(validateNewBatchLengthParity(badCount).some(e => e.includes('page_count_mismatch')))
  // Image order mismatch rejected
  const badImg = makeStory([220, 220, 220])
  badImg.levelVariants['C1-C2'].pages[0].image = 'https://example.org/different.jpg'
  assert.ok(validateNewBatchLengthParity(badImg).some(e => e.includes('image_order_mismatch')))
  // Missing level rejected
  const missingLvl = makeStory([220, 220, 220])
  delete missingLvl.levelVariants['C1-C2']
  assert.ok(validateNewBatchLengthParity(missingLvl).some(e => e.includes('missing_level(C1-C2)')))
})

test('runSharedPublishGate enforces exact 200/285 and diff 60/61 boundaries across all entry profiles with zero catalog mutation on rejection', async () => {
  const dir = path.resolve(process.cwd(), 'public', 'wiki-reader')
  const shard0 = JSON.parse(fs.readFileSync(path.join(dir, '0000.json'), 'utf8'))
  const template = structuredClone(shard0[0])
  const makeExactWords = (n) => {
    const words = ['Early', 'builders', 'shaped', 'strong', 'stone', 'bridges', 'across', 'wide', 'river', 'valleys', 'to', 'help', 'local', 'traders', 'carry', 'grain', 'salt', 'wood', 'and', 'cloth', 'safely', 'through', 'every', 'season', 'while', 'careful', 'records', 'saved', 'clear', 'proof', 'for', 'modern', 'readers', 'today', 'across', 'many', 'towns', 'and', 'busy', 'ports', 'near', 'the', 'coast']
    let s = ''
    let idx = 0
    while (s.length + words[idx % words.length].length + 2 < n) {
      s += (s ? ' ' : '') + words[idx++ % words.length]
    }
    const rem = n - s.length - 1
    if (rem >= 2) s += ' ' + 'a'.repeat(rem - 1)
    else if (rem === 1) s += 'a'
    return (s + '.').slice(0, n)
  }
  const buildCand = (idNum, [la, lb, lc], opts = {}) => {
    const c = structuredClone(template)
    c.id = `saga-wiki:${idNum}`
    c.sourcePageId = idNum
    c.sourceUrl = `https://en.wikipedia.org/wiki/Parity_Gate_${idNum}`
    c.title = `How Parity Gate Story ${idNum} Works`
    if (opts.legacyProfile) {
      c.editorialProfile = 'lore-v1'
      delete c.editorialLayout
      c.schemaVersion = 2
    }
    const map = { 'A1-A2': la, 'B1-B2': lb, 'C1-C2': lc }
    for (const [lv, len] of Object.entries(map)) {
      c.levelVariants[lv].headline = c.title
      c.levelVariants[lv].pages = c.levelVariants[lv].pages.slice(0, 5).map(p => ({
        ...p,
        text: makeExactWords(len),
        ...(opts.stripImages ? { image: '' } : {}),
      }))
    }
    if (opts.dropLevel) delete c.levelVariants[opts.dropLevel]
    if (opts.popPage) c.levelVariants['C1-C2'].pages.pop()
    if (opts.swapImg) c.levelVariants['C1-C2'].pages[0].image = c.levelVariants['C1-C2'].pages[1].image
    c.pages = structuredClone(c.levelVariants['B1-B2']?.pages || [])
    return c
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'saga-parity-bounds-'))
  try {
    fs.cpSync(dir, path.join(tmpRoot, 'public', 'wiki-reader'), { recursive: true })
    const manifestBefore = fs.readFileSync(path.join(tmpRoot, 'public', 'wiki-reader', 'manifest.json'), 'utf8')
    const opts = { skipDict: true, cefrGateFn: () => ({ ok: true }), renderGateFn: async () => ({ ok: true }) }

    // Positive controls: exact 200..260 (diff=60) and exact 225..285 (diff=60) accepted
    const okLow = buildCand(990001, [200, 215, 260])
    const okHigh = buildCand(990002, [225, 245, 285])
    const passRes = await runSharedPublishGate(tmpRoot, [okLow, okHigh], opts)
    assert.equal(passRes.accepted.length, 2, `Expected 200/285/diff=60 accepted, got rejected: ${JSON.stringify(passRes.rejected.map(r => r.reason))}`)

    // Negative controls: 199, 286, diff=61, missing level, page count mismatch, image order mismatch, non-V3 profile bypass attempt
    const negs = [
      buildCand(990003, [199, 214, 220]),
      buildCand(990004, [240, 250, 286]),
      buildCand(990005, [210, 225, 271]),
      buildCand(990006, [220, 220, 220], { dropLevel: 'C1-C2' }),
      buildCand(990007, [220, 220, 220], { popPage: true }),
      buildCand(990008, [220, 220, 220], { swapImg: true }),
      buildCand(990009, [205, 235, 270], { legacyProfile: true, stripImages: true }),
    ]
    const failRes = await runSharedPublishGate(tmpRoot, negs, opts)
    assert.equal(failRes.accepted.length, 0, `Expected all 7 negative controls rejected, accepted: ${JSON.stringify(failRes.accepted.map(s => s.id))}`)
    assert.equal(failRes.rejected.length, negs.length)
    assert.equal(fs.readFileSync(path.join(tmpRoot, 'public', 'wiki-reader', 'manifest.json'), 'utf8'), manifestBefore)
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('new pages must share a real passage across all levels, not just adjacent pairs', async () => {
  const { validatePageEvidence } = await import('../../src/lib/v3ContentUiContract.js')
  const variants = Object.fromEntries(['A1-A2','B1-B2','C1-C2'].map(level => [level, { pages: [{ evidenceIds: ['P1'] }] }]))
  const evidence = [{id:'P1'}, {id:'P2'}]
  assert.deepEqual(validatePageEvidence(variants, evidence), [])
  variants['B1-B2'].pages[0].evidenceIds.push('P2')
  variants['C1-C2'].pages[0].evidenceIds = ['P2']
  assert.match(validatePageEvidence(variants, evidence)[0], /mismatch/)
  assert.match(validatePageEvidence(variants, [evidence[0]])[0], /Invalid/)
})
