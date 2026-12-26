import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  CEFR_ABSOLUTE_THRESHOLDS,
  evaluateAbsoluteCEFRGate,
  validateStoryGlossaryTier1,
} from '../wiki/cefrProfiler.mjs'
import {
  BANNED_FILLER_CLOSERS,
  CONTRACT_MAX_PAGES,
  CONTRACT_MIN_PAGES,
  CONTRACT_PAGE_CHAR_BOUNDS,
  HEADLINE_MAX_CHARS,
  isTextbookColonHeadline,
  isTruncatedCaptionPhrase,
} from '../lib/storyContract.mjs'
import {
  assessStoryEnrichmentNeed,
  clampCaptionToLimit,
  generateLoreCardsV2ThreeStep,
  validateArticleQuality,
} from '../publish_wiki_batch.mjs'
import { assignFixedCardPhotos } from '../wiki/batch-media.mjs'
import {
  canRemoveStorySafely,
  readWikiCatalog,
  removeWikiStoryFromIndex,
} from '../wiki/catalog.mjs'
import { groupTokenClusters } from '../../src/lib/readerPagination.js'
import { WIKI_TOPICS } from '../wiki/discovery.mjs'

function padChars(base, targetLen) {
  let out = base.trim()
  const extra = ' More details from records show clear dates and facts.'
  while (out.length < targetLen) out += extra
  if (out.length > CONTRACT_PAGE_CHAR_BOUNDS.max) {
    out = out.slice(0, CONTRACT_PAGE_CHAR_BOUNDS.max - 1).replace(/\s+\S*$/, '') + '.'
  }
  return out
}

function makeCardPages(count, textFn) {
  return Array.from({ length: count }, (_, i) => ({
    text: textFn(i),
    imageId: `IMG_${i}`,
    caption: `Historic scene ${i + 1} on site`,
    evidenceIds: ['P1'],
  }))
}

test('PR 2 (2.1): CEFR_ABSOLUTE_THRESHOLDS B1-B2 enforces 8.0% C1+, maxC1PerPage=3, avg<=16.0, max<=25; C1-C2 fits 5-6 line cards', () => {
  const b = CEFR_ABSOLUTE_THRESHOLDS['B1-B2']
  assert.equal(b.maxC1PlusTypesPct, 8.0)
  assert.equal(b.maxC1PerPage, 3)
  assert.equal(b.maxAvgSentenceLength, 16.0)
  assert.equal(b.maxSingleSentenceLength, 25)
  assert.equal(CEFR_ABSOLUTE_THRESHOLDS['A1-A2'].maxC1PlusTypesPct, 5.0)
  assert.equal(CEFR_ABSOLUTE_THRESHOLDS['C1-C2'].minDifficulty, 4.57)
  assert.equal(CEFR_ABSOLUTE_THRESHOLDS['C1-C2'].minAvgSentenceLength, 11.5)
  assert.equal(CEFR_ABSOLUTE_THRESHOLDS['C1-C2'].maxC2OrUnlistedPerPage, 10)
})

