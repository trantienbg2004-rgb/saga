import { tokenizeWithGlossary, storyPhraseEntries } from '../utils/dictionaryTokenizer.js'
import { safeLocalStorage } from './safeStorage.js'

// SAGA 2-Tier Static Dictionary Engine (Tier 1: 0ms build-time contextual glossary,
// Tier 2: lemmatized fallback with 500-entry localStorage LRU cache).

const DEFAULT_CACHE_KEY = 'sagaDictCacheV2'
const DEFAULT_MAX_ENTRIES = 500

export function normalizeToken(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[’‘]/gu, "'")
    .replace(/[–—]/gu, '-')
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/gu, '')
    .replace(/'s$/u, '')
    .replace(/'$/u, '')
    .replace(/\s+/gu, ' ')
}

function normalizeDefKey(value) {
  return String(value || '').replace(/\s+/gu, ' ').trim().toLowerCase()
}

const IRREGULAR_LEMMAS_SHORT = {
  went: 'go', gone: 'go', saw: 'see', seen: 'see', ran: 'run', took: 'take', taken: 'take',
  gave: 'give', given: 'give', wrote: 'write', written: 'write', spoke: 'speak', spoken: 'speak',
  broke: 'break', broken: 'break', began: 'begin', begun: 'begin', bought: 'buy', brought: 'bring',
  thought: 'think', taught: 'teach', caught: 'catch', fought: 'fight', found: 'find', held: 'hold',
  kept: 'keep', left: 'leave', lost: 'lose', made: 'make', meant: 'mean', met: 'meet', paid: 'pay',
  said: 'say', sent: 'send', spent: 'spend', stood: 'stand', told: 'tell', understood: 'understand',
  won: 'win', knew: 'know', known: 'know', grew: 'grow', grown: 'grow', drew: 'draw', drawn: 'draw',
  flew: 'fly', flown: 'fly', drove: 'drive', driven: 'drive', chose: 'choose', chosen: 'choose',
  fell: 'fall', fallen: 'fall', felt: 'feel', heard: 'hear', built: 'build', became: 'become',
  came: 'come', led: 'lead', lit: 'light', rose: 'rise', risen: 'rise', sank: 'sink', sunk: 'sink',
  shook: 'shake', shaken: 'shake', struck: 'strike', swore: 'swear', sworn: 'swear',
  tore: 'tear', torn: 'tear', wore: 'wear', worn: 'wear', withdrew: 'withdraw', withdrawn: 'withdraw',
  dealt: 'deal', sped: 'speed', laid: 'lay', children: 'child', men: 'man', women: 'woman',
  feet: 'foot', teeth: 'tooth', geese: 'goose', mice: 'mouse', criteria: 'criterion',
  phenomena: 'phenomenon', analyses: 'analysis', crises: 'crisis', better: 'good', best: 'good',
  worse: 'bad', worst: 'bad',
}

export function lemmatizeCandidates(rawToken) {
  const token = normalizeToken(rawToken)
  if (!token) return []
  const out = []
  const add = cand => {
    if (cand && cand.length >= 2 && cand !== token && !out.includes(cand)) out.push(cand)
  }
  if (IRREGULAR_LEMMAS_SHORT[token]) add(IRREGULAR_LEMMAS_SHORT[token])

  // -ies -> -y (cities -> city, carries -> carry)
  if (token.length > 4 && token.endsWith('ies')) {
    add(token.slice(0, -3) + 'y')
  }
  // -ied -> -y (carried -> carry, studied -> study)
  if (token.length > 4 && token.endsWith('ied')) {
    add(token.slice(0, -3) + 'y')
  }
  // -ier / -iest -> -y (happier -> happy, heaviest -> heavy)
  if (token.length > 4 && token.endsWith('ier')) {
    add(token.slice(0, -3) + 'y')
  }
  if (token.length > 5 && token.endsWith('iest')) {
    add(token.slice(0, -4) + 'y')
  }
  // -ed (stopped -> stop, deployed -> deploy, moved -> move)
  if (token.length > 3 && token.endsWith('ed')) {
    const stem = token.slice(0, -2)
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2] && /[bcdfghjklmnpqrstvwxz]/.test(stem[stem.length - 1])) {
      add(stem.slice(0, -1))
    }
    add(stem)
    add(stem + 'e')
  }
  // -ing (running -> run, deploying -> deploy, making -> make, dying -> die)
  if (token.length > 4 && token.endsWith('ing')) {
    const stem = token.slice(0, -3)
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2] && /[bcdfghjklmnpqrstvwxz]/.test(stem[stem.length - 1])) {
      add(stem.slice(0, -1))
    }
    if (token.endsWith('ying') && token.length > 4) {
      add(token.slice(0, -4) + 'ie')
    }
    add(stem)
    add(stem + 'e')
  }
  // -es / -s (casings -> casing, boxes -> box, watches -> watch)
  if (token.length > 3 && token.endsWith('es')) {
    add(token.slice(0, -2))
    add(token.slice(0, -1))
  } else if (token.length > 2 && token.endsWith('s') && !token.endsWith('ss')) {
    add(token.slice(0, -1))
  }
  // -ly (rapidly -> rapid, easily -> easy, probably -> probable)
  if (token.length > 4 && token.endsWith('ly')) {
    if (token.endsWith('ily') && token.length > 4) add(token.slice(0, -3) + 'y')
    if (token.endsWith('bly') && token.length > 4) add(token.slice(0, -1) + 'e')
    add(token.slice(0, -2))
  }
  // -er / -est (bigger -> big, faster -> fast, larger -> large)
  if (token.length > 4 && token.endsWith('er')) {
    const stem = token.slice(0, -2)
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2] && /[bcdfghjklmnpqrstvwxz]/.test(stem[stem.length - 1])) {
      add(stem.slice(0, -1))
    }
    add(stem)
    add(stem + 'e')
  }
  if (token.length > 5 && token.endsWith('est')) {
    const stem = token.slice(0, -3)
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2] && /[bcdfghjklmnpqrstvwxz]/.test(stem[stem.length - 1])) {
      add(stem.slice(0, -1))
    }
    add(stem)
    add(stem + 'e')
  }

  return out
}

