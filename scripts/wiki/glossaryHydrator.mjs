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

function isSimpleDefinition(lemma, en, sourceTitle) {
  const check = validateStoryGlossaryTier1(
    { 'A1-A2': { pages: [{ text: 'Simple check.' }] } },
    { glossary: { [lemma]: { lemma, en } }, inflections: {} },
    { sourceTitle }
  )
  return check.nonA1B1Definitions.length === 0
}

export async function hydrateGlossaryDeterministic({
  variants,
  sourceTitle = '',
  existingGlossary = {},
  existingInflections = {},
  existingPhrases = [],
  rootDir = ROOT,
  dictRoot = null,
  fetchImpl = null,
  cache = null,
} = {}) {
  const glossary = structuredClone(existingGlossary || {})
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

  let hydratedFromCache = 0
  let hydratedFromDict = 0

  for (const lemma of gCheck.missingLemmas) {
    const cached = cache?.get?.('glossary', lemma)
    if (cached && cached.en && isSimpleDefinition(lemma, cached.en, sourceTitle)) {
      glossary[lemma] = { ...cached, lemma }
      hydratedFromCache++
      continue
    }
    if (!activeFetch) continue
    try {
      const res = await lookupDictionaryTerm(lemma, { fetchImpl: activeFetch })
      if (!res?.found || !Array.isArray(res.options)) continue
      const simpleOpt = res.options.find(opt => {
        const def = String(opt?.definition || '').replace(/\s+/g, ' ').trim()
        return def && def.length <= 160 && isSimpleDefinition(lemma, def, sourceTitle)
      })
      if (simpleOpt) {
        glossary[lemma] = {
          lemma,
          ipa: String(res.ipa || '').trim(),
          pos: String(simpleOpt.partOfSpeech || 'noun').toLowerCase(),
          cefr: String(simpleOpt.cefr || 'C1').toUpperCase(),
          en: String(simpleOpt.definition || '').replace(/\s+/g, ' ').trim(),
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
    'Rules: en MUST use ONLY A1-B1 English words (use "way", "kind", "thing", "war", "idea", "plan", NEVER B2+ words like "version", "system", "process", "method", "concept"); include ipa, pos, cefr, vi.',
    badLine,
    'Targets:',
    ...snippets,
  ].filter(Boolean).join('\n')
}

export function cacheValidatedGlossaryEntries(glossary = {}, { sourceTitle = '', cache = null } = {}) {
  if (!cache?.set || !glossary || typeof glossary !== 'object') return 0
  let saved = 0
  for (const [lemma, entry] of Object.entries(glossary)) {
    if (!entry?.en || !entry?.vi) continue
    if (!isSimpleDefinition(lemma, entry.en, sourceTitle)) continue
    cache.set('glossary', lemma, {
      lemma,
      ipa: String(entry.ipa || ''),
      pos: String(entry.pos || ''),
      cefr: String(entry.cefr || ''),
      en: String(entry.en),
      vi: String(entry.vi),
    })
    saved++
  }
  return saved
}
