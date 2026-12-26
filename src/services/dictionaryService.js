import { learnerSenses } from './learnerSenses.js'
/**
 * Standalone Multi-Tier $0-Runtime Dictionary Service.
 *
 * Tier 1 (0ms, highest priority):
 *   Pre-annotated contextual glossary entry on the current article.
 *
 * Tier 1.5 (0ms once loaded, cached in memory):
 *   Static multi-word phrase dictionary `/dict/phrases.json` (phrasal verbs,
 *   multi-word expressions, idioms) with inflection-aware phrasal verb lookup.
 *
 * Tier 2 ($0 runtime, lazy-loaded static shards):
 *   1. Preserve original surface; strip punctuation & possessives ('s, ’s, trailing ').
 *   2. Lemmatize via cached `/dict/lemmas.json` + comprehensive suffix rules
 *      (including -bly -> -ble, -ically -> -ic, -ying -> -ie, British -ised/-ising).
 *   3. Lazy-load `/dict/<first-2-letters>.json` once with in-memory Map caching.
 *   4. Hyphenated compound fallback: exact compound -> closed form -> component parts.
 *   5. Context-aware POS re-ranking (Proper noun mid-sentence boost, Verb boost,
 *      Noun boost, Adjective/Adverb boost) while preserving ALL remaining senses
 *      in build-time commonality order.
 */

import { matchStaticPhraseWords } from '../utils/dictionaryTokenizer.js'
import cefrWordlist from '../../data/cefr_wordlist.json' with { type: 'json' }
import cefrOverrides from '../../data/cefr_overrides.json' with { type: 'json' }

const CEFR_OVERRIDE_MAP = Object.fromEntries(
  (Array.isArray(cefrOverrides) ? cefrOverrides : [])
    .filter((e) => e && e.lemma && e.level)
    .map((e) => [String(e.lemma).toLowerCase(), String(e.level).toUpperCase()])
)
const effectiveCefrWordlist = { ...cefrWordlist, ...CEFR_OVERRIDE_MAP }

const shardCache = new Map()
let lemmasPromise = null
let lemmasCacheKey = null
let learnerLexiconPromise = null
let learnerLexiconCacheKey = null
let phrasesPromise = null
let phrasesCacheKey = null

const COMPOUND_SKIP_PARTS = new Set([
  'a', 'an', 'the', 'of', 'to', 'in', 'on', 'at', 'by', 'for', 'and', 'or', 'de', 'la', 'le', 'al', 'el',
])

const DETERMINERS = new Set([
  'a', 'an', 'the', 'this', 'that', 'these', 'those',
  'my', 'your', 'his', 'her', 'its', 'our', 'their',
  'many', 'several', 'few', 'some', 'any', 'each', 'every',
  'no', 'both', 'another', 'such', 'much', 'one', 'two', 'three',
])

const MODALS_AUX = new Set([
  'will', 'would', 'can', 'could', 'should', 'must', 'may', 'might', 'shall',
  'do', 'does', 'did', "don't", "doesn't", "didn't",
  "won't", "wouldn't", "can't", "couldn't", "shouldn't", "mustn't",
  'have', 'has', 'had', "haven't", "hasn't", "hadn't",
])

const SUBJECT_PRONOUNS = new Set(['i', 'you', 'we', 'they', 'he', 'she', 'it', 'who'])
const SINGULAR_SUBJECTS = new Set(['he', 'she', 'it', 'that', 'which', 'who'])

const FUNCTION_STOP_WORDS = new Set([
  ...DETERMINERS,
  ...MODALS_AUX,
  ...SUBJECT_PRONOUNS,
  'of', 'in', 'to', 'for', 'with', 'on', 'at', 'from', 'by', 'about', 'as',
  'into', 'like', 'through', 'after', 'over', 'between', 'out', 'against',
  'during', 'without', 'before', 'under', 'around', 'among', 'and', 'or',
  'but', 'nor', 'yet', 'so', 'if', 'than', 'because', 'although', 'though',
  'while', 'when', 'where', 'which', 'what', 'whose', 'whom', 'is', 'am',
  'are', 'was', 'were', 'be', 'been', 'being', 'not', 'very', 'quite', 'too',
  'also', 'just', 'only', 'more', 'most', 'less', 'least', 'still', 'even',
  'never', 'always', 'often', 'already', 'again', 'here', 'there', 'now', 'then',
  'him', 'them', 'us', 'me', 'myself', 'himself', 'herself', 'itself', 'themselves',
])

const NON_MODIFIER_BEFORE_NOUN = new Set([
  'is', 'am', 'are', 'was', 'were', 'be', 'been', 'being',
  'to', 'of', 'in', 'on', 'at', 'by', 'for', 'with', 'from', 'into', 'onto',
  'and', 'or', 'but', 'if', 'when', 'while', 'that', 'which', 'who', 'as',
  ...MODALS_AUX,
])

const NON_ADVERB_LY_WORDS = new Set([
  'family', 'early', 'daily', 'weekly', 'monthly', 'yearly', 'friendly',
  'likely', 'unlikely', 'lonely', 'lovely', 'lively', 'elderly', 'costly',
  'deadly', 'ugly', 'silly', 'holy', 'only', 'july', 'italy', 'lily', 'ally',
  'rally', 'belly', 'jelly', 'folly', 'bully', 'fly', 'ply', 'rely', 'reply',
  'apply', 'supply', 'imply', 'comply', 'multiply', 'assembly', 'monopoly',
])

const NON_ING_VERB_LEMMAS = new Set([
  'king', 'ring', 'sing', 'wing', 'thing', 'bring', 'spring', 'string',
  'swing', 'sting', 'sling', 'cling', 'fling', 'wring', 'evening', 'morning',
  'ceiling', 'building', 'meaning', 'feeling', 'wedding', 'painting',
])

const DEGREE_ADVERBS = new Set([
  'very', 'quite', 'fairly', 'rather', 'pretty', 'extremely', 'really',
  'truly', 'remarkably', 'especially', 'particularly', 'so', 'too', 'as', 'how',
])

const LEXICAL_STOP_WORDS = new Set([
  ...FUNCTION_STOP_WORDS,
  'something', 'someone', 'person', 'people', 'thing', 'things', 'used',
  'make', 'made', 'making', 'take', 'took', 'taken', 'give', 'gave', 'given',
  'state', 'form', 'part', 'type', 'kind', 'sort', 'way', 'time', 'good',
  'great', 'small', 'large', 'long', 'high', 'often', 'usually', 'especially',
])

const FUNCTION_WORD_GUARD = new Set([
  ...FUNCTION_STOP_WORDS,
  'yes', 'no', 'all', 'both', 'each', 'every', 'few', 'many', 'much', 'more', 'most',
  'less', 'least', 'several', 'such', 'other', 'another', 'enough', 'own', 'same',
  'upon', 'within', 'across', 'behind', 'beyond', 'toward', 'towards', 'near', 'off',
  'up', 'down', 'above', 'below', 'along', 'until', 'till', 'since', 'unless',
  'whether', 'whereas', 'whom', 'why', 'how', 'shall', 'once', 'twice', 'well',
  'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
])

const IRREGULAR_LEMMAS = {
  arose: 'arise', arisen: 'arise', awoke: 'awake', awoken: 'awake',
  was: 'be', were: 'be', been: 'be', am: 'be', is: 'be', are: 'be', being: 'be',
  bore: 'bear', borne: 'bear', beat: 'beat', beaten: 'beat',
  became: 'become', began: 'begin', begun: 'begin', bent: 'bend',
  bet: 'bet', bid: 'bid', bound: 'bind', bit: 'bite', bitten: 'bite',
  bled: 'bleed', blew: 'blow', blown: 'blow', broke: 'break', broken: 'break',
  bred: 'breed', brought: 'bring', built: 'build', burnt: 'burn', burned: 'burn',
  burst: 'burst', bought: 'buy', cast: 'cast', caught: 'catch',
  chose: 'choose', chosen: 'choose', clung: 'cling', came: 'come',
  cost: 'cost', crept: 'creep', cut: 'cut', dealt: 'deal', dug: 'dig',
  did: 'do', done: 'do', does: 'do', drew: 'draw', drawn: 'draw',
  dreamt: 'dream', drank: 'drink', drunk: 'drink', drove: 'drive', driven: 'drive',
  ate: 'eat', eaten: 'eat', fell: 'fall', fallen: 'fall', fed: 'feed',
  felt: 'feel', fought: 'fight', found: 'find', fled: 'flee', flung: 'fling',
  flew: 'fly', flown: 'fly', forbade: 'forbid', forbidden: 'forbid',
  forgot: 'forget', forgotten: 'forget', forgave: 'forgive', forgiven: 'forgive',
  froze: 'freeze', frozen: 'freeze', got: 'get', gotten: 'get',
  gave: 'give', given: 'give', went: 'go', gone: 'go',
  ground: 'grind', grew: 'grow', grown: 'grow', hung: 'hang',
  had: 'have', has: 'have', heard: 'hear', hid: 'hide', hidden: 'hide',
  hit: 'hit', held: 'hold', hurt: 'hurt', kept: 'keep', knelt: 'kneel',
  knew: 'know', known: 'know', laid: 'lay', led: 'lead', leapt: 'leap',
  learnt: 'learn', left: 'leave', lent: 'lend', let: 'let',
  lay: 'lie', lain: 'lie', lit: 'light', lost: 'lose',
  made: 'make', meant: 'mean', met: 'meet', paid: 'pay',
  put: 'put', quit: 'quit', read: 'read', rode: 'ride', ridden: 'ride',
  rang: 'ring', rung: 'ring', rose: 'rise', risen: 'rise',
  ran: 'run', said: 'say', saw: 'see', seen: 'see',
  sought: 'seek', sold: 'sell', sent: 'send', set: 'set',
  shook: 'shake', shaken: 'shake', shone: 'shine', shot: 'shoot',
  showed: 'show', shown: 'show', shrank: 'shrink', shrunk: 'shrink',
  shut: 'shut', sang: 'sing', sung: 'sing', sank: 'sink', sunk: 'sink',
  sat: 'sit', slept: 'sleep', slid: 'slide', slung: 'sling',
  slit: 'slit', smelt: 'smell', spoke: 'speak', spoken: 'speak',
  sped: 'speed', spelt: 'spell', spent: 'spend', spilled: 'spill', spilt: 'spill',
  spun: 'spin', spat: 'spit', split: 'split', spoilt: 'spoil',
  spread: 'spread', sprang: 'spring', sprung: 'spring', stood: 'stand',
  stole: 'steal', stolen: 'steal', stuck: 'stick', stung: 'sting',
  stank: 'stink', stunk: 'stink', struck: 'strike', stricken: 'strike',
  strung: 'string', strove: 'strive', striven: 'strive', swore: 'swear', sworn: 'swear',
  swept: 'sweep', swelled: 'swell', swollen: 'swell', swam: 'swim', swum: 'swim',
  swung: 'swing', took: 'take', taken: 'take', taught: 'teach',
  tore: 'tear', torn: 'tear', told: 'tell', thought: 'think',
  threw: 'throw', thrown: 'throw', thrust: 'thrust', trod: 'tread', trodden: 'tread',
  understood: 'understand', undertook: 'undertake', undertaken: 'undertake',
  woke: 'wake', woken: 'wake', wore: 'wear', worn: 'wear',
  wove: 'weave', woven: 'weave', wept: 'weep', won: 'win',
  wound: 'wind', withdrew: 'withdraw', withdrawn: 'withdraw',
  withheld: 'withhold', withstood: 'withstand', wrung: 'wring',
  wrote: 'write', written: 'write',
  // Irregular plurals & comparatives
  children: 'child', men: 'man', women: 'woman',
  feet: 'foot', teeth: 'tooth', geese: 'goose', mice: 'mouse', lice: 'louse',
  oxen: 'ox', criteria: 'criterion', phenomena: 'phenomenon',
  analyses: 'analysis', bases: 'basis', crises: 'crisis', diagnoses: 'diagnosis',
  hypotheses: 'hypothesis', theses: 'thesis', syntheses: 'synthesis',
  data: 'datum', media: 'medium', indices: 'index', appendices: 'appendix',
  matrices: 'matrix', vertices: 'vertex', stimuli: 'stimulus', nuclei: 'nucleus',
  fungi: 'fungus', cacti: 'cactus', radii: 'radius', alumni: 'alumnus',
  better: 'good', best: 'good', worse: 'bad', worst: 'bad',
  farther: 'far', farthest: 'far', further: 'far', furthest: 'far',
  elder: 'old', eldest: 'old',
}