function buildGlossaryLookupMap(glossary) {
  if (!glossary) return null
  if (Array.isArray(glossary)) {
    if (!glossary.length) return null
    const map = Object.create(null)
    for (const item of glossary) {
      if (!item || typeof item !== 'object') continue
      const lemma = normalizeToken(item.lemma || item.surface)
      const en = String(item.en || item.en_def || item.definition || '').trim()
      if (!lemma || !en) continue
      const entry = {
        lemma,
        ipa: String(item.ipa || '').trim(),
        pos: String(item.pos || item.partOfSpeech || '').trim().toLowerCase(),
        cefr: String(item.cefr || '').trim().toUpperCase(),
        en,
        vi: String(item.vi || item.vi_context || '').trim(),
      }
      map[lemma] = entry
      const surf = normalizeToken(item.surface)
      if (surf && surf !== lemma && !map[surf]) map[surf] = entry
    }
    return Object.keys(map).length ? map : null
  }
  if (typeof glossary === 'object') {
    const keys = Object.keys(glossary)
    if (!keys.length) return null
    const map = Object.create(null)
    for (const rawKey of keys) {
      const item = glossary[rawKey]
      if (!item || typeof item !== 'object') continue
      const lemma = normalizeToken(item.lemma || rawKey)
      const en = String(item.en || item.en_def || item.definition || '').trim()
      if (!lemma || !en) continue
      map[lemma] = {
        lemma,
        ipa: String(item.ipa || '').trim(),
        pos: String(item.pos || item.partOfSpeech || '').trim().toLowerCase(),
        cefr: String(item.cefr || '').trim().toUpperCase(),
        en,
        vi: String(item.vi || item.vi_context || '').trim(),
      }
    }
    return Object.keys(map).length ? map : null
  }
  return null
}

export function formatDefinition(raw) {
  const clean = String(raw || '').replace(/\s+/gu, ' ').trim()
  if (!clean) return ''
  const cap = clean.replace(/^([^a-zA-Z]*)([a-z])/, (_, pre, ch) => `${pre}${ch.toUpperCase()}`)
  return /[.!?]$/.test(cap) ? cap : `${cap}.`
}

/**
 * Article glossaries sometimes store IPA without slashes, or cut short.
 * Wrap bare IPA; drop anything unbalanced so the static dictionary is used instead.
 */
export function normalizeGlossaryIpa(raw) {
  const ipa = String(raw || '').trim()
  if (!ipa) return ''
  if (/^\/[^/]+\/$/u.test(ipa)) return ipa
  return /[/[\]\\]/u.test(ipa) ? '' : `/${ipa}/`
}

