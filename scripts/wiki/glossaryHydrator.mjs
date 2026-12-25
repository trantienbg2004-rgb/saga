/**
 * Zero-AI Tier 1 Glossary Hydrator for SAGA Wiki.
 * Resolves C1+/OOV lemmas deterministically from engineCache + public/dict/
 * using only definitions whose words fall within A1-B1, leaving only true
 * missing/unlisted entries for a tiny micro-delta LLM prompt.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { clearDictionaryCache, lookupDictionaryTerm } from '../../src/services/dictionaryService.js'
import { validateStoryGlossaryTier1 } from './cefrProfiler.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const LEVELS = ['A1-A2', 'B1-B2', 'C1-C2']
const STOP_WORDS = new Set([
  'about', 'after', 'again', 'also', 'always', 'among', 'another', 'around', 'because', 'before',
  'being', 'between', 'could', 'during', 'every', 'first', 'found', 'from', 'great', 'have',
  'into', 'just', 'kind', 'large', 'like', 'long', 'made', 'make', 'many', 'more', 'most',
  'much', 'never', 'often', 'only', 'other', 'over', 'part', 'people', 'person', 'place',
  'same', 'several', 'should', 'small', 'some', 'someone', 'something', 'state', 'still',
  'such', 'take', 'than', 'that', 'their', 'them', 'then', 'there', 'these', 'they', 'thing',
  'things', 'this', 'those', 'through', 'time', 'under', 'used', 'using', 'very', 'well',
  'were', 'what', 'when', 'where', 'which', 'while', 'with', 'without', 'would', 'form', 'type',
])

function stemToken(token) {
  let w = String(token || '').toLowerCase().replace(/[^a-z]/g, '')
  if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3)
  else if (w.length > 4 && w.endsWith('ied')) w = `${w.slice(0, -3)}y`
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2)
  else if (w.length > 4 && w.endsWith('es')) w = w.slice(0, -2)
  else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1)
  return w
}

function extractContentTerms(text = '', excludeLemma = '') {
  const excluded = stemToken(excludeLemma)
  const out = new Set()
  for (const raw of String(text || '').toLowerCase().match(/[a-z]{4,}/g) || []) {
    if (STOP_WORDS.has(raw)) continue
    const stem = stemToken(raw)
    if (stem.length < 3 || STOP_WORDS.has(stem) || (excluded && stem === excluded)) continue
    out.add(stem)
  }
  return out
}

function collectStorySentences(variants = {}) {
  const sentences = []
  for (const level of LEVELS) {
    for (const page of variants?.[level]?.pages || []) {
      for (const s of String(page?.text || '').split(/(?<=[.!?])\s+/)) {
        const clean = s.trim()
        if (clean) sentences.push(clean)
      }
    }
  }
  return sentences
}

function findLemmaSentences(lemma, sentences = []) {
  const esc = String(lemma || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (!esc) return []
  const exactRe = new RegExp(`\\b${esc}(?:s|es|ed|ing|d|er|est)?\\b`, 'i')
  const exact = sentences.filter(s => exactRe.test(s))
  if (exact.length) return exact
  if (lemma.length >= 5) {
    const stemEsc = lemma.slice(0, lemma.length - 1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const stemRe = new RegExp(`\\b${stemEsc}[a-z]*\\b`, 'i')
    return sentences.filter(s => stemRe.test(s))
  }
  return []
}

function normalizePos(pos = '') {
  const p = String(pos || '').toLowerCase().trim()
  if (p.startsWith('n')) return 'noun'
  if (p.startsWith('v')) return 'verb'
  if (p.startsWith('adj')) return 'adjective'
  if (p.startsWith('adv')) return 'adverb'
  return p
}

function scoreContextMatch(candidateText, { lemma = '', sentenceTerms = new Set(), articleTerms = new Set(), extraTerms = [] } = {}) {
  const candTerms = extractContentTerms(candidateText, lemma)
  for (const t of extraTerms || []) {
    const stem = stemToken(t)
    if (stem.length >= 3 && !STOP_WORDS.has(stem) && stem !== stemToken(lemma)) candTerms.add(stem)
  }
  let sentenceHits = 0
  let articleHits = 0
  for (const t of candTerms) {
    if (sentenceTerms.has(t)) sentenceHits++
    else if (articleTerms.has(t)) articleHits++
  }
  return { sentenceHits, articleHits, totalScore: sentenceHits * 2 + articleHits }
}

function createLocalDictFetch(dictRoot) {
  return async url => {
    const clean = String(url || '').replace(/^\/+/, '').split('?')[0]
    const filePath = path.join(dictRoot, 'public', clean)
    if (!fs.existsSync(filePath)) return { ok: false, status: 404 }
    const text = fs.readFileSync(filePath, 'utf8')
    return {
      ok: true,
      status: 200,
      text: async () => text,
      json: async () => JSON.parse(text),
    }
  }
}

export function isSimpleDefinition(lemma, en, sourceTitle) {
  const check = validateStoryGlossaryTier1(
    { 'A1-A2': { pages: [{ text: 'Simple check.' }] } },
    { glossary: { [lemma]: { lemma, en } }, inflections: {} },
    { sourceTitle }
  )
  return check.nonA1B1Definitions.length === 0
}

const HYDRATE_MAX_DEF_CHARS = 220 // F2: old 160; allows concise Wiktionary defs without dropping valid entries

function selectBestDictOption(validOptions, { lemma, sourceTitle, topPos, sentenceTerms, articleTerms }) {
  const isMonosemous = validOptions.length === 1
  if (isMonosemous) {
    const only = validOptions[0]
    const def = String(only.definition || '').replace(/\s+/g, ' ').trim()
    return isSimpleDefinition(lemma, def, sourceTitle) ? only : only
  }
  // Pass 1: prefer simple A1-B1 definition with real contextual overlap
  let bestSimple = null
  let bestSimpleScore = 0
  // Pass 2 (F2 fallback): any context-matched public/dict/ sense even if def contains B2+ words
  let bestAny = null
  let bestAnyScore = 0
  for (let idx = 0; idx < validOptions.length; idx++) {
    const opt = validOptions[idx]
    const def = String(opt.definition || '').replace(/\s+/g, ' ').trim()
    const optPos = normalizePos(opt.partOfSpeech || '')
    if (topPos && optPos && optPos !== topPos) continue
    const match = scoreContextMatch(`${def} ${opt.example || ''}`, { lemma, sentenceTerms, articleTerms })
    const rankBonus = idx === 0 ? 0.5 : 0
    const score = match.totalScore + rankBonus
    if (match.totalScore > 0) {
      if (isSimpleDefinition(lemma, def, sourceTitle) && score > bestSimpleScore) {
        bestSimpleScore = score
        bestSimple = opt
      }
      if (score > bestAnyScore) {
        bestAnyScore = score
        bestAny = opt
      }
    }
  }
  if (bestSimple) return bestSimple
  if (bestAny) return bestAny
  // Pass 3 (F2): lookupDictionaryTerm already ranked options for primarySentence; never drop an article over a dict-covered word
  return validOptions.find(opt => {
    const optPos = normalizePos(opt.partOfSpeech || '')
    return !topPos || !optPos || optPos === topPos
  }) || validOptions[0]
}

export async function hydrateGlossaryDeterministic({
  variants,
  sourceTitle = '',
  existingGlossary = {},
  reviewed = false,
  existingInflections = {},
  existingPhrases = [],
  rootDir = ROOT,
  dictRoot = null,
  fetchImpl = null,
  cache = null,
} = {}) {
  const glossary = structuredClone(existingGlossary || {})
  // A full sentence reused for unrelated lemmas is not a reliable contextual definition.
  if (reviewed) {
    const entries = Object.entries(glossary).filter(([, entry]) =>
      typeof entry?.en === 'string' && entry.en.trim().length >= 45 && /[.!?]$/.test(entry.en.trim()))
    for (const group of Map.groupBy(entries, ([, entry]) => entry.en.trim()).values()) {
      if (new Set(group.map(([key, entry]) => entry.lemma || key)).size > 1) {
        for (const [key] of group) delete glossary[key]
      }
    }
  }
  const inflections = structuredClone(existingInflections || {})
  const phrases = Array.isArray(existingPhrases) ? [...existingPhrases] : []

  let gCheck = validateStoryGlossaryTier1(variants, { glossary, inflections }, { sourceTitle })
  if (gCheck.ok && gCheck.nonA1B1Definitions.length === 0) {
    return {
      ok: true,
      glossary,
      inflections,
      phrases,
      hydratedFromCache: 0,
      hydratedFromDict: 0,
      remainingMissing: [],
      remainingNonSimple: [],
    }
  }

  const resolvedDictRoot = dictRoot || (fs.existsSync(path.join(rootDir, 'public', 'dict')) ? rootDir : ROOT)
  const hasDict = fs.existsSync(path.join(resolvedDictRoot, 'public', 'dict'))
  const activeFetch = fetchImpl || (hasDict ? createLocalDictFetch(resolvedDictRoot) : null)
  if (activeFetch) clearDictionaryCache()

  const sentences = collectStorySentences(variants)
  const articleTerms = extractContentTerms(`${sourceTitle} ${sentences.join(' ')}`)

  let hydratedFromCache = 0
  let hydratedFromDict = 0

  for (const lemma of gCheck.missingLemmas) {
    const lemmaSentences = findLemmaSentences(lemma, sentences)
    const primarySentence = lemmaSentences[0] || ''
    const sentenceTerms = extractContentTerms(lemmaSentences.join(' '), lemma)

    const cached = cache?.get?.('glossary', reviewed ? 'reviewed-v1:' + lemma : lemma)
    if (cached && cached.en && isSimpleDefinition(lemma, cached.en, sourceTitle)) {
      const ctxMatch = scoreContextMatch(cached.en, {
        lemma,
        sentenceTerms,
        articleTerms,
        extraTerms: Array.isArray(cached.contextTerms) ? cached.contextTerms : [],
      })
      const cacheContextOk = cached.monosemous === true
        || (ctxMatch.sentenceHits >= 1)
        || (Array.isArray(cached.contextTerms) && cached.contextTerms.length > 0 && ctxMatch.totalScore >= 2)
      if (cacheContextOk) {
        glossary[lemma] = {
          lemma,
          ipa: String(cached.ipa || ''),
          pos: String(cached.pos || ''),
          cefr: String(cached.cefr || ''),
          en: String(cached.en),
          vi: String(cached.vi || ''),
        }
        hydratedFromCache++
        continue
      }
    }
    if (!activeFetch) continue
    try {
      const res = await lookupDictionaryTerm(lemma, { sentence: primarySentence, fetchImpl: activeFetch })
      if (!res?.found || !Array.isArray(res.options) || !res.options.length) continue
      const validOptions = res.options.filter(opt => {
        const def = String(opt?.definition || '').replace(/\s+/g, ' ').trim()
        return Boolean(def && def.length <= HYDRATE_MAX_DEF_CHARS)
      })
      if (!validOptions.length) continue

      const topPos = normalizePos(res.options[0]?.partOfSpeech || res.pos || '')
      const chosen = selectBestDictOption(validOptions, { lemma, sourceTitle, topPos, sentenceTerms, articleTerms })

      if (chosen) {
        glossary[lemma] = {
          lemma,
          ipa: String(res.ipa || '').trim(),
          pos: String(chosen.partOfSpeech || topPos || 'noun').toLowerCase(),
          cefr: String(chosen.cefr || 'C1').toUpperCase(),
          en: String(chosen.definition || '').replace(/\s+/g, ' ').trim(),
          vi: '',
        }
        hydratedFromDict++
      }
    } catch {
      // Ignore individual lookup miss; micro-delta prompt handles remaining lemmas
    }
  }

  gCheck = validateStoryGlossaryTier1(variants, { glossary, inflections }, { sourceTitle })
  return {
    ok: gCheck.ok && gCheck.nonA1B1Definitions.length === 0,
    glossary,
    inflections,
    phrases,
    hydratedFromCache,
    hydratedFromDict,
    remainingMissing: gCheck.missingLemmas,
    remainingNonSimple: gCheck.nonA1B1Definitions,
  }
}

export function buildMicroGlossaryDeltaPrompt({ sourceTitle, variants, missingLemmas = [], nonA1B1Definitions = [] } = {}) {
  const targets = [...new Set([...missingLemmas, ...nonA1B1Definitions.map(d => d.lemma)])]
  const sentences = []
  for (const level of LEVELS) {
    for (const page of variants?.[level]?.pages || []) {
      for (const s of String(page?.text || '').split(/(?<=[.!?])\s+/)) {
        if (s.trim()) sentences.push(s.trim())
      }
    }
  }
  const snippets = targets.map(lemma => {
    const re = new RegExp(`\\b${lemma.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i')
    const hit = sentences.find(s => re.test(s)) || ''
    return `- ${lemma}${hit ? `: "${hit.slice(0, 140)}"` : ''}`
  })
  const badLine = nonA1B1Definitions.length
    ? `Rewrite non-A1-B1 definitions using ONLY A1-B1 English words: ${nonA1B1Definitions.map(d => `${d.lemma} (bad: ${d.badWords.join(', ')})`).join('; ')}`
    : ''
  return [
    `Fill ONLY these Tier 1 glossary lemmas for "${sourceTitle}". Return JSON {entries, inflections, phrases}.`,
    'Rules: en MUST use ONLY A1-B1 English words (use "way", "kind", "thing", "war", "idea", "plan", NEVER B2+ words like "version", "system", "process", "method", "concept"); include EVERY target verbatim with ipa, pos, cefr, vi.',
    badLine,
    'Targets:',
    ...snippets,
  ].filter(Boolean).join('\n')
}

export function cacheValidatedGlossaryEntries(glossary = {}, { sourceTitle = '', variants = null, cache = null, reviewed = false } = {}) {
  if (!cache?.set || !glossary || typeof glossary !== 'object') return 0
  const sentences = variants ? collectStorySentences(variants) : []
  let saved = 0
  for (const [lemma, entry] of Object.entries(glossary)) {
    if (!entry?.en || !entry?.vi) continue
    if (!isSimpleDefinition(lemma, entry.en, sourceTitle)) continue
    const lemmaSentences = sentences.length ? findLemmaSentences(lemma, sentences) : []
    const ctxTerms = [...extractContentTerms(`${sourceTitle} ${lemmaSentences.join(' ')} ${entry.en}`, lemma)].slice(0, 16)
    cache.set('glossary', reviewed ? 'reviewed-v1:' + lemma : lemma, {
      lemma,
      ipa: String(entry.ipa || ''),
      pos: String(entry.pos || ''),
      cefr: String(entry.cefr || ''),
      en: String(entry.en),
      vi: String(entry.vi),
      monosemous: entry.monosemous === true,
      contextTerms: ctxTerms,
    })
    saved++
  }
  return saved
}
