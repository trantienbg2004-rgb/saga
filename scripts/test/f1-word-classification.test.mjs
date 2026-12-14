import test from 'node:test'
import assert from 'node:assert/strict'
import { validateStoryGlossaryTier1 } from '../wiki/cefrProfiler.mjs'

function checkTier1(text, sourceTitle = 'Test Topic') {
  return validateStoryGlossaryTier1(
    {
      'A1-A2': { pages: [{ text: 'Simple text here.' }] },
      'B1-B2': { pages: [{ text: 'Standard text here.' }] },
      'C1-C2': { pages: [{ text }] },
    },
    { glossary: {}, inflections: {} },
    { sourceTitle },
  )
}

test('F1: derivational forms (fairness->fair), interjections (oh), UK/US (armour->armor), and diacritic/proper nouns', () => {
  // fairness -> fair (A1) should NOT require Tier 1 glossary
  assert.deepEqual(checkTier1('The law promoted fairness across every village.').missingLemmas, [])
  // interjection "oh" should NOT require Tier 1 glossary
  assert.deepEqual(checkTier1('People shouted oh when the rain began.').missingLemmas, [])
  // UK spelling armour normalizes to armor
  const uk = checkTier1('Soldiers wore heavy armour in battle.').missingLemmas
  const us = checkTier1('Soldiers wore heavy armor in battle.').missingLemmas
  assert.deepEqual(uk, ['armor'])
  assert.deepEqual(us, ['armor'])
  // Proper nouns in mid-sentence or sourceTitle (including diacritics Ötzi) are excluded
  assert.deepEqual(checkTier1('In 1991, people found Ötzi in the Alps. Ötzi lived long ago.', 'Ötzi').missingLemmas, [])
  assert.deepEqual(checkTier1('In 1789, George led the council. George spoke calmly.', 'George Washington').missingLemmas, [])
  // Genuine unlisted words without glossary are still flagged by Tier 1 gate (to be hydrated by F2)
  for (const w of ['random', 'pyramid', 'dragon', 'crystal', 'rifle', 'distinct']) {
    assert.ok(checkTier1(`The study examined ${w} closely.`).missingLemmas.includes(w), `expected ${w} flagged when unhydrated`)
  }
})