const IPA_LEARNER_SYMBOLS = {
  ɹ: 'r', ɻ: 'r', ɫ: 'l', ʤ: 'dʒ', ʧ: 'tʃ', ɾ: 't', ɨ: 'ɪ', ᵻ: 'ɪ', ʉ: 'u', ɐ: 'ə', ɵ: 'ə', ε: 'ɛ', ı: 'i', ':': 'ː', "'": 'ˈ',
}

/** Dictionary records mix narrow phonetic notations; show the plain symbols that learner dictionaries use. */
export function learnerIpa(raw) {
  return String(raw || '')
    .normalize('NFD')
    .replace(/([lmnŋrɹ])[\u0329\u030d]/gu, 'ə$1') // syllabic consonant: /ˈbʌtn̩/ -> /ˈbʌtən/
    .replace(/əə/gu, 'ə')
    .replace(/(?![\u0303\u0327])\p{M}|[ʰʷʳʲʱˑ‿ˠˤ]/gu, '')
    .replace(/[ɹɻɫʤʧɾɨᵻʉɐɵεı:']/gu, ch => IPA_LEARNER_SYMBOLS[ch])
    .normalize('NFC')
}

// Guard against attaching a plural/inflected IPA (e.g. /ˈrɒkɪts/) to a singular lemma ("rocket").
export function sanitizeIpaForHeadword(ipa, headword) {
  const cleanIpa = learnerIpa(ipa).trim()
  const w = normalizeToken(headword)
  if (!cleanIpa || !w || w.includes(' ')) return cleanIpa
  const singularNoSibilant = !/(?:s|z|x|ce|se|xe|ze|ch|sh)$/u.test(w)
  if (singularNoSibilant && /(?:[ptkbdgmnlrvðŋ]z|[ptk]s)\/?$/u.test(cleanIpa)) {
    return ''
  }
  return cleanIpa
}

const DEF_STOP = new Set([
  'a', 'an', 'the', 'to', 'of', 'in', 'on', 'at', 'by', 'for', 'with', 'from', 'as', 'is', 'are',
  'was', 'were', 'be', 'been', 'being', 'or', 'and', 'that', 'which', 'who', 'someone', 'something',
  'person', 'thing', 'act', 'state', 'used', 'having', 'relating', 'especially', 'particular',
])

function defContentTokens(def, headword = '') {
  let s = String(def || '').toLowerCase().replace(/[^a-z0-9\s]/gu, ' ').replace(/\s+/gu, ' ').trim()
  const hw = normalizeToken(headword)
  if (hw) {
    s = s.replace(new RegExp(`^(?:a|an|the|to)\\s+${hw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+(?:is|are|means)?\\s*`, 'u'), '')
  }
  return new Set(s.split(' ').filter(t => t.length > 2 && !DEF_STOP.has(t)))
}

function isNearDuplicateDef(aDef, bDef, headword = '') {
  const aClean = String(aDef || '').toLowerCase().replace(/[^a-z0-9\s]/gu, '').replace(/\s+/gu, ' ').trim()
  const bClean = String(bDef || '').toLowerCase().replace(/[^a-z0-9\s]/gu, '').replace(/\s+/gu, ' ').trim()
  if (!aClean || !bClean) return false
  if (aClean === bClean) return true
  if (aClean.length >= 14 && bClean.length >= 14 && (aClean.includes(bClean) || bClean.includes(aClean))) return true
  const tokA = defContentTokens(aDef, headword)
  const tokB = defContentTokens(bDef, headword)
  if (!tokA.size || !tokB.size) return false
  let overlap = 0
  for (const t of tokA) if (tokB.has(t)) overlap += 1
  return overlap / Math.min(tokA.size, tokB.size) >= 0.5
}

const RARE_SENSE_RE = /\b(archaic|obsolete|dialect|in grammar|slang|heraldry|dated)\b/i

// Some legacy glosses contain a sentence from another story. Match the bad text too,
// so a valid article-specific sense of the same word still wins.
const legacyGlossFixes = new Map([
  ['subatomic', [/^A tiny thing smaller than an atom that has a negative charge/, 'Smaller than an atom, or relating to the parts of an atom.']],
  ['predator', [/^This smart skill/, 'An animal that hunts and eats other animals.']],
  ['routinely', [/^Animals often use/, 'Regularly, as part of what usually happens.']],
  ['mimesis', [/^Animals often use/, 'Looking or acting like something else, for example to avoid being seen.']],
  ['defensive', [/^These strong defensive/, 'Used to protect someone or something from an attack.']],
  ['framework', [/^(?:This agent checks|His teaching plan)/, 'A basic set of rules or ideas used to organize something.']],
  ['intricate', [/^This agent checks/, 'Made of many small parts that fit together in a complicated way.']],
  ['tang', [/^This part is called/, 'The part of a blade that fits inside the handle.']],
  ['prominence', [/^These hard rules/, 'The state of being important or well known.']],
  ['align', [/^This day was maybe/, 'To make things match or agree with each other.']],
  ['restrictive', [/^These hard rules/, 'Limiting what someone can do.']],
  ['pivotal', [/^This key change/, 'Important enough to change what happens next.']],
  ['proton', [/^A tiny thing that is much heavier/, 'A tiny part of the centre of an atom that has a positive electric charge.']],
  ['neutron', [/^A tiny thing that is much heavier/, 'A tiny part of the centre of an atom that has no electric charge.']],
  ['regulatory', [/^(?:These special rules|Medical workers say)/, 'Related to making or enforcing rules for an activity.']],
  ['stimulant', [/^Dried plants naturally/, 'A substance that makes your body or mind more active.']],
  ['alkaloid', [/^Dried plants naturally/, 'One of a group of natural chemicals that contain nitrogen and often affect the body.']],
  ['condemn', [/^Medical workers say/, 'To say strongly that something is wrong.']],
  ['nightshade', [/^These natural plants/, 'A plant in the same family as tomatoes, potatoes and tobacco.']],
  ['incorporate', [/^This team setup/, 'To include something as part of a larger whole.']],
  ['accelerate', [/^Working as a hard/, 'To move faster or make something move faster.']],
  ['swiftly', [/^Working as a hard/, 'Quickly.']],
  ['marsupial', [/^This fierce animal/, 'An animal whose young develop after birth, usually in a pouch on the mother.']],
  ['standing', [/^This change lets/, 'Kept ready for use all the time, even in peace.', 'adjective']],
  ['escalate', [/^This bad body/, 'To become more serious or intense.']],
])

/**
 * Tier 1 (0ms synchronous): Resolve a tapped token against story.glossary + story.inflections
 * with morphological lemmatization fallback.
 */
export function resolveTier1Contextual(rawToken, story) {
  const token = normalizeToken(rawToken)
  if (!token || !story) return null

  // Check story.phrases first when token is a multi-word phrase
  if (token.includes(' ')) {
    const phraseHit = resolveTier1Phrase(rawToken, story)
    if (phraseHit) return phraseHit
  }

  const map = buildGlossaryLookupMap(story.glossary)
  if (!map) return null

  const formatHit = hit => {
    const fix = legacyGlossFixes.get(hit.lemma)
    if (fix?.[0].test(hit.en)) hit = { ...hit, en: fix[1], pos: fix[2] || hit.pos, vi: '' }
    const cleanEn = formatDefinition(hit.en)
    const cleanIpa = sanitizeIpaForHeadword(normalizeGlossaryIpa(hit.ipa), hit.lemma)
    return {
      tier: 1,
      contextual: true,
      isPhrase: hit.lemma.includes(' '),
      surface: String(rawToken || token).trim(),
      lemma: hit.lemma,
      ipa: cleanIpa,
      pos: hit.pos,
      cefr: hit.cefr,
      en: cleanEn,
      en_def: cleanEn,
      vi: hit.vi,
      options: [
        {
          definition: cleanEn,
          en_def: cleanEn,
          vi: hit.vi,
          partOfSpeech: hit.pos,
          phonetic: cleanIpa,
          cefr: hit.cefr,
          contextual: true,
          example: '',
        },
      ],
    }
  }

  // 1. Direct match
  if (map[token]) return formatHit(map[token])

  // 2. Explicit inflections map
  const inf = story.inflections
  if (inf && typeof inf === 'object') {
    const mapped = normalizeToken(inf[token])
    if (mapped && map[mapped]) return formatHit(map[mapped])
  }

  // 3. Built-in morphological lemmatizer
  for (const candidate of lemmatizeCandidates(token)) {
    if (map[candidate]) return formatHit(map[candidate])
  }

  return null
}

/**
 * Tier 1 Phrase resolver against story.phrases array.
 */
export function resolveTier1Phrase(rawPhrase, story) {
  const key = normalizeToken(rawPhrase)
  if (!key || !Array.isArray(story?.phrases) || !story.phrases.length) return null
  for (const item of story.phrases) {
    if (!item || typeof item !== 'object') continue
    const base = normalizeToken(item.phrase || item.lemma)
    const variants = Array.isArray(item.variants) ? item.variants.map(normalizeToken) : []
    if (base === key || variants.includes(key)) {
      const cleanEn = formatDefinition(item.en || item.en_def || item.definition)
      if (!cleanEn) continue
      const pos = String(item.pos || 'phrase').trim().toLowerCase()
      const cefr = String(item.cefr || '').trim().toUpperCase()
      const vi = String(item.vi || '').trim()
      return {
        tier: 1,
        contextual: true,
        isPhrase: true,
        surface: String(rawPhrase || base).trim(),
        lemma: base,
        ipa: '',
        pos,
        cefr,
        en: cleanEn,
        en_def: cleanEn,
        vi,
        options: [
          {
            definition: cleanEn,
            en_def: cleanEn,
            vi,
            partOfSpeech: pos,
            phonetic: '',
            cefr,
            contextual: true,
            example: '',
          },
        ],
      }
    }
  }
  return null
}

/**
 * Longest-match-first (4 -> 3 -> 2 words) phrase detector around a tapped word in a sentence.
 * Checks story.phrases (Tier 1) then staticPhrases (Tier 2).
 */
export function detectPhraseAroundTap(sentence, tappedWord, { storyPhrases, staticPhrases, lemmaMap, offset } = {}) {
  const entries = storyPhraseEntries(storyPhrases)
  const tapped = normalizeToken(tappedWord)
  let start = 0
  for (const token of tokenizeWithGlossary(sentence, entries, staticPhrases, lemmaMap)) {
    const end = start + token.text.length
    const atTap = offset == null || (offset >= start && offset < end)
    if (atTap && token.lookupKey.includes(' ') && normalizeToken(token.text).split(/\s+/).includes(tapped)) {
      return { phrase: token.lookupKey, surface: token.entry.surface, tier: token.kind === 'glossary' ? 1 : 2, entry: token.entry }
    }
    start = end
  }
  return null
}

/**
 * Merge a Tier 1 contextual entry (first) with semantically deduplicated Tier 2 fallback definitions.
 * Caps at top 4 sharpest distinct meanings and demotes archaic/rare/grammar-meta senses.
 */
export function mergeDictionarySenses(tier1Entry, tier2Result, { maxSenses = 4 } = {}) {
  // Story glosses are lemma-wide; a noun gloss cannot explain a finite verb in this sentence.
  const primary = tier2Result?.options?.[0]
  if (tier1Entry?.pos === 'noun' && !tier1Entry.isPhrase && primary?.grammaticalPos === 'verb' &&
      normalizeToken(tier1Entry.lemma) === normalizeToken(tier2Result.lemma)) tier1Entry = null
  const headword = tier1Entry?.lemma || tier2Result?.lemma || tier1Entry?.surface || tier2Result?.surface || ''
  const cleanIpa = sanitizeIpaForHeadword(tier1Entry?.ipa || tier2Result?.ipa || '', headword)
  const options = []

  if (tier1Entry && tier1Entry.en) {
    const cleanEn = formatDefinition(tier1Entry.en)
    options.push({
      definition: cleanEn,
      en_def: cleanEn,
      vi: tier1Entry.vi || '',
      partOfSpeech: tier1Entry.pos || '',
      phonetic: sanitizeIpaForHeadword(tier1Entry.ipa || cleanIpa, headword),
      cefr: tier1Entry.cefr || '',
      contextual: true,
      example: '',
    })
  }

  const rawTier2 = Array.isArray(tier2Result?.options) ? tier2Result.options : []
  const surfaceNorm = normalizeToken(tier1Entry?.surface || tier2Result?.surface || headword)
  const hasOwnIngNoun = surfaceNorm.endsWith('ing') && (
    (tier1Entry && String(tier1Entry.pos || '').toLowerCase() === 'noun' && normalizeToken(tier1Entry.lemma || '') === surfaceNorm) ||
    rawTier2.some(o => normalizeToken(o?.fromLemma || '') === surfaceNorm && String(o?.partOfSpeech || o?.pos || '').toLowerCase() === 'noun')
  )
  const filteredTier2 = hasOwnIngNoun
    ? rawTier2.filter(o => {
        const srcLemma = normalizeToken(o?.fromLemma || '')
        const pos = String(o?.partOfSpeech || o?.pos || '').toLowerCase()
        if (srcLemma && srcLemma !== surfaceNorm && pos === 'noun') return false
        return true
      })
    : rawTier2
  // Rank everyday senses ahead of archaic/rare/grammar-meta senses while keeping relative order.
  const rankedTier2 = [...filteredTier2].sort((a, b) => {
    const aRare = RARE_SENSE_RE.test(a?.en_def || a?.definition || '') ? 1 : 0
    const bRare = RARE_SENSE_RE.test(b?.en_def || b?.definition || '') ? 1 : 0
    return aRare - bRare
  })

  for (const opt of rankedTier2) {
    if (options.length >= maxSenses) break
    const def = formatDefinition(opt?.en_def || opt?.definition || '')
    if (!def) continue
    if (options.some(existing => normalizeDefKey(existing.definition) === normalizeDefKey(def) || isNearDuplicateDef(existing.definition, def, headword))) {
      continue
    }
    options.push({
      definition: def,
      en_def: def,
      vi: String(opt?.vi || '').trim(),
      partOfSpeech: String(opt?.partOfSpeech || opt?.pos || tier2Result?.pos || '').trim().toLowerCase(),
      phonetic: sanitizeIpaForHeadword(opt?.phonetic || cleanIpa, headword),
      cefr: String(opt?.cefr || '').trim().toUpperCase(),
      contextual: false,
      example: String(opt?.example || '').trim(),
    })
  }

  return {
    tier: tier1Entry ? 1 : (tier2Result?.tier ?? 2),
    isPhrase: Boolean(tier1Entry?.isPhrase || tier2Result?.isPhrase || headword.includes(' ')),
    surface: tier1Entry?.surface || tier2Result?.surface || '',
    lemma: tier1Entry?.lemma || tier2Result?.lemma || '',
    ipa: cleanIpa,
    pos: tier1Entry?.pos || tier2Result?.pos || '',
    cefr: tier1Entry?.cefr || tier2Result?.cefr || '',
    en_def: tier1Entry?.en ? formatDefinition(tier1Entry.en) : (options[0]?.definition || ''),
    vi: tier1Entry?.vi || '',
    options,
  }
}

/**
 * Persistent LRU cache (default 500 entries) backed by localStorage with safe fallback.
 */
export function createDictionaryCache({
  storage = safeLocalStorage(),
  maxEntries = DEFAULT_MAX_ENTRIES,
  key = DEFAULT_CACHE_KEY,
} = {}) {
  const mem = new Map()
  let hydrated = false

  const hydrate = () => {
    if (hydrated) return
    hydrated = true
    if (!storage) return
    try {
      const raw = storage.getItem(key)
      if (!raw) return
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        for (const pair of parsed) {
          if (Array.isArray(pair) && typeof pair[0] === 'string' && pair[1] && typeof pair[1] === 'object') {
            mem.set(pair[0], pair[1])
          }
        }
      }
    } catch {
      // Ignore malformed cache or private-mode storage errors
    }
  }

  const persist = () => {
    if (!storage) return
    try {
      storage.setItem(key, JSON.stringify([...mem.entries()]))
    } catch {
      // Ignore quota / private-mode storage errors
    }
  }

  return {
    get(rawTerm) {
      hydrate()
      const k = normalizeToken(rawTerm)
      if (!k || !mem.has(k)) return null
      const val = mem.get(k)
      // Refresh LRU order
      mem.delete(k)
      mem.set(k, val)
      return val
    },
    set(rawTerm, value) {
      hydrate()
      const k = normalizeToken(rawTerm)
      if (!k || !value || typeof value !== 'object') return
      if (mem.has(k)) mem.delete(k)
      mem.set(k, value)
      while (mem.size > maxEntries) {
        const oldest = mem.keys().next().value
        mem.delete(oldest)
      }
      persist()
    },
    size() {
      hydrate()
      return mem.size
    },
    clear() {
      mem.clear()
      hydrated = true
      if (storage) {
        try { storage.removeItem(key) } catch { /* ignore */ }
      }
    },
  }
}
