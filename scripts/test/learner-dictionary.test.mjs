import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { lookupDictionaryTerm } from '../../src/services/dictionaryService.js'
import { applyDictCorrections, isUnusableSense } from '../apply_dict_corrections.mjs'
import { senseFaults } from '../lib/learnerSenseRules.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = file => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'))
const learner = read('data/learner_senses.json')
const fetchImpl = async url => {
  const file = path.join(ROOT, 'public', url)
  return fs.existsSync(file) ? { ok: true, json: async () => JSON.parse(fs.readFileSync(file, 'utf8')) } : { ok: false }
}

test('no reader can open an empty, vandalised or obscene definition', () => {
  const bad = []
  for (const file of fs.readdirSync(path.join(ROOT, 'public/dict')).filter(f => /^[a-z_]{2}\.json$/.test(f))) {
    for (const [word, record] of Object.entries(read(`public/dict/${file}`))) {
      for (const s of record.m || []) if (isUnusableSense(word, s.d) || (s.e && isUnusableSense(word, s.e))) bad.push(`${word}: ${s.d}`)
    }
  }
  for (const [word, notes] of Object.entries(read('public/dict/usage-examples.json'))) {
    for (const [, d, e] of notes) if (isUnusableSense(word, d) || isUnusableSense(word, e)) bad.push(`example ${word}: ${d}`)
  }
  assert.deepEqual(bad, [])
})

test('health and law words keep their explanations', () => {
  assert.equal(isUnusableSense('contraceptive', 'That acts to prevent conception as a result of sexual intercourse.'), false)
  assert.equal(isUnusableSense('bone', 'When two man bone, they have sex.'), true)
  assert.equal(isUnusableSense('inspiring', 'This short section needs someone to add to it.'), true)
})

test('learner entries are in the dictionary the reader downloads', () => {
  assert.ok(Object.keys(learner).length >= 3000, `${Object.keys(learner).length} entries`)
  const { keepForms } = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'dict_corrections.json'), 'utf8'))
  assert.deepEqual(applyDictCorrections({ corrections: { keepForms }, learner }), [])
})

test('learner entries explain with easy words and show the word in a sentence', () => {
  const checked = Object.entries(learner).flatMap(([word, senses]) => senses.map(s => [word, s, senseFaults(word, s)]))
  const faulty = checked.filter(([, , f]) => f.length)
  assert.ok(faulty.length <= checked.length * 0.01, faulty.slice(0, 20).map(([w, s, f]) => `${w}: ${f} | ${s.d} | ${s.e}`).join('\n'))
  assert.ok(checked.every(([, , f]) => !f.includes('unsuitable') && !f.includes('part of speech')))
})

test('the sense rules refuse circular, hard and exampleless entries', () => {
  assert.deepEqual(senseFaults('because', { p: 'conj', d: 'Used to give the reason for something.', e: 'They stayed inside because it was cold.' }), [])
  assert.ok(senseFaults('observe', { p: 'verb', d: 'To observe phenomena empirically.', e: 'Look.' }).length >= 3)
})

for (const [word, sentence, pos, meaning] of [
  ['that', 'That house is old.', 'det', /farther away/],
  ['that', 'That is why they left.', 'pron', /already mentioned/],
  ['that', 'He said that the shop was closed.', 'conj', /join/],
  ['that', 'The dog that bit him ran away.', 'pron', /which person or thing/],
  ['how', 'Darwin showed how living things change over long times.', 'adv', /what way/],
  ['how', 'Nobody knows how old the tree is.', 'adv', /amount, age/],
  ['fast', 'Modern soldiers use fast vehicles to cross the field.', 'adj', /quickly/],
  ['places', 'Leaders keep their power over places that are far away.', 'noun', /area/],
  ['work', 'Traditional work like farming remains important.', 'noun', /things you do/],
  ['took', 'The trip took three weeks.', 'verb', /amount of time/],
  ['to', 'They use violence to reach their goals.', 'prep', /before a verb/],
  ['to', 'We walked to the station.', 'prep', /place, person/],
  ['can', 'He opened a can of soup.', 'noun', /container/],
  ['rule', 'India was under British rule until 1947.', 'noun', /control/],
]) test(`"${word}" in: ${sentence}`, async () => {
  const r = await lookupDictionaryTerm(word, { sentence, fetchImpl, baseUrl: '/' })
  assert.equal(r.pos, pos, r.en_def)
  assert.match(r.en_def, meaning)
})

test('a regular word form opens its own base word, never another word', () => {
  const lemmas = read('public/dict/lemmas.json')
  for (const [form, base] of Object.entries({ cubs: 'cub', pens: 'pen', cheeses: 'cheese', restarted: 'restart', ducking: 'duck', lengthening: 'lengthen', grinding: 'grind' })) assert.equal(lemmas[form], base)
  for (const word of ['they', 'them', 'themselves', 'shove', 'empress', 'dung', 'dubious']) assert.equal(lemmas[word], undefined, word)
})