const CEFR_RANK = { A1: 1, A2: 2, B1: 3, B2: 4, C1: 5, C2: 6 }

export function lookupCefr(term, lemmaMap = null, shardCefr = '') {
  const clean = normalizeLookupTerm(term)
  if (clean && CEFR_OVERRIDE_MAP[clean]) return CEFR_OVERRIDE_MAP[clean]

  const directShard = String(shardCefr || '').trim().toUpperCase()
  if (CEFR_RANK[directShard]) return directShard

  if (!clean) return ''

  if (clean.includes(' ')) {
    if (effectiveCefrWordlist[clean]) return effectiveCefrWordlist[clean]
    let best = ''
    for (const part of clean.split(/\s+/u)) {
      if (!part || FUNCTION_STOP_WORDS.has(part)) continue
      const lvl = lookupCefr(part, lemmaMap, '')
      if (lvl && (!best || CEFR_RANK[lvl] > CEFR_RANK[best])) best = lvl
    }
    return best
  }

  if (effectiveCefrWordlist[clean]) return effectiveCefrWordlist[clean]
  const mapped = lemmaMap && typeof lemmaMap[clean] === 'string' ? lemmaMap[clean] : ''
  if (mapped && effectiveCefrWordlist[mapped]) return effectiveCefrWordlist[mapped]
  for (const cand of suffixLemmaCandidates(clean)) {
    if (effectiveCefrWordlist[cand]) return effectiveCefrWordlist[cand]
  }
  // Derivational stems for common news/academic nouns & adjectives
  const derivational = []
  if (clean.endsWith('ization') && clean.length > 9) derivational.push(clean.slice(0, -7) + 'ize', clean.slice(0, -5))
  if (clean.endsWith('ation') && clean.length > 7) derivational.push(clean.slice(0, -5) + 'e', clean.slice(0, -5))
  if (clean.endsWith('tion') && clean.length > 6) derivational.push(clean.slice(0, -4) + 'te', clean.slice(0, -3))
  if (clean.endsWith('ment') && clean.length > 6) derivational.push(clean.slice(0, -4))
  if (clean.endsWith('ness') && clean.length > 6) derivational.push(clean.slice(0, -4))
  if (clean.endsWith('ity') && clean.length > 5) derivational.push(clean.slice(0, -3), clean.slice(0, -3) + 'e')
  if (clean.endsWith('ical') && clean.length > 6) derivational.push(clean.slice(0, -2), clean.slice(0, -4) + 'y')
  if (clean.endsWith('al') && clean.length > 5) derivational.push(clean.slice(0, -2))
  if (clean.endsWith('ous') && clean.length > 5) derivational.push(clean.slice(0, -3), clean.slice(0, -4), clean.slice(0, -3) + 'e')
  for (const stem of derivational) {
    if (effectiveCefrWordlist[stem]) return effectiveCefrWordlist[stem]
  }
  return ''
}

export function normalizeLookupTerm(raw, { stripPossessive = true } = {}) {
  let text = String(raw || '')
    .trim()
    .toLowerCase()
    .normalize('NFD').replace(/\p{M}/gu, '') // façade, café: records use plain letters
    .replace(/[’‘]/gu, "'")
    .replace(/[–—]/gu, '-')
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/gu, '')
    .replace(/\s+/gu, ' ')
  if (stripPossessive) {
    text = text.replace(/'s$/u, '').replace(/'$/u, '')
  }
  return text
}

export function shardKeyFor(word) {
  const letters = String(word || '')
    .toLowerCase()
    .replace(/[^a-z]/gu, '')
  if (letters.length >= 2) return letters.slice(0, 2)
  if (letters.length === 1) return `${letters}_`
  return '__'
}

export function buildCambridgeUrl(term) {
  const slug = normalizeLookupTerm(term).replace(/\s+/gu, '-')
  return `https://dictionary.cambridge.org/dictionary/english/${encodeURIComponent(slug || 'english')}`
}

/**
 * Safe suffix-stripping fallback rules when an inflected form is not listed
 * in `/dict/lemmas.json`.
 */
// Irregular past forms; the same table also lists plurals and comparatives.
const IRREGULAR_VERB_FORMS = new Set(
  Object.keys(IRREGULAR_LEMMAS).slice(0, Object.keys(IRREGULAR_LEMMAS).indexOf('children'))
)
const COMPARATIVES = new Set(['better', 'best', 'worse', 'worst', 'farther', 'further', 'elder', 'eldest'])
const COPULAS = new Set(['is', 'am', 'are', 'was', 'were', 'be', 'been', 'being', 'become', 'became', 'seem', 'seemed', 'remain', 'remained'])
const PLURAL_WITHOUT_S = new Set(['people', 'men', 'women', 'children', 'police', 'mice'])
// Plural-looking words that usually modify the next noun: "sports field", "news report".
const PLURAL_MODIFIERS = new Set(['sports', 'news', 'arms', 'sales', 'savings', 'goods', 'politics', 'physics', 'mathematics', 'economics', 'series', 'species', 'always', 'perhaps', 'sometimes', 'across', 'besides', 'towards', 'afterwards', 'overseas', 'united', 'states', 'nations'])
const isVerbFormWord = word => Boolean(word) && (IRREGULAR_VERB_FORMS.has(word) || (/ed$/u.test(word) && word.length >= 5))

// Only display attested modern forms. The raw lemma index also contains obsolete spellings.
export function dictionaryForms(headword, pos, lemmaMap) {
  const [word, ...tail] = normalizeLookupTerm(headword).split(' ')
  if (!word || !lemmaMap) return []
  const verb = /^(?:phrasal verb|verb|v\.?)$/i.test(pos) || ['make a decision','pay attention to','break the ice'].includes(headword)
  const noun = !tail.length && /^noun$/i.test(pos)
  const adj = !tail.length && /^adj(?:ective)?$/i.test(pos)
  if (!verb && !noun && !adj) return []
  const irregular = Object.keys(IRREGULAR_LEMMAS).filter(form =>
    IRREGULAR_LEMMAS[form] === word && IRREGULAR_VERB_FORMS.has(form) === verb)
  const stem = word.replace(/([^aeiou])y$/, '$1i')
  const suffix = stem !== word || /(?:s|x|z|ch|sh)$/.test(word) ? 'es' : 's'
  const base = word.replace(/([^e])e$/, '$1')
  const stems = [base, word + word.slice(-1)]
  const forms = [...irregular]
  if (verb || (noun && !irregular.length)) forms.push(stem + suffix)
  if (verb) {
    if (!irregular.length) forms.push(stem + (stem.endsWith('e') ? 'd' : 'ed'), stems[1] + 'ed')
    forms.push(...stems.map(s => s + 'ing'), word.replace(/ie$/, 'y') + 'ing')
  }
  if (adj && !irregular.length) {
    for (const s of [stem === word ? base : stem, stems[1]]) forms.push(s + 'er', s + 'est')
  }
  return [...new Set(forms)].filter(s => s !== word && lemmaMap[s] === word).map(s => [s, ...tail].join(' '))
}

export function suffixLemmaCandidates(word) {
  const w = normalizeLookupTerm(word)
  if (!w || w.includes(' ') || FUNCTION_WORD_GUARD.has(w)) return []
  const out = []
  const add = cand => {
    if (cand && cand.length >= 2 && cand !== w && !out.includes(cand)) out.push(cand)
  }
  if (IRREGULAR_LEMMAS[w]) add(IRREGULAR_LEMMAS[w])

  if (w.endsWith('ies') && w.length > 4) add(`${w.slice(0, -3)}y`)
  if (w.endsWith('ves') && w.length > 4) {
    add(`${w.slice(0, -3)}f`)
    add(`${w.slice(0, -3)}fe`)
  }
  if (w.endsWith('es') && w.length > 4) {
    add(w.slice(0, -2))
    add(w.slice(0, -1))
  }
  if (w.endsWith('s') && w.length > 3 && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) {
    add(w.slice(0, -1))
  }
  if (w.endsWith('ied') && w.length > 4) add(`${w.slice(0, -3)}y`)
  if (w.endsWith('ised') && w.length > 5) add(`${w.slice(0, -4)}ize`)
  if (w.endsWith('ed') && w.length > 4) {
    const stem = w.slice(0, -2)
    add(stem)
    add(w.slice(0, -1))
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2]) {
      add(stem.slice(0, -1))
    }
  }
  if (w.endsWith('ying') && w.length >= 5) add(`${w.slice(0, -4)}ie`)
  if (w.endsWith('ising') && w.length > 6) add(`${w.slice(0, -5)}ize`)
  if (w.endsWith('ing') && w.length > 5) {
    const stem = w.slice(0, -3)
    add(stem)
    add(`${stem}e`)
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2]) {
      add(stem.slice(0, -1))
    }
  }
  if (w.endsWith('ically') && w.length > 7) {
    add(w.slice(0, -4))
    add(w.slice(0, -2))
  }
  if (w.endsWith('ily') && w.length > 5) add(`${w.slice(0, -3)}y`)
  if (w.endsWith('bly') && w.length > 4) add(`${w.slice(0, -1)}e`)
  if (w.endsWith('ally') && w.length > 6) add(w.slice(0, -2))
  if (w.endsWith('lly') && w.length > 4) add(w.slice(0, -1))
  if (w.endsWith('ly') && w.length > 4) {
    add(w.slice(0, -2))
    add(`${w.slice(0, -2)}e`)
    add(`${w.slice(0, -1)}e`)
  }
  if (w.endsWith('ier') && w.length > 5) add(`${w.slice(0, -3)}y`)
  if (w.endsWith('iest') && w.length > 6) add(`${w.slice(0, -4)}y`)
  if (w.endsWith('er') && w.length > 4) {
    const stem = w.slice(0, -2)
    add(stem)
    add(`${stem}e`)
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2]) {
      add(stem.slice(0, -1))
    }
  }
  if (w.endsWith('est') && w.length > 5) {
    const stem = w.slice(0, -3)
    add(stem)
    add(`${stem}e`)
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2]) {
      add(stem.slice(0, -1))
    }
  }

  return out
}

