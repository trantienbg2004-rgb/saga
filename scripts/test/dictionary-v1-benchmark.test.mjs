import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {lookupDictionaryTerm} from '../../src/services/dictionaryService.js'
import {applyDictCorrections,trimCutExample} from '../apply_dict_corrections.mjs'

// Fixed set. Expected part of speech, meaning and sound come from English Wiktionary
// (Kaikki extract) and CMUdict, not from what the app returned.
const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..')
const fetchImpl=async url=>{const f=path.join(ROOT,'public',url.replace(/^https?:\/\/[^/]+/,''));return fs.existsSync(f)?{ok:true,json:async()=>JSON.parse(fs.readFileSync(f,'utf8'))}:{ok:false}}
const CASES=[
 // same spelling, different meaning or sound
 ['lead','Lead is a heavy metal used in old pipes.','noun',/metal/,/lɛd/],
 ['lead','The pipes were made of lead.','noun',/metal/,/lɛd/],
 ['lead','These roads lead to the old city.','verb',/go to a place/,/liːd/],
 ['led','Political unification led by Prussia created a state.','verb',/in charge/,/liːd/],
 ['read','He read the book yesterday.','verb',/printed words/,/ɹɛd/],
 ['read','They read every day.','verb',/printed words/,/rid/],
 ['record','The record shows heavy rain that year.','noun',/written/,/ˈɹɛkɚd/],
 ['record','Scientists record the temperature each hour.','verb',/write down/,/ɹɪˈkɔɹd/],
 ['wind','The wind blew from the sea.','noun',/air/i,/wɪnd/],
 ['wind','They wind the rope around the post.','verb',/turn coils|turn something around/,/waɪnd/],
 ['tear','A tear ran down her face.','noun',/eye/,/tɪ/],
 ['tear','Strong storms tear the roof off.','verb',/pull/,/tɛ/],
 ['close','The shops close at six.','verb',/block|shut/,/kloʊz/],
 ['close','The village is close to the sea.','adj',/near/i,/kloʊs/],
 ['object','The people object to the plan.','verb',/not agree/,/əbˈdʒɛkt/],
 ['content','She was content with the result.','adj',/satisfied/i,/kənˈtɛnt/],
 ['present','The king was present at the meeting.','adj',/here|place/,/ˈpɹɛz/],
 ['bank','The bank of the river was muddy.','noun',/river/],
 ['bank','The bank lends money to farmers.','noun',/money/],
 ['spring','Flowers open in spring.','noun',/year|season/],
 // inflected and irregular forms
 ['did','She did the work.','verb',/./,/dɪd/],['went','They went home.','verb',/move/],
 ['written','The letter was written in Latin.','verb',/letters or words/],['grew','This animal grew to be very long.','verb',/bigger|larger/],
 ['mice','The mice ate the grain.','noun',/animal/],['children','The children play outside.','noun',/young person/],
 ['child',"I am my mother's child.",'noun',/son or daughter/],
 ['better','This method is better.','adj',/higher quality/],['bolstered','The victory bolstered his support.','verb',/support/],
 ['citing','She left, citing poor health.','verb',/mention/],['use','Some people use the river for trade.','verb',/with a tool/,/juz/],
 // phrases, contractions, compounds, spelling variants
 ['carry out','They carry out tests every year.','phrasal verb',/fulfill|do/],['look after','Nurses look after patients.','phrasal verb',/care for/],
 ['give up','They give up the land.','phrasal verb',/stop trying|hand over/],["don't","They don't agree.",'verb',/do not/,/doʊnt/],
 ["it's","It's a large city.",'pron',/it is/],['well-known','He is a well-known writer.','adj',/know/i],
 ['part-time','She has a part-time job.','adj',/less than the normal time|only some of the normal working hours/,/taɪm/],['colour','The colour of the sky changes.','noun',/./],
 ['organise','They organise the event.','verb',/plan/],
 // names, technical words, words refused in the publishing logs
 ['farmer','The farmer sold wheat.','noun',/runs a farm/],['Plato','The thinker Plato wrote many books.','proper noun',/philosopher/],
 ['NASA','In 1969 NASA sent people to the Moon.','proper noun',/Aeronautics/],['isotopes','Scientists measure isotopes in the rock.','noun',/element/],
 ['ossicones','Giraffes have ossicones on their heads.','noun',/giraffes/],['efficiently','The system works efficiently.','adv',/efficient/],
]

for(const [word,sentence,pos,meaning,sound] of CASES){
 test(`"${word}" in: ${sentence}`,async()=>{
  const r=await lookupDictionaryTerm(word,{sentence,fetchImpl})
  assert.equal(r.found,true)
  assert.equal(r.pos,pos,r.en_def)
  assert.match(r.en_def,meaning)
  if(sound)assert.match(r.ipa,sound)
 })
}

test('a lower-case word never offers the meaning of a name',async()=>{
 const r=await lookupDictionaryTerm('farmer',{sentence:'The farmer sold wheat.',fetchImpl})
 assert.ok(r.options.every(o=>o.partOfSpeech!=='proper noun'))
})

