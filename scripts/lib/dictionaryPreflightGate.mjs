import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  clearDictionaryCache,
  lookupDictionaryTerm,
  looksLikeName,
  normalizeLookupTerm,
} from '../../src/services/dictionaryService.js'
import { mergeDictionarySenses, resolveTier1Contextual } from '../../src/lib/dictionary.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const STUB_RE = /^(plural of |simple past|past participle|present participle|third-person singular|alternative (form|spelling) of |obsolete spelling of )/i
const TOKEN_RE = /[A-Za-z]+(?:['\u2019-][A-Za-z]+)*/g

export const DEFAULT_MAX_ARTICLE_MISSING_PCT = 3.0
export const DEFAULT_MAX_CATALOG_MISSING_PCT = 2.2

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

function resolveDictRoot(rootDir, explicitDictRoot) {
  if (explicitDictRoot) return explicitDictRoot
  if (rootDir && fs.existsSync(path.join(rootDir, 'public', 'dict'))) return rootDir
  return REPO_ROOT
}

export function extractStoryTokenMap(story, targetMap = new Map()) {
  const lv = story?.levelVariants || story?.variants || {}
  const extractPages = pages =>
    Array.isArray(pages)
      ? pages.map(p => [p.heading, p.title, p.text, p.body, ...(p.paragraphs || [])].filter(Boolean).join(' ')).join('\n')
      : ''

  for (const obj of [lv.A, lv.B, lv.C, lv['A1-A2'], lv['B1-B2'], lv['C1-C2'], story]) {
    if (!obj) continue
    const text = [obj.title, obj.headline, extractPages(obj.pages), obj.text, obj.body].filter(Boolean).join('\n')
    for (const sent of text.split(/(?<=[.!?])\s+/)) {
      const trimmedSent = sent.trim()
      // Reader renders alphanumeric dates and ordinals as text, never as "s" or "th".
      const prose = trimmedSent.replace(/\b\d+(?:st|nd|rd|th|s)\b/gi, ' ')
      for (const tok of prose.match(TOKEN_RE) || []) {
        const norm = normalizeLookupTerm(tok)
        if (!norm || !/[a-z]/.test(norm)) continue
        const known = targetMap.get(norm)
        // Running prose shows whether a capital marks a name; a headline does not.
        if (!known || (/^[A-Z]/.test(known.raw) && !looksLikeName(known.raw, known.sentence) && (/^[a-z]/.test(tok) || looksLikeName(tok, trimmedSent)))) {
          targetMap.set(norm, { raw: tok, sentence: trimmedSent })
        }
      }
    }
  }
  return targetMap
}

/**
 * Resolves a word the way the Reader does: the article's own glossary first,
 * merged with the static dictionary. Keeps the gate and the popup in agreement.
 */
export async function resolveReaderTerm(raw, { story = null, sentence = '', fetchImpl } = {}) {
  const tier1 = resolveTier1Contextual(raw, story)
  if (!tier1) {
    const result = await lookupDictionaryTerm(raw, { sentence, fetchImpl })
    const merged = mergeDictionarySenses(null, result)
    return { ...merged, nameOnly: Boolean(result.nameOnly), found: Boolean(result.found && merged.options.length) }
  }
  const tier2 = await lookupDictionaryTerm(tier1.lemma || raw, { sentence, fetchImpl })
  const merged = mergeDictionarySenses(tier1, tier2?.found ? tier2 : null)
  return { ...merged, found: merged.options.length > 0 }
}

function isMidSentenceProperNoun(raw, sentence) {
  if (!raw || !/^[A-Z]/.test(raw)) return false
  if (raw.includes('-')) return false
  return sentence && !sentence.startsWith(raw)
}

export async function validateStoryDictionaryPreflight(
  story,
  {
    rootDir = REPO_ROOT,
    dictRoot = null,
    fetchImpl = null,
    maxArticleMissingPct = DEFAULT_MAX_ARTICLE_MISSING_PCT,
    requireIpaForCommonWords = true,
  } = {}
) {
  const activeDictRoot = resolveDictRoot(rootDir, dictRoot)
  const activeFetch = fetchImpl || createLocalDictFetch(activeDictRoot)
  clearDictionaryCache()

  const words = extractStoryTokenMap(story, new Map())
  const missingWords = []
  const stubWords = []
  const missingMalformedIpaWords = []
  const missingIpaWords = []
  const nameWords = []

  for (const [norm, info] of words.entries()) {
    const res = await resolveReaderTerm(info.raw, { story, sentence: info.sentence, fetchImpl: activeFetch })
    if (!res.found || !res.options.length) {
      missingWords.push(norm)
      continue
    }
    if (res.nameOnly) nameWords.push(norm)
    const def = String(res.options[0]?.definition || '').trim()
    if (STUB_RE.test(def)) {
      stubWords.push(norm)
    }
    if (requireIpaForCommonWords && !norm.includes('-') && !isMidSentenceProperNoun(info.raw, info.sentence)) {
      const ipa = String(res.ipa || '').trim()
      // The Reader shows the meaning and simply omits an absent transcription; a broken one misleads.
      if (!ipa) missingIpaWords.push(norm)
      else if (!/^\/.*\/$/.test(ipa)) missingMalformedIpaWords.push(norm)
    }
  }

  const totalUniqueWords = words.size
  const articleMissingPct = totalUniqueWords > 0 ? Number(((missingWords.length / totalUniqueWords) * 100).toFixed(2)) : 0
  const errors = []
  if (stubWords.length > 0) errors.push(`dict_circular_stub:${stubWords.join(',')}`)
  if (missingMalformedIpaWords.length > 0) errors.push(`dict_missing_or_malformed_ipa:${missingMalformedIpaWords.join(',')}`)
  if (articleMissingPct > maxArticleMissingPct) {
    errors.push(`dict_article_missing_rate_exceeded:${articleMissingPct}%>${maxArticleMissingPct}%`)
  }

  return {
    ok: errors.length === 0,
    errors,
    totalUniqueWords,
    missingCount: missingWords.length,
    articleMissingPct,
    missingWords,
    stubWords,
    missingMalformedIpaWords,
    missingIpaWords,
    nameWords,
  }
}

export async function validateBatchDictionaryPreflight(
  rootDir,
  newStories,
  {
    dictRoot = null,
    fetchImpl = null,
    maxArticleMissingPct = DEFAULT_MAX_ARTICLE_MISSING_PCT,
    maxCatalogMissingPct = DEFAULT_MAX_CATALOG_MISSING_PCT,
    requireIpaForCommonWords = true,
  } = {}
) {
  const hasLocalDict = Boolean(dictRoot) || fs.existsSync(path.join(rootDir, 'public', 'dict'))
  if (!hasLocalDict && path.resolve(rootDir) !== REPO_ROOT) {
    return {
      accepted: newStories,
      acceptedDetails: [],
      rejected: [],
      skippedNoDict: true,
      projectedCatalogStats: { uniqueWords: 0, missingWords: 0, missingPct: 0 },
    }
  }
  const activeDictRoot = resolveDictRoot(rootDir, dictRoot)
  const activeFetch = fetchImpl || createLocalDictFetch(activeDictRoot)
  clearDictionaryCache()

  const wikiDir = path.join(rootDir, 'public', 'wiki-reader')
  const catalogWords = new Map()
  // A glossary only covers its own article, so a word counts as missing when
  // at least one article that uses it cannot resolve it.
  const catalogMissing = new Set()
  const staticFound = new Map()
  if (fs.existsSync(wikiDir)) {
    const files = fs.readdirSync(wikiDir).filter(f => /^\d{4}\.json$/.test(f)).sort()
    for (const f of files) {
      const parsed = JSON.parse(fs.readFileSync(path.join(wikiDir, f), 'utf8'))
      const arts = Array.isArray(parsed) ? parsed : [parsed]
      for (const art of arts) {
        for (const [norm, info] of extractStoryTokenMap(art, new Map()).entries()) {
          if (!catalogWords.has(norm)) catalogWords.set(norm, info)
          if (!staticFound.has(norm)) {
            const res = await lookupDictionaryTerm(info.raw, { sentence: info.sentence, fetchImpl: activeFetch })
            staticFound.set(norm, Boolean(res.found && res.options.length))
          }
          if (staticFound.get(norm) || catalogMissing.has(norm)) continue
          const res = await resolveReaderTerm(info.raw, { story: art, sentence: info.sentence, fetchImpl: activeFetch })
          if (!res.found || !res.options.length) catalogMissing.add(norm)
        }
      }
    }
  }

  const accepted = []
  const rejected = []

  for (const story of newStories) {
    const articleCheck = await validateStoryDictionaryPreflight(story, {
      rootDir,
      dictRoot: activeDictRoot,
      fetchImpl: activeFetch,
      maxArticleMissingPct,
      requireIpaForCommonWords,
    })

    if (!articleCheck.ok) {
      rejected.push({ story, reason: articleCheck.errors[0], details: articleCheck })
      continue
    }

    // Simulate adding this story's new unique words to projected catalog
    const storyWords = extractStoryTokenMap(story, new Map())
    const addedMissing = articleCheck.missingWords.filter(norm => !catalogMissing.has(norm))
    let addedTotal = 0
    for (const norm of storyWords.keys()) {
      if (!catalogWords.has(norm)) addedTotal++
    }

    const projectedTotal = catalogWords.size + addedTotal
    const projectedMissing = catalogMissing.size + addedMissing.length
    const projectedMissingPct = projectedTotal > 0 ? Number(((projectedMissing / projectedTotal) * 100).toFixed(2)) : 0

    if (projectedMissingPct >= maxCatalogMissingPct) {
      rejected.push({
        story,
        reason: `dict_catalog_threshold_exceeded:${projectedMissingPct}%>=${maxCatalogMissingPct}%`,
        details: {
          ...articleCheck,
          projectedMissingPct,
          projectedMissing,
          projectedTotal,
          addedMissingWords: addedMissing,
        },
      })
      continue
    }

    // Commit to simulated catalog map for subsequent stories in the batch
    for (const [norm, info] of storyWords.entries()) {
      if (!catalogWords.has(norm)) catalogWords.set(norm, info)
    }
    for (const norm of addedMissing) catalogMissing.add(norm)
    accepted.push({ story, details: { ...articleCheck, projectedMissingPct } })
  }

  const finalPct = catalogWords.size > 0 ? Number(((catalogMissing.size / catalogWords.size) * 100).toFixed(2)) : 0
  return {
    accepted: accepted.map(a => a.story),
    acceptedDetails: accepted,
    rejected,
    projectedCatalogStats: {
      uniqueWords: catalogWords.size,
      missingWords: catalogMissing.size,
      missingPct: finalPct,
    },
  }
}