/**
 * Extract immediate grammatical context around a tapped word inside a sentence:
 * prevWord, prevPrevWord, nextWord, isSentenceStart, and exact matched surface.
 */
export function extractSentenceContext(
  sentence,
  rawSurface,
  { prevWord = '', nextWord = '', isSentenceStart = undefined } = {}
) {
  const src = String(sentence || '').trim()
  const surfaceClean = String(rawSurface || '').trim().replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/gu, '')
  if (!src || !surfaceClean) {
    return {
      prevWord: normalizeLookupTerm(prevWord, { stripPossessive: false }),
      prevPrevWord: '',
      nextWord: normalizeLookupTerm(nextWord, { stripPossessive: false }),
      isSentenceStart: Boolean(isSentenceStart),
      matchedSurface: surfaceClean || String(rawSurface || '').trim(),
    }
  }

  const tokens = []
  const re = /\p{L}[\p{L}'’-]*/gu
  let m
  while ((m = re.exec(src)) !== null) {
    tokens.push({ text: m[0], index: m.index, end: m.index + m[0].length })
  }

  const normTarget = normalizeLookupTerm(surfaceClean, { stripPossessive: false })
  const normStripped = normalizeLookupTerm(surfaceClean, { stripPossessive: true })

  // Prefer exact case-sensitive match first (critical for "Turkey" vs "turkey")
  let foundIdx = tokens.findIndex(t => t.text === surfaceClean)
  if (foundIdx === -1) {
    foundIdx = tokens.findIndex(
      t => normalizeLookupTerm(t.text, { stripPossessive: false }) === normTarget
    )
  }
  if (foundIdx === -1) {
    foundIdx = tokens.findIndex(
      t => normalizeLookupTerm(t.text, { stripPossessive: true }) === normStripped
    )
  }

  if (foundIdx === -1) {
    return {
      prevWord: normalizeLookupTerm(prevWord, { stripPossessive: false }),
      prevPrevWord: '',
      nextWord: normalizeLookupTerm(nextWord, { stripPossessive: false }),
      isSentenceStart: isSentenceStart !== undefined ? Boolean(isSentenceStart) : false,
      matchedSurface: surfaceClean,
    }
  }

  const tok = tokens[foundIdx]
  const beforeSlice = src.slice(0, tok.index)
  const inferredStart = foundIdx === 0 || /[.!?]\s*["'“‘(\[]*\s*$/u.test(beforeSlice)

  const prevTok = foundIdx > 0 ? tokens[foundIdx - 1] : null
  const prevPrevTok = foundIdx > 1 ? tokens[foundIdx - 2] : null
  const nextTok = foundIdx + 1 < tokens.length ? tokens[foundIdx + 1] : null

  // Do not cross punctuation boundaries like commas/semicolons/periods for prev/next word
  const gapBefore = prevTok ? src.slice(prevTok.end, tok.index) : ''
  const gapPrevPrev = prevPrevTok && prevTok ? src.slice(prevPrevTok.end, prevTok.index) : ''
  const gapAfter = nextTok ? src.slice(tok.end, nextTok.index) : ''

  const cleanPrev =
    prevTok && !/[,.;:!?()—–]/u.test(gapBefore)
      ? normalizeLookupTerm(prevTok.text, { stripPossessive: false })
      : ''
  const cleanPrevPrev =
    cleanPrev && prevPrevTok && !/[,.;:!?()—–]/u.test(gapPrevPrev)
      ? normalizeLookupTerm(prevPrevTok.text, { stripPossessive: false })
      : ''
  const cleanNext =
    nextTok && !/[,.;:!?()—–]/u.test(gapAfter)
      ? normalizeLookupTerm(nextTok.text, { stripPossessive: false })
      : ''

  return {
    prevWord: prevWord ? normalizeLookupTerm(prevWord, { stripPossessive: false }) : cleanPrev,
    prevPrevWord: cleanPrevPrev,
    nextWord: nextWord ? normalizeLookupTerm(nextWord, { stripPossessive: false }) : cleanNext,
    isSentenceStart: isSentenceStart !== undefined ? Boolean(isSentenceStart) : inferredStart,
    matchedSurface: tok.text,
  }
}

function normalizePosCategory(rawPos) {
  const p = String(rawPos || '').toLowerCase().trim()
  if (p === 'proper noun' || p === 'name') return 'proper noun'
  if (p === 'verb' || p === 'phrasal verb') return 'verb'
  if (p === 'noun') return 'noun'
  if (p === 'adj' || p === 'adjective') return 'adj'
  if (p === 'adv' || p === 'adverb') return 'adv'
  return p
}

function contentWordsOf(text, excludeWord = '') {
  const excluded = normalizeLookupTerm(excludeWord)
  // For a phrase ("look after") each of its words is excluded, not only the whole phrase.
  const excludedForms = excluded
    ? new Set(excluded.split(' ').flatMap(word => [word, `${word}s`, `${word}es`]))
    : null
  const words = String(text || '')
    .toLowerCase()
    .match(/[a-z]{4,}/gu)
  if (!words) return []
  return [...new Set(words.filter(w => (!excludedForms || !excludedForms.has(w)) && !LEXICAL_STOP_WORDS.has(w)))]
}

/**
 * Zero-cost context-aware POS re-ranking.
 * Boosts the most probable POS for the current sentence to #1 while preserving
 * ALL remaining senses right below in build-time commonality order.
 */
const STRICT_FUNCTION_POS_WORDS = new Set([
  'the', 'a', 'an', 'this', 'that', 'these', 'those', 'of', 'in', 'to', 'for', 'with',
  'on', 'at', 'from', 'by', 'as', 'and', 'or', 'but', 'if', 'not', 'is', 'am', 'are',
  'was', 'were', 'be', 'been', 'have', 'has', 'had', 'do', 'does', 'did', 'would',
  'could', 'should', 'might', 'shall', 'they', 'them', 'their', 'theirs', 'it', 'its',
  'he', 'him', 'his', 'she', 'her', 'hers', 'we', 'us', 'our', 'ours', 'you', 'your',
  'yours', 'i', 'me', 'my', 'mine', 'who', 'whom', 'whose', 'which', 'what', 'when',
  'where', 'why', 'how', 'there', 'here', 'even', 'also', 'already', 'always', 'never',
  'often', 'still', 'just', 'only', 'very', 'too',
])

const DEMONSTRATIVE_BEFORE = new Set(['in', 'on', 'at', 'of', 'for', 'by', 'with', 'from', 'after', 'before', 'during', 'about', 'like', 'and', 'but', 'just', 'since'])

const COPULA_OR_AUX_FOLLOWERS = new Set([
  'is', 'are', 'was', 'were', 'be', 'been', 'has', 'have', 'had',
  'will', 'would', 'can', 'could', 'shall', 'should', 'may', 'might', 'must',
])

// "Muslims" is not a village in the Philippines, nor "Canadian" a river in Texas, nor Bram Stoker a French commune.
const EMPTY_NAME_RE = /\b(?:surname|place ?name|number of places|barangay|commune|statutory town|CDP)\b|^A place in the United States|^The \w+ River, a river/i
const PLACE_NAME_RE = /^An? [^.;:]{0,40}?\b(?:city|town|village|hamlet|township|borough|municipality|locality|suburb|river|place)\b/i
const KNOWN_PLACE_RE = /\b(?:capital(?! Territory)|largest|longest|ancient|famous|noted|battle|victory|country|state of)\b/i
export function withoutObscureNames(options, surface = '', sentence = '') {
  const word = String(surface).replace(/[^\p{L}'’-]/gu, '')
  // Beside another name it is part of that name: "Jonathan Harker", "the Seven Sisters".
  const inName = Boolean(word) && new RegExp(`(?:^|\\s)(?!The |In |By |At |On |From |King |Lake |River )[A-Z][a-z]+ ${word}\\b|\\b${word} (?!River|Lake|Strait|Sea|Mountain|Valley|Canal|City|County|Island|Bay|Peninsula)[A-Z][a-z]+`).test(sentence)
  const obscure = o => o.partOfSpeech === 'proper noun' && !KNOWN_PLACE_RE.test(o.definition) &&
    (EMPTY_NAME_RE.test(o.definition) || (inName && PLACE_NAME_RE.test(o.definition)))
  if (!options.some(obscure)) return options
  const rest = options.filter(o => !obscure(o))
  const definition = 'The name of a person or a place.'
  return rest.length ? rest : [{ ...options[0], definition, en_def: definition }]
}

/** "the painter Vittore Carpaccio": a capital inside running prose marks a name that no dictionary has to hold. */
export function looksLikeName(surface, sentence = '') {
  const word = String(surface || '').replace(/['’]s?$/u, '')
  if (!/^\p{Lu}\p{Ll}+(?:-\p{L}+)*$/u.test(word)) return false
  const words = sentence.match(/\p{L}[\p{L}'’-]*/gu) || []
  // Headlines capitalise every word, so their capitals prove nothing.
  if (words.filter(w => /^\p{Ll}/u.test(w)).length <= words.length / 2) return false
  const at = words.findIndex(w => w.replace(/['’]s?$/u, '') === word)
  return at > 0 || (at === 0 && /^\p{Lu}\p{Ll}/u.test(words[1] || ''))
}

const PREPOSITIONS_BEFORE_NOUN = new Set(['of', 'at', 'by', 'for', 'with', 'from', 'into', 'between', 'against', 'under', 'during', 'without', 'among', 'near', 'through', 'across'])
// Their past form is written like the base form: "The boy hit the ball".
const UNCHANGED_PAST = new Set(['put', 'cut', 'hit', 'set', 'read', 'cost', 'let', 'shut', 'hurt', 'spread', 'beat', 'cast', 'burst', 'split', 'bet', 'quit', 'rid', 'shed', 'thrust', 'broadcast'])
const LIKING_SUBJECTS = new Set(['people', 'children', 'kids', 'fans', 'visitors', 'readers', 'students', 'users', 'tourists', 'dogs', 'cats', 'animals', 'players', 'adults', 'women', 'men', 'girls', 'boys'])

export function rerankSensesByContext(
  options,
  {
    rawSurface = '',
    normalized = '',
    resolvedLemma = '',
    sentence = '',
    prevWord = '',
    prevPrevWord = '',
    nextWord = '',
    isSentenceStart = false,
    nextWordIsNoun = false,
    nextWordIsVerb = false,
    prevWordIsVerb = false,
    prevWordIsAdj = false,
    prevWordIsNoun = false,
  } = {}
) {
  if (!Array.isArray(options) || options.length <= 1) return options || []

  // A word written in lower case is not a name: "farmer" is not the aircraft "Farmer".
  if (/^[a-z]/u.test(String(rawSurface || '').trim())) {
    const common = options.filter(opt => normalizePosCategory(opt.partOfSpeech) !== 'proper noun')
    if (common.length && common.length < options.length) options = common
  }

  {
    // An inflected verb form keeps verb and adjective meanings only: "written" is not "a rap".
    const form = normalized || normalizeLookupTerm(String(rawSurface || ''))
    const inflected = Boolean(resolvedLemma) && form !== resolvedLemma
    if (inflected && ((/ed$/u.test(form) && form.length >= 5) || (IRREGULAR_VERB_FORMS.has(form) && !DETERMINERS.has(prevWord)))) {
      const verbal = options.filter(opt => ['verb', 'adj'].includes(normalizePosCategory(opt.partOfSpeech)))
      if (verbal.some(opt => normalizePosCategory(opt.partOfSpeech) === 'verb')) options = verbal
    }
  }

  {
    // A verb in its base form cannot follow a preposition ("with stable rocks") or a singular noun ("the water flow").
    const form = normalized || normalizeLookupTerm(String(rawSurface || ''))
    const afterSingular = prevWordIsNoun && !/s$/u.test(prevWord) && !PLURAL_WITHOUT_S.has(prevWord) && prevPrevWord !== 'and' &&
      !/\b(?:make|makes|made|making|let|lets|letting|help|helps|helped|helping|see|sees|saw|watch|watched|hear|heard|do|does|did|can|could|will|would|may|might|must|should)\b/iu.test(sentence)
    if (form && form === (resolvedLemma || form) && !UNCHANGED_PAST.has(form) && (PREPOSITIONS_BEFORE_NOUN.has(prevWord) || afterSingular)) {
      const others = options.filter(opt => normalizePosCategory(opt.partOfSpeech) !== 'verb')
      if (others.some(opt => ['noun', 'adj'].includes(normalizePosCategory(opt.partOfSpeech)))) options = others
    }
  }

  const availablePos = new Set(options.map(opt => normalizePosCategory(opt.partOfSpeech)))
  const posBoosts = new Map()
  const addBoost = (pos, val) => {
    posBoosts.set(pos, (posBoosts.get(pos) || 0) + val)
  }

  const surfaceStr = String(rawSurface || '').trim()
  const norm = normalized || normalizeLookupTerm(surfaceStr)
  const lemma = resolvedLemma || norm
  let certainPos = ''

  if (availablePos.has('noun') && norm !== lemma && norm.endsWith('s') && MODALS_AUX.has(nextWord)) certainPos = 'noun'
  else if (availablePos.has('adj') && ['stay','stays','stayed','staying'].includes(prevWord) && !nextWordIsNoun) certainPos = 'adj'
  else if (norm === 'across' && nextWord && (DETERMINERS.has(nextWord) || !FUNCTION_STOP_WORDS.has(nextWord))) certainPos = 'prep'
  // "ideas like this", but "children like sweets"
  else if (norm === 'like' && availablePos.has('prep') && /[a-z]{3}s$/u.test(prevWord) && !LIKING_SUBJECTS.has(prevWord) && !FUNCTION_STOP_WORDS.has(prevWord)) certainPos = 'prep'
  else if (['over', 'through', 'around', 'along', 'past', 'inside', 'outside', 'under', 'behind', 'near'].includes(norm) && DETERMINERS.has(nextWord) && availablePos.has('prep')) certainPos = 'prep'
  else if (norm === 'everyone') certainPos = 'pron'
  else if (norm === 'now' || (norm === 'together' && nextWord !== 'with')) certainPos = 'adv'
  else if (norm === 'one' && nextWord === 'of') certainPos = 'num'
  else if (norm === 'onto' && nextWord && !['function','map','mapping'].includes(nextWord)) certainPos = 'prep'
  else if (lemma === 'consist' && nextWord === 'of') certainPos = 'verb'
  else if (norm === 'down' && DETERMINERS.has(nextWord) && availablePos.has('prep')) {
    certainPos = 'prep'
  } else if (norm === 'overall' && availablePos.has('adv') &&
      ((!nextWord && prevWord && !DETERMINERS.has(prevWord)) || /^overall,/i.test(sentence.trim()))) {
    certainPos = 'adv'
  } else if (norm === 'overall' && nextWord && availablePos.has('adj') &&
      !FUNCTION_STOP_WORDS.has(nextWord) && !COPULA_OR_AUX_FOLLOWERS.has(nextWord)) {
    certainPos = 'adj'
  } else if (['this', 'that', 'these', 'those'].includes(norm) && availablePos.has('det') && availablePos.has('pron')) {
    // "that house", "That is why", "said that", "the dog that bit him"
    const alone = !nextWord || COPULA_OR_AUX_FOLLOWERS.has(nextWord) || nextWord === 'who'
    const joins = norm === 'that' && !isSentenceStart && !COPULAS.has(prevWord) && !DEMONSTRATIVE_BEFORE.has(prevWord)
    const reported = joins && options.some(o => o.partOfSpeech === 'conj' && o.cues?.includes(prevWord))
    certainPos = reported ? 'conj' : joins || alone ? 'pron' : 'det'
  } else if (STRICT_FUNCTION_POS_WORDS.has(norm)) {
    certainPos = normalizePosCategory(options[0]?.partOfSpeech)
  }

  // 1. Proper Noun boost: capitalized mid-sentence with a proper noun/name sense
  const isMidSentenceCap =
    Boolean(surfaceStr) &&
    /^[A-Z]/u.test(surfaceStr) &&
    surfaceStr !== 'I' &&
    !isSentenceStart

  const isCommonWordWithOtherPos =
    availablePos.size > 1 && prevWord === 'the'

  if (isMidSentenceCap && availablePos.has('proper noun') && !isCommonWordWithOtherPos) {
    addBoost('proper noun', 120)
    certainPos = 'proper noun'
  } else if (!certainPos) {
    // 2. Determiner / Noun / Adjective rules
    const prevIsAdjCue = prevWordIsAdj || ['big', 'new', 'old', 'good', 'great', 'important', 'different', 'various', 'key', 'major'].includes(prevWord)
    const isPluralOr3pS = norm !== lemma && /(?:s|es|ies)$/u.test(norm)
    const prevIsSingularDem = prevWord === 'this' || prevWord === 'that'
    const prevIsDet = DETERMINERS.has(prevWord) && !(prevIsSingularDem && isPluralOr3pS)
    const prevPrevIsDet = DETERMINERS.has(prevPrevWord)
    // "These roads lead to", "The people object to": a plural noun followed by its verb.
    const leadPos = normalizePosCategory(options[0]?.partOfSpeech)
    const afterPluralSubject =
      availablePos.has('verb') &&
      (leadPos === 'verb' || !availablePos.has('adv')) &&
      Boolean(nextWord) &&
      !COPULA_OR_AUX_FOLLOWERS.has(nextWord) &&
      !isVerbFormWord(nextWord) &&
      !nextWordIsNoun &&
      !/s$/u.test(norm) &&
      !prevIsDet &&
      !isMidSentenceCap &&
      !PLURAL_MODIFIERS.has(prevWord) &&
      !FUNCTION_STOP_WORDS.has(prevWord) &&
      (PLURAL_WITHOUT_S.has(prevWord) || (/[^su]s$/u.test(prevWord) && prevWord.length >= 4 && !/(?:ous|is)$/u.test(prevWord)))

    // A plural noun and a third-person verb often share the same spelling.
    const thirdPerson = isPluralOr3pS && !prevIsDet && !prevIsAdjCue &&
      (DETERMINERS.has(nextWord) || ['most', 'much', 'more', 'less'].includes(nextWord) ||
        // "The city needs water"
        (prevPrevIsDet && nextWordIsNoun && !prevWord.endsWith('s')) || nextWord.endsWith('ly') || (nextWord.endsWith('s') && (!prevWordIsVerb || prevPrevWord === 'of') && !COPULA_OR_AUX_FOLLOWERS.has(nextWord))) &&
      prevWord && !FUNCTION_STOP_WORDS.has(prevWord) && !prevWord.endsWith('ed')
    const afterAdverb = prevWord.endsWith('ly') && !NON_ADVERB_LY_WORDS.has(prevWord)
    const relativeClause = prevWord === 'that' && /[^su]s$/.test(prevPrevWord) &&
      !prevPrevWord.endsWith('ous') && ['into','over','through','from','with','to'].includes(nextWord)
    const gerundSubject = isPluralOr3pS && prevWord.endsWith('ing') && nextWord.endsWith('ing') && !prevPrevIsDet
    if (availablePos.has('verb') && (relativeClause || gerundSubject)) {
      addBoost('verb', 100)
      certainPos = 'verb'
    } else if (availablePos.has('adj') && nextWordIsNoun && norm === lemma &&
      !SUBJECT_PRONOUNS.has(prevWord) && !MODALS_AUX.has(prevWord) && prevWord !== 'to' &&
      ((prevIsAdjCue && !prevWordIsVerb) || (isMidSentenceCap && /(?:an|ese|ish)$/.test(norm)) ||
        /(?:ent|ous)$/.test(norm) || ['in','from','across'].includes(prevWord))) {
      addBoost('adj', 100)
      certainPos = 'adj'
    } else if (prevWord === 'into' && !nextWord && availablePos.has('noun')) {
      addBoost('noun', 100)
      certainPos = 'noun'
    } else if (isPluralOr3pS && prevIsDet && availablePos.has('noun')) {
      addBoost('noun', 100)
      certainPos = 'noun'
    } else if (availablePos.has('adj') && /(?:al|ive|ous|ful|ic)$/.test(norm) &&
      ((prevWord === 'both' && nextWord === 'and') || ((prevIsAdjCue || (prevPrevIsDet && prevWord.endsWith('al'))) && nextWordIsNoun))) {
      addBoost('adj', 85)
    } else if (availablePos.has('noun') && prevWordIsVerb && ['and','or'].includes(nextWord)) {
      addBoost('noun', 100)
      certainPos = 'noun'
    } else if (nextWordIsNoun && availablePos.has('adj') && ['in','on','through','across','during','of'].includes(prevWord)) {
      addBoost('adj', 100)
      certainPos = 'adj'
    } else if (availablePos.has('verb') && norm.endsWith('ed') && afterAdverb &&
        (['have','has','had'].includes(prevPrevWord) || prevPrevWord.endsWith('s'))) {
      addBoost('verb', 110)
      certainPos = 'verb'
    } else if (nextWordIsNoun && availablePos.has('adj') && norm === lemma &&
               (prevWordIsVerb || prevWord === 'and') && !isMidSentenceCap) {
      addBoost('adj', 80)
    } else if (availablePos.has('verb') && (thirdPerson ||
        (COPULAS.has(lemma) && !prevIsDet && (!prevIsAdjCue || prevWord.endsWith('ics')) && !!nextWord && nextWord !== 'of') ||
        (prevWord.endsWith('ly') && !NON_ADVERB_LY_WORDS.has(prevWord) && !availablePos.has('adj') && !availablePos.has('adv') && !isSentenceStart))) {
      addBoost('verb', 100)
      certainPos = 'verb'
    } else if (availablePos.has('verb') && ['still','often','sometimes','always'].includes(prevWord) &&
               !prevPrevIsDet && ['up','down','at','into','away','out','back'].includes(nextWord)) {
      addBoost('verb', 100)
      certainPos = 'verb'
    } else if (prevIsDet && norm.endsWith('est') && norm !== lemma && nextWord && nextWord !== 'of' && availablePos.has('adj')) {
      addBoost('adj', 100)
      certainPos = 'adj'
    } else if (norm === 'long' && nextWord === 'ago' && availablePos.has('adv')) {
      addBoost('adv', 100)
      certainPos = 'adv'
    } else if (prevWord.endsWith('ly') && !NON_ADVERB_LY_WORDS.has(prevWord) &&
      norm.endsWith('s') && norm !== lemma && availablePos.has('verb')) {
      addBoost('verb', 90)
    } else if (nextWordIsNoun && availablePos.has('adj') && norm === lemma && !isMidSentenceCap &&
      (leadPos === 'intj' || /(?:able|ible|ous|ful|ive|ical)$/.test(norm))) {
      addBoost('adj', 85)
    } else if (
      COPULAS.has(prevWord) &&
      leadPos !== 'prep' &&
      !nextWordIsNoun &&
      (norm === lemma || COMPARATIVES.has(norm)) &&
      availablePos.has('adj') &&
      !/(?:ed|ing)$/u.test(norm)
    ) {
      // Predicate: "the bag is light", "she was content with it"
      addBoost('adj', 100)
      certainPos = 'adj'
    } else if (afterPluralSubject) {
      addBoost('verb', 100)
      certainPos = 'verb'
    } else if (
      isVerbFormWord(nextWord) &&
      !(nextWordIsNoun && availablePos.has('adj')) &&
      // "Modern automated systems": an adjective may stand before a word in -ed
      (IRREGULAR_VERB_FORMS.has(nextWord) || !availablePos.has('adj')) &&
      norm === lemma &&
      availablePos.has('noun') &&
      !MODALS_AUX.has(prevWord) &&
      !SUBJECT_PRONOUNS.has(prevWord) &&
      !DEGREE_ADVERBS.has(prevWord) &&
      (prevIsDet || isSentenceStart || prevPrevIsDet)
    ) {
      // Subject noun before a past verb: "The wind blew"
      addBoost('noun', 100)
      certainPos = 'noun'
    } else if ((prevIsDet || isSentenceStart) && !isPluralOr3pS && nextWordIsNoun && availablePos.has('adj')) {
      // Determiner or sentence-start before noun: "a right decision", "Personal freedom"
      addBoost('adj', 85)
      if (prevIsDet || norm.endsWith('al') || norm.endsWith('ous') || norm.endsWith('ic') || norm.endsWith('ive')) {
        certainPos = 'adj'
      }
    } else if (prevIsDet && !nextWordIsNoun && availablePos.has('noun')) {
      // After determiner/possessive/quantifier without a following noun: "water from the well"
      addBoost('noun', 85)
      certainPos = 'noun'
    } else if (
      prevPrevIsDet &&
      prevWord &&
      !NON_MODIFIER_BEFORE_NOUN.has(prevWord) &&
      !nextWordIsNoun &&
      availablePos.has('noun')
    ) {
      // Head noun of a 3-word noun phrase: "a morning run", "the long run"
      addBoost('noun', 85)
      certainPos = 'noun'
    } else if (
      COPULA_OR_AUX_FOLLOWERS.has(nextWord) &&
      !prevIsDet &&
      availablePos.has('noun')
    ) {
      // Subject noun before copula/auxiliary: "Solar power is growing fast."
      addBoost('noun', 85)
      certainPos = 'noun'
    } else if (
      prevIsAdjCue &&
      !prevIsDet &&
      !nextWordIsNoun &&
      availablePos.has('noun')
    ) {
      // Adjective + noun: "infectious disease", "royal agreement", "important rules"
      addBoost('noun', 75)
      if (isPluralOr3pS) {
        certainPos = 'noun'
      }
    } else if (
      isMidSentenceCap &&
      (nextWordIsNoun || nextWord === 'one' || nextWord === 'two' || nextWord === 'three') &&
      !prevIsDet &&
      availablePos.has('noun')
    ) {
      // Mid-sentence capitalized title before a name/noun/number: "by King John", "World War Two"
      addBoost('noun', 75)
    } else if (
      norm !== lemma &&
      /(?:s|es|ies)$/u.test(norm) &&
      !SINGULAR_SUBJECTS.has(prevWord) &&
      !MODALS_AUX.has(prevWord) &&
      prevWord !== 'to' &&
      availablePos.has('noun')
    ) {
      // Plural noun inflection: lock noun after determiner, adjective, or transitive verb
      addBoost('noun', 75)
      if (prevIsDet || prevWordIsAdj || prevWordIsVerb) {
        certainPos = 'noun'
      }
    }

    // 3. Verb & Participial Adjective rules
    const prevIsPreposition = ['of', 'in', 'on', 'at', 'by', 'for', 'with', 'from', 'into', 'over', 'through', 'across', 'between', 'against', 'under', 'about', 'during', 'without', 'among', 'near'].includes(prevWord)
    const prevLooksPluralSubject =
      Boolean(prevWord) &&
      !isMidSentenceCap &&
      prevWord.endsWith('s') &&
      prevWord.length >= 4 &&
      !/(?:ous|ss|us|is)$/u.test(prevWord) &&
      !prevWordIsAdj &&
      !FUNCTION_STOP_WORDS.has(prevWord) &&
      !prevIsDet
    // "a sporting culture that gained..." is a relative clause; "they argue that..." is not.
    const thatFollowsVerb =
      normalizePosCategory(options[0]?.partOfSpeech) === 'verb' ||
      SUBJECT_PRONOUNS.has(prevWord) ||
      prevLooksPluralSubject ||
      norm !== lemma
    const nextIsObjectCue =
      (nextWord !== 'that' &&
        !(isMidSentenceCap && (nextWord === 'one' || nextWord === 'two' || nextWord === 'three')) &&
        DETERMINERS.has(nextWord)) ||
      (nextWord === 'that' && thatFollowsVerb && !prevWordIsAdj && !prevPrevIsDet && certainPos !== 'noun')
    const isAuxHave = prevWord === 'have' || prevWord === 'has' || prevWord === 'had' || prevWord === "haven't" || prevWord === "hasn't" || prevWord === "hadn't"
    const isAuxBeIng = norm.endsWith('ing') && (prevWord === 'is' || prevWord === 'am' || prevWord === 'are' || prevWord === 'was' || prevWord === 'were' || prevWord === 'be' || prevWord === 'been')

    // "The team selected players", "They kept moving north": the verb of a subject, not a description of the noun.
    const afterSubject = availablePos.has('verb') && (
      (norm.endsWith('ed') && Boolean(prevWord) && !prevIsDet && !prevIsPreposition && !prevIsAdjCue && (!prevWordIsVerb || prevWordIsNoun) &&
        !isSentenceStart && !FUNCTION_STOP_WORDS.has(prevWord) && !/ly$/u.test(prevWord)) ||
      (norm.endsWith('ing') && /^(?:keep|kept|keeps|start|started|starts|stop|stopped|stops|begin|began|begins)$/u.test(prevWord)))

    if (afterSubject) {
      addBoost('verb', 95)
      certainPos = 'verb'
    } else if (
      !isAuxBeIng && certainPos !== 'verb' &&
      (norm.endsWith('ed') || norm.endsWith('ing') || norm === 'known') &&
      nextWordIsNoun &&
      availablePos.has('adj')
    ) {
      // Participial adjective directly before a noun: "forested terrain", "rising sun", "known fact"
      addBoost('adj', 95)
      certainPos = 'adj'
    } else if (
      norm === 'known' &&
      !prevIsDet &&
      !prevPrevIsDet &&
      !isAuxHave &&
      availablePos.has('adj')
    ) {
      // Sentence-initial or predicative participial adj: "Known for its culture..."
      addBoost('adj', 90)
      certainPos = 'adj'
    } else if (
      availablePos.has('verb') &&
      (prevWord === 'to' || MODALS_AUX.has(prevWord) || isAuxHave || isAuxBeIng)
    ) {
      addBoost('verb', 90)
      if (isAuxHave || isAuxBeIng || prevWord === 'to' || MODALS_AUX.has(prevWord)) {
        certainPos = 'verb'
      }
    } else if (
      availablePos.has('verb') &&
      norm !== lemma &&
      /(?:s|es|ies)$/u.test(norm) &&
      !prevIsDet &&
      !prevIsPreposition &&
      !prevIsAdjCue &&
      (SINGULAR_SUBJECTS.has(prevWord) || nextWord === 'as' || nextWord === 'like')
    ) {
      // 3rd-person singular verb: "that acts as a defense", "it works like..."
      addBoost('verb', 90)
      certainPos = 'verb'
    } else if (
      availablePos.has('verb') &&
      !prevIsDet &&
      !prevPrevIsDet &&
      !(norm.endsWith('ing') && prevWord === 'and' && availablePos.has('noun') && !nextWord && !prevPrevWord.endsWith('ing')) &&
      !NON_ING_VERB_LEMMAS.has(norm) &&
      /(?:ed|ing)$/u.test(norm) &&
      norm.length >= 5
    ) {
      addBoost('verb', 80)
      if (norm.endsWith('ed')) {
        certainPos = 'verb'
      }
    } else if (
      availablePos.has('verb') &&
      !prevIsDet &&
      !prevIsPreposition &&
      !COPULA_OR_AUX_FOLLOWERS.has(nextWord) &&
      certainPos !== 'noun' &&
      (nextIsObjectCue || (prevLooksPluralSubject && !prevWordIsVerb))
    ) {
      addBoost('verb', nextIsObjectCue && prevLooksPluralSubject ? 95 : 80)
    } else if (
      availablePos.has('verb') &&
      SUBJECT_PRONOUNS.has(prevWord) &&
      !prevIsDet &&
      !availablePos.has('adv')
    ) {
      addBoost('verb', 55)
    }

    // 4. Adverb / Adjective rules
    if (
      availablePos.has('adv') &&
      norm.endsWith('ly') &&
      norm.length >= 5 &&
      !NON_ADVERB_LY_WORDS.has(norm)
    ) {
      addBoost('adv', 85)
    } else if (
      availablePos.has('adv') &&
      !prevIsDet &&
      !prevPrevIsDet &&
      !(norm !== lemma && /(?:s|es|ies)$/u.test(norm)) &&
      certainPos !== 'adj' && !(nextWordIsNoun && availablePos.has('adj')) && (prevWordIsVerb || DEGREE_ADVERBS.has(prevWord))
    ) {
      // Verb + adverb: "she speaks well", "very well"
      addBoost('adv', 85)
      certainPos = 'adv'
    } else if (
      availablePos.has('adj') &&
      !prevIsDet &&
      DEGREE_ADVERBS.has(prevWord)
    ) {
      addBoost('adj', 70)
    }
  }

  // Lightweight lexical overlap tie-break within same POS tier (0 to +14).
  // When no grammatical POS cue fired, keep the primary POS tier above secondary POS tiers.
  const firstPos = normalizePosCategory(options[0]?.partOfSpeech)
  const learnerPos = new Set(options.filter(o => o.learnerRank === 0).map(o => normalizePosCategory(o.partOfSpeech)))
  const primaryPos = firstPos === 'verb' && norm === lemma && learnerPos.size === 1 && learnerPos.has('noun') ? 'noun' : firstPos
  const noPosCue = posBoosts.size === 0
  const sentWords = contentWordsOf(sentence, lemma)
  const sentStems = sentWords.map(w => (w.length >= 5 ? w.slice(0, 5) : w))

  const sentenceTokens = String(sentence || '').toLowerCase().match(/[a-z]+/g) || []
  // The words that decide "how old" or "as a nurse" stand beside the word, not anywhere in the sentence.
  const at = sentenceTokens.findIndex((w, i) => w === norm && (!prevWord || sentenceTokens[i - 1] === prevWord) && (!nextWord || sentenceTokens[i + 1] === nextWord))
  const near = FUNCTION_WORD_GUARD.has(lemma) && at >= 0 ? sentenceTokens.slice(Math.max(0, at - 3), at + 4) : sentenceTokens
  const context = new Set(lemma === 'how' ? [nextWord] : near.flatMap(w => [w, w.replace(/s$/, '')]))
  if (isSentenceStart) context.add('sentencestart')
  if (nextWordIsVerb) context.add('beforeverb')
  if (new RegExp(`\\b${norm.replace(/[^a-z]/g, '')} \\d`, 'i').test(sentence)) context.add('beforenumber')
  const scored = options.map((opt, idx) => {
    const posCat = normalizePosCategory(opt.partOfSpeech)
    const pBoost = posBoosts.get(posCat) || (noPosCue && posCat === primaryPos ? 15 : 0)

    let lexBoost = 0
    if (sentWords.length && !FUNCTION_WORD_GUARD.has(lemma)) {
      const defWords = contentWordsOf(opt.en_def || opt.definition || '', lemma)
      if (defWords.length) {
        let hits = 0
        for (let i = 0; i < sentWords.length; i++) {
          const sw = sentWords[i]
          const stem = sentStems[i]
          if (defWords.some(dw => dw === sw || (stem.length >= 5 && dw.startsWith(stem)))) {
            hits++
          }
        }
        lexBoost = Math.min(14, hits * 7)
      }
    }

    // Preserve build-time commonality order strictly inside the same POS boost bucket
    // except when lexical overlap clearly identifies a specific sense in the winning POS.
    const usageHits = opt.example ? contentWordsOf(opt.example, lemma).filter(w => context.has(w)).length : 0
    if (opt.learnerRank != null && (norm === lemma || usageHits || !Object.hasOwn(IRREGULAR_LEMMAS,norm))) {
      lexBoost += (opt.learnerRank === 0 ? 8 : 1) + Math.min(16, usageHits * 8)
    }
    const cueHits = opt.cues?.filter(w => lemma === 'who' ? w === (prevWord || (isSentenceStart && 'sentencestart')) : context.has(w)).length || 0
    const total = pBoost + (pBoost > 0 || posBoosts.size === 0 ? lexBoost + Math.min(40, cueHits * 20) : 0)
    return { opt, idx, total }
  })

  scored.sort((a, b) => b.total - a.total || a.idx - b.idx)
  const ordered = scored.map(item => item.opt)
  if (certainPos) {
    const strict = ordered.filter(opt => normalizePosCategory(opt.partOfSpeech) === certainPos)
    if (strict.length) {
      return strict.slice(0, 3).map(opt => ({...opt, grammaticalPos: certainPos}))
    }
  }
  return ordered
}

function defaultBaseUrl() {
  try {
    const base = import.meta?.env?.BASE_URL || '/'
    return base.endsWith('/') ? base : `${base}/`
  } catch {
    return '/'
  }
}

async function fetchJsonSafe(url, fetchImpl) {
  try {
    const res = await fetchImpl(url, { headers: { Accept: 'application/json' } })
    if (!res || !res.ok) return null
    return await res.json()
  } catch {
    return null
  }
}

export async function loadLemmaMap({ baseUrl = defaultBaseUrl(), fetchImpl = fetch } = {}) {
  const key = `${baseUrl}dict/lemmas.json`
  if (lemmasPromise && lemmasCacheKey === key) return lemmasPromise
  lemmasCacheKey = key
  lemmasPromise = fetchJsonSafe(key, fetchImpl).then(data => {
    if (!data || typeof data !== 'object') return {}
    // The shared editorial map still conflates pottery ware with the verb wear.
    if (data.ware === 'wear') delete data.ware
    return data
  })
  return lemmasPromise
}

// Original learner notes. Levels are SAGA estimates for the whole expression, not its easiest word.
const phraseNotes = {
  'high school': ['noun', 'A2', '/ˈhaɪ skuːl/', 'A school for older children and teenagers.', 'I met her in high school.'],
  'carry out': ['phrasal verb', 'B1', '/ˌkæri ˈaʊt/', 'To do a task or perform a planned activity.', 'Scientists carried out three tests.'],
  'take place': ['verb', 'B1', '/teɪk ˈpleɪs/', 'To happen, often at a particular time or in a particular place.', 'The race took place in May.'],
  'look forward to': ['phrasal verb', 'B1', '/lʊk ˈfɔːwəd tə/', 'To feel happy about something that will happen.', 'We look forward to meeting you.'],
  'look up': ['phrasal verb', 'A2', '/lʊk ˈʌp/', 'To search for information in a book or online.', 'I looked the word up in a dictionary.'],
  'turn on': ['phrasal verb', 'A2', '/tɜːn ˈɒn/', 'To make a light or machine start working.', 'Please turn the fan on.'],
  'turn off': ['phrasal verb', 'A2', '/tɜːn ˈɒf/', 'To make a light or machine stop working.', 'I turned it off before I left.'],
  'make a decision': ['collocation', 'B1', '/meɪk ə dɪˈsɪʒən/', 'To choose what to do after thinking about the options.', 'We made a decision to move.'],
  'break the ice': ['idiom', 'B2', '/breɪk ði ˈaɪs/', 'To help people feel relaxed when they first meet.', 'A joke broke the ice at dinner.'],
  'pay attention to': ['collocation', 'A2', '/peɪ əˈtenʃən tə/', 'To watch, listen to or think carefully about something.', 'Pay attention to the signs.'],
}

export async function loadPhraseMap({ baseUrl = defaultBaseUrl(), fetchImpl = fetch } = {}) {
  const key = `${baseUrl}dict/phrases.json`
  if (phrasesPromise && phrasesCacheKey === key) return phrasesPromise
  phrasesCacheKey = key
  phrasesPromise = fetchJsonSafe(key, fetchImpl).then(data => {
    const phrases = { ...data }
    for (const [lemma, [p,c,ipa,d,e]] of Object.entries(phraseNotes)) {
      const senses = phrases[lemma]?.m || []
      phrases[lemma] = { p, c, ipa, m: [{ p, d, e }, ...senses] }
    }
    return phrases
  })
  return phrasesPromise
}

export async function loadLearnerLexicon({ baseUrl = defaultBaseUrl(), fetchImpl = fetch } = {}) {
  const key = `${baseUrl}dict/learner-lexicon.json`
  if (learnerLexiconPromise && learnerLexiconCacheKey === key) return learnerLexiconPromise
  learnerLexiconCacheKey = key
  learnerLexiconPromise = fetchJsonSafe(key, fetchImpl).then(data =>
    data && typeof data === 'object' ? data : {}
  )
  return learnerLexiconPromise
}

export async function loadDictionaryShard(shardKey, { baseUrl = defaultBaseUrl(), fetchImpl = fetch } = {}) {
  const url = `${baseUrl}dict/${shardKey}.json`
  if (shardCache.has(url)) return shardCache.get(url)
  const promise = fetchJsonSafe(url, fetchImpl).then(data =>
    data && typeof data === 'object' ? data : {}
  )
  shardCache.set(url, promise)
  return promise
}

export function clearDictionaryCache() {
  shardCache.clear()
  lemmasPromise = null
  lemmasCacheKey = null
  phrasesPromise = null
  phrasesCacheKey = null
  learnerLexiconPromise = null
  learnerLexiconCacheKey = null
}

/**
 * Synchronous Tier-1 lookup against an article's optional glossary array.
 * Returns normalized lookup payload in 0ms or null if absent.
 */
export function resolveTier1Glossary(term, glossary = null, directEntry = null) {
  let entry =
    directEntry && typeof directEntry === 'object' && !directEntry.isStaticPhrase
      ? directEntry
      : null
  if (!entry && Array.isArray(glossary) && glossary.length) {
    const norm = normalizeLookupTerm(term)
    if (norm) {
      entry =
        glossary.find(item => normalizeLookupTerm(item?.surface) === norm) ||
        glossary.find(item => normalizeLookupTerm(item?.lemma) === norm) ||
        null
    }
  }
  if (!entry) return null

  const surface = String(entry.surface || term || '').trim()
  const lemma = String(entry.lemma || surface).trim()
  const enDef = String(entry.en_def || '').trim()
  if (!enDef) return null
  const pos = String(entry.pos || '').trim()
  const ipa = String(entry.ipa || '').trim()
  const cefr = String(entry.cefr || '').trim()
  const type = String(entry.type || 'word').trim()

  return {
    tier: 1,
    found: true,
    surface,
    lemma,
    type,
    pos,
    ipa,
    cefr,
    vi_context: '',
    en_def: enDef,
    options: [
      {
        definition: enDef,
        en_def: enDef,
        vi_context: '',
        example: '',
        partOfSpeech: pos,
        phonetic: ipa,
        cefr,
        source: 'Article Glossary',
      },
    ],
    cambridgeUrl: buildCambridgeUrl(lemma || surface),
  }
}

function formatShardRecord(word, record, fromLemma = '') {
  const ipa = record?.ipa || ''
  const cefr = String(record?.c || '').trim().toUpperCase()
  const rawMeanings = Array.isArray(record?.m) ? record.m : []
  // Entries written for learners ("k") are complete; the older notes only patch the wiki entries.
  const notes = Object.hasOwn(learnerSenses, word) && !rawMeanings.some(m => m.k) ? learnerSenses[word] : []
  const supplemental = notes.map(([terms,d,e,p='noun']) => ({p,d,e,cues:terms.split(' ')}))
  return [...rawMeanings, ...supplemental]
    .filter(item => item && item.d && item.d !== 'A mammal that lives in watch.' && !/^This short (?:entry|section)\b/i.test(item.d))
    .map(item => ({
      definition: item.d,
      en_def: item.d,
      cues: item.k || item.cues, // words that often stand near this sense
      vi_context: '',
      example: item.e || '',
      partOfSpeech: item.p || record?.p || '',
      phonetic: item.i || ipa, // same spelling, different sound: lead (metal) / lead (guide)
      cefr,
      fromLemma: fromLemma || word,
      source: 'Static Dictionary',
    }))
}

/**
 * Synchronous Tier-1.5 lookup against /dict/phrases.json (or a pre-attached
 * static phrase token entry). Supports exact and inflected phrasal verbs.
 */
export function resolveStaticPhrase(
  term,
  phraseMap = null,
  lemmaMap = null,
  directEntry = null,
  sentence = ''
) {
  const rawSurface = String(directEntry?.surface || term || '').trim()
  let matchedKey = ''
  let record = null

  if (
    directEntry &&
    typeof directEntry === 'object' &&
    directEntry.isStaticPhrase &&
    Array.isArray(directEntry.m) &&
    directEntry.m.length
  ) {
    matchedKey = String(directEntry.lemma || rawSurface).toLowerCase().trim()
    record = directEntry
  } else if (phraseMap && typeof phraseMap === 'object') {
    const norm = normalizeLookupTerm(term, { stripPossessive: false })
    if (norm && norm.includes(' ')) {
      const words = norm.split(' ').filter(Boolean)
      const hit = matchStaticPhraseWords(words, phraseMap, lemmaMap)
      if (hit) {
        matchedKey = hit.key
        record = hit.record
      }
    }
  }

  if (!record || !matchedKey) return null

  const formatted = formatShardRecord(matchedKey, record, matchedKey)
  if (!formatted.length) return null
  const ranked = rerankSensesByContext(formatted, {
    rawSurface,
    normalized: matchedKey,
    resolvedLemma: matchedKey,
    sentence,
  })
  const cue = {
    'carry out': /\b(orders?|instructions?|command)\b/i.test(sentence) ? /order|fulfill/i : /activity|task|perform/i,
    'take off': /\b(plane|flight|aircraft|jet|runway|pilot|rocket|helicopter)\b/i.test(sentence) ? /flight|ground/i : /remove/i,
    'pick up': /\b(station|airport|school|collect|passengers?)\b/i.test(sentence) ? /collect/i : /lift/i,
    'bring up': /\b(topic|question|issue|meeting|discussion)\b/i.test(sentence) ? /mention/i : null,
    'look up': /\b(prospects|things|economy)\b/i.test(sentence) ? /prospects/i : /search/i,
  }[matchedKey]
  const preferred = cue ? ranked.findIndex(o => cue.test(o.definition)) : phraseNotes[matchedKey] ? ranked.findIndex(o => o.example === phraseNotes[matchedKey][4]) : -1
  if (preferred > 0) ranked.unshift(...ranked.splice(preferred, 1))
  const primary = ranked[0]
  const pos = String(record.p || primary.partOfSpeech || 'phrase').trim()
  const phraseCefr = record.c || effectiveCefrWordlist[matchedKey] || ''

  return {
    tier: 2,
    found: true,
    surface: rawSurface || matchedKey,
    lemma: matchedKey,
    type: pos === 'phrasal verb' ? 'phrasal_verb' : 'phrase',
    pos,
    ipa: record.ipa || primary.phonetic || '',
    cefr: phraseCefr,
    vi_context: '',
    en_def: primary.definition || '',
    options: ranked.map(o => (o.cefr ? o : { ...o, cefr: phraseCefr })),
    cambridgeUrl: buildCambridgeUrl(matchedKey),
  }
}

async function resolveWordFromShards(termKey, lemmaMap, { baseUrl, fetchImpl }) {
  if (!termKey || !/[a-z]/u.test(termKey)) return null

  const rawMapped =
    !FUNCTION_WORD_GUARD.has(termKey) && typeof lemmaMap[termKey] === 'string'
      ? lemmaMap[termKey]
      : ''
  // Guard against backwards lemma entries like "decide" -> "decided"
  // Some participles point to another participle instead of their base verb.
  const verbBase = termKey.endsWith('ed') && rawMapped.endsWith('ing') &&
    suffixLemmaCandidates(termKey).find(base => lemmaMap[base + 's'] === base)
  const mappedLemma = verbBase || (
    rawMapped && !(rawMapped.length > termKey.length && rawMapped.startsWith(termKey) && /^(?:d|ed|s|es|ing)$/.test(rawMapped.slice(termKey.length)))
      ? rawMapped
      : '')
  const exactShard = await loadDictionaryShard(shardKeyFor(termKey), { baseUrl, fetchImpl })
  const exactRec = exactShard[termKey] || null

  let lemmaRec = null
  let resolvedLemma = termKey

  if (mappedLemma && mappedLemma !== termKey) {
    const lemmaShard = await loadDictionaryShard(shardKeyFor(mappedLemma), { baseUrl, fetchImpl })
    lemmaRec = lemmaShard[mappedLemma] || null
  }

  const options = []
  let ipa = ''

  if (exactRec) {
    const exactOptions = formatShardRecord(termKey, exactRec, termKey)
    const isIngNoun = termKey.endsWith('ing') && exactOptions.some(o => normalizePosCategory(o.partOfSpeech) === 'noun')
    const isComparativeOrSuperlative = termKey === 'better' || termKey === 'best' || termKey === 'worse' || termKey === 'worst'
    if (lemmaRec && !isIngNoun && !isComparativeOrSuperlative) {
      // Inflected word (e.g. makes -> make, foundations -> foundation, contributed -> contribute):
      // always resolve headword & IPA to the canonical base lemma; never leak inflected IPA onto base lemma.
      resolvedLemma = mappedLemma
      ipa = lemmaRec.ipa || exactRec.ipa || ''
      const lemmaOptions = formatShardRecord(mappedLemma, lemmaRec, mappedLemma)
      const lemmaCefr = String(lemmaRec.c || '').trim().toUpperCase()
      const inflectedAsLemma = exactOptions.map(o => {
        const isPartAdj =
          (termKey.endsWith('ed') || termKey.endsWith('ing') || termKey === 'known') &&
          normalizePosCategory(o.partOfSpeech) === 'adj'
        // A form with its own learner entry ("arms", "leaves") is a word of its own, except as a verb.
        return isPartAdj || (o.cues && normalizePosCategory(o.partOfSpeech) !== 'verb')
          ? { ...o, cefr: o.cefr || lemmaCefr }
          : { ...o, fromLemma: mappedLemma, phonetic: lemmaRec.ipa || o.phonetic, cefr: o.cefr || lemmaCefr }
      })
      options.push(...lemmaOptions, ...inflectedAsLemma)
    } else {
      ipa = exactRec.ipa || ''
      const lemmaCefr = String(lemmaRec?.c || '').trim().toUpperCase()
      options.push(
        ...exactOptions.map(o =>
          lemmaRec && normalizePosCategory(o.partOfSpeech) === 'verb'
            ? { ...o, fromLemma: mappedLemma, phonetic: lemmaRec.ipa || o.phonetic, cefr: o.cefr || lemmaCefr }
            : o
        )
      )
      // A learner entry for "better" says it all; "good" would only confuse.
      if (lemmaRec && !(isComparativeOrSuperlative && exactRec.m?.some(m => m.k))) {
        // "relaxing" must not be shown with the sound of "relax": no IPA is better than a wrong one.
        const lemmaOptions = formatShardRecord(mappedLemma, lemmaRec, mappedLemma)
        options.push(
          ...(isIngNoun
            ? lemmaOptions.filter(o => normalizePosCategory(o.partOfSpeech) !== 'noun')
            : lemmaOptions)
        )
      }
    }
  } else if (lemmaRec) {
    resolvedLemma = mappedLemma
    ipa = lemmaRec.ipa || ''
    options.push(...formatShardRecord(mappedLemma, lemmaRec, mappedLemma))
  } else {
    const suffixCandidates = suffixLemmaCandidates(termKey)
    for (const candidate of suffixCandidates) {
      const candShard = await loadDictionaryShard(shardKeyFor(candidate), { baseUrl, fetchImpl })
      if (candShard[candidate]) {
        resolvedLemma = candidate
        ipa = candShard[candidate].ipa || ''
        options.push(...formatShardRecord(candidate, candShard[candidate], candidate))
        break
      }
      const chained = lemmaMap[candidate]
      if (chained) {
        const chainedShard = await loadDictionaryShard(shardKeyFor(chained), { baseUrl, fetchImpl })
        if (chainedShard[chained]) {
          resolvedLemma = chained
          ipa = chainedShard[chained].ipa || ''
          options.push(...formatShardRecord(chained, chainedShard[chained], chained))
          break
        }
      }
    }
  }

  if (!options.length) return null
  return { resolvedLemma, ipa, options }
}

async function inspectNeighborPos(word, lemmaMap, { baseUrl, fetchImpl }) {
  if (!word || FUNCTION_STOP_WORDS.has(word) || !/[a-z]/u.test(word)) {
    return { isNoun: false, isVerb: false, isAdj: false }
  }
  const hit = await resolveWordFromShards(word, lemmaMap, { baseUrl, fetchImpl })
  if (!hit || !hit.options.length) return { isNoun: false, isVerb: false, isAdj: false }

  const topPos = normalizePosCategory(hit.options[0].partOfSpeech)
  const hasNoun = hit.options.some(o => normalizePosCategory(o.partOfSpeech) === 'noun')
  const hasVerb = hit.options.some(o => normalizePosCategory(o.partOfSpeech) === 'verb')
  const hasAdj = hit.options.some(o => normalizePosCategory(o.partOfSpeech) === 'adj')

  const isInflectedVerbForm = word.endsWith('ed') && hasVerb
  const isIngModifier = word.endsWith('ing') && hasAdj

  return {
    isProper: topPos === 'proper noun',
    isNoun:
      !isInflectedVerbForm &&
      !isIngModifier &&
      (topPos === 'noun' || (hasNoun && topPos !== 'verb' && topPos !== 'adv' && topPos !== 'prep')),
    isVerb: topPos === 'verb' || (hasVerb && /(?:s|ed|ing)$/u.test(word)),
    isAdj: topPos === 'adj' || (hasAdj && topPos !== 'verb' && topPos !== 'noun'),
  }
}

/**
 * Full multi-tier dictionary lookup ($0 runtime).
 * 1. Tier 1: article glossary (0ms).
 * 2. Tier 1.5: static multi-word phrase dictionary (/dict/phrases.json).
 * 3. Tier 2: static sharded dictionary + possessives + lemmatization + hyphenated compounds
 *    + context-aware POS re-ranking (preserving all senses in commonality order).
 * 4. Offline fallback / clean missing state with Cambridge Dictionary link.
 */
// "read" is written the same in the past but said /ɹɛd/. Only clear past cues count.
function isPastRead(sentence, ctx) {
  if (['he', 'she', 'it', 'have', 'has', 'had', 'was', 'were', 'been', 'is', 'are', 'be', 'being'].includes(ctx.prevWord)) return true
  return /\b(?:yesterday|ago|last (?:year|week|month|night)|in 1\d{3})\b/i.test(String(sentence || ''))
}

// Case matters: mg is a unit, Mg is an element, MG can be a car.
const metricUnits = new Map([
  ['mg', 'milligram'], ['kg', 'kilogram'], ['km', 'kilometre'],
  ['cm', 'centimetre'], ['mm', 'millimetre'],
])

export async function lookupDictionaryTerm(
  term,
  {
    sentence = '',
    prevWord = '',
    nextWord = '',
    isSentenceStart = undefined,
    glossary = null,
    glossaryEntry = null,
    phraseMap = null,
    offlineFallback = null,
    baseUrl = defaultBaseUrl(),
    fetchImpl = fetch,
  } = {}
) {
  const rawSurface = String(term || '').trim()

  // Tier 1: instant 0ms contextual glossary match
  const tier1 = resolveTier1Glossary(rawSurface, glossary, glossaryEntry)
  if (tier1) return tier1

  // Tier 1.5 fast path: direct static phrase entry attached by tokenizer
  if (glossaryEntry?.isStaticPhrase) {
    const directPhrase = resolveStaticPhrase(rawSurface, phraseMap, null, glossaryEntry, sentence)
    if (directPhrase) return directPhrase
  }

  const normalizedKeepApostrophe = normalizeLookupTerm(rawSurface, { stripPossessive: false })
  const unit = metricUnits.get(rawSurface)
  const normalized = rawSurface === 'Mg' ? 'magnesium'
    : unit && new RegExp(`\\d\\s*${rawSurface}\\b`).test(sentence) ? unit
      : normalizeLookupTerm(rawSurface, { stripPossessive: true })

  if (!normalized || !/[a-z]/u.test(normalized)) {
    return {
      tier: 0,
      found: false,
      surface: rawSurface,
      lemma: '',
      type: 'word',
      pos: '',
      ipa: '',
      cefr: '',
      vi_context: '',
      en_def: '',
      options: [],
      cambridgeUrl: buildCambridgeUrl(rawSurface),
    }
  }

  const lemmaMap = await loadLemmaMap({ baseUrl, fetchImpl })

  // Tier 1.25: curated learner lexicon (/dict/learner-lexicon.json, optional)
  if (!normalizedKeepApostrophe.includes(' ')) {
    const learnerLexicon = await loadLearnerLexicon({ baseUrl, fetchImpl })
    if (learnerLexicon && Object.keys(learnerLexicon).length > 0) {
      const candidates = [normalized]
      const mapped = lemmaMap?.[normalized]
      if (mapped && !candidates.includes(mapped)) candidates.push(mapped)
      for (const cand of suffixLemmaCandidates(normalized)) {
        if (!candidates.includes(cand)) candidates.push(cand)
      }
      for (const cand of candidates) {
        const entry = learnerLexicon[cand]
        const rawOptions = Array.isArray(entry?.senses)
          ? entry.senses
          : Array.isArray(entry?.options)
            ? entry.options
            : entry?.en_def || entry?.definition
              ? [{ partOfSpeech: entry.pos || entry.partOfSpeech || '', definition: entry.en_def || entry.definition, example: entry.example || '' }]
              : []
        if (rawOptions.length) {
          const ordered = rerankSensesByContext(rawOptions, {
            rawSurface,
            sentence,
            prevWord,
            nextWord,
            isSentenceStart,
          })
          const primary = ordered[0]
          return {
            tier: 1.25,
            source: 'learner-lexicon',
            found: true,
            surface: rawSurface,
            lemma: String(entry.lemma || cand).trim(),
            type: 'word',
            pos: String(primary.partOfSpeech || entry.pos || '').trim(),
            ipa: String(entry.ipa || '').trim(),
            cefr: String(entry.cefr || lookupCefr(cand) || '').trim(),
            vi_context: '',
            en_def: String(primary.definition || '').trim(),
            options: ordered.map(opt => ({
              partOfSpeech: String(opt.partOfSpeech || '').trim(),
              definition: String(opt.definition || '').trim(),
              example: String(opt.example || '').trim(),
            })),
            cambridgeUrl: buildCambridgeUrl(entry.lemma || cand),
          }
        }
      }
    }
  }

  // Tier 1.5: multi-word phrase lookup
  if (normalizedKeepApostrophe.includes(' ')) {
    const activePhrases = phraseMap || (await loadPhraseMap({ baseUrl, fetchImpl }))
    const phraseResult = resolveStaticPhrase(
      rawSurface,
      activePhrases,
      lemmaMap,
      null,
      sentence
    )
    if (phraseResult) return phraseResult
  }

  // Tier 2: single-word shard lookup
  let resolved = null
  if (normalizedKeepApostrophe !== normalized && normalizedKeepApostrophe.includes("'")) {
    resolved = await resolveWordFromShards(normalizedKeepApostrophe, lemmaMap, { baseUrl, fetchImpl })
  }
  if (!resolved) {
    resolved = await resolveWordFromShards(normalized, lemmaMap, { baseUrl, fetchImpl })
  }

  // Hyphenated compound fallback
  if (!resolved && normalized.includes('-')) {
    const closed = normalized.replace(/-/gu, '')
    if (closed.length >= 3) {
      resolved = await resolveWordFromShards(closed, lemmaMap, { baseUrl, fetchImpl })
    }
    if (!resolved) {
      const parts = normalized
        .split('-')
        .map(p => p.trim())
        .filter(p => p.length >= 2 && /[a-z]/u.test(p) && !COMPOUND_SKIP_PARTS.has(p))
      const uniqueParts = [...new Set(parts)]
      const componentOptions = []
      let matchedMeaningfulPart = false

      for (const part of uniqueParts) {
        const partHit = await resolveWordFromShards(part, lemmaMap, { baseUrl, fetchImpl })
        if (!partHit || !partHit.options.length) continue
        if (part.length >= 3) matchedMeaningfulPart = true
        const best = partHit.options[0]
        if (best?.definition) {
          componentOptions.push({
            definition: `${partHit.resolvedLemma}: ${best.definition}`,
            en_def: `${partHit.resolvedLemma}: ${best.definition}`,
            vi_context: '',
            example: '',
            partOfSpeech: best.partOfSpeech || '',
            phonetic: '',
            fromLemma: normalized,
            source: 'Compound Parts',
          })
        }
      }

      if (matchedMeaningfulPart && componentOptions.length) {
        return {
          tier: 2,
          found: true,
          surface: rawSurface || normalized,
          lemma: normalized,
          type: 'word',
          pos: 'compound',
          ipa: '',
          cefr: '',
          vi_context: '',
          en_def: componentOptions[0].definition,
          options: componentOptions,
          cambridgeUrl: buildCambridgeUrl(normalized),
        }
      }
    }
  }

  if (resolved && resolved.options.length) {
    resolved.options = withoutObscureNames(resolved.options, rawSurface, sentence)
    const usage = await loadDictionaryShard('usage-examples', {baseUrl, fetchImpl})
    const notes = usage[resolved.resolvedLemma]
    if (Array.isArray(notes) && !STRICT_FUNCTION_POS_WORDS.has(normalized)) {
      const base = resolved.options
      const ranks = new Map()
      for (const note of notes) {
        if (!Array.isArray(note) || note.length !== 3 || !note.every(v => typeof v === 'string')) continue
        const [pos,definition,example] = note
        if (/^This short (?:entry|section)\b/i.test(definition)) continue
        const samePos = base.filter(o => o.partOfSpeech === pos && o.fromLemma === resolved.resolvedLemma)
        if (!samePos.length) continue
        const learnerRank = ranks.get(pos) || 0
        ranks.set(pos, learnerRank+1)
        const hit = samePos.find(o => o.definition === definition)
        if (hit) Object.assign(hit, {example,learnerRank})
        else base.push({...samePos[0],definition,en_def:definition,example,learnerRank,cues:undefined})
      }
    }
    const ctx = extractSentenceContext(sentence, rawSurface, {
      prevWord,
      nextWord,
      isSentenceStart,
    })

    // Only check neighbor POS in cached shards when the word actually has multiple POS
    const posSet = new Set(resolved.options.map(o => normalizePosCategory(o.partOfSpeech)))
    let nextWordIsNoun = false
    const nextWordIsVerb = normalized === 'to' && (await inspectNeighborPos(ctx.nextWord, lemmaMap, { baseUrl, fetchImpl })).isVerb
    let prevWordIsVerb = false
    let prevWordIsAdj = false
    let prevWordIsNoun = false

    if (posSet.size > 1) {
      if (
        ctx.nextWord &&
        (DETERMINERS.has(ctx.prevWord) ||
          DETERMINERS.has(ctx.prevPrevWord) ||
          (posSet.has('noun') && /^[A-Z]/u.test(ctx.matchedSurface || rawSurface) && !ctx.isSentenceStart) ||
          posSet.has('adj'))
      ) {
        const nextInfo = await inspectNeighborPos(ctx.nextWord, lemmaMap, { baseUrl, fetchImpl })
        nextWordIsNoun = nextInfo.isNoun ||
          (nextInfo.isProper && ['in','from','across'].includes(ctx.prevWord)) ||
          (nextInfo.isAdj && DETERMINERS.has(ctx.prevWord) && posSet.has('adj')) ||
          (normalizePosCategory(resolved.options[0].partOfSpeech) === 'adj' && ctx.nextWord.endsWith('s'))
      }
      if (
        ctx.prevWord &&
        !DETERMINERS.has(ctx.prevWord) &&
        (posSet.has('adv') || (posSet.has('noun') && (posSet.has('verb') || posSet.has('adj'))) || (posSet.has('verb') && normalized.endsWith('ed')))
      ) {
        const prevInfo = await inspectNeighborPos(ctx.prevWord, lemmaMap, { baseUrl, fetchImpl })
        prevWordIsVerb = prevInfo.isVerb
        prevWordIsAdj = prevInfo.isAdj
        prevWordIsNoun = prevInfo.isNoun
      }
    }

    const ranked = rerankSensesByContext(resolved.options, {
      rawSurface: ctx.matchedSurface || rawSurface,
      normalized,
      resolvedLemma: resolved.resolvedLemma,
      sentence,
      prevWord: ctx.prevWord,
      prevPrevWord: ctx.prevPrevWord,
      nextWord: ctx.nextWord,
      isSentenceStart: ctx.isSentenceStart,
      nextWordIsNoun,
      nextWordIsVerb,
      prevWordIsVerb,
      prevWordIsAdj,
      prevWordIsNoun,
    })

    const primary = ranked[0]
    const resolvedLemmaOut = primary.fromLemma || resolved.resolvedLemma
    if (normalized === 'read' && isPastRead(sentence, ctx)) {
      for (const opt of ranked) if (normalizePosCategory(opt.partOfSpeech) === 'verb') opt.phonetic = '/ɹɛd/'
    }
    const resolvedCefr = lookupCefr(resolvedLemmaOut, lemmaMap, primary.cefr || resolved.cefr || '')
      || lookupCefr(normalized, lemmaMap, '')
    return {
      tier: 2,
      found: true,
      surface: rawSurface || normalized,
      lemma: resolvedLemmaOut,
      type: 'word',
      pos: primary.partOfSpeech || '',
      ipa: primary.phonetic || resolved.ipa,
      cefr: resolvedCefr,
      vi_context: '',
      en_def: primary.definition || '',
      options: ranked.map(o => (o.cefr ? o : { ...o, cefr: resolvedCefr })),
      cambridgeUrl: buildCambridgeUrl(resolvedLemmaOut),
    }
  }

  // Optional built-in offline dictionary fallback for core words if shards unavailable
  const mappedLemma = typeof lemmaMap[normalized] === 'string' ? lemmaMap[normalized] : ''
  const fallbackText = typeof offlineFallback === 'function' ? offlineFallback(normalized) : ''
  if (fallbackText) {
    return {
      tier: 2,
      found: true,
      surface: rawSurface || normalized,
      lemma: mappedLemma || normalized,
      type: 'word',
      pos: '',
      ipa: '',
      cefr: '',
      vi_context: '',
      en_def: fallbackText,
      options: [
        {
          definition: fallbackText,
          en_def: fallbackText,
          vi_context: '',
          example: '',
          partOfSpeech: '',
          phonetic: '',
          source: 'Offline Dictionary',
        },
      ],
      cambridgeUrl: buildCambridgeUrl(mappedLemma || normalized),
    }
  }

  if (looksLikeName(rawSurface, sentence)) {
    const definition = 'The name of a person or a place.'
    return {
      tier: 2,
      found: true,
      nameOnly: true,
      surface: rawSurface,
      lemma: rawSurface.replace(/['’]s?$/u, ''),
      type: 'word',
      pos: 'proper noun',
      ipa: '',
      cefr: '',
      vi_context: '',
      en_def: definition,
      options: [{ definition, en_def: definition, vi_context: '', example: '', partOfSpeech: 'proper noun', phonetic: '', source: 'Offline Dictionary' }],
      cambridgeUrl: buildCambridgeUrl(normalized),
    }
  }

  return {
    tier: 0,
    found: false,
    surface: rawSurface || normalized,
    lemma: mappedLemma || normalized,
    type: 'word',
    pos: '',
    ipa: '',
    cefr: '',
    vi_context: '',
    en_def: '',
    options: [],
    cambridgeUrl: buildCambridgeUrl(mappedLemma || normalized),
  }
}