test('PR 2 (2.2 & 2.3): unified 200-285 char bounds (<=60 A/B/C diff), banned closers, <=44 curiosity headline, caption guard & quote clustering', () => {
  assert.equal(CONTRACT_MIN_PAGES, 4)
  assert.equal(CONTRACT_MAX_PAGES, 10)
  assert.equal(HEADLINE_MAX_CHARS, 44)
  assert.deepEqual(CONTRACT_PAGE_CHAR_BOUNDS, {
    min: 200,
    lastMin: 200,
    max: 285,
    targetMin: 225,
    targetMax: 265,
    maxLevelDiff: 60,
    legacyMax: 285,
  })

  // Opening quotes (", “, ', ‘, (, [) must glue to the following word so they never orphan at line end
  for (const q of ['"', '“', "'", '‘', '(', '[']) {
    const clustered = groupTokenClusters([
      { kind: 'text', text: `He said ${q}` },
      { kind: 'word', text: 'hello' },
      { kind: 'text', text: ' today.' },
    ])
    const hit = clustered.find((it) => it.kind === 'cluster')
    assert.ok(hit, `Expected cluster for opening ${q}`)
    assert.equal(hit.leading, q)
    assert.equal(hit.token.text, 'hello')
  }

  assert.equal(isTextbookColonHeadline('Vaccination: History, Impact, and Challenges'), true)
  assert.equal(isTextbookColonHeadline('Why the Amazon Creates Flying Rivers'), false)
  assert.equal(isTruncatedCaptionPhrase('A crowded market street in the'), true)
  assert.equal(isTruncatedCaptionPhrase('Stone bridge over the river'), false)

  const variants = {
    'A1-A2': {
      headline: 'Why the River Valley Grew Fast',
      pages: makeCardPages(4, (i) =>
        i === 3
          ? 'People walk across the old stone bridge each morning. They tell warm stories about the men who built it long ago. Local guides point out carved dates along the bank and help young guests see how old carts crossed safely.' // 216 chars
          : padChars('Workers built this stone bridge in 1884. It carried farm carts across the wide river safely every cold winter.', 235)
      ),
    },
    'B1-B2': {
      headline: 'How One Bridge Linked Two Valleys',
      pages: makeCardPages(4, (i) =>
        i === 3
          ? 'Today the old stone bridge carries daily bikes and walkers while museum records explain how the 1884 construction project reshaped regional commerce across the valley for decades and connected surrounding agricultural towns.' // ~217 chars
          : padChars('In 1884, engineers constructed sturdy stone arches across the river valley so regional farmers could transport harvests toward town markets throughout every season.', 235)
      ),
    },
    'C1-C2': {
      headline: 'Engineering Across a Flooded Gorge',
      pages: makeCardPages(4, (i) =>
        i === 3
          ? 'Municipal archives corroborate that the 1884 span sustained regional commerce for over a century while demonstrating durable masonry construction under heavy seasonal hydraulic loads and volatile currents.' // ~203? -> pad to >=220
          : padChars('Nineteenth-century municipal engineers designed deeply anchored masonry arches to withstand seasonal flooding and sustain commercial transport.', 235)
      ),
    },
  }
  variants['C1-C2'].pages[3].text = 'Municipal archives corroborate that the 1884 masonry span sustained regional commerce for over a century while demonstrating durable engineering performance under heavy seasonal hydraulic loads and severe winter currents.' // 225 chars

  // Banned closer fails
  const withFiller = structuredClone(variants)
  withFiller['A1-A2'].pages[3].text = padChars(`The old bridge stands strong today. ${BANNED_FILLER_CLOSERS[0]}`, 235)
  const qFiller = validateArticleQuality({ variants: withFiller }, 'River Bridge', { loreCardsV2: true, enforceAbsoluteCEFR: false })
  assert.equal(qFiller.ok, false)
  assert.ok(qFiller.errors.some((e) => e.includes('banned generic closing filler')))

  // Textbook colon headline fails
  const withColon = structuredClone(variants)
  withColon['B1-B2'].headline = 'River Bridge: History, Design, and Trade'
  const qColon = validateArticleQuality({ variants: withColon }, 'River Bridge', { loreCardsV2: true, enforceAbsoluteCEFR: false })
  assert.equal(qColon.ok, false)
  assert.ok(qColon.errors.some((e) => e.includes('textbook "[Topic]: [A, B, C]" colon headline is forbidden')))

  // Short card (< 200) fails, while >=200-char card passes char check
  const shortCard = structuredClone(variants)
  shortCard['A1-A2'].pages[1].text = 'Too short for a middle card.'
  const qShort = validateArticleQuality({ variants: shortCard }, 'River Bridge', { loreCardsV2: true, enforceAbsoluteCEFR: false })
  assert.equal(qShort.ok, false)
  assert.ok(qShort.errors.some((e) => e.includes('A1-A2 page 2: body is') && e.includes('must be 200-285')))

  const validCharsOnly = validateArticleQuality({ variants }, 'River Bridge', { loreCardsV2: true, enforceAbsoluteCEFR: false })
  assert.ok(!validCharsOnly.errors.some((e) => e.includes('body is')), `Unexpected char errors: ${validCharsOnly.errors.join('; ')}`)
})

