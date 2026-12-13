/**
 * Open-knowledge source adapters (NASA Earth Observatory, USGS, NOAA, EU Horizon)
 * for SAGA Autonomous Engine V2.
 * Fail-closed rights verification for text and individual first-party images;
 * never spoofs Wikipedia pageId or revisionId.
 */
import { createHash } from 'node:crypto'
import { load } from 'cheerio'
import { source as nasaEarthSource } from '../discover/sources/nasaEarth.mjs'
import { source as horizonSource } from '../discover/sources/horizon.mjs'
import { allowedHost, canonicalUrl, compact, rssField, wordCount } from '../discover/clean.mjs'
import { rightsDecision } from '../discover/rights.mjs'
import { isApprovedPhotoOrigin } from '../lib/storyContract.mjs'
import { WIKI_TOPICS } from './discovery.mjs'

const UA = 'SAGA-Wiki/0.1 (https://saga.id.vn; https://github.com/trantienbg2004-rgb/daily-lore-english)'
const sha256 = text => createHash('sha256').update(String(text || '')).digest('hex')

const usgsSource = Object.freeze({
  id: 'usgs',
  name: 'U.S. Geological Survey',
  feedUrls: ['https://www.usgs.gov/news/featured-story/feed'],
  hosts: ['www.usgs.gov', 'usgs.gov'],
  imageHosts: ['www.usgs.gov', 'usgs.gov', 'd9-wret.s3.us-west-2.amazonaws.com'],
  fetchFullText: true,
  rightsPolicy: 'usgs-public-domain',
  policyUrl: 'https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits',
  defaultTopic: 'Environment',
})

const noaaSource = Object.freeze({
  id: 'noaa',
  name: 'NOAA Climate & Ocean',
  feedUrls: ['https://www.climate.gov/feeds/all.rss'],
  hosts: ['www.climate.gov', 'climate.gov', 'www.noaa.gov', 'oceanservice.noaa.gov'],
  imageHosts: ['www.climate.gov', 'climate.gov', 'www.noaa.gov', 'oceanservice.noaa.gov'],
  fetchFullText: true,
  rightsPolicy: 'noaa-public-domain',
  policyUrl: 'https://www.noaa.gov/disclaimer',
  defaultTopic: 'Environment',
})

export const OPEN_KNOWLEDGE_SOURCES = Object.freeze([
  {
    ...nasaEarthSource,
    imageHosts: ['science.nasa.gov', 'eoimages.gsfc.nasa.gov', 'images-assets.nasa.gov', 'assets.science.nasa.gov'],
    photoOriginType: 'nasa-public-domain',
    defaultTopic: 'Science & Technology',
  },
  {
    ...usgsSource,
    photoOriginType: 'usgs-public-domain',
  },
  {
    ...noaaSource,
    photoOriginType: 'noaa-public-domain',
  },
  {
    ...horizonSource,
    imageHosts: [],
    photoOriginType: null,
    defaultTopic: 'Science & Technology',
  },
])

const THIRD_PARTY_RE = /\b(?:reuters|associated press|\bap photo\b|getty images|shutterstock|alamy|afp|istock|dreamstime|all rights reserved|used with permission|copyrighted|non-commercial|no derivatives|paywall|subscribe to continue reading)\b/i
const BLOCKED_IMG_EXT = /\.(?:svg|gif|tif|tiff|pdf|mp4|webm|ico)$/i
const BLOCKED_IMG_NAME = /\b(?:logo|icon|badge|avatar|banner|button|placeholder|map|chart|graph|diagram|infographic)\b/i

