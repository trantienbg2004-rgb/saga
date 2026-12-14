#!/usr/bin/env node
/**
 * SAGA-005A Batch Pilot Kit — Source Pack Generator (`npm run factory:pack`).
 *
 * Selects 5 diverse topics from data/wiki_queue.json (deduped against public/wiki-reader/),
 * fetches grounded Wikipedia facts & Tier-1 filtered Commons/Wikipedia photos,
 * and writes a complete local Source Pack + AI prompt + V3 schema/sample + PO guide
 * outside git-tracked production files.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readWikiCatalog, EDITORIAL_PROFILE_LORE_CARDS_V3 } from './wiki/catalog.mjs'
import { fetchWikipediaParsePage } from './wiki/source.mjs'
import { collectTwoTierArticlePhotos } from './wiki/batch-media.mjs'
import {
  CAPTION_MAX_CHARS,
  CONTRACT_MAX_PAGES,
  CONTRACT_MIN_PAGES,
  CONTRACT_PAGE_CHAR_BOUNDS,
  CONTRACT_PHOTO_BOUNDS,
  HEADLINE_MAX_CHARS,
} from './lib/storyContract.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_OUT_DIR = path.join(ROOT, 'factory-output')

const normTitle = s => String(s || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const normUrl = s => String(s || '').trim().replace(/\/+$/, '').toLowerCase()

export function buildBatchWritingPrompt(topics) {
  const list = topics.map((t, i) => `${i + 1}. "${t.wikipediaTitle}" (Topic: ${t.topic}, Photos: ${t.photos.length})`).join('\n')
  return [
    'You are writing SAGA V3 ("lore-cards-v3") English reading articles for learners.',
    'Write 1 to 2 articles per response (or all 5 if within output limits) as a single valid JSON object: { "articles": [ ... ] }.',
    '',
    'STRICT CONTRACT (EVERY VIOLATION WILL BE REJECTED):',
    `- Levels: "A1-A2", "B1-B2", "C1-C2" (all 3 required, independent prose, matching ${CONTRACT_MIN_PAGES}..${CONTRACT_MAX_PAGES} pages per article, equal page count across all 3 levels).`,
    `- Headline (each level): 5..11 words, <= ${HEADLINE_MAX_CHARS} characters, Title Case, curiosity hook, NO "[Topic]: [A, B, C]" colon list.`,
    `- Page body (each page, all levels): ${CONTRACT_PAGE_CHAR_BOUNDS.min}..${CONTRACT_PAGE_CHAR_BOUNDS.max} characters (last page >= ${CONTRACT_PAGE_CHAR_BOUNDS.lastMin} chars; target ${CONTRACT_PAGE_CHAR_BOUNDS.targetMin}..${CONTRACT_PAGE_CHAR_BOUNDS.targetMax} chars, >= 28 words, 1-2 paragraphs, ~3 natural sentences). No generic filler closers.`,
    `- Page caption (each page): 3..10 words (target 5..8), <= ${CAPTION_MAX_CHARS} characters, complete phrase (no trailing "..." or dangling preposition), aligned with the paired photo.`,
    '- 1:1 Page-to-Photo: produce EXACTLY the number of pages listed for each topic (matching its verified photos).',
    '- Facts: use ONLY verified facts from each topic\'s factSheet below; never invent numbers, dates, or quotes.',
    '',
    'TOPICS:',
    list,
  ].join('\n')
}

export async function generateSourcePack({
  root = ROOT,
  outDir = DEFAULT_OUT_DIR,
  count = 5,
  minPhotosPerTopic = 4,
  fetchPageImpl = fetchWikipediaParsePage,
  collectPhotosImpl = collectTwoTierArticlePhotos,
} = {}) {
  const { stories } = await readWikiCatalog(root)
  const seenPageIds = new Set(stories.map(s => s.sourcePageId))
  const seenUrls = new Set(stories.map(s => normUrl(s.sourceUrl)).filter(Boolean))
  const seenTitles = new Set(stories.map(s => normTitle(s.sourceTitle || s.title)).filter(Boolean))
  const usedImages = new Set()
  for (const s of stories) {
    for (const p of s.pages || []) if (p?.image) usedImages.add(p.image)
  }

  const queueRaw = JSON.parse(await fs.readFile(path.join(root, 'data', 'wiki_queue.json'), 'utf8'))
  const pending = (queueRaw.items || [])
    .filter(item =>
      item.status === 'pending'
      && item.hasLeadImage !== false
      && !seenPageIds.has(item.pageId)
      && !seenTitles.has(normTitle(item.title)),
    )
    .sort((a, b) => {
      const rank = s => (s?.source === 'vital4_fa' ? 0 : s?.source === 'vital4_ga' ? 1 : 2)
      return rank(a) - rank(b)
    })

  // Pick diverse topics round-robin by category
  const byCategory = new Map()
  for (const item of pending) {
    const cat = item.topic || 'General'
    if (!byCategory.has(cat)) byCategory.set(cat, [])
    byCategory.get(cat).push(item)
  }
  const orderedCandidates = []
  const buckets = [...byCategory.values()]
  let idx = 0
  while (orderedCandidates.length < pending.length) {
    let added = false
    for (const b of buckets) {
      if (idx < b.length) {
        orderedCandidates.push(b[idx])
        added = true
      }
    }
    if (!added) break
    idx += 1
  }

  const selectedTopics = []
  const licenseManifest = []
  let scanned = 0
  const maxScan = Math.max(count * 5, 25)
  for (const cand of orderedCandidates) {
    if (selectedTopics.length >= count || scanned >= maxScan) break
    scanned += 1
    let parsed
    try {
      parsed = await fetchPageImpl(cand.title)
    } catch {
      continue
    }
    const revisionId = parsed?.revisionId || parsed?.sourceRevisionId
    if (!parsed?.pageId || !revisionId) continue
    if (seenPageIds.has(parsed.pageId) || seenUrls.has(normUrl(parsed.sourceUrl)) || seenTitles.has(normTitle(parsed.sourceTitle))) {
      continue
    }

    const media = await collectPhotosImpl(parsed, { usedImages, minPhotos: minPhotosPerTopic, targetPhotos: 5 })
    const validPhotos = (media?.photos || []).filter(p => {
      const img = p?.image || p?.url
      return img && !usedImages.has(img)
    })
    console.error(`[factory:pack] scanned ${scanned}/${maxScan}: "${parsed.sourceTitle}" (${cand.topic}) -> ${validPhotos.length} photos`)
    if (validPhotos.length < minPhotosPerTopic) continue

    const usable = validPhotos.slice(0, Math.min(5, validPhotos.length))
    for (const p of usable) usedImages.add(p.image || p.url)
    seenPageIds.add(parsed.pageId)
    seenUrls.add(normUrl(parsed.sourceUrl))
    seenTitles.add(normTitle(parsed.sourceTitle))

    const factSheet = (parsed.sections || [])
      .filter(s => s?.text?.trim())
      .slice(0, 6)
      .map((s, i) => ({ id: `P${i + 1}`, heading: s.heading || 'Lead', excerpt: s.text.trim().slice(0, 420) }))

    const photosMeta = usable.map((p, i) => {
      const prov = p.provenance || p.imageProvenance || {}
      const imgUrl = p.image || p.url
      licenseManifest.push({
        topic: cand.topic,
        wikipediaTitle: parsed.sourceTitle,
        pageIndex: i,
        imageUrl: imgUrl,
        fileTitle: p.fileTitle || prov.evidence?.fileTitle || '',
        authorOrCredit: prov.credit || '',
        license: prov.license || '',
        licenseUrl: prov.licenseUrl || '',
        imagePageUrl: prov.imagePageUrl || '',
        sourceArticleUrl: parsed.sourceUrl,
        width: p.width || 0,
        height: p.height || 0,
        tier1Filtered: true,
        visual_verified_by: 'pending_inspection',
      })
      return {
        pageIndex: i,
        imageUrl: imgUrl,
        width: p.width || 0,
        height: p.height || 0,
        defaultCaption: p.caption || '',
        credit: prov.credit || '',
        license: prov.license || '',
        licenseUrl: prov.licenseUrl || '',
        imagePageUrl: prov.imagePageUrl || '',
        originType: prov.originType || 'wikimedia-commons',
      }
    })

    selectedTopics.push({
      topic: cand.topic,
      wikipediaTitle: parsed.sourceTitle,
      sourcePageId: parsed.pageId,
      sourceRevisionId: revisionId,
      sourceUrl: parsed.sourceUrl,
      sourceRevisionUrl: parsed.sourceRevisionUrl,
      targetEditorialProfile: EDITORIAL_PROFILE_LORE_CARDS_V3,
      recommendedPages: usable.length,
      factSheet,
      photos: photosMeta,
    })
  }

  await fs.mkdir(outDir, { recursive: true })
  const sourcePack = {
    generatedAt: new Date().toISOString(),
    schemaVersion: EDITORIAL_PROFILE_LORE_CARDS_V3,
    contractBounds: {
      pages: { min: CONTRACT_MIN_PAGES, max: CONTRACT_MAX_PAGES },
      pageChars: CONTRACT_PAGE_CHAR_BOUNDS,
      headlineMaxChars: HEADLINE_MAX_CHARS,
      captionMaxChars: CAPTION_MAX_CHARS,
      photo: CONTRACT_PHOTO_BOUNDS,
    },
    topics: selectedTopics,
  }
  const promptText = buildBatchWritingPrompt(selectedTopics)
  const sampleSchema = {
    articles: [
      {
        wikipediaTitle: selectedTopics[0]?.wikipediaTitle || 'Example Topic',
        topic: selectedTopics[0]?.topic || 'History & Geography',
        variants: {
          'A1-A2': {
            headline: 'Five to Eleven Words Under 44 Chars',
            pages: Array.from({ length: selectedTopics[0]?.recommendedPages || 4 }, (_, i) => ({
              text: `Page ${i + 1} simple A1-A2 English text between 205 and 235 characters (hard bounds 205 to 245, within 20 chars of B/C) grounded in the factSheet.`,
              caption: `Short photo caption ${i + 1}`,
            })),
          },
          'B1-B2': { headline: 'Five to Eleven Words Under 44 Chars', pages: [] },
          'C1-C2': { headline: 'Five to Eleven Words Under 44 Chars', pages: [] },
        },
      },
    ],
  }

  const poGuide = [
    '# SAGA Batch Pilot Kit — Hướng dẫn cho Product Owner',
    '',
    '1. Gửi file `source-pack-5.json` và `PROMPT_FOR_AI.md` cho ChatGPT hoặc Gemini (có thể yêu cầu viết 1–2 bài mỗi lượt để tránh cắt JSON).',
    '2. Lưu kết quả JSON AI trả về vào thư mục `content-inbox/` (ví dụ `content-inbox/pilot-01.json`).',
    '3. Báo Antigravity kiểm tra và import thử (`npm run factory:ingest`).',
    '4. Nếu có trang chưa đạt chuẩn, Antigravity sẽ xuất `repair-pack.json` chỉ rõ bài/trang/cấp độ cần sửa để bạn gửi lại AI sửa đúng phần đó.',
  ].join('\n')

  await fs.writeFile(path.join(outDir, 'source-pack-5.json'), `${JSON.stringify(sourcePack, null, 2)}\n`)
  await fs.writeFile(path.join(outDir, 'PROMPT_FOR_AI.md'), `${promptText}\n`)
  await fs.writeFile(path.join(outDir, 'SCHEMA_AND_SAMPLE_V3.json'), `${JSON.stringify(sampleSchema, null, 2)}\n`)
  await fs.writeFile(path.join(outDir, 'LICENSE_MANIFEST.json'), `${JSON.stringify(licenseManifest, null, 2)}\n`)
  await fs.writeFile(path.join(outDir, 'PO_GUIDE.md'), `${poGuide}\n`)

  return { outDir, topicCount: selectedTopics.length, photoCount: licenseManifest.length, topics: selectedTopics }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  generateSourcePack().then(res => {
    console.log(JSON.stringify({ ok: true, outDir: res.outDir, topicCount: res.topicCount, photoCount: res.photoCount, titles: res.topics.map(t => t.wikipediaTitle) }, null, 2))
  }).catch(err => {
    console.error('[factory:pack] ERROR:', err.message)
    process.exitCode = 1
  })
}
