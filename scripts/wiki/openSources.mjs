/**
 * Open-knowledge source adapters (NASA Earth Observatory, USGS, NOAA, EU Horizon)
 * for SAGA Autonomous Engine V2.
 * Fail-closed per-text and per-image rights verification; probes real binary image
 * headers (JPEG/PNG/WebP) instead of assuming dimensions; never spoofs Wikipedia IDs.
 */
import { createHash } from 'node:crypto'
import { load } from 'cheerio'
import { source as nasaEarthSource } from '../discover/sources/nasaEarth.mjs'
import { source as horizonSource } from '../discover/sources/horizon.mjs'
import { allowedHost, canonicalUrl, compact, rssField, wordCount } from '../discover/clean.mjs'
import { rightsDecision } from '../discover/rights.mjs'
import { CONTRACT_PHOTO_BOUNDS, isApprovedPhotoOrigin } from '../lib/storyContract.mjs'
import { isUnsafePhotoMetadata } from './batch-media.mjs'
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
  verifiedForAutoPublish: false,
  rightsPolicy: 'usgs-public-domain',
  policyUrl: 'https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits',
  defaultTopic: 'Environment',
  textProofRe: /\b(?:U\.S\. Geological Survey|USGS|United States Geological Survey)\b/i,
  imageProofRe: /\b(?:USGS|U\.S\. Geological Survey|United States Geological Survey)\b/i,
})

const noaaSource = Object.freeze({
  id: 'noaa',
  name: 'NOAA Climate & Ocean',
  feedUrls: ['https://www.climate.gov/feeds/all.rss'],
  hosts: ['www.climate.gov', 'climate.gov', 'www.noaa.gov', 'oceanservice.noaa.gov'],
  imageHosts: ['www.climate.gov', 'climate.gov', 'www.noaa.gov', 'oceanservice.noaa.gov'],
  fetchFullText: true,
  verifiedForAutoPublish: false,
  rightsPolicy: 'noaa-public-domain',
  policyUrl: 'https://www.noaa.gov/disclaimer',
  defaultTopic: 'Environment',
  textProofRe: /\b(?:NOAA|National Oceanic and Atmospheric Administration|NOAA Climate\.gov|National Weather Service)\b/i,
  imageProofRe: /\b(?:NOAA|National Weather Service|NESDIS|Climate\.gov)\b/i,
})

export const OPEN_KNOWLEDGE_SOURCES = Object.freeze([
  {
    ...nasaEarthSource,
    imageHosts: ['science.nasa.gov', 'eoimages.gsfc.nasa.gov', 'images-assets.nasa.gov', 'assets.science.nasa.gov'],
    photoOriginType: 'nasa-public-domain',
    verifiedForAutoPublish: false,
    defaultTopic: 'Science & Technology',
    textProofRe: /\b(?:NASA Earth Observatory|NASA\/GSFC|NASA\/JPL|National Aeronautics and Space Administration|NASA)\b/i,
    imageProofRe: /\b(?:NASA|Earth Observatory|Landsat|MODIS|VIIRS|GSFC|JPL)\b/i,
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
    verifiedForAutoPublish: false,
    defaultTopic: 'Science & Technology',
  },
])

const THIRD_PARTY_RE = /\b(?:reuters|associated press|\bap photo\b|getty images|shutterstock|alamy|afp|istock|dreamstime|all rights reserved|used with permission|copyrighted|non-commercial|no derivatives|paywall|subscribe to continue reading|maxar|planet labs|digitalglobe|airbus|european space agency|\besa\b|\bjaxa\b|\bcnes\b|\bcsa\b|\bdlr\b|\bisro\b|copernicus|university of|institute of)\b|©/i
const THIRD_PARTY_CREDIT_RE = /\b(?:courtesy of|photo by|credit:|image by|source:)\s+(?!(?:nasa|usgs|noaa|u\.s\. geological survey|national weather service|earth observatory|us geological survey)\b)/i
const MIXED_CREDIT_RE = /\b(?:nasa|usgs|noaa|earth observatory)\s*(?:\/|&|\+|\band\b|\bwith\b)\s*(?!(?:nasa|usgs|noaa|gsfc|jpl|earth observatory|national weather service|nesdis|landsat|modis|viirs|us government|u\.s\. geological survey)\b)[a-z]{2,}|\b(?!(?:nasa|usgs|noaa|gsfc|jpl|earth|landsat|modis|viirs|nesdis|image|photo|credit)\b)[a-z]{2,}\s*\/\s*(?:nasa|usgs|noaa)\b/i
const BLOCKED_IMG_EXT = /\.(?:svg|gif|tif|tiff|pdf|mp4|webm|ico)$/i
const BLOCKED_IMG_NAME = /\b(?:logo|icon|badge|avatar|banner|button|placeholder|map|chart|graph|diagram|infographic)\b/i