test('PR 2 (2.5): validateStoryGlossaryTier1 requires 100% C1+/OOV coverage and A1-B1-only English definitions', () => {
  const variants = {
    'A1-A2': {
      headline: 'How Smallpox Was Stopped Forever',
      pages: [{ text: 'Doctors stopped smallpox across the world.' }],
    },
  }
  // Missing smallpox -> fail
  const missing = validateStoryGlossaryTier1(variants, { glossary: {}, inflections: {} }, { sourceTitle: 'Smallpox', levels: ['A1-A2'] })
  assert.equal(missing.ok, false)
  assert.ok(missing.missingLemmas.includes('smallpox'))

  // Definition uses C1/B2 word -> warning (non-fatal)
  const hardDef = validateStoryGlossaryTier1(
    variants,
    { glossary: { smallpox: { en: 'A contagious viral disease causing severe blisters.' } }, inflections: {} },
    { sourceTitle: 'Smallpox', levels: ['A1-A2'] }
  )
  assert.equal(hardDef.ok, true)
  assert.equal(hardDef.nonA1B1Definitions.length, 1)
  assert.ok(hardDef.warnings.some((w) => w.includes('non-A1-B1 word(s)')))

  // Clean A1-B1 definition -> pass
  const cleanDef = validateStoryGlossaryTier1(
    variants,
    { glossary: { smallpox: { en: 'A very dangerous sickness that gave people spots on their skin.' } }, inflections: {} },
    { sourceTitle: 'Smallpox', levels: ['A1-A2'] }
  )
  assert.equal(cleanDef.ok, true, `Expected clean A1-B1 def to pass, got: ${cleanDef.errors.join('; ')}`)
})

