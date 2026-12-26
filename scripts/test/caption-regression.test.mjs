import test from 'node:test'
import assert from 'node:assert/strict'
import { isTruncatedCaptionPhrase, validateStoryContract } from '../lib/storyContract.mjs'
import { chooseConciseCaption } from '../wiki/batch-media.mjs'
import { formatCompleteCaption } from '../wiki/batch-media.mjs'
import { clampCaptionToLimit } from '../publish_wiki_batch.mjs'

test('isTruncatedCaptionPhrase catches all 4 real V3 truncated caption patterns', () => {
  assert.equal(isTruncatedCaptionPhrase('Detail of an Eastern Han mural showing two'), true)
  assert.equal(isTruncatedCaptionPhrase('A Western Han painted ceramic mounted'), true)
  assert.equal(isTruncatedCaptionPhrase('Sheep being judged for adherence to their'), true)
  assert.equal(isTruncatedCaptionPhrase('A sample of lead solidified from the molten'), true)
})

test('isTruncatedCaptionPhrase catches mid-phrase, ellipsis, and dangling-participle forms without false positives on valid captions', () => {
  // Truncated / incomplete structural forms
  assert.equal(isTruncatedCaptionPhrase('Early V-1 flying bomb in...'), true)
  assert.equal(isTruncatedCaptionPhrase('A statue showing'), true)
  assert.equal(isTruncatedCaptionPhrase('An ancient bridge over the'), true)
  assert.equal(isTruncatedCaptionPhrase('The temple in'), true)

  // Valid complete captions (<= 44 chars, proper nouns, valid trailing year/number, no period needed)
  assert.equal(isTruncatedCaptionPhrase('First edition cloth cover (1897)'), false)
  assert.equal(isTruncatedCaptionPhrase('Apollo 11'), false)
  assert.equal(isTruncatedCaptionPhrase('Bela Lugosi as Dracula Universal Studios'), false)
  assert.equal(isTruncatedCaptionPhrase('Early V-1 flying bomb in flight'), false)
  assert.equal(isTruncatedCaptionPhrase('Ancient watchtower ruins at Dunhuang'), false)
  assert.equal(isTruncatedCaptionPhrase('A bronze qilin representing refined culture'), false)
  assert.equal(isTruncatedCaptionPhrase('Early V-1 flying bomb design (1944, London)'), false)
  assert.equal('Early V-1 flying bomb design (1944, London)'.length, 43)
})

test('formatCompleteCaption and clampCaptionToLimit never slice captions mid-phrase', () => {
  // Cleanly strips trailing participial/prepositional tail when complete noun phrase fits <= 44c
  const hanMural = formatCompleteCaption('Detail of an Eastern Han mural showing two officials in court robes')
  assert.equal(hanMural, 'Detail of an Eastern Han mural')
  assert.ok(hanMural.length <= 44)
  assert.equal(isTruncatedCaptionPhrase(hanMural), false)

  // When no complete <=44c phrase can be extracted, formatCompleteCaption returns '' (never half-cut words)
  const uncuttable = formatCompleteCaption('Extraordinarily intricate polychrome ceramic cavalryman figurine without commas or clauses')
  assert.equal(uncuttable, '')

  // clampCaptionToLimit preserves >64c un-extractable captions so validator rejects caption-too-long
  const over64 = 'Extraordinarily intricate polychrome ceramic cavalryman figurine artifact'
  assert.equal(clampCaptionToLimit(over64), over64)
  assert.ok(clampCaptionToLimit(over64).length > 64)
})

test('validateStoryContract flags >64c captions cleanly for rejection/repair', () => {
  const makePage = (caption, extra = {}) => ({
    text: 'A'.repeat(230) + '.',
    image: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Example.jpg',
    caption,
    imageWidth: 800,
    imageHeight: 600,
    ...extra,
  })
  const draft = {
    id: 'saga-wiki:test-cap',
    title: 'Test Story Title For Contract',
    levelVariants: {
      'A1-A2': { headline: 'Simple Valid Test Headline', pages: [makePage('Extraordinarily intricate polychrome ceramic cavalryman figurine artifact'), makePage('Short valid caption'), makePage('Short valid caption'), makePage('Short valid caption')] },
      'B1-B2': { headline: 'Clear Valid Test Headline', pages: [makePage('Short valid caption'), makePage('Short valid caption'), makePage('Short valid caption'), makePage('Short valid caption')] },
      'C1-C2': { headline: 'Advanced Valid Test Headline', pages: [makePage('Short valid caption'), makePage('Short valid caption'), makePage('Short valid caption'), makePage('Short valid caption')] },
    },
  }
  const res = validateStoryContract(draft, { enforceMaxChars: true, requirePhotoDimensions: true })
  assert.equal(res.ok, false)
  assert.ok(res.errors.some(e => e.includes('caption-too-long')), `Expected caption-too-long in: ${res.errors.join(', ')}`)
})

test('the writer\'s caption is not replaced by an artist name or a cut remainder of the photo record', () => {
  const pick = (own, record) => chooseConciseCaption(own, { fileTitle: 'File:X.jpg', wikiCaption: record })
  assert.equal(pick('A hospital train of the war', 'D. Lyndsay'), 'A hospital train of the war')
  assert.equal(pick('Plastic bags on a hospital stand', 'Blood finally going in.'), 'Plastic bags on a hospital stand')
  assert.equal(pick('Hubble above the Earth, 1997', 'Hubble, as seen from Discovery during its second servicing mission'), 'Hubble above the Earth, 1997')
  // A name the record does not carry still gives way to the record.
  assert.equal(pick('A street in Paris', 'A street in Lyon, France'), 'A street in Lyon, France')
})

test('a written caption that names an unrecorded place loses the place, not the caption', () => {
  const record = { fileTitle: 'File:Octopus vulgaris2.jpg', wikiCaption: 'Gewöhnlicher Krake (Octopus vulgaris), Ostkreta, Griechenland, Tiefe 2-4m' }
  assert.equal(chooseConciseCaption('An octopus near the coast of Crete', record), 'An octopus near the coast')
})
