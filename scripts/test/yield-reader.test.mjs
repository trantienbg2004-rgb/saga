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
  ['We met in high school.', 'high school', 'high school', /teenagers/],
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

test('rank common noun senses without replacing a verb or a story-specific gloss', async () => {
  const fetchImpl = async url => {
    assert.match(url, /^\/?dict\//)
    return new Response(await readFile('public/' + url))
  }
  for (const [word,sentence,meaning] of [
    ['Bats','Bats live in the cave.','animal'], ['bat','A wooden bat lay beside the ball.','equipment'],
    ['plant','The workers left the plant.','factory'], ['plant','Water helps a plant grow.','living thing'],
    ['port','The USB port is broken.','device'], ['port','The ship left port.','coast'],
    ['spring','The spring feeds the mountain lake.','water'], ['spring','Flowers bloom in spring.','year'],
    ['court','The judge arrived in court.','legal'], ['court','We played on a tennis court.','sport'],
    ['field','The farmer owns the field.','land'], ['field','I work in this field.','subject'],
    ['wave','The wave hit the shore.','water'], ['wave','He gave me a wave.','hand'],
    ['seal','A seal swam by the boat.','animal'], ['seal','He used a wax seal.','mark'],
    ['match','The team lost a match.','game'], ['match','She lit a match.','stick'],
  ]) {
    const result = await lookupDictionaryTerm(word,{sentence,fetchImpl})
    assert.ok(result.en_def.includes(meaning), sentence + ': ' + result.en_def)
    assert.ok(result.options[0].example)
  }
  const verb = await lookupDictionaryTerm('plant',{sentence:'They plant trees in the soil.',fetchImpl})
  assert.equal(verb.pos,'verb')
  const gloss = await lookupDictionaryTerm('field',{sentence:'A field of wheat.',fetchImpl,
    glossary:[{surface:'field',lemma:'field',en_def:'A specific area.'}]})
  assert.equal(gloss.en_def,'A specific area.')
})

test('A noun gloss does not displace a finite verb; noun and plural uses stay intact', async () => {
  const { mergeDictionarySenses, resolveTier1Contextual } = await import('../../src/lib/dictionary.js')
  const fetchImpl = async url => new Response(await readFile('public/' + url))
  const story={glossary:{mandate:{pos:'noun',lemma:'mandate',en:'An order.'}}}
  const gloss=resolveTier1Contextual('mandate',story)
  assert.equal(gloss.pos,'noun')
  for (const [word,sentence,pos] of [
    ['mandate','The rules strictly mandate helmets.','verb'],
    ['mandate','They had a mandate.','noun'],
    ['remains','The road remains closed.','verb'],
    ['remains','The remains of the boat were found.','noun'],
    ['carries','The work carries a risk.','verb'],
    ['oldest','This is the oldest surviving ship.','adj'],
  ]) {
    const hit=await lookupDictionaryTerm(word,{sentence,fetchImpl})
    const merged=mergeDictionarySenses(word==='mandate'?gloss:null,hit)
    assert.equal(merged.pos,pos,sentence)
    if (word==='mandate') assert.equal(merged.en_def==='An order.',pos==='noun')
  }
})

test('Show modern forms of the headword, never obsolete alternatives or inflected particles', async () => {
  const { dictionaryForms } = await import('../../src/services/dictionaryService.js')
  const lemmas=JSON.parse(await readFile('public/dict/lemmas.json','utf8'))
  assert.deepEqual(dictionaryForms('carry out','phrasal verb',lemmas),['carries out','carried out','carrying out'])
  assert.deepEqual(dictionaryForms('take place','verb',lemmas).sort(),['taken place','takes place','taking place','took place'])
  assert.deepEqual(dictionaryForms('child','noun',lemmas),['children'])
  assert.deepEqual(dictionaryForms('look forward to','phrasal verb',lemmas),['looks forward to','looked forward to','looking forward to'])
  assert.deepEqual(dictionaryForms('all of a sudden','idiom',lemmas),[])
})

test('Recover past verbs after adverbs and distinguish legal meanings from everyday senses',async()=>{
  const fetchImpl=async url=>new Response(await readFile('public/'+url))
  for(const [word,sentence,lemma,pos,meaning] of [
    ['spurred','These changes quickly spurred new projects.','spur','verb',/encourage/],
    ['devastated','Floods have badly devastated several villages.','devastate','verb',/damage/],
    ['chamber','The upper chamber voted on the law.','chamber','noun',/parliament/],
    ['enact','They enact laws in parliament.','enact','verb',/law/],
    ['rocks','These rocks contain a rare mineral.','rock','noun',/ground/],
  ]){
    const result=await lookupDictionaryTerm(word,{sentence,fetchImpl})
    assert.equal(result.lemma,lemma,sentence)
    assert.equal(result.pos,pos,sentence)
    assert.match(result.en_def,meaning,sentence)
  }
})

test('Exclude editorial stubs and derogatory glosses; distinguish founded from found',async()=>{
  const fetchImpl=async url=>new Response(await readFile('public/'+url))
  const peaceful=await lookupDictionaryTerm('peaceful',{sentence:'They want a peaceful world.',fetchImpl})
  assert.equal(peaceful.pos,'adj')
  assert.match(peaceful.en_def,/war/)
  assert.doesNotMatch(JSON.stringify(peaceful.options),/Muslim/)
  for(const word of ['giving','devastated','bearing']){
    const hit=await lookupDictionaryTerm(word,{fetchImpl})
    assert.ok(hit.found)
    assert.doesNotMatch(JSON.stringify(hit.options),/This short (entry|section)/i)
  }
  const founded=await lookupDictionaryTerm('founded',{sentence:'They founded a new school.',fetchImpl})
  assert.equal(founded.lemma,'found')
  assert.match(founded.en_def,/start|establish/i)
  assert.equal((await lookupDictionaryTerm('found',{sentence:'She found the key.',fetchImpl})).lemma,'find')
})

test('Resolve a gerund with an object, a prepositional object and paired adjectives',async()=>{
  const fetchImpl=async url=>new Response(await readFile('public/'+url))
  for(const [word,sentence,lemma,pos] of [
    ['using','We save time by using a timer.','use','verb'],
    ['rock','The lava cooled and turned into rock.','rock','noun'],
    ['rock','They rock the baby gently.','rock','verb'],
    ['mental','Rest helps both mental and physical health.','mental','adj'],
  ]){
    const hit=await lookupDictionaryTerm(word,{sentence,fetchImpl})
    assert.deepEqual([hit.lemma,hit.pos],[lemma,pos],sentence)
  }
})

test('Distinguish relative clauses, gerund subjects and stacked modifiers from nouns',async()=>{
  const fetchImpl=async url=>new Response(await readFile('public/'+url))
  for(const [word,sentence,pos] of [
    ['transform','The panels contain cells that transform light into heat.','verb'],
    ['change','These are the things that change over time.','verb'],
    ['change','They welcomed that change in policy.','noun'],
    ['means','Recycling means using old materials again.','verb'],
    ['means','The means of transport changed.','noun'],
    ['national','They served a traditional national dish.','adj'],
    ['national','He is a foreign national.','noun'],
    ['professional','She hired a trained professional.','noun'],
  ]){
    const hit=await lookupDictionaryTerm(word,{sentence,fetchImpl})
    assert.equal(hit.pos,pos,sentence)
  }
})

test('Legacy example sentences cannot displace a meaning or overwrite a good story gloss', async()=>{
  const {resolveTier1Contextual}=await import('../../src/lib/dictionary.js')
  const predator={lemma:'predator',en:'This smart skill helps animals hide from hungry ocean hunters.',pos:'noun'}
  const story={glossary:{predator},glossaryInflections:{predators:'predator'}}
  assert.match(resolveTier1Contextual('predators',story).en,/hunts and eats/)
  assert.match(predator.en,/smart skill/)
  predator.en='A person who takes advantage of someone.'
  assert.equal(resolveTier1Contextual('predator',story).en,predator.en)
})