function extractStructuredRightsMeta($) {
  const metaFields = []
  const push = (label, val) => {
    const v = compact(val)
    if (v) metaFields.push(`${label}: ${v}`)
  }
  const metaNames = ['author', 'publisher', 'DC.creator', 'DC.publisher', 'DC.rights', 'dcterms.creator', 'dcterms.publisher', 'dcterms.rights', 'og:site_name']
  for (const name of metaNames) {
    $(`meta[name="${name}"], meta[property="${name}"]`).each((_, el) => {
      push(`meta:${name}`, $(el).attr('content'))
    })
  }
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const parsed = JSON.parse($(el).text() || '{}')
      const nodes = Array.isArray(parsed) ? parsed : (Array.isArray(parsed['@graph']) ? parsed['@graph'] : [parsed])
      for (const n of nodes) {
        if (!n || typeof n !== 'object') continue
        const auth = Array.isArray(n.author) ? n.author.map(a => a?.name || a).join(', ') : (n.author?.name || n.author)
        const pub = n.publisher?.name || n.publisher
        const lic = n.license?.url || n.license
        const holder = n.copyrightHolder?.name || n.copyrightHolder
        if (typeof auth === 'string') push('jsonld:author', auth)
        if (typeof pub === 'string') push('jsonld:publisher', pub)
        if (typeof lic === 'string') push('jsonld:license', lic)
        if (typeof holder === 'string') push('jsonld:copyrightHolder', holder)
      }
    } catch {
      // ignore invalid JSON-LD
    }
  })
  $('[rel="author"],.author,.byline,.article-credit,.rights,.license').each((_, el) => {
    push('byline', $(el).text())
  })
  return metaFields
}

