/** What a definition written for an English learner must look like. Used by the builder and by the tests. */
import { lookupCefr, suffixLemmaCandidates } from '../../src/services/dictionaryService.js'
import { isUnusableSense } from '../apply_dict_corrections.mjs'
import { lemmatizeCandidates } from '../../src/lib/dictionary.js'

export const SENSE_POS = ['noun', 'verb', 'adj', 'adv', 'prep', 'conj', 'pron', 'det', 'num', 'intj']
const EASY = new Set(['A1', 'A2', 'B1'])
const wordsOf = text => String(text || '').toLowerCase().match(/[a-z]+(?:['’][a-z]+)?/g) || []
const isHard = word => word.length > 3 && !EASY.has(lookupCefr(word))

export function senseFaults(word, sense) {
  const faults = []
  const d = String(sense?.d || ''), e = String(sense?.e || '')
  const dWords = wordsOf(d), eWords = wordsOf(e)
  const stem = word.length > 4 ? word.slice(0, Math.max(4, word.length - 2)) : word
  if (!SENSE_POS.includes(sense?.p) && sense?.p !== 'proper noun') faults.push('part of speech')
  if (dWords.length < 1 || dWords.length > 20) faults.push('definition length')
  if (!/^[A-Z].*[.)]$/.test(d)) faults.push('definition is not a clean sentence')
  // Naming the phrase it explains is fine: Used in "in charge of": having control.
  if (word.length > 4 && wordsOf(d.replace(/"[^"]*"/g, '')).some(w => w.startsWith(word))) faults.push('definition uses the word itself')
  // Names such as Asia are not hard words.
  if ([...new Set(wordsOf(d.replace(/(?<=[a-z,] )[A-Z][a-z]+/g, '')).filter(isHard))].length > (word.length > 3 && isHard(word) ? 2 : 1)) faults.push('definition uses hard words')
  if (eWords.length < 4 || eWords.length > 16 || !/^[A-Z"“].*[.!?]["”]?$/.test(e)) faults.push('example')
  if (!e.toLowerCase().includes(word) && !eWords.some(w => w.startsWith(stem) || suffixLemmaCandidates(w).includes(word) || lemmatizeCandidates(w).includes(word))) faults.push('example does not use the word')
  if (/^(?:The )?(?:plural|past tense|past participle|comparative|superlative|another word|short form) (?:of|for)\b/i.test(d)) faults.push('names a form instead of a meaning')
  if (isUnusableSense(word, d) || isUnusableSense(word, e)) faults.push('unsuitable')
  return faults
}
