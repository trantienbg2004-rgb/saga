import test from 'node:test'
import assert from 'node:assert/strict'
import {
  detectPhraseAroundTap,
  formatDefinition,
  mergeDictionarySenses,
  resolveTier1Phrase,
  learnerIpa,
  sanitizeIpaForHeadword,
} from '../../src/lib/dictionary.js'
import { buildClozeCard } from '../../src/lib/cloze.js'
import { computeLevelCoverage, estimateReadingStanding, recordTelemetrySession } from '../../src/lib/cefrProfile.js'

test('detectPhraseAroundTap: longest-match-first detects full phrase when tapping any inner word', () => {
  const sentence = 'Reforms arrived in the wake of the industrial crisis, and cities relied on rail.'
  const staticPhrases = {
    'in the wake of': { pos: 'phrase', def: 'following and as a result of something' },
    'rely on': { pos: 'phrasal verb', def: 'to depend on someone or something' },
  }
  const hit1 = detectPhraseAroundTap(sentence, 'wake', { staticPhrases })
  assert.equal(hit1.phrase, 'in the wake of')
  assert.equal(hit1.surface, 'in the wake of')

  const hit2 = detectPhraseAroundTap(sentence, 'relied', { staticPhrases })
  assert.equal(hit2.phrase, 'rely on')
  assert.equal(hit2.surface, 'relied on')

  const story = {
    phrases: [
      { phrase: 'in the wake of', pos: 'phrase', cefr: 'C1', en: 'following as a result of an event', vi: 'sau sự kiện' },
    ],
  }
  const tier1 = resolveTier1Phrase('in the wake of', story)
  assert.equal(tier1.tier, 1)
  assert.equal(tier1.isPhrase, true)
  assert.equal(tier1.en, 'Following as a result of an event.')
})

test('buildClozeCard: blanks full phrase with multi-word 1st-letter hint and matches inflected surface', () => {
  const phraseCloze = buildClozeCard({
    word: 'in the wake of',
    isPhrase: true,
    contextSentence: 'New laws passed in the wake of the flood.',
  })
  assert.equal(phraseCloze.hasCloze, true)
  assert.equal(phraseCloze.blanked, 'in the wake of')
  assert.equal(phraseCloze.hint, 'i_ t__ w___ o_')

  const inflectedCloze = buildClozeCard({
    word: 'fly',
    surface: 'flying',
    contextSentence: 'The birds were flying across the valley.',
  })
  assert.equal(inflectedCloze.hasCloze, true)
  assert.equal(inflectedCloze.blanked, 'flying')
})

test('sanitizeIpaForHeadword & mergeDictionarySenses: rejects plural IPA on singular lemma and collapses near-duplicates', () => {
  assert.equal(sanitizeIpaForHeadword('/ˈrɒkɪts/', 'rocket'), '')
  assert.equal(sanitizeIpaForHeadword('/ˈbætəlz/', 'battle'), '')
  assert.equal(sanitizeIpaForHeadword('/ˈrɑkɪt/', 'rocket'), '/ˈrɑkɪt/')
  assert.equal(sanitizeIpaForHeadword('/flaɪ/', 'fly'), '/flaɪ/')

  assert.equal(formatDefinition('to move swiftly through air'), 'To move swiftly through air.')

  const merged = mergeDictionarySenses(
    { lemma: 'rocket', ipa: '/ˈrɑkɪt/', pos: 'noun', cefr: 'B1', en: 'a cylindrical vehicle propelled by burning fuel', vi: 'tên lửa' },
    {
      lemma: 'rocket',
      ipa: '/ˈrɒkɪts/',
      options: [
        { definition: 'A cylindrical vehicle propelled by burning fuel' }, // near-dup of Tier 1
        { definition: 'In grammar, archaic usage of rocket.' }, // rare/grammar -> demoted
        { definition: 'To rise or increase very rapidly.' },
        { definition: 'A leafy salad plant with a peppery flavor.' },
        { definition: 'A firework propelled into the sky.' },
        { definition: 'Extra fifth sense that should be capped.' },
      ],
    }
  )
  assert.equal(merged.ipa, '/ˈrɑkɪt/')
  assert.equal(merged.options.length, 4)
  assert.equal(merged.options[0].definition, 'A cylindrical vehicle propelled by burning fuel.')
  assert.ok(!merged.options.slice(1, 3).some(o => /archaic|in grammar/i.test(o.definition)))
})

test('cefrProfile: prevents premature Independent standing on incomplete 1-tap sessions', () => {
  let tel = { sessions: {}, baseline: null }
  tel = recordTelemetrySession(tel, { storyId: 's1', level: 'B1-B2', totalWords: 260, tappedWord: 'people', completed: false })
  const covEarly = computeLevelCoverage(tel)
  assert.equal(covEarly.find(r => r.code === 'B').status, 'No data yet')
  assert.equal(estimateReadingStanding({ coverageByLevel: covEarly, baseline: null }).levelCode, null)

  // Once the story is completed (>= 200 words, 99.6% coverage), Independent is awarded
  tel = recordTelemetrySession(tel, { storyId: 's1', level: 'B1-B2', totalWords: 260, completed: true })
  const covDone = computeLevelCoverage(tel)
  assert.equal(covDone.find(r => r.code === 'B').status, 'Independent')
  assert.equal(estimateReadingStanding({ coverageByLevel: covDone, baseline: null }).levelCode, 'B')
})

test('dictionary: -ing standalone noun (building) does not leak root (build) noun senses', async () => {
  const { lookupDictionaryTerm } = await import('../../src/services/dictionaryService.js')
  const fs = await import('node:fs/promises')
  const path = await import('node:path')
  const fetchLocal = async url => {
    const clean = String(url).replace(/^\//, '').split('?')[0]
    const body = await fs.readFile(path.join(process.cwd(), 'public', clean), 'utf8')
    return { ok: true, json: async () => JSON.parse(body) }
  }
  const res = await lookupDictionaryTerm('building', {
    sentence: 'The historic building stood beside the river.',
    fetchImpl: fetchLocal,
    baseUrl: '/',
  })
  const merged = mergeDictionarySenses(null, res)
  assert.ok(merged.options.length > 0)
  for (const opt of merged.options) {
    assert.ok(
      !/shape of your body|version of a computer program/i.test(opt.definition),
      `Leaked root 'build' noun sense into 'building': ${opt.definition}`
    )
    if (opt.partOfSpeech === 'noun') {
      assert.notEqual(opt.fromLemma, 'build')
    }
  }
})

test('phonetics use the plain symbols of learner dictionaries', () => {
  assert.equal(learnerIpa('/ˈpaʊ̯ə̯/'), '/ˈpaʊə/')
  assert.equal(learnerIpa('/əˈbæn.dn̩.mn̩t/'), '/əˈbæn.dən.mənt/')
  assert.equal(learnerIpa('/ˈt͡ʃɜːt͡ʃ/'), '/ˈtʃɜːtʃ/')
  assert.equal(learnerIpa('/ʒɑ̃/'), '/ʒɑ̃/')
})

test('an accented spelling finds the plain dictionary record', async () => {
  const fs = await import('node:fs')
  const { lookupDictionaryTerm } = await import('../../src/services/dictionaryService.js')
  const fetchLocal = async url => {
    const body = fs.readFileSync(`public${url}`, 'utf8')
    return { ok: true, status: 200, json: async () => JSON.parse(body) }
  }
  const res = await lookupDictionaryTerm('façade', { sentence: 'The façade is white.', fetchImpl: fetchLocal, baseUrl: '/' })
  assert.ok(res.options.length > 0)
})