export function classifyOpenSourceTopic(title, summary = '', defaultTopic = 'Science & Technology') {
  const text = `${title || ''} ${summary || ''}`.toLowerCase()
  if (/\b(?:health|disease|medicine|vaccine|virus|cancer|medical|nutrition|hospital)\b/.test(text)) return 'Health'
  if (/\b(?:climate|ocean|glacier|wildfire|forest|volcano|earthquake|flood|coral|species|ecosystem|river|drought|hurricane|ice|weather|geolog)\b/.test(text)) return 'Environment'
  if (/\b(?:ancient|archaeolog|history|century|museum|heritage|civilization)\b/.test(text)) return 'History & Geography'
  if (/\b(?:econom|trade|market|energy|industry|manufactur|battery|supply chain)\b/.test(text)) return 'Economy'
  if (/\b(?:policy|regulation|government|treaty|law|eu)\b/.test(text)) return 'Politics'
  if (/\b(?:space|satellite|telescope|nasa|quantum|robot|ai|computing|physics|solar|planet|laser|sensor|technology)\b/.test(text)) return 'Science & Technology'
  if (/\b(?:education|city|cities|urban|community|society|transport)\b/.test(text)) return 'Society'
  return WIKI_TOPICS.includes(defaultTopic) ? defaultTopic : 'Science & Technology'
}

export function buildOpenSourceId(sourceOrigin, url) {
  return sha256(`${sourceOrigin}|${canonicalUrl(url) || url}`).slice(0, 16)
}

function parseRssOrAtomItems(xml) {
  const items = []
  const itemMatches = String(xml || '').match(/<(?:item|entry)\b[\s\S]*?<\/(?:item|entry)\s*>/gi) || []
  for (const block of itemMatches) {
    const title = rssField(block, ['title'])
    let link = rssField(block, ['link', 'guid', 'id'])
    if (!link) {
      const atomLink = block.match(/<link\b[^>]*href=["']([^"']+)["']/i)
      if (atomLink) link = atomLink[1]
    }
    const cleanUrl = canonicalUrl(link)
    const description = rssField(block, ['description', 'summary', 'content:encoded', 'content'])
    const pubDate = rssField(block, ['pubDate', 'published', 'updated', 'dc:date'])
    if (title && cleanUrl) items.push({ title, url: cleanUrl, summary: description, publishedAt: pubDate })
  }
  return items
}

