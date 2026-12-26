import test from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeToken,
  lemmatizeCandidates,
  resolveTier1Contextual,
  mergeDictionarySenses,
  createDictionaryCache,
} from '../../src/lib/dictionary.js'
import { LORE_CARDS_PAGE_BOUNDS, normalizeStoryGlossary } from '../publish_wiki_batch.mjs'
import { EDITORIAL_PROFILE_LORE_CARDS_V2, validateWikiStory } from '../wiki/catalog.mjs'

test('morphological lemmatizer resolves inflections accurately', () => {
  assert.ok(lemmatizeCandidates('deployed').includes('deploy'))
  assert.ok(lemmatizeCandidates('cities').includes('city'))
  assert.ok(lemmatizeCandidates('stopped').includes('stop'))
  assert.ok(lemmatizeCandidates('running').includes('run'))
  assert.ok(lemmatizeCandidates('casings').includes('casing'))
  assert.ok(lemmatizeCandidates('studied').includes('study'))
  assert.ok(lemmatizeCandidates('rapidly').includes('rapid'))
  assert.equal(normalizeToken('“Rockets’”'), 'rockets')
})

test('resolveTier1Contextual resolves direct, inflections-map, and lemmatized forms in 0ms', () => {
  const story = {
    glossary: {
      propulsion: {
        lemma: 'propulsion',
        ipa: '/prəˈpʌlʃn/',
        pos: 'noun',
        cefr: 'C1',
        en: 'The force that drives a rocket forward.',
        vi: 'Lực đẩy đưa tên lửa tiến về phía trước.',
      },
      deploy: {
        lemma: 'deploy',
        ipa: '/dɪˈplɔɪ/',
        pos: 'verb',
        cefr: 'B2',
        en: 'To move weapons or forces into position for action.',
        vi: 'Triển khai vũ khí hoặc lực lượng vào vị trí chiến đấu.',
      },
      city: {
        lemma: 'city',
        ipa: '/ˈsɪti/',
        pos: 'noun',
        cefr: 'A1',
        en: 'A large urban settlement.',
        vi: 'Thành phố lớn.',
      },
    },
    inflections: {
      deployed: 'deploy',
    },
  }

  const direct = resolveTier1Contextual('Propulsion.', story)
  assert.equal(direct.lemma, 'propulsion')
  assert.equal(direct.vi, 'Lực đẩy đưa tên lửa tiến về phía trước.')
  assert.equal(direct.cefr, 'C1')
  assert.equal(direct.contextual, true)

  const viaInflections = resolveTier1Contextual('deployed', story)
  assert.equal(viaInflections.lemma, 'deploy')
  assert.equal(viaInflections.pos, 'verb')

  const viaMorphology = resolveTier1Contextual('cities', story)
  assert.equal(viaMorphology.lemma, 'city')

  assert.equal(resolveTier1Contextual('unknownword', story), null)
})

test('mergeDictionarySenses places Tier 1 contextual meaning first and deduplicates Tier 2', () => {
  const tier1 = {
    lemma: 'deploy',
    surface: 'deployed',
    ipa: '/dɪˈplɔɪ/',
    pos: 'verb',
    cefr: 'B2',
    en: 'To bring forces into position.',
    vi: 'Triển khai lực lượng vào vị trí.',
    contextual: true,
  }
  const tier2 = {
    lemma: 'deploy',
    ipa: '/dɪˈplɔɪ/',
    pos: 'verb',
    options: [
      { definition: 'to bring forces into position.', partOfSpeech: 'verb' },
      { definition: 'To arrange software or equipment for use.', partOfSpeech: 'verb' },
    ],
  }
  const merged = mergeDictionarySenses(tier1, tier2)
  assert.equal(merged.options.length, 2)
  assert.equal(merged.options[0].contextual, true)
  assert.equal(merged.options[0].vi, 'Triển khai lực lượng vào vị trí.')
  assert.equal(merged.options[1].definition, 'To arrange software or equipment for use.')
  assert.equal(merged.options[1].contextual, false)
})