test('an unknown level stays empty instead of becoming C2',async()=>{
 const r=await lookupDictionaryTerm('ossicone',{sentence:'One ossicone broke.',fetchImpl})
 assert.equal(r.cefr,'')
})

test('corrections are already applied and applying them again changes nothing',()=>{
 const corrections=JSON.parse(fs.readFileSync(path.join(ROOT,'data/dict_corrections.json'),'utf8'))
 assert.deepEqual(applyDictCorrections({corrections}),[])
})

test('meanings cut before their examples are closed cleanly',()=>{
 assert.equal(trimCutExample('Someone or something that farms, as.'),'Someone or something that farms.')
 assert.equal(trimCutExample('To provide an excuse for.'),'To provide an excuse for.')
})

test('Reader and preflight distinguish metric units from names and chemical symbols',async()=>{
 const {validateStoryDictionaryPreflight}=await import('../lib/dictionaryPreflightGate.mjs')
 for(const [symbol,lemma] of [['mg','milligram'],['kg','kilogram'],['cm','centimetre'],['mm','millimetre'],['km','kilometre']]){
  const sentence='The scale reads 50 '+symbol+'.'
  const word=await lookupDictionaryTerm(symbol,{sentence,fetchImpl})
  assert.equal(word.lemma,lemma)
  assert.equal(word.surface,symbol)
  assert.match(word.ipa,/^\/.+\/$/)
  const gate=await validateStoryDictionaryPreflight({text:'50 '+symbol},{fetchImpl})
  assert.equal(gate.ok,true,gate.errors.join(', '))
 }
 assert.equal((await lookupDictionaryTerm('Mg',{sentence:'The chemical symbol is Mg.',fetchImpl})).lemma,'magnesium')
 assert.match((await lookupDictionaryTerm('MG',{sentence:'He drives an MG.',fetchImpl})).en_def,/sports car/i)
})

test('a rare entry of a form never hides the everyday word', async () => {
  const { ownMeanings } = await import('../apply_dict_corrections.mjs')
  assert.deepEqual(ownMeanings('women', 'woman', [{ p: 'proper noun', d: 'The fourth sura of the Qur\'an.' }]), [])
  assert.deepEqual(ownMeanings('called', 'call', [{ p: 'adj', d: 'Having been called.' }]), [])
  assert.equal(ownMeanings('demanding', 'demand', [{ p: 'adj', d: 'Requiring much endurance.' }, { p: 'noun', d: 'The act of making a demand.' }]).length, 1)
  assert.equal(ownMeanings('forested', 'forest', [{ p: 'adj', d: 'Covered in forest.' }], false).length, 1)
  const { lookupDictionaryTerm } = await import('../../src/services/dictionaryService.js')
  const fetchImpl = async url => {
    const file = path.join(ROOT, 'public', String(url).replace(/^https?:\/\/[^/]+/, ''))
    return fs.existsSync(file) ? { ok: true, json: async () => JSON.parse(fs.readFileSync(file, 'utf8')) } : { ok: false }
  }
  for (const [word, sentence, lemma, pos] of [
    ['women', 'Women built the wall.', 'woman', 'noun'],
    ['selected', 'The team selected Cousins in 2012.', 'select', 'verb'],
    ['moving', 'They kept moving north.', 'move', 'verb'],
    ['needs', 'The city needs water.', 'need', 'verb'],
    ['needs', 'Their needs were simple.', 'need', 'noun'],
    ['grind', 'They grind corn into flour.', 'grind', 'verb'],
    ['destroyed', 'They found a destroyed village.', 'destroyed', 'adj'],
  ]) {
    const hit = await lookupDictionaryTerm(word, { sentence, fetchImpl })
    assert.deepEqual([hit.lemma, hit.pos], [lemma, pos], sentence)
  }
})

test('a capital letter alone does not turn a word into a far-away village', async () => {
  for (const [word, sentence, pos, meaning] of [
    ['Muslims', 'Healthy adult Muslims fast from dawn to sunset.', 'noun', /Islam/],
    ['Sisters', 'They were known as the Seven Sisters for years.', 'noun', /daughter|same parents/],
    ['Bram', 'In 1897, Irish writer Bram Stoker wrote a famous book.', 'proper noun', /name of a person/],
    ['Athens', 'They welcomed new leaders in Athens.', 'proper noun', /capital/],
    ['Whitby', 'He sails to the town of Whitby.', 'proper noun', /Yorkshire/],
    ['leaves', 'The dry leaves hold a natural chemical.', 'noun', /green parts/],
    ['leaves', 'She leaves at nine.', 'verb', /go away/i],
    ['over', 'It has over 300 rooms.', 'prep', /More than/],
    ['quiet', 'No people walk on the quiet ground yet.', 'adj', /noise/],
  ]) {
    const hit = await lookupDictionaryTerm(word, { sentence, fetchImpl })
    assert.equal(hit.pos, pos, sentence)
    assert.match(hit.en_def, meaning, sentence)
  }
})