test('PR 2 (2.4 & 2.6): 3-step blueprint/per-level generation repairs only failing level, and removal guard protects >=30 & non-zero categories', async () => {
  const { stories } = await readWikiCatalog(process.cwd())
  const genRel = structuredClone(
    stories.find((s) => evaluateAbsoluteCEFRGate(s).ok) ||
    stories.find((s) => !evaluateAbsoluteCEFRGate(s).failingLevels?.includes('B1-B2')) ||
    stories[0]
  )
  assert.ok(genRel)
  // Normalize catalog fixture into the 205..245 (<=20 A/B/C diff) new-article contract without losing CEFR separation
  for (const lvl of ['A1-A2', 'B1-B2', 'C1-C2']) {
    for (const p of genRel.levelVariants[lvl].pages) {
      if (p.text.length > 235) {
        p.text = p.text.slice(0, 232).replace(/\s+\S*$/, '').replace(/[,;:\s]+$/, '') + '.'
      }
      while (p.text.length < 218) {
        p.text = `${p.text} Clear notes confirm this.`
      }
      if (p.text.length > 238) {
        p.text = p.text.slice(0, 235).replace(/\s+\S*$/, '').replace(/[,;:\s]+$/, '') + '.'
      }
    }
  }
  const source = {
    sourceTitle: genRel.sourceTitle,
    pageId: genRel.sourcePageId,
    sourceUrl: genRel.sourceUrl,
    sourceRevisionId: genRel.sourceRevisionId,
    sourceRevisionUrl: genRel.sourceRevisionUrl,
  }
  const allYears = [...new Set(
    Object.values(genRel.levelVariants || {})
      .flatMap((v) => (v.pages || []).map((p) => p.text || ''))
      .join(' ')
      .match(/\b(?:1[0-9]{3}|20[0-9]{2})\b/g) || []
  )]
  const evidence = (genRel.sourceEvidence || []).map((ev, i) => ({
    id: ev.id,
    sectionIndex: i,
    heading: ev.heading || 'Lead',
    text: `${ev.excerpt || 'Source evidence text.'}${i === 0 && allYears.length ? ` Key dates: ${allYears.join(', ')}.` : ''}`,
  }))
  const pageCount = genRel.levelVariants['A1-A2'].pages.length
  const verifiedPhotos = Array.from({ length: pageCount }, (_, i) => ({
    imageId: `IMG_${i}`,
    sectionIndex: i,
    sectionHeading: i === 0 ? 'Lead' : `Sec ${i}`,
    fileTitle: `File:Rel_${i}.jpg`,
    url: `https://upload.wikimedia.org/wikipedia/commons/thumb/a/a${i}/Rel_${i}.jpg/800px-Rel_${i}.jpg`,
    width: 1000,
    height: 700,
    wikiCaption: `Relativity view ${i + 1}`,
    provenance: {
      originType: 'wikipedia-embedded',
      credit: 'Archivist',
      license: 'CC BY-SA 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
      imagePageUrl: `https://commons.wikimedia.org/wiki/File:Rel_${i}.jpg`,
    },
  }))

  // Build A1-B1 glossary entries for any C1+/OOV lemmas in genRel
  const makeLevelPayload = (lvl, headlineOverride = null) => {
    const v = genRel.levelVariants[lvl]
    const fullText = [headlineOverride || v.headline, ...v.pages.map((p) => p.text)].join(' ')
    const c1Words = [...new Set(
      fullText.toLowerCase().match(/[a-z]+/g) || []
    )].filter((w) => w.length >= 3)
    // Use existing validateStoryGlossaryTier1 only to seed missing C1+/OOV words with A1-B1 defs
    const pre = validateStoryGlossaryTier1({ [lvl]: { headline: headlineOverride || v.headline, pages: v.pages } }, { glossary: {}, inflections: {} }, { sourceTitle: source.sourceTitle, levels: [lvl] })
    const glossary = pre.missingLemmas.map((lemma) => ({
      lemma,
      surface: lemma,
      type: 'word',
      pos: 'noun',
      ipa: '/wɜːrd/',
      cefr: 'C1',
      en_def: 'A special science word used in this story.',
      vi_context: 'thuật ngữ',
    }))
    // Also map any surface form if lemmatized
    for (const w of c1Words) {
      if (pre.missingLemmas.includes(w)) continue
    }
    return {
      headline: headlineOverride || v.headline,
      pages: v.pages.map((p, idx) => ({
        text: p.text,
        imageId: `IMG_${idx}`,
        caption: `Space and gravity view ${idx + 1}`,
        evidenceIds: ['P1'],
      })),
      glossary,
    }
  }

  let calls = 0
  const promptsSeen = []
  const res = await generateLoreCardsV2ThreeStep({
    source,
    topic: 'Science & Technology',
    evidence,
    verifiedPhotos,
    minCards: 5,
    invokeGemini: async (prompt) => {
      calls++
      promptsSeen.push(prompt)
      if (calls === 1) {
        return {
          model: 'gemini-3.5-flash-lite',
          draft: {
            factSheet: { mainSubject: 'General relativity', coreFacts: [{ id: 'F1', fact: 'Einstein published it in 1915.', evidenceIds: ['P1'], hasUncertainty: false }, { id: 'F2', fact: 'Gravity curves spacetime.', evidenceIds: ['P1'], hasUncertainty: false }] },
            outline: verifiedPhotos.map((p, idx) => ({ pageIndex: idx, focus: `Part ${idx + 1}`, factIds: ['F1'], imageId: p.imageId, imageReason: 'Matches topic' })),
            sharedCoreFactIds: ['F1', 'F2'],
            levelPlans: {
              'A1-A2': { readerObjective: 'Simple', selectedFactIds: ['F1', 'F2'], depthNotes: 'Basic' },
              'B1-B2': { readerObjective: 'Clear', selectedFactIds: ['F1', 'F2'], depthNotes: 'Mid' },
              'C1-C2': { readerObjective: 'Deep', selectedFactIds: ['F1', 'F2'], depthNotes: 'High' },
            },
          },
        }
      }
      if (calls === 2) return { model: 'gemini-3.5-flash-lite', draft: makeLevelPayload('A1-A2', 'How Heavy Objects Bend Space Around Us') }
      if (calls === 3) {
        // Deliberately return textbook colon headline on B1-B2 to trigger single-level repair
        return { model: 'gemini-3.5-flash-lite', draft: makeLevelPayload('B1-B2', 'General Relativity: Space, Time, and Mass') }
      }
      if (calls === 4) return { model: 'gemini-3.5-flash-lite', draft: makeLevelPayload('C1-C2', 'Why Mass Curves the Fabric of Space') }
      if (!prompt.includes('Repair ONLY the B1-B2 version')) {
        throw Error('Unexpected repair prompt: ' + prompt.slice(0, 400))
      }
      // Call 5: targeted repair for ONLY B1-B2
      return { model: 'gemini-3.5-flash-lite', draft: makeLevelPayload('B1-B2', 'Why Massive Stars Curve Space Around Us') }
    },
  })

  assert.equal(calls, 5, `Expected 5 calls (1 blueprint + 3 levels + 1 B1-B2 repair), got ${calls}; errors=${res.quality?.errors?.join(' | ')}`) // 1 blueprint + 3 levels + 1 targeted B1-B2 repair
  assert.ok(promptsSeen[4].includes('Repair ONLY the B1-B2 version'))
  assert.equal(res.normalizedDraft.variants['B1-B2'].headline, 'Why Massive Stars Curve Space Around Us')

  // Removal safety guard: >= 30 remaining AND no category hits 0
  const stories30 = Array.from({ length: 30 }, (_, i) => ({
    id: `s-${i}`,
    sourcePageId: 1000 + i,
    category: WIKI_TOPICS[i % WIKI_TOPICS.length],
  }))
  assert.equal(canRemoveStorySafely(stories30, 's-0', { minRemaining: 30 }).ok, false)

  const stories35 = Array.from({ length: 35 }, (_, i) => ({
    id: `s-${i}`,
    sourcePageId: 1000 + i,
    category: i === 0 ? 'Sports' : WIKI_TOPICS[i % (WIKI_TOPICS.length - 1)],
  }))
  // Removing the only Sports story must be blocked even when 34 stories remain
  const zeroCat = canRemoveStorySafely(stories35, 's-0', { minRemaining: 30 })
  assert.equal(zeroCat.ok, false)
  assert.match(zeroCat.reason, /category_would_hit_zero\(Sports\)/)
})