test('createDictionaryCache persists to storage and enforces LRU cap', () => {
  const store = new Map()
  const mockStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, v),
    removeItem: k => store.delete(k),
  }
  const cache = createDictionaryCache({ storage: mockStorage, maxEntries: 2, key: 'testDictCache' })
  cache.set('alpha', { lemma: 'alpha', options: [{ definition: 'First' }] })
  cache.set('beta', { lemma: 'beta', options: [{ definition: 'Second' }] })
  // Refresh alpha so beta becomes LRU
  assert.equal(cache.get('alpha').lemma, 'alpha')
  cache.set('gamma', { lemma: 'gamma', options: [{ definition: 'Third' }] })

  assert.equal(cache.size(), 2)
  assert.equal(cache.get('beta'), null)
  assert.equal(cache.get('alpha').lemma, 'alpha')
  assert.equal(cache.get('gamma').lemma, 'gamma')

  // Fresh instance hydrates from storage
  const cache2 = createDictionaryCache({ storage: mockStorage, maxEntries: 2, key: 'testDictCache' })
  assert.equal(cache2.get('gamma').lemma, 'gamma')
})

test('pipeline enforces 5-10 cards for new v4.1+ stories while keeping legacy 4-card stories valid', () => {
  assert.deepEqual(LORE_CARDS_PAGE_BOUNDS, { min: 4, max: 10 })

  const normalized = normalizeStoryGlossary({
    entries: [
      { lemma: 'Propulsion', ipa: '/prəˈpʌlʃn/', pos: 'Noun', cefr: 'c1', en: 'Forward driving force.', vi: 'Lực đẩy.' },
    ],
    inflections: [
      { surface: 'propulsions', lemma: 'propulsion' },
      { surface: 'orphan', lemma: 'missing' },
    ],
  })
  assert.ok(normalized.glossary.propulsion)
  assert.equal(normalized.glossary.propulsion.cefr, 'C1')
  assert.equal(normalized.inflections.propulsions, 'propulsion')
  assert.equal(normalized.inflections.orphan, undefined)

  const makeValidStory = (cardCount, cardFloorVersion) => {
    const pages = Array.from({ length: cardCount }, (_, i) => ({
      text: 'Engineers built early propulsion devices.',
      image: `https://upload.wikimedia.org/wikipedia/commons/a/a${i}/Photo_${i}.jpg`,
      caption: `Photo ${i + 1}`,
      evidenceIds: ['P1'],
      imageProvenance: {
        credit: 'Author',
        license: 'CC BY-SA 4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
        imagePageUrl: `https://commons.wikimedia.org/wiki/File:Photo_${i}.jpg`,
        sourceImageUrl: 'https://en.wikipedia.org/wiki/Test',
        sourceRevisionUrl: 'https://en.wikipedia.org/w/index.php?oldid=123',
        evidence: { sourcePageId: 1, sourceRevisionId: 123, pageIndex: i, fileTitle: `File:Photo_${i}.jpg` },
      },
    }))
    return {
      contentType: 'wiki',
      editorialVersion: 2,
      readerLayoutVersion: 4,
      ...(cardFloorVersion ? { cardFloorVersion } : {}),
      editorialProfile: EDITORIAL_PROFILE_LORE_CARDS_V2,
      category: 'Science & Technology',
      sourcePageId: 1,
      sourceRevisionId: 123,
      sourceUrl: 'https://en.wikipedia.org/wiki/Test',
      sourceRevisionUrl: 'https://en.wikipedia.org/w/index.php?oldid=123',
      license: 'CC BY-SA 4.0',
      attribution: 'Adapted from Wikipedia',
      sourceEvidence: [{ id: 'P1', hash: 'a'.repeat(64), excerpt: 'Engineers built early propulsion devices.' }],
      pages,
      levelVariants: {
        'A1-A2': { headline: 'Title A', pages },
        'B1-B2': { headline: 'Title B', pages },
        'C1-C2': { headline: 'Title C', pages },
      },
    }
  }

  // Legacy 4-card v4 story still passes
  assert.equal(validateWikiStory(makeValidStory(4, undefined)).accepted, true)
  // New cardFloorVersion: 2 rejects 4 cards, accepts 5 and 6 cards
  assert.equal(validateWikiStory(makeValidStory(4, 2)).accepted, false)
  assert.equal(validateWikiStory(makeValidStory(5, 2)).accepted, true)
  assert.equal(validateWikiStory(makeValidStory(6, 2)).accepted, true)
  assert.equal(validateWikiStory(makeValidStory(8, 2)).accepted, true)
})
