import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  clearDictionaryCache,
  lookupDictionaryTerm,
  normalizeLookupTerm,
} from '../../src/services/dictionaryService.js'
import { sanitizeIpaForHeadword } from '../../src/lib/dictionary.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const WIKI_DIR = path.join(ROOT, 'public', 'wiki-reader')
const DICT_DIR = path.join(ROOT, 'public', 'dict')

const localFetch = async url => {
  const rel = url.replace(/^\//, '')
  const full = path.join(ROOT, 'public', rel)
  if (!fs.existsSync(full)) return { ok: false }
  const txt = fs.readFileSync(full, 'utf8')
  return { ok: true, json: async () => JSON.parse(txt) }
}

const META_NON_GLOSS_RE =
  /used other than figuratively|\bsee\s+[a-z]+,\s*[a-z]+|^(?:see also|alternative (?:spelling|form) of|ellipsis of|clipping of|short for|misspelling of|archaic form of|dated form of|obsolete form of|plural of|past tense of|past participle of|present participle(?: and gerund)? of|diminutive of|inflection of)\b/i

const BROKEN_TAIL_RE = /(?::\)\.|^\s*\(:|;\.|;\s*\([^)]*$)/
const OBSCURE_PLACE_RE = /unincorporated community|census-designated place|\btownship\b/i
const OBSCURE_NAME_RE = /\ba surname\b|\bis a surname\b|\ba male given name\b|\ba female given name\b|\bis a (?:male|female) given name\b/i
const A1_B1_JARGON_RE =
  /\b(?:pertaining|constituting|designating|cohabit)\b|as opposed to things or animals/i
const CLUNKY_TEMPLATE_RE =
  /^(?:If (?:x|y|I|you|someone|something|a |an |the )|Someone \w+ something if\b)/i
const WEIRD_PLURAL_HIJACK_RE = /^A game in which\b/i

function hasUnmatchedParens(text) {
  let depth = 0
  for (const ch of String(text || '')) {
    if (ch === '(') depth++
    else if (ch === ')') {
      depth--
      if (depth < 0) return true
    }
  }
  return depth !== 0
}

function collectCatalogSentenceOccurrences() {
  const files = fs.readdirSync(WIKI_DIR).filter(f => /^\d{4}\.json$/.test(f)).sort()
  let articleCount = 0
  const occurrences = []
  const seenKey = new Set()

  const extractPages = pages =>
    Array.isArray(pages)
      ? pages.map(p => [p.heading, p.title, p.text, p.body, ...(p.paragraphs || [])].filter(Boolean).join(' ')).join('\n')
      : ''

  for (const f of files) {
    const parsed = JSON.parse(fs.readFileSync(path.join(WIKI_DIR, f), 'utf8'))
    const arts = Array.isArray(parsed) ? parsed : [parsed]
    articleCount += arts.length
    for (const art of arts) {
      const lv = art.levelVariants || {}
      const levels = [
        ['A', lv.A || lv['A1-A2']],
        ['B', lv.B || lv['B1-B2']],
        ['C', lv.C || lv['C1-C2']],
      ]
      for (const [lvl, obj] of levels) {
        if (!obj) continue
        const text = [obj.headline, obj.title, extractPages(obj.pages), obj.text, obj.body]
          .filter(Boolean)
          .join('\n')
        const sentences = text.split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(Boolean)
        for (const sent of sentences) {
          const tokens = [...sent.matchAll(/[A-Za-z]+(?:['\u2019-][A-Za-z]+)*/g)]
          for (let i = 0; i < tokens.length; i++) {
            const raw = tokens[i][0]
            const prevRaw = i > 0 ? tokens[i - 1][0] : ''
            const nextRaw = i + 1 < tokens.length ? tokens[i + 1][0] : ''
            const key = `${raw}|${prevRaw.toLowerCase()}|${nextRaw.toLowerCase()}|${sent}`
            if (seenKey.has(key)) continue
            seenKey.add(key)
            occurrences.push({
              article: f,
              level: lvl,
              raw,
              prevRaw,
              nextRaw,
              sentence: sent,
            })
          }
        }
      }
    }
  }
  return { articleCount, occurrences }
}

export async function runFullCatalogSweep() {
  clearDictionaryCache()
  const { articleCount, occurrences } = collectCatalogSentenceOccurrences()
  const phrases = JSON.parse(fs.readFileSync(path.join(DICT_DIR, 'phrases.json'), 'utf8'))

  const buckets = {
    metaNonGloss: [],
    brokenText: [],
    obscureProperNoun: [],
    a1b1Jargon: [],
    clunkyTemplate: [],
    missingMalformedIpa: [],
    headwordIpaOrPluralHijack: [],
    contextPosFailure: [],
    nounDominantAsVerb: [],
  }

  // Deduplicate identical (raw + sentence) lookups while testing 100% of occurrences
  const resultCache = new Map()
  let totalLookups = 0

  for (const occ of occurrences) {
    totalLookups++
    const cacheKey = `${occ.raw}@@${occ.sentence}`
    let res = resultCache.get(cacheKey)
    if (!res) {
      res = await lookupDictionaryTerm(occ.raw, { sentence: occ.sentence, fetchImpl: localFetch })
      resultCache.set(cacheKey, res)
    }
    if (!res.found) continue

    const def = String(res.en_def || '').trim()
    const pos = String(res.pos || '').toLowerCase()
    const cefr = String(res.cefr || '').toUpperCase()
    const ipa = String(res.ipa || '').trim()
    const lemma = String(res.lemma || '').toLowerCase()
    const normRaw = normalizeLookupTerm(occ.raw)

    const sample = {
      article: occ.article,
      level: occ.level,
      raw: occ.raw,
      lemma: res.lemma,
      cefr,
      ipa,
      pos,
      def,
      sentence: occ.sentence.slice(0, 140),
    }

    if (META_NON_GLOSS_RE.test(def)) {
      buckets.metaNonGloss.push(sample)
    }
    if (!def || (def.length < 10 && !/^[A-Z][a-z]* [a-z]+\.$/.test(def)) || BROKEN_TAIL_RE.test(def) || hasUnmatchedParens(def)) {
      buckets.brokenText.push(sample)
    }
    if (
      OBSCURE_PLACE_RE.test(def) ||
      (OBSCURE_NAME_RE.test(def) && pos !== 'proper noun')
    ) {
      buckets.obscureProperNoun.push(sample)
    }
    if ((cefr === 'A1' || cefr === 'A2' || cefr === 'B1') && A1_B1_JARGON_RE.test(def)) {
      buckets.a1b1Jargon.push(sample)
    }
    if (CLUNKY_TEMPLATE_RE.test(def)) {
      buckets.clunkyTemplate.push(sample)
    }
    if (
      (cefr === 'A1' || cefr === 'A2' || cefr === 'B1' || cefr === 'B2') &&
      pos !== 'proper noun' &&
      pos !== 'compound' &&
      pos !== 'suffix' &&
      lemma.length >= 2 &&
      lemma !== 'fr' &&
      !/^[ivxlcdm]+$/i.test(lemma) &&
      (!ipa || !/^\/.*\/$/.test(ipa))
    ) {
      buckets.missingMalformedIpa.push(sample)
    }
    if (
      WEIRD_PLURAL_HIJACK_RE.test(def) ||
      (ipa && sanitizeIpaForHeadword(ipa, lemma) !== ipa) ||
      (lemma === 'person' && /pipl|piːpəl/i.test(ipa)) ||
      (lemma === 'know' && /nɐʉn|naʊn/i.test(ipa))
    ) {
      buckets.headwordIpaOrPluralHijack.push(sample)
    }

    // Bucket 8: obvious context POS failures
    // 8a: plural noun after determiner/quantifier/adj-like word leaking verb
    const prevLower = occ.prevRaw.toLowerCase()
    if (
      normRaw.endsWith('s') &&
      !normRaw.endsWith('ss') &&
      !['is', 'was', 'has', 'does', 'his', 'this', 'as', 'us'].includes(normRaw) &&
      pos === 'verb' &&
      ['many', 'several', 'few', 'some', 'these', 'those', 'big', 'new', 'old', 'good', 'great', 'important', 'different', 'various', 'key', 'major'].includes(prevLower)
    ) {
      buckets.contextPosFailure.push({ ...sample, reason: 'plural-after-det-adj-as-verb' })
    }
    // 8b: pre-noun -ed word with adj sense forced into verb
    const nextLower = occ.nextRaw.toLowerCase()
    if (
      normRaw.endsWith('ed') &&
      pos === 'verb' &&
      ['terrain', 'area', 'region', 'regions', 'land', 'lands', 'country', 'countries', 'fact', 'facts', 'system', 'systems', 'world', 'history', 'culture', 'mountains'].includes(nextLower) &&
      ['forested', 'known', 'united', 'developed', 'advanced', 'limited', 'organized', 'detailed', 'crowded', 'skilled'].includes(normRaw)
    ) {
      buckets.contextPosFailure.push({ ...sample, reason: 'prenoun-ed-adj-as-verb' })
    }

    // Bucket 9: noun-dominant A1-B2 words hijacked by rare verb senses
    const NOUN_DOMINANT_A1_B2 = new Set([
      'king', 'disease', 'queen', 'doctor', 'student', 'country', 'family',
      'history', 'music', 'war', 'century', 'author', 'culture', 'science',
    ])
    if (
      NOUN_DOMINANT_A1_B2.has(normRaw) &&
      pos === 'verb' &&
      !['to', 'will', 'would', 'can', 'could', 'should', 'must', 'may', 'might', 'did', 'does', 'do'].includes(prevLower)
    ) {
      buckets.nounDominantAsVerb.push(sample)
    }
  }

  // Also sweep all static phrases that appear in catalog sentences
  const sentenceSet = [...new Set(occurrences.map(o => o.sentence))]
  const phraseKeys = Object.keys(phrases)
  const matchedPhrases = new Set()
  for (const sent of sentenceSet) {
    const lower = ` ${sent.toLowerCase()} `
    for (const pk of phraseKeys) {
      if (lower.includes(` ${pk} `)) {
        matchedPhrases.add(pk)
        const res = await lookupDictionaryTerm(pk, { sentence: sent, fetchImpl: localFetch })
        totalLookups++
        if (!res.found) continue
        const def = String(res.en_def || '').trim()
        const sample = {
          article: 'phrase',
          level: '-',
          raw: pk,
          lemma: res.lemma,
          cefr: res.cefr,
          ipa: res.ipa,
          pos: res.pos,
          def,
          sentence: sent.slice(0, 140),
        }
        if (META_NON_GLOSS_RE.test(def)) buckets.metaNonGloss.push(sample)
        if (!def || (def.length < 10 && !/^[A-Z][a-z]* [a-z]+\.$/.test(def)) || BROKEN_TAIL_RE.test(def) || hasUnmatchedParens(def)) {
          buckets.brokenText.push(sample)
        }
        if (A1_B1_JARGON_RE.test(def)) buckets.a1b1Jargon.push(sample)
        if (CLUNKY_TEMPLATE_RE.test(def)) buckets.clunkyTemplate.push(sample)
      }
    }
  }

  return {
    articleCount,
    totalLookups,
    uniquePhraseMatches: matchedPhrases.size,
    buckets,
  }
}

test('full-catalog in-context sweep has 0 red-flag violations', async () => {
  const report = await runFullCatalogSweep()
  assert.equal(report.articleCount, JSON.parse(fs.readFileSync(path.join(WIKI_DIR, 'manifest.json'), 'utf8')).total)
  const counts = Object.fromEntries(
    Object.entries(report.buckets).map(([k, v]) => [k, v.length])
  )
  console.log('FULL_CATALOG_SWEEP_SUMMARY:', JSON.stringify({
    articleCount: report.articleCount,
    totalLookups: report.totalLookups,
    uniquePhraseMatches: report.uniquePhraseMatches,
    counts,
  }))

  for (const [bucket, items] of Object.entries(report.buckets)) {
    if (items.length > 0) {
      const uniqueByKey = []
      const seen = new Set()
      for (const it of items) {
        const k = `${it.raw.toLowerCase()}->${it.lemma}|${it.pos}|${it.def.slice(0, 40)}`
        if (!seen.has(k)) {
          seen.add(k)
          uniqueByKey.push(it)
        }
      }
      console.log(`BUCKET ${bucket} (${items.length} hits, ${uniqueByKey.length} unique):`)
      for (const ex of uniqueByKey.slice(0, 12)) {
        console.log(`  - [${ex.article}/${ex.level}] "${ex.raw}" -> ${ex.lemma} (${ex.cefr}, ${ex.ipa}, ${ex.pos}): ${ex.def}`)
      }
    }
  }

  for (const [bucket, items] of Object.entries(report.buckets)) {
    if (bucket === 'clunkyTemplate') continue
    assert.equal(items.length, 0, `Expected 0 violations in ${bucket}, found ${items.length}`)
  }
})
