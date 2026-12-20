import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { newestEntries } from '../../src/lib/continuousReader.js'
import { detectPhraseAroundTap } from '../../src/lib/dictionary.js'
import { loadPhraseMap, lookupDictionaryTerm } from '../../src/services/dictionaryService.js'
import { tokenizeWithGlossary } from '../../src/utils/dictionaryTokenizer.js'

const staticPhrases = await loadPhraseMap({ baseUrl: '/', fetchImpl: async url => {
  assert.equal(url, '/dict/phrases.json')
  return new Response(await readFile('public' + url))
} })

const samples = [
  ['Doctors carried out tests.', 'carry out', 'carried out', /task|activity/],
  ['The final took place in Rome.', 'take place', 'took place', /happen/],
  ['We look forward to meeting you.', 'look forward to', 'look forward to', /happy/],
  ['He turned it off.', 'turn off', 'turned off', /stop working/],
  ['They carried the study out.', 'carry out', 'carried out', /task|activity/],
  ['She took her coat off.', 'take off', 'took off', /remove/],
  ['The jet took off at dawn.', 'take off', 'took off', /ground/],
  ['The joke broke the ice.', 'break the ice', 'broke the ice', /relaxed/],
  ['We made a decision.', 'make a decision', 'made a decision', /choose/],
  ['They paid attention to noise.', 'pay attention to', 'paid attention to', /watch/],
]
for (const [text, lemma, parts, meaning] of samples) test('phrase: ' + text, async () => {
  const glossary = parts.split(' ').map(surface => ({surface, lemma: surface, en_def: 'Single word.'}))
  const tokens = tokenizeWithGlossary(text, glossary, staticPhrases)
  assert.equal(tokens.map(t => t.text).join(''), text)
  for (const part of parts.split(' ')) {
    const offset = text.indexOf(part)
    assert.equal(detectPhraseAroundTap(text, part, { staticPhrases, offset })?.phrase, lemma, part)
    const token = tokens.find(t => t.text.split(' ').includes(part))
    assert.equal(token.lookupKey, lemma)
    const result = await lookupDictionaryTerm(token.entry.surface, { glossary, glossaryEntry: token.entry,
      sentence: text, fetchImpl: () => assert.fail('phrase lookup must be offline') })
    assert.equal(result.lemma, lemma)
    assert.match(result.en_def.toLowerCase(), meaning)
    assert.ok(result.cambridgeUrl.startsWith('https://dictionary.cambridge.org/'))
  }
})
test('do not bind the wrong occurrence, object, literal use or punctuation', () => {
  for (const [s,word,key] of [
    ['He carried a box out of the room.', 'carried', 'carry out'],
    ['Look up at the moon.', 'Look', 'look up'],
    ['They broke the ice on the lake.', 'broke', 'break the ice'],
    ['He turned it off.', 'it', 'turn off'],
    ['They took. Place it here.', 'took', 'take place'],
    ['They took notes and the meeting took place.', 'took', 'take place'],
  ]) assert.notEqual(detectPhraseAroundTap(s, word, { staticPhrases, offset: s.indexOf(word) })?.phrase, key)
})
test('Newest orders only dated current wiki entries, without changing the feed', () => {
  const index = Array.from({length:24}, (_,i) => ({id:i, contentType:'wiki',publishedAt:new Date(i*1000).toISOString()}))
  index.push({contentType:'news',publishedAt:new Date().toISOString()}, {contentType:'wiki'})
  assert.deepEqual(newestEntries({index}).map(e => e.id), Array.from({length:20},(_,i)=>23-i))
  assert.equal(index[0].id, 0)
})