export function parseOpenSourceArticleHtml(html, {
  sourceConfig,
  url,
  title = '',
  publishedAt = '',
  retrievedAt = new Date(),
} = {}) {
  if (!sourceConfig || !OPEN_KNOWLEDGE_SOURCES.some(s => s.id === sourceConfig.id)) {
    throw Error('Unsupported open-knowledge source')
  }
  const cleanUrl = canonicalUrl(url)
  if (!cleanUrl || !allowedHost(cleanUrl, sourceConfig.hosts)) {
    throw Error(`Open-source URL host rejected: ${url}`)
  }
  if (typeof html !== 'string' || html.length < 400 || html.length > 4_000_000) {
    throw Error('Open-source HTML unavailable or oversized')
  }

  const $ = load(html)
  $('script,style,noscript,nav,header,footer,aside,.nav,.sidebar,.comments,.related,.share,.cookie').remove()
  const pageTitle = compact($('h1').first().text() || $('title').first().text() || title)
  const cleanTitle = pageTitle || String(title || '').trim()
  const author = compact($('[rel="author"],.author,.byline,meta[name="author"]').first().attr('content') || $('[rel="author"],.author,.byline').first().text())
  const licenseHref = $('a[href*="creativecommons.org/licenses/by/"]').first().attr('href') || ''
  const fullBodyText = compact($('article,main,.entry-content,.article-body').first().text() || $('body').text())

  const paragraphs = []
  const seenPara = new Set()
  const rootSel = $('article,main,.entry-content,.article-body').first()
  const container = rootSel.length ? rootSel : $('body')
  container.find('p').each((_, el) => {
    const text = compact($(el).text())
    if (wordCount(text) < 22 || text.length > 2800) return
    if (THIRD_PARTY_RE.test(text)) return
    if (seenPara.has(text)) return
    seenPara.add(text)
    paragraphs.push(text)
  })

  const joinedText = paragraphs.join('\n\n')
  const totalWords = wordCount(joinedText)
  if (paragraphs.length < 3 || totalWords < 220) {
    throw Error(`Open-source article too short after cleaning (${totalWords}w)`)
  }

  const hasThirdParty = THIRD_PARTY_RE.test(fullBodyText)
  const hasSyndicated = /\b(?:republished with permission|syndicated|originally published in|courtesy of (?:reuters|ap|afp|getty))\b/i.test(fullBodyText)
  let textLicense = ''
  let textLicenseUrl = ''
  let attribution = ''

  if (sourceConfig.id === 'horizon') {
    const rd = rightsDecision(sourceConfig, {
      text: joinedText,
      author,
      explicitLicense: licenseHref,
      hasSyndicatedRights: hasSyndicated,
      hasThirdPartyNotice: hasThirdParty,
    })
    if (!rd.textAllowed) throw Error(`Horizon rights gate rejected: ${rd.reason}`)
    textLicense = 'CC BY 4.0'
    textLicenseUrl = 'https://creativecommons.org/licenses/by/4.0/'
    attribution = `Adapted from Horizon Magazine (${author}), licensed under CC BY 4.0. Source does not endorse SAGA.`
  } else {
    if (hasThirdParty || hasSyndicated) {
      throw Error(`Open-source third-party rights notice detected on ${sourceConfig.id}`)
    }
    textLicense = 'Public Domain (US Government)'
    textLicenseUrl = 'https://creativecommons.org/publicdomain/mark/1.0/'
    attribution = `Adapted from ${sourceConfig.name} (${sourceConfig.policyUrl}), US Government Public Domain work. Source does not endorse SAGA.`
  }

  // Extract first-party public-domain photos ONLY when host and credit verify clean origin
  const preverifiedPhotos = []
  if (sourceConfig.photoOriginType && Array.isArray(sourceConfig.imageHosts) && sourceConfig.imageHosts.length) {
    const seenImg = new Set()
    container.find('figure, img').each((_, el) => {
      const $el = $(el)
      const $img = $el.is('img') ? $el : $el.find('img').first()
      if (!$img.length) return
      let src = String($img.attr('src') || $img.attr('data-src') || '').trim()
      if (!src) return
      try { src = new URL(src, cleanUrl).href } catch { return }
      if (!allowedHost(src, sourceConfig.imageHosts) || seenImg.has(src)) return
      if (BLOCKED_IMG_EXT.test(src)) return
      const caption = compact($el.is('figure') ? $el.find('figcaption').first().text() : '') || compact($img.attr('alt'))
      if (!caption || BLOCKED_IMG_NAME.test(`${src} ${caption}`) || THIRD_PARTY_RE.test(caption)) return
      const w = Number($img.attr('width') || 0)
      const h = Number($img.attr('height') || 0)
      if ((w > 0 && w < 640) || (h > 0 && h < 350)) return
      const credit = `${sourceConfig.name} (Public Domain)`
      const provenance = {
        credit,
        license: 'Public Domain (US Government)',
        licenseUrl: 'https://creativecommons.org/publicdomain/mark/1.0/',
        imageAttribution: credit,
        imagePageUrl: cleanUrl,
        sourceImageUrl: cleanUrl,
        sourceRevisionUrl: cleanUrl,
        originType: sourceConfig.photoOriginType,
      }
      if (!isApprovedPhotoOrigin(src, provenance)) return
      seenImg.add(src)
      preverifiedPhotos.push({
        url: src,
        fileTitle: `${sourceConfig.id}:${sha256(src).slice(0, 12)}`,
        mime: /\.png(?:$|\?)/i.test(src) ? 'image/png' : 'image/jpeg',
        width: w >= 640 ? w : 960,
        height: h >= 350 ? h : 640,
        caption: caption.slice(0, 320),
        wikiCaption: caption.slice(0, 320),
        alt: compact($img.attr('alt')).slice(0, 250),
        section: preverifiedPhotos.length === 0 ? 'Lead' : 'Body',
        sectionIndex: preverifiedPhotos.length === 0 ? 0 : 1,
        sectionHeading: preverifiedPhotos.length === 0 ? 'Lead' : 'Body',
        isLeadImage: preverifiedPhotos.length === 0,
        position: preverifiedPhotos.length,
        originType: sourceConfig.photoOriginType,
        provenance,
      })
    })
  }

  const sourceContentHash = sha256(joinedText)
  const sourceId = buildOpenSourceId(sourceConfig.id, cleanUrl)
  const sourceVersion = `sha256:${sourceContentHash.slice(0, 12)}`
  const sections = [{ sectionIndex: 0, heading: 'Lead', text: joinedText, paragraphs, embeddedImages: [] }]

  return {
    pageId: null,
    sourceOrigin: sourceConfig.id,
    sourceId,
    sourceContentHash,
    sourceVersion,
    sourceTitle: cleanTitle,
    sourceUrl: cleanUrl,
    sourceName: sourceConfig.name,
    publisher: sourceConfig.name,
    sourceRevisionId: null,
    sourceRevisionUrl: cleanUrl,
    sourceRetrievedAt: (retrievedAt instanceof Date ? retrievedAt : new Date(retrievedAt)).toISOString(),
    publishedAt: publishedAt || '',
    textLicense,
    textLicenseUrl,
    attribution,
    sections,
    paragraphs,
    paragraphDetails: paragraphs.map(text => ({ sectionIndex: 0, heading: 'Lead', text })),
    figures: [],
    preverifiedPhotos,
    wordCount: totalWords,
  }
}