/** Parse real raster dimensions & MIME from JPEG/PNG/WebP binary headers (0 external deps). */
export function probeImageDimensionsFromBuffer(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || [])
  if (buf.length < 16) return null
  // PNG: 8-byte signature + IHDR width/height at offsets 16..24
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    const width = buf.readUInt32BE(16)
    const height = buf.readUInt32BE(20)
    return width > 0 && height > 0 ? { width, height, mime: 'image/png' } : null
  }
  // WebP: RIFF....WEBP + VP8 / VP8L / VP8X chunk
  if (buf.length >= 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buf.toString('ascii', 12, 16)
    if (chunk === 'VP8X') {
      const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16))
      const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16))
      return width > 0 && height > 0 ? { width, height, mime: 'image/webp' } : null
    }
    if (chunk === 'VP8 ' && buf.length >= 30) {
      const width = buf.readUInt16LE(26) & 0x3fff
      const height = buf.readUInt16LE(28) & 0x3fff
      return width > 0 && height > 0 ? { width, height, mime: 'image/webp' } : null
    }
    if (chunk === 'VP8L' && buf.length >= 25) {
      const bits = buf.readUInt32LE(21)
      const width = (bits & 0x3fff) + 1
      const height = ((bits >> 14) & 0x3fff) + 1
      return width > 0 && height > 0 ? { width, height, mime: 'image/webp' } : null
    }
  }
  // JPEG: 0xFF 0xD8 followed by SOF0..SOF3/SOF5..SOF7/SOF9..SOF11/SOF13..SOF15 markers
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) { offset++; continue }
      while (offset < buf.length && buf[offset] === 0xff) offset++
      if (offset >= buf.length) break
      const marker = buf[offset++]
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue
      if (offset + 2 > buf.length) break
      const segLen = buf.readUInt16BE(offset)
      if (segLen < 2 || offset + segLen > buf.length) break
      const isSof = (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)
      if (isSof && segLen >= 7) {
        const height = buf.readUInt16BE(offset + 3)
        const width = buf.readUInt16BE(offset + 5)
        return width > 0 && height > 0 ? { width, height, mime: 'image/jpeg' } : null
      }
      offset += segLen
    }
  }
  return null
}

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
  const rightsMetaFields = extractStructuredRightsMeta($)
  const rightsMetaBlob = rightsMetaFields.join(' | ')
  $('script,style,noscript,nav,header,footer,aside,.nav,.sidebar,.comments,.related,.share,.cookie').remove()
  const pageTitle = compact($('h1').first().text() || $('title').first().text() || title)
  const cleanTitle = pageTitle || String(title || '').trim()
  const author = compact($('[rel="author"],.author,.byline,meta[name="author"]').first().attr('content') || $('[rel="author"],.author,.byline').first().text())
  const licenseHref = $('a[href*="creativecommons.org/licenses/by/"]').first().attr('href') || ''

  const paragraphs = []
  const seenPara = new Set()
  const rootSel = $('article,main,.entry-content,.article-body').first()
  const container = rootSel.length ? rootSel : $('body')
  container.find('p').each((_, el) => {
    const text = compact($(el).text())
    if (wordCount(text) < 22 || text.length > 2800) return
    if (THIRD_PARTY_RE.test(text) || THIRD_PARTY_CREDIT_RE.test(text)) return
    if (seenPara.has(text)) return
    seenPara.add(text)
    paragraphs.push(text)
  })

  const joinedText = paragraphs.join('\n\n')
  const totalWords = wordCount(joinedText)
  if (paragraphs.length < 3 || totalWords < 220) {
    throw Error(`Open-source article too short after cleaning (${totalWords}w)`)
  }

  const bodyClone = $('body').clone()
  bodyClone.find('figure,figcaption').remove()
  const textOnlyBody = compact(bodyClone.text())
  const hasThirdParty = THIRD_PARTY_RE.test(textOnlyBody) || THIRD_PARTY_CREDIT_RE.test(textOnlyBody) || THIRD_PARTY_RE.test(rightsMetaBlob) || MIXED_CREDIT_RE.test(rightsMetaBlob)
  const hasSyndicated = /\b(?:republished with permission|syndicated|originally published in|courtesy of (?:reuters|ap|afp|getty))\b/i.test(`${textOnlyBody} ${rightsMetaBlob}`)
  let textLicense = ''
  let textLicenseUrl = ''
  let attribution = ''
  let textRightsEvidence = ''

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
    textRightsEvidence = `author=${author}; license=${licenseHref}`
  } else {
    if (hasThirdParty || hasSyndicated) {
      throw Error(`Open-source third-party rights notice detected on ${sourceConfig.id}`)
    }
    // NEVER infer authorship from body prose mentioning an agency name; require explicit structured authorship/publisher/rights metadata.
    const matchedMeta = rightsMetaFields.filter(f => sourceConfig.textProofRe && sourceConfig.textProofRe.test(f))
    if (!matchedMeta.length) {
      throw Error(`Open-source missing explicit first-party ${sourceConfig.name} authorship/public-domain metadata proof`)
    }
    textLicense = 'Public Domain (US Government)'
    textLicenseUrl = 'https://creativecommons.org/publicdomain/mark/1.0/'
    attribution = `Adapted from ${sourceConfig.name} (${sourceConfig.policyUrl}), US Government Public Domain work. Source does not endorse SAGA.`
    textRightsEvidence = matchedMeta.slice(0, 3).join('; ').slice(0, 320)
  }

  // Extract candidate first-party photos ONLY when per-image agency credit is explicitly present
  // and no third-party or mixed credit appears. Dimensions stay null until verified from real image headers.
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
      const figureText = compact($el.is('figure') ? $el.text() : $el.parent().text())
      const caption = compact($el.is('figure') ? $el.find('figcaption').first().text() : '') || compact($img.attr('alt'))
      const imgAuditBlob = `${caption} ${figureText}`
      if (!caption || BLOCKED_IMG_NAME.test(`${src} ${caption}`) || isUnsafePhotoMetadata(imgAuditBlob)) return
      if (THIRD_PARTY_RE.test(imgAuditBlob) || THIRD_PARTY_CREDIT_RE.test(imgAuditBlob) || MIXED_CREDIT_RE.test(imgAuditBlob)) return
      if (!sourceConfig.imageProofRe || !sourceConfig.imageProofRe.test(imgAuditBlob)) return
      const originalCredit = caption.slice(0, 220)
      const credit = `${sourceConfig.name} (Public Domain)`
      const provenance = {
        credit,
        originalCredit,
        imageRightsEvidence: imgAuditBlob.slice(0, 260),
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
        mime: null,
        width: null,
        height: null,
        dimensionsVerified: false,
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
    textRightsEvidence,
    sections,
    paragraphs,
    paragraphDetails: paragraphs.map(text => ({ sectionIndex: 0, heading: 'Lead', text })),
    figures: [],
    preverifiedPhotos,
    wordCount: totalWords,
  }
}

