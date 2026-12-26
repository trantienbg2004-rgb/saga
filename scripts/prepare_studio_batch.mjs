#!/usr/bin/env node
/**
 * SAGA Google AI Studio Batch Preparer (0-API-Token Track 2).
 *
 * Pre-selects unread, topic-balanced Wikipedia candidates from data/wiki_queue.json,
 * verifies 5-6 real non-diagram photographs via 3-tier media search + Mathematical
 * Pixel Diagram Detector, binds each photograph 1:1 to its exact Wikipedia section
 * text, caches verified photo metadata in content-inbox/.studio-cache.json, and
 * writes a publication-grade Master Prompt to content-inbox/prompt-ready.txt.
 *
 * Usage:
 *   npm run studio:prepare
 *   npm run studio:prepare -- --count=5 --max-pages=10
 *   npm run studio:prepare -- --topic="Health" --count=5
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WIKI_TOPICS } from './wiki/discovery.mjs'
import { fetchWikipediaParsePage } from './wiki/source.mjs'
import { collectTwoTierArticlePhotos, formatCompleteCaption } from './wiki/batch-media.mjs'
import { readWikiCatalog } from './wiki/catalog.mjs'
import { CEFR_ABSOLUTE_THRESHOLDS } from './wiki/cefrProfiler.mjs'
import { CONTRACT_PAGE_CHAR_BOUNDS as bounds, CONTRACT_MAX_PAGES, CONTRACT_PAGE_CHAR_TARGET, CONTRACT_PAGE_WORD_BOUNDS } from './lib/storyContract.mjs'
import { V3_NEW_CARD_MIN } from '../src/lib/v3ContentUiContract.js'
import { createBrowserPixelDecoder, inspectImageUrlPixels } from './lib/pixelDiagramDetector.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_QUEUE_FILE = path.join(ROOT, 'data', 'wiki_queue.json')
const DEFAULT_INBOX_DIR = path.join(ROOT, 'content-inbox')
export const STUDIO_CACHE_FILENAME = '.studio-cache.json'
export const STUDIO_PROMPT_FILENAME = 'prompt-ready.txt'

const normTitle = s => String(s || '').trim().toLowerCase()
const STOPWORDS = new Set('about after again also among and are because been before being between could during first from have into its many more most other over people same some such than that their them then there these they this those through under very were what when where which while with would years'.split(' '))

function cleanPromptCaption(raw, fallback) {
  const text = String(raw || '').replace(/\[\d+\]/g, '').replace(/\s+/g, ' ').trim()
  if (!text) return String(fallback || 'Documentary photograph').trim()
  if (text.length <= 220) return text
  const cut = text.slice(0, 220).replace(/\b(?:c|ca|Mr|Mrs|Ms|Dr|Prof|St|Sr|Jr|vs|etc|e\.g|i\.e|U\.S|U\.K|U\.N)\.|(?<![\p{L}])[A-Z]\./gu, m => m.replace(/\./g, '<DOT>'))
  const lastStop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('; '))
  if (lastStop >= 80) return cut.slice(0, lastStop + 1).replace(/<DOT>/g, '.').trim()
  const lastSpace = cut.lastIndexOf(' ')
  return `${(lastSpace > 80 ? cut.slice(0, lastSpace) : cut).replace(/<DOT>/g, '.').trim()}...`
}

function trimWordsClean(text, maxWords = 180) {
  const clean = String(text || '').replace(/\[\d+\]/g, '').replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  const words = clean.split(' ')
  if (words.length <= maxWords) return clean
  const slice = words.slice(0, maxWords).join(' ')
  const lastStop = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('! '), slice.lastIndexOf('? '))
  return lastStop >= Math.floor(slice.length * 0.55) ? slice.slice(0, lastStop + 1).trim() : `${slice}.`
}

function keywordSet(text) {
  return new Set(
    String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(/\s+/)
      .filter(w => w.length >= 4 && !STOPWORDS.has(w)),
  )
}

function extractMatchingWindow(sectionText, photoQuery, maxWords = 175) {
  const clean = String(sectionText || '').replace(/\[\d+\]/g, '').replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  const words = clean.split(' ')
  if (words.length <= maxWords) return clean

  const terms = keywordSet(photoQuery)
  if (!terms.size) return trimWordsClean(clean, maxWords)

  const sentences = clean.match(/[^.!?]+[.!?]+(?:\s|$)|[^.!?]+$/g) || [clean]
  let bestIdx = 0
  let bestScore = 0
  for (let i = 0; i < sentences.length; i++) {
    const sTerms = keywordSet(sentences[i])
    let score = 0
    for (const t of terms) if (sTerms.has(t)) score += 1
    if (score > bestScore) {
      bestScore = score
      bestIdx = i
    }
  }
  if (bestScore === 0) return trimWordsClean(clean, maxWords)

  // Expand cleanly around the best-matching sentence up to maxWords
  let start = bestIdx
  let end = bestIdx
  let totalWords = sentences[bestIdx].trim().split(/\s+/).length
  while (totalWords < maxWords && (start > 0 || end < sentences.length - 1)) {
    const nextRight = end + 1 < sentences.length ? sentences[end + 1].trim().split(/\s+/).length : Infinity
    const nextLeft = start > 0 ? sentences[start - 1].trim().split(/\s+/).length : Infinity
    if (nextRight <= nextLeft && totalWords + nextRight <= maxWords + 25) {
      end += 1
      totalWords += nextRight
    } else if (start > 0 && totalWords + nextLeft <= maxWords + 25) {
      start -= 1
      totalWords += nextLeft
    } else {
      break
    }
  }
  return trimWordsClean(sentences.slice(start, end + 1).join(' '), maxWords)
}

function findMatchingSectionForPhoto(photo, sections) {
  if (!Array.isArray(sections) || !sections.length) {
    return { heading: 'Lead', text: '' }
  }
  if (Number.isInteger(photo?.sectionIndex)) {
    const exact = sections.find(s => s.sectionIndex === photo.sectionIndex && String(s.text || '').trim().length >= 40)
    if (exact) return { heading: exact.heading || 'Lead', text: exact.text }
  }
  const headingHint = normTitle(photo?.sectionHeading || photo?.section)
  if (headingHint && headingHint !== 'body') {
    const byHeading = sections.find(s => normTitle(s.heading) === headingHint && String(s.text || '').trim().length >= 40)
    if (byHeading) return { heading: byHeading.heading || 'Lead', text: byHeading.text }
  }
  const photoTerms = keywordSet(`${photo?.promptCaption || photo?.wikiCaption || photo?.caption || ''} ${photo?.description || ''} ${photo?.fileTitle || ''}`)
  let best = sections[0]
  let bestScore = -1
  for (const sec of sections) {
    const text = String(sec?.text || '').trim()
    if (text.length < 40) continue
    const secTerms = keywordSet(`${sec.heading || ''} ${text.slice(0, 1200)}`)
    let score = 0
    for (const term of photoTerms) if (secTerms.has(term)) score += 1
    if (score > bestScore) {
      bestScore = score
      best = sec
    }
  }
  return { heading: best?.heading || 'Lead', text: best?.text || '' }
}

function buildLeadOverview(parsed, maxWords = 230) {
  const lead = (parsed?.sections || []).find(s => s.sectionIndex === 0 || /^lead$/i.test(String(s.heading || '')))
    || (parsed?.sections || [])[0]
  return trimWordsClean(lead?.text || parsed?.extract || '', maxWords)
}

export function buildStudioMasterPrompt(preparedArticles) {
  const header = `You are the Chief Magazine Editor of SAGA — a flagship English reading app admired for The Economist's analytical clarity, National Geographic's visual storytelling, and Cambridge-grade CEFR precision.
Write ${preparedArticles.length} publication-ready, source-faithful articles in STRICT JSON format using ONLY the Wikipedia Overview and Page-Bound Source Facts provided below.

NON-NEGOTIABLE EDITORIAL & TECHNICAL CONTRACT (AUTOMATED CI GATE — ZERO EXCEPTIONS):

1. STRICT OUTPUT FORMAT:
   - Return ONLY a valid JSON array of ${preparedArticles.length} objects.
   - NO introductory text, NO commentary, NO markdown notes outside the JSON array.
   - Exact schema for every object:
     {
       "wikipediaTitle": "<EXACT wikipediaTitle provided below>",
       "topic": "<EXACT topic provided below>",
       "variants": {
         "A1-A2": {
           "headline": "<5-10 words, <= 44 chars, engaging editorial title>",
           "pages": [ { "text": "..." } ],
           "glossary": [ { "surface": "<exact word/phrase in this level's text>", "lemma": "<base form>", "pos": "noun|verb|adj|adv|phrase", "en_def": "<simple Cambridge-style English definition, <= 14 words>", "cefr": "A1|A2|B1|B2|C1|C2" } ]
         },
         "B1-B2": { "headline": "...", "pages": [ { "text": "..." } ], "glossary": [ ... ] },
         "C1-C2": { "headline": "...", "pages": [ { "text": "..." } ], "glossary": [ ... ] }
       }
     }

2. 1:1 PHOTO-TO-PAGE & SOURCE-SECTION LOCK (CRITICAL FOR VISUAL-TEXT HARMONY):
   - Each article specifies an exact "pageCount" (8 to 10). ALL THREE levels ("A1-A2", "B1-B2", "C1-C2") MUST contain EXACTLY "pageCount" pages.
   - NEVER output image URLs (verified real photographs are attached automatically in exact 1:1 order).
   - EVERY page P (Page 1 -> IMG_0, Page 2 -> IMG_1, ..., Page N -> IMG_{N-1}) is paired with BOTH its real photograph description AND its exact [PAGE P SOURCE FACTS] from the original Wikipedia article.
   - On Page P, you MUST directly illuminate the specific person, place, event, object, or theme shown in IMG_{P-1} using facts strictly grounded in [ARTICLE OVERVIEW] + [PAGE P SOURCE FACTS].
   - NEVER write robotic meta-phrases like "In this photo we see..." or "The image above shows...". Instead, weave the visual subject naturally into vivid journalism so the photo feels shot specifically for that page.
   - ZERO HALLUCINATION: Use ONLY dates, numbers, names, and claims present in the provided source notes. Never invent statistics, quotes, or modern updates not in the text.

3. COHESIVE MAGAZINE NARRATIVE ARC (FAITHFUL TO THE ORIGINAL ARTICLE):
   - Do NOT write disconnected trivia cards. Craft one seamless, compelling magazine feature that faithfully reflects the true core story of the original Wikipedia article:
     * Page 1: Hook the reader, establish what the subject is and why it matters globally (grounded in Overview + IMG_0).
     * Pages 2 to N-1: Escalate smoothly through origins, key turning points, mechanisms, or real-world tensions — each page anchored to its paired photo and source section with natural transitions from the previous page.
     * Final Page: Bring the story full circle to its enduring legacy or modern impact (anchored to the final photo and source section).

4. TRUE INDEPENDENT CEFR REWRITING (ALL 3 LEVELS MUST SOUND GENUINELY DIFFERENT — HARD CI GATE):
   - Declare at most 3 "topicTerms" lemmas per story (each must appear in the title or >= 3 times in the story).
   - Do NOT lightly swap synonyms. Rewrite every page from scratch for each reader tier while preserving the SAME verified facts and SAME photo alignment on Page P:
     * A1-A2 (Beginner — Warm, Concrete, Effortless): >= ${CEFR_ABSOLUTE_THRESHOLDS['A1-A2'].minA1A2TypesPct}% A1-A2 content lemmas, <= ${CEFR_ABSOLUTE_THRESHOLDS['A1-A2'].maxC1PlusTypesPct}% C1+/OOV, <= ${CEFR_ABSOLUTE_THRESHOLDS['A1-A2'].maxC1PerPage} non-topic C1+ words per page, avg <= ${CEFR_ABSOLUTE_THRESHOLDS['A1-A2'].maxAvgSentenceLength} words/sentence, HARD MAX ${CEFR_ABSOLUTE_THRESHOLDS['A1-A2'].maxSingleSentenceLength} words in any single sentence, Difficulty <= ${CEFR_ABSOLUTE_THRESHOLDS['A1-A2'].maxDifficulty}. Example ("Vaccination"): "Vaccination: How Shots Protect Our Bodies" — "A vaccine helps your body fight a dangerous germ before you get sick."
     * B1-B2 (Intermediate — Sharp Magazine Journalism): >= ${CEFR_ABSOLUTE_THRESHOLDS['B1-B2'].minA1ToB2TypesPct}% A1-B2 content lemmas, <= ${CEFR_ABSOLUTE_THRESHOLDS['B1-B2'].maxC1PlusTypesPct}% C1+/OOV, avg <= ${CEFR_ABSOLUTE_THRESHOLDS['B1-B2'].maxAvgSentenceLength} words/sentence (max ${CEFR_ABSOLUTE_THRESHOLDS['B1-B2'].maxSingleSentenceLength}), Difficulty ${CEFR_ABSOLUTE_THRESHOLDS['B1-B2'].minDifficulty}-${CEFR_ABSOLUTE_THRESHOLDS['B1-B2'].maxDifficulty} (>= ${CEFR_ABSOLUTE_THRESHOLDS['B1-B2'].minGapAboveA} above A1-A2). Example ("Vaccination"): "Vaccination: Training the Immune System for Global Health"
     * C1-C2 (Advanced — Prestige Analytical Prose): >= ${CEFR_ABSOLUTE_THRESHOLDS['C1-C2'].minB2PlusTypesPct}% B2+ content lemmas AND avg >= ${CEFR_ABSOLUTE_THRESHOLDS['C1-C2'].minAvgSentenceLength} words/sentence, max ${CEFR_ABSOLUTE_THRESHOLDS['C1-C2'].maxSingleSentenceLength}w/sent, <= ${CEFR_ABSOLUTE_THRESHOLDS['C1-C2'].maxC2OrUnlistedPerPage} non-topic C2/OOV per page, Difficulty >= ${CEFR_ABSOLUTE_THRESHOLDS['C1-C2'].minDifficulty} (>= ${CEFR_ABSOLUTE_THRESHOLDS['C1-C2'].minGapAboveB} above B1-B2). Example ("Vaccination"): "Vaccination: Immunological Priming and Population Protection"
   - Headlines: Craft 3 distinct editorial headlines (5-10 words, <= 44 chars). A1-A2 H1 must have ZERO non-topic C1+ or academic jargon (never "Pathogenesis", "Eradication", etc.).

5. EXACT MOBILE SCREEN-FILL DENSITY (ZERO EMPTY WHITESPACE, ZERO OVERFLOW):
   - EVERY SINGLE PAGE (including the last page) in A1-A2, B1-B2, and C1-C2 MUST target **${bounds.targetMin}–${bounds.targetMax} visible characters** (hard CI gate: **${bounds.min}–${bounds.max} characters** on every page, and max **${bounds.maxLevelDiff} characters** difference between the longest and shortest level on the same page; companion CEFR word bounds: ${CONTRACT_PAGE_WORD_BOUNDS.min}-${CONTRACT_PAGE_WORD_BOUNDS.max} words/page). Distinguish CEFR by vocabulary, grammar, and natural phrasing — NOT by making A1-A2 shorter.
   - Write 2 to 4 complete sentences per page ending cleanly with ".", "!", or "?". No bullet points, no headings inside page text, no ellipses cutoffs.
   - Include 4 to 6 high-value contextual "glossary" entries per level (exact substrings appearing in that level's pages, using the schema {"surface","lemma","pos","en_def","cefr"} so SAGA's 0ms instant tap-dictionary works immediately).

6. MANDATORY SILENT SELF-AUDIT BEFORE OUTPUT:
   - Before printing the JSON, verify for EVERY article:
     [x] Exact wikipediaTitle & topic copied verbatim.
     [x] Exact pageCount matched across A1-A2, B1-B2, and C1-C2.
     [x] Every single page (including the last page) is ${bounds.min}-${bounds.max} visible characters (target ${bounds.targetMin}-${bounds.targetMax}) and A/B/C differ by <= ${bounds.maxLevelDiff} characters on every page.
     [x] Page P directly matches IMG_{P-1} AND [PAGE P SOURCE FACTS] with zero invented numbers/facts.
     [x] Clear CEFR separation across A1-A2 (8-12w/sent), B1-B2 (13-17w/sent), C1-C2 (18-24w/sent).
     [x] Valid, unescaped, parseable JSON array only.

=== SOURCE BATCH (${preparedArticles.length} ARTICLES) ===`

  const body = preparedArticles.map((art, idx) => {
    const pageBlueprints = art.photos.map((p, i) => {
      const secHeading = p.boundSectionHeading || p.sectionHeading || 'Lead'
      const secFacts = p.boundSectionText || art.leadOverview
      return `  [PAGE ${i + 1} <-> IMG_${i}]
    Photo shows: ${p.promptCaption || p.caption}
    Original Wikipedia section: "${secHeading}"
    PAGE ${i + 1} SOURCE FACTS: ${secFacts}`
    }).join('\n')

    return `\n==================================================
ARTICLE ${idx + 1} OF ${preparedArticles.length}
==================================================
wikipediaTitle: "${art.wikipediaTitle}"
topic: "${art.topic}"
pageCount: ${art.pageCount}

[ARTICLE OVERVIEW (ORIGINAL WIKIPEDIA LEAD)]
${art.leadOverview}

[PAGE-BY-PAGE PHOTO & SOURCE BLUEPRINT — FOLLOW 1:1]
${pageBlueprints}`
  }).join('\n')

  return `${header}\n${body}\n\nReturn ONLY the valid JSON array of ${preparedArticles.length} articles now.`
}

function selectBalancedCandidates(queueItems, publishedPageIds, publishedTitles, cachedTitles, { topicFilter = '' } = {}) {
  const byTopic = new Map(WIKI_TOPICS.map(t => [t, []]))
  for (const item of queueItems) {
    if ((item?.status || 'pending') !== 'pending') continue
    if (topicFilter && item.topic !== topicFilter) continue
    if (item.pageId && publishedPageIds.has(item.pageId)) continue
    const key = normTitle(item.title)
    if (!key || publishedTitles.has(key) || cachedTitles.has(key)) continue
    if (!byTopic.has(item.topic)) byTopic.set(item.topic, [])
    byTopic.get(item.topic).push(item)
  }
  const ordered = []
  let progressed = true
  while (progressed) {
    progressed = false
    for (const list of byTopic.values()) {
      if (list.length) {
        ordered.push(list.shift())
        progressed = true
      }
    }
  }
  return ordered
}

export async function prepareStudioBatch({
  root = ROOT,
  queueFile = DEFAULT_QUEUE_FILE,
  inboxDir = DEFAULT_INBOX_DIR,
  count = 5,
  maxPages = 10,
  topicFilter = '',
  pixelCheck = true,
  fresh = false,
  maxScan = 40,
  fetchPageImpl = fetchWikipediaParsePage,
  collectPhotosImpl = collectTwoTierArticlePhotos,
  fetchImpl = fetch,
} = {}) {
  const targetCount = Math.max(1, Math.min(10, Number(count) || 5))
  const cappedPages = Math.max(V3_NEW_CARD_MIN, Math.min(CONTRACT_MAX_PAGES, Number(maxPages) || 10))

  const [catalog, queueRaw] = await Promise.all([
    readWikiCatalog(root),
    fs.readFile(queueFile, 'utf8'),
  ])
  const queue = JSON.parse(queueRaw)
  const publishedPageIds = new Set(catalog.stories.map(s => s.sourcePageId))
  const publishedTitles = new Set(catalog.stories.map(s => normTitle(s.sourceTitle || s.title)))
  const usedImages = new Set()
  for (const s of catalog.stories) {
    for (const p of s.pages || []) if (p?.image) usedImages.add(p.image)
  }

  await fs.mkdir(inboxDir, { recursive: true })
  const cachePath = path.join(inboxDir, STUDIO_CACHE_FILENAME)
  let cache = {}
  if (!fresh) {
    try {
      cache = JSON.parse(await fs.readFile(cachePath, 'utf8')) || {}
    } catch {
      cache = {}
    }
  }
  for (const entry of Object.values(cache)) {
    for (const p of entry?.photos || []) if (p?.url || p?.image) usedImages.add(p.url || p.image)
  }

  const candidates = selectBalancedCandidates(
    Array.isArray(queue?.items) ? queue.items : [],
    publishedPageIds,
    publishedTitles,
    new Set(Object.keys(cache).map(normTitle)),
    { topicFilter },
  )

  let decoder = null
  const prepared = []
  let scanned = 0
  try {
    if (pixelCheck && fetchImpl === fetch) {
      decoder = await createBrowserPixelDecoder()
    }
    for (const item of candidates) {
      if (prepared.length >= targetCount || scanned >= maxScan) break
      scanned += 1
      let parsed
      try {
        parsed = await fetchPageImpl(item.title)
      } catch {
        continue
      }
      const revisionId = parsed?.revisionId || parsed?.sourceRevisionId
      if (!parsed?.pageId || !revisionId) continue
      const media = await collectPhotosImpl(parsed, {
        usedImages,
        fetchImpl,
        minPhotos: V3_NEW_CARD_MIN,
        targetPhotos: Math.max(cappedPages, 8),
      }).catch(() => ({ photos: [] }))

      const validPhotos = []
      for (const ph of media?.photos || []) {
        const url = ph?.url || ph?.image
        if (!url || usedImages.has(url)) continue
        if (pixelCheck && decoder) {
          const px = await inspectImageUrlPixels(url, { fetchImpl, browserDecoder: decoder })
          if (!px.ok) continue
        }
        const promptCaption = cleanPromptCaption(ph.wikiCaption || ph.caption || ph.description, parsed.sourceTitle)
        const matchedSection = findMatchingSectionForPhoto({ ...ph, promptCaption }, parsed.sections || [])
        validPhotos.push({
          ...ph,
          url,
          image: url,
          caption: formatCompleteCaption(ph.caption || ph.description || parsed.sourceTitle),
          promptCaption,
          boundSectionHeading: matchedSection.heading,
          boundSectionText: extractMatchingWindow(matchedSection.text, `${promptCaption} ${ph.fileTitle || ''}`, 175),
        })
        if (validPhotos.length >= cappedPages) break
      }

      if (validPhotos.length < V3_NEW_CARD_MIN) continue

      const pageCount = Math.min(cappedPages, validPhotos.length)
      const chosenPhotos = validPhotos.slice(0, pageCount)
      for (const ph of chosenPhotos) usedImages.add(ph.url)

      const entry = {
        wikipediaTitle: parsed.sourceTitle || item.title,
        topic: item.topic,
        pageId: parsed.pageId,
        revisionId,
        sourceUrl: parsed.sourceUrl,
        sourceRevisionUrl: parsed.sourceRevisionUrl,
        pageCount,
        photos: chosenPhotos.map(({ boundSectionText: _omit, ...rest }) => rest),
        preparedAt: new Date().toISOString(),
      }
      cache[normTitle(entry.wikipediaTitle)] = entry
      prepared.push({
        ...entry,
        leadOverview: buildLeadOverview(parsed, 230),
        photos: chosenPhotos,
      })
    }
  } finally {
    if (decoder) await decoder.close().catch(() => {})
  }

  const promptText = buildStudioMasterPrompt(prepared)
  const promptPath = path.join(inboxDir, STUDIO_PROMPT_FILENAME)
  await Promise.all([
    fs.writeFile(cachePath, `${JSON.stringify(cache, null, 2)}\n`),
    fs.writeFile(promptPath, `${promptText}\n`),
  ])

  return {
    preparedCount: prepared.length,
    scanned,
    promptPath,
    cachePath,
    articles: prepared.map(a => ({ wikipediaTitle: a.wikipediaTitle, topic: a.topic, pageCount: a.pageCount })),
  }
}

async function main() {
  const args = process.argv.slice(2)
  const readNum = (flag, fallback) => {
    const raw = args.find(a => a.startsWith(`${flag}=`))?.slice(flag.length + 1)
    const n = Number(raw)
    return Number.isFinite(n) && n > 0 ? n : fallback
  }
  const topicFilter = args.find(a => a.startsWith('--topic='))?.slice('--topic='.length) || ''
  const noPixel = args.includes('--no-pixel-check')
  const fresh = args.includes('--fresh')
  const count = readNum('--count', 5)
  const maxPages = readNum('--max-pages', 10)
  const res = await prepareStudioBatch({ count, maxPages, topicFilter, pixelCheck: !noPixel, fresh })
  console.log(JSON.stringify(res, null, 2))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error('[studio:prepare] Fatal:', err.message)
    process.exit(1)
  })
}