export async function fetchOpenSourceCandidates({
  sources = OPEN_KNOWLEDGE_SOURCES,
  fetchImpl = fetch,
  maxPerSource = 12,
  spacingMs = 150,
} = {}) {
  const out = []
  const seenUrls = new Set()
  for (const src of sources) {
    let collected = 0
    for (const feedUrl of src.feedUrls || []) {
      if (collected >= maxPerSource) break
      try {
        const res = await fetchImpl(feedUrl, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(12_000) })
        if (!res?.ok) continue
        const xml = await res.text()
        for (const item of parseRssOrAtomItems(xml)) {
          if (collected >= maxPerSource) break
          if (seenUrls.has(item.url) || !allowedHost(item.url, src.hosts)) continue
          seenUrls.add(item.url)
          const topic = classifyOpenSourceTopic(item.title, item.summary, src.defaultTopic)
          out.push({
            title: item.title,
            topic,
            source: src.id,
            sourceOrigin: src.id,
            sourceId: buildOpenSourceId(src.id, item.url),
            sourceUrl: item.url,
            priority: 1,
            rankBoost: src.photoOriginType ? 24 : 16,
            hasLeadImage: Boolean(src.photoOriginType),
            embeddedPhotoEstimate: src.photoOriginType ? 2 : 0,
            pageLength: 18000,
          })
          collected++
        }
        if (fetchImpl === fetch && spacingMs > 0) await new Promise(r => setTimeout(r, spacingMs))
      } catch {
        // Non-fatal: continue to remaining open-knowledge feeds
      }
    }
  }
  return out
}

export async function fetchOpenSourceArticle(candidate, { fetchImpl = fetch, timeoutMs = 15_000 } = {}) {
  const srcId = String(candidate?.sourceOrigin || candidate?.source || '').trim()
  const sourceConfig = OPEN_KNOWLEDGE_SOURCES.find(s => s.id === srcId)
  if (!sourceConfig) throw Error(`Unknown open-source origin: ${srcId}`)
  const url = canonicalUrl(candidate?.sourceUrl || '')
  if (!url || !allowedHost(url, sourceConfig.hosts)) throw Error(`Invalid open-source URL: ${candidate?.sourceUrl}`)
  const res = await fetchImpl(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(timeoutMs) })
  if (!res?.ok) throw Error(`Open-source HTTP ${res?.status || 0} for ${url}`)
  const html = await res.text()
  return parseOpenSourceArticleHtml(html, {
    sourceConfig,
    url,
    title: candidate?.title || '',
    publishedAt: candidate?.publishedAt || '',
  })
}