test('Hotfix: assignFixedCardPhotos writes imageWidth/imageHeight and assessStoryEnrichmentNeed accepts lore-cards-v3 while flagging lore-cards-v2 & lore-v1', async () => {
  const source = {
    pageId: 99999,
    sourceRevisionId: 88888,
    sourceUrl: 'https://en.wikipedia.org/wiki/Sample_Topic',
    sourceRevisionUrl: 'https://en.wikipedia.org/w/index.php?oldid=88888',
  }
  const makePhoto = (idx) => ({
    imageId: `IMG_${idx}`,
    fileTitle: `File:Sample_${idx}.jpg`,
    url: `https://upload.wikimedia.org/wikipedia/commons/a/ab/Sample_${idx}.jpg`,
    width: 1000 + idx,
    height: 750 + idx,
    caption: `Sample photo ${idx + 1}`,
    wikiCaption: `Sample photo ${idx + 1}`,
    sectionIndex: idx === 0 ? 0 : 1,
    sectionHeading: idx === 0 ? 'Lead' : 'History',
    provenance: {
      credit: 'Photographer',
      license: 'CC BY 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
      imagePageUrl: `https://commons.wikimedia.org/wiki/File:Sample_${idx}.jpg`,
      originType: 'wikipedia-embedded',
    },
  })
  const photos = [0, 1, 2, 3, 4].map(makePhoto)
  const v4Variants = {
    'A1-A2': {
      headline: 'Why This Old Town Grew So Fast',
      pages: [0, 1, 2, 3, 4].map((i) => ({
        text: padChars(`People built stone bridges and small markets near the wide river in 189${i} so boats could carry grain and wood safely to nearby towns every week.`, 210),
        imageId: `IMG_${i}`,
        caption: `Sample photo ${i + 1}`,
        evidenceIds: ['P1'],
      })),
    },
    'B1-B2': {
      headline: 'How River Trade Shaped a Growing Town',
      pages: [0, 1, 2, 3, 4].map((i) => ({
        text: padChars(`Engineers constructed durable docks along the river in 189${i} so cargo vessels could supply regional workshops and coastal markets throughout the year.`, 210),
        imageId: `IMG_${i}`,
        caption: `Sample photo ${i + 1}`,
        evidenceIds: ['P1'],
      })),
    },
    'C1-C2': {
      headline: 'Maritime Commerce in a River Port',
      pages: [0, 1, 2, 3, 4].map((i) => ({
        text: padChars(`Nineteenth-century municipal archives corroborate that masonry embankments facilitated reliable maritime logistics and sustained regional prosperity across decades.`, 210),
        imageId: `IMG_${i}`,
        caption: `Sample photo ${i + 1}`,
        evidenceIds: ['P1'],
      })),
    },
  }
  const attached = assignFixedCardPhotos(v4Variants, { source, articlePhotos: photos })
  assert.equal(attached.ok, true)
  for (const lvl of ['A1-A2', 'B1-B2', 'C1-C2']) {
    attached.levelVariants[lvl].pages.forEach((p, idx) => {
      assert.equal(p.imageWidth, 1000 + idx)
      assert.equal(p.imageHeight, 750 + idx)
    })
  }

  const { stories: activeStories } = await readWikiCatalog(process.cwd())
  const baseStory = structuredClone(activeStories[0])
  const realStory = { ...baseStory, editorialProfile: 'lore-cards-v2' }
  const v4LegacyCheck = assessStoryEnrichmentNeed(realStory)
  assert.equal(v4LegacyCheck.needsEnrichment, true)
  assert.ok(v4LegacyCheck.reasons.includes('outdated_profile'))

  const validV3Story = {
    ...realStory,
    editorialProfile: 'lore-cards-v3',
    readerLayoutVersion: 4,
    levelVariants: {
      'A1-A2': {
        headline: 'Why Ancient Cities Built Stone Walls',
        pages: Array.from({ length: 5 }, (_, i) => ({
          ...realStory.levelVariants['A1-A2'].pages[i],
          caption: `Stone wall scene ${i + 1}`,
          text: padChars(`Long ago, workers built tall stone walls around ${i === 4 ? 'old towns so families could stay safe from storms.' : 'the busy river town so traders could store grain and keep markets safe each year.'}`, 235),
        })),
      },
      'B1-B2': {
        headline: 'How Masonry Walls Protected River Towns',
        pages: Array.from({ length: 5 }, (_, i) => ({
          ...realStory.levelVariants['B1-B2'].pages[i],
          caption: `River town fortification ${i + 1}`,
          text: padChars(`During the nineteenth century, engineers reinforced heavy masonry walls along ${i === 4 ? 'busy harbor roads to steady regional trade.' : 'central trade corridors so merchants could safeguard grain supplies and shelter travelers safely.'}`, 235),
        })),
      },
      'C1-C2': {
        headline: 'Urban Walls Along Historic Trade Routes',
        pages: Array.from({ length: 5 }, (_, i) => ({
          ...realStory.levelVariants['C1-C2'].pages[i],
          caption: `Archival masonry elevation ${i + 1}`,
          text: padChars(`Municipal archives confirm that defensive stone embankments stabilized ${i === 4 ? 'commercial corridors across volatile seasonal floods.' : 'maritime infrastructure while anchoring regional administration and sustaining overland commerce.'}`, 235),
        })),
      },
    },
  }
  const v3Check = assessStoryEnrichmentNeed(validV3Story, { includeCefrFailures: false })
  assert.equal(v3Check.needsEnrichment, false, `Unexpected reasons: ${v3Check.reasons.join(', ')}`)
  assert.deepEqual(v3Check.reasons, [])

  const legacyStory = { ...realStory, editorialProfile: 'lore-v0', readerLayoutVersion: 2 }
  const legacyCheck = assessStoryEnrichmentNeed(legacyStory)
  assert.equal(legacyCheck.needsEnrichment, true)
  assert.ok(legacyCheck.reasons.includes('outdated_profile'))
})

test('clampCaptionToLimit never slices captions mid-phrase (extracts complete phrase or preserves >limit for validator rejection)', () => {
  const c1 = clampCaptionToLimit('Friedrich Nietzsche in Basel during his early years of', 44)
  const c2 = clampCaptionToLimit('Ancient stone bridge spanning across the deep valley', 44)
  assert.equal(isTruncatedCaptionPhrase(c1), false)
  assert.equal(isTruncatedCaptionPhrase(c2), false)
  assert.equal(c1, 'Friedrich Nietzsche in Basel')
  assert.equal(c2, 'Ancient stone bridge spanning across the deep valley')
})
