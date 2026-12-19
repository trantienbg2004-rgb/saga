import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveReaderTerm, validateStoryDictionaryPreflight } from '../lib/dictionaryPreflightGate.mjs'

const TEXT = 'The zorbaline stood near the old river and many people came to see it every day.'
const story = glossary => ({
  glossary,
  levelVariants: Object.fromEntries(['A1-A2', 'B1-B2', 'C1-C2'].map(l => [l, { headline: 'The Old River', pages: [{ text: TEXT }] }])),
})
const entry = { zorbaline: { lemma: 'zorbaline', ipa: '/ˈzɔːrbəlaɪn/', pos: 'noun', cefr: 'C1', en: 'a test word used only in this article', vi: '' } }

test('gate accepts a word the Reader resolves from the article glossary', async () => {
  const res = await validateStoryDictionaryPreflight(story(entry), { maxArticleMissingPct: 100 })
  assert.ok(!res.missingWords.includes('zorbaline'))
})

test('gate still reports the word when that article has no glossary entry', async () => {
  const res = await validateStoryDictionaryPreflight(story({}), { maxArticleMissingPct: 100 })
  assert.ok(res.missingWords.includes('zorbaline'))
})

test('an empty glossary definition does not count as coverage', async () => {
  const empty = { zorbaline: { ...entry.zorbaline, en: '' } }
  const res = await validateStoryDictionaryPreflight(story(empty), { maxArticleMissingPct: 100 })
  assert.ok(res.missingWords.includes('zorbaline'))
  assert.equal(typeof resolveReaderTerm, 'function')
})

test('glossary IPA is wrapped when bare and dropped when cut short', async () => {
  const { normalizeGlossaryIpa } = await import('../../src/lib/dictionary.js')
  assert.equal(normalizeGlossaryIpa('ˈprɛəri'), '/ˈprɛəri/')
  assert.equal(normalizeGlossaryIpa('/ˈprɛəri/'), '/ˈprɛəri/')
  assert.equal(normalizeGlossaryIpa('/ˌəʊvəˈraɪ'), '')
  assert.equal(normalizeGlossaryIpa(''), '')
})