/** Probe actual binary image headers and drop any photo that fails CONTRACT_PHOTO_BOUNDS. */
export async function verifyOpenSourcePhotoDimensions(photos = [], { fetchImpl = fetch, timeoutMs = 10_000, bufferCache = null } = {}) {
  const verified = []
  for (const ph of photos) {
    if (!ph?.url || !isApprovedPhotoOrigin(ph.url, ph.provenance)) continue
    try {
      let buf = bufferCache instanceof Map ? bufferCache.get(ph.url)?.buf : null
      if (!buf) {
        const res = await fetchImpl(ph.url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(timeoutMs) })
        if (!res?.ok) continue
        buf = Buffer.from(await res.arrayBuffer())
      }
      const dims = probeImageDimensionsFromBuffer(buf)
      if (!dims) continue
      const aspect = dims.width / dims.height
      if (
        dims.width < CONTRACT_PHOTO_BOUNDS.minWidth ||
        dims.height < CONTRACT_PHOTO_BOUNDS.minHeight ||
        aspect < CONTRACT_PHOTO_BOUNDS.minAspect ||
        aspect > CONTRACT_PHOTO_BOUNDS.maxAspect
      ) continue
      if (bufferCache instanceof Map && !bufferCache.has(ph.url)) {
        bufferCache.set(ph.url, { buf, mime: dims.mime })
      }
      verified.push({
        ...ph,
        width: dims.width,
        height: dims.height,
        mime: dims.mime,
        dimensionsVerified: true,
      })
    } catch {
      // Fail closed: skip any image whose actual binary header cannot be verified
    }
  }
  return verified
}

export async function fetchOpenSourceCandidates({
  sources = OPEN_KNOWLEDGE_SOURCES,
  fetchImpl = fetch,
  maxPerSource = 12,
  spacingMs = 150,
  verifiedOnly = true,
} = {}) {
  const out = []
  const seenUrls = new Set()
  const activeSources = verifiedOnly ? sources.filter(s => s?.verifiedForAutoPublish === true) : sources
  for (const src of activeSources) {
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

export async function fetchOpenSourceArticle(candidate, { fetchImpl = fetch, timeoutMs = 15_000, bufferCache = null, allowUnverified = false } = {}) {
  const srcId = String(candidate?.sourceOrigin || candidate?.source || '').trim()
  const sourceConfig = OPEN_KNOWLEDGE_SOURCES.find(s => s.id === srcId)
  if (!sourceConfig) throw Error(`Unknown open-source origin: ${srcId}`)
  if (!allowUnverified && !sourceConfig.verifiedForAutoPublish) {
    throw Error(`Open-source adapter "${srcId}" is paused pending full end-to-end rights verification`)
  }
  const url = canonicalUrl(candidate?.sourceUrl || '')
  if (!url || !allowedHost(url, sourceConfig.hosts)) throw Error(`Invalid open-source URL: ${candidate?.sourceUrl}`)
  const res = await fetchImpl(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(timeoutMs) })
  if (!res?.ok) throw Error(`Open-source HTTP ${res?.status || 0} for ${url}`)
  const html = await res.text()
  const parsed = parseOpenSourceArticleHtml(html, {
    sourceConfig,
    url,
    title: candidate?.title || '',
    publishedAt: candidate?.publishedAt || '',
  })
  if (parsed.preverifiedPhotos.length) {
    parsed.preverifiedPhotos = await verifyOpenSourcePhotoDimensions(parsed.preverifiedPhotos, { fetchImpl, bufferCache })
  }
  return parsed
}
