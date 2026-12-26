import test from 'node:test'
import assert from 'node:assert/strict'
import { wordsWithoutEntry } from '../fill_learner_dictionary.mjs'
import { parseCmudict, pronounce } from '../lib/cmuPronunciation.mjs'

test('only words without a learner entry are asked for, with sentences that use them', async () => {
  const stories = [{ levelVariants: { 'A1-A2': { pages: [{ text: 'Ships carried goods. The Romans built twenty-one canals.' }] }, 'C1-C2': { pages: [{ text: 'The canals silted up.' }] } } }]
  const learner = { ship: [{}], goods: [{}], the: [{}], build: [{}], carry: [{}], up: [{}], silted: [] }
  const lemma = { carried: 'carry', built: 'build', canals: 'canal' }
  const words = await wordsWithoutEntry(stories, learner, async word => ({ lemma: lemma[word] || word }))
  assert.deepEqual(words, [['canal', ['The canals silted up.', 'The Romans built twenty-one canals.']]])
})

test('regular endings and compounds take their sound from their parts', () => {
  const cmu = parseCmudict('steep S T IY1 P\nair EH1 R\nflow F L OW1 # note\nread(2) R EH1 D\ndefense D IH0 F EH1 N S')
  assert.equal(pronounce('steeply', cmu), 'S T IY1 P L IY0')
  assert.equal(pronounce('air-flow', cmu), 'EH1 R F L OW2')
  assert.equal(pronounce('defenceless', cmu), 'D IH0 F EH1 N S L AH0 S')
  assert.equal(pronounce('zorb', cmu), '')
})
