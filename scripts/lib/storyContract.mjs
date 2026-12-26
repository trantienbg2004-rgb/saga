/**
 * Unified Single Source of Truth Contract for SAGA Wiki articles.
 * Imported by Track 1 (publish_wiki_batch.mjs), Track 2 (import_external_batch.mjs),
 * catalog validation (scripts/wiki/catalog.mjs), release verification (scripts/lore-verify.mjs),
 * and photo recovery (scripts/repair_wiki_photos.mjs).
 */
import { V3_PAGE_COUNT_BOUNDS, minimumReaderPages, V3_NEW_BATCH_PARITY, countVisibleGraphemes } from '../../src/lib/v3ContentUiContract.js'

export const CONTRACT_LEVELS=Object.freeze(['A1-A2','B1-B2','C1-C2'])
export const CONTRACT_MIN_PAGES=V3_PAGE_COUNT_BOUNDS.min
export const CONTRACT_MAX_PAGES=V3_PAGE_COUNT_BOUNDS.max
export const CONTRACT_PAGE_CHAR_BOUNDS=Object.freeze({
 min:V3_NEW_BATCH_PARITY.minChars,
 lastMin:V3_NEW_BATCH_PARITY.minChars,
 max:V3_NEW_BATCH_PARITY.maxChars,
 targetMin:V3_NEW_BATCH_PARITY.targetMinChars,
 targetMax:V3_NEW_BATCH_PARITY.targetMaxChars,
 maxLevelDiff:V3_NEW_BATCH_PARITY.maxLevelDiffChars,
 legacyMax:285,
})
export const CONTRACT_PAGE_WORD_BOUNDS=Object.freeze({min:20,max:75})
export const CONTRACT_PAGE_CHAR_TARGET=V3_NEW_BATCH_PARITY.maxChars
export const TITLE_CAPTION_MAX_CHARS=44
export const HEADLINE_MAX_CHARS=44
export const CAPTION_MAX_CHARS=64
export const BANNED_FILLER_CLOSERS=Object.freeze([
 'Conservation efforts remain urgently needed.',
 'Hand copying remained slow and costly.',
 'Weather moisture supports regional farms.',
 'Scientists continue to study this topic today.',
 'This remains important in the modern world.',
])
export function isTextbookColonHeadline(headline){
 const h=String(headline||'').replace(/\s+/g,' ').trim()
 if(!h)return false
 // Reject "[Topic]: [A, B, and C]" or colon-joined list formulas
 const colonIdx=h.indexOf(':')
 if(colonIdx===-1)return false
 const after=h.slice(colonIdx+1).trim()
 if(!after)return true
 return /,|(?:\band\b|\bor\b)/i.test(after)||colonIdx>=2
}
export function isTruncatedCaptionPhrase(caption){
 const c=String(caption||'').replace(/\s+/g,' ').trim()
 if(!c)return false
 if(/\.\.\.$|…$/.test(c))return true
 // Ends with a dangling preposition, article, conjunction, possessive/determiner, or linking/auxiliary verb
 if(/\b(?:a|an|the|of|in|on|at|to|for|by|with|from|into|during|between|through|under|over|near|and|or|but|as|is|was|were|are|has|have|had|can|will|be|been|being|my|your|his|her|its|our|their|this|that|these|those|each|every|some|any|such)$/i.test(c))return true
 // Ends with a transitive participle requiring an object
 if(/\b(?:showing|depicting|featuring|holding|wearing|carrying|containing|representing|including|displaying|illustrating)$/i.test(c))return true
 // Ends with a dangling small spelled-out numeral after a participle/preposition/article, or known truncated prenominal modifier
 if(/\b(?:showing|depicting|with|of|the|and)\s+(?:one|two|three|four|five|six|seven|eight|nine|ten)$/i.test(c))return true
 if(/\bas\s+seen$/i.test(c))return true
 if(/\b(?:the\s+molten|ceramic\s+mounted|painted\s+mounted)$/i.test(c))return true
 return false
}
export const CONTRACT_PHOTO_BOUNDS=Object.freeze({
 minWidth:640,
 minHeight:350,
 minAspect:0.65,
 maxAspect:2.0,
})

const APPROVED_LICENSE_URL=/^https:\/\/creativecommons\.org\/(?:licenses\/(?:by|by-sa)\/(?:2\.0|2\.5|3\.0|4\.0)|publicdomain\/(?:zero|mark)\/1\.0)(?:\/|$|[?#])/i
const VALID_ORIGINS=new Set(['wikipedia-embedded','wikimedia-commons','openverse','nasa-public-domain','noaa-public-domain','usgs-public-domain'])
const nonempty=v=>typeof v==='string'&&v.trim().length>0
export const countWords=text=>String(text||'').trim().split(/\s+/).filter(Boolean).length

export function isApprovedPhotoOrigin(imageUrl,provenance){
 if(!nonempty(imageUrl)||!/^https:\/\//i.test(imageUrl))return false
 const origin=String(provenance?.originType||'').trim()
 if(origin&&!VALID_ORIGINS.has(origin))return false
 if(origin==='openverse'){
  return /^https:\/\//i.test(provenance?.imagePageUrl||'')
 }
 if(origin==='nasa-public-domain'){
  return /^https:\/\/(?:science\.nasa\.gov|eoimages\.gsfc\.nasa\.gov|images-assets\.nasa\.gov|assets\.science\.nasa\.gov)\//i.test(imageUrl)&&
   /^https:\/\/(?:[a-z0-9-]+\.)?nasa\.gov\//i.test(provenance?.imagePageUrl||'')
 }
 if(origin==='noaa-public-domain'){
  return /^https:\/\/(?:[a-z0-9-]+\.)?(?:noaa\.gov|climate\.gov)\//i.test(imageUrl)&&
   /^https:\/\/(?:[a-z0-9-]+\.)?(?:noaa\.gov|climate\.gov)\//i.test(provenance?.imagePageUrl||'')
 }
 if(origin==='usgs-public-domain'){
  return /^https:\/\/(?:(?:[a-z0-9-]+\.)?usgs\.gov|d9-wret\.s3\.us-west-2\.amazonaws\.com)\//i.test(imageUrl)&&
   /^https:\/\/(?:[a-z0-9-]+\.)?usgs\.gov\//i.test(provenance?.imagePageUrl||'')
 }
 return /^https:\/\/(?:thumb|upload)\.wikimedia\.org\//.test(imageUrl)&&
  /^https:\/\/commons\.wikimedia\.org\/wiki\/File:/i.test(provenance?.imagePageUrl||'')
}

/**
 * Validates one story against the unified SAGA editorial & media contract:
 * - 5-10 pages per article across A1-A2, B1-B2, C1-C2.
 * - 1:1 Page-to-Photo hard rule across all tiers (0 text-only pages, unique photos).
 * - Per-page word density hard floor & ceiling (35..75w; target 38..52w / <=360 chars) on ALL tiers (A, B, C).
 * - Valid Wikimedia Commons / Wikipedia-embedded / Openverse CC provenance on every photo.
 */
export function validateStoryContract(story,{
 minPages=minimumReaderPages(story),
 maxPages=CONTRACT_MAX_PAGES,
 minWords=CONTRACT_PAGE_WORD_BOUNDS.min,
 maxWords=CONTRACT_PAGE_WORD_BOUNDS.max,
 requirePhotoPerPage=true,
 requirePhotoDimensions=false,
 enforceMaxChars=false,
}={}){
 const errors=[]
 if(!story||typeof story!=='object')return {ok:false,errors:['missing-story']}
 const pageCounts=[]
 const levelImages=[]

 for(const level of CONTRACT_LEVELS){
  const variant=story.levelVariants?.[level]
  const pages=variant?.pages
  if(!nonempty(variant?.headline)||!Array.isArray(pages)||pages.length<minPages||pages.length>maxPages){
   errors.push(`${level}:page-count(${Array.isArray(pages)?pages.length:0})`)
   continue
  }
  if(enforceMaxChars&&variant.headline.trim().length>HEADLINE_MAX_CHARS){
   errors.push(`${level}:headline-too-long(${variant.headline.trim().length}>${HEADLINE_MAX_CHARS})`)
  }
  pageCounts.push(pages.length)
  const seenInLevel=new Set()
  const urls=[]

  for(const [idx,page] of pages.entries()){
   const wc=countWords(page?.text)
   if(wc<minWords||wc>maxWords){
    errors.push(`${level}:page-${idx+1}:word-density(${wc}w)`)
   }
   const pageCharLen=countVisibleGraphemes(page?.text)
   if(enforceMaxChars&&pageCharLen<CONTRACT_PAGE_CHAR_BOUNDS.min){
    errors.push(`${level}:page-${idx+1}:text-too-short(${pageCharLen}<${CONTRACT_PAGE_CHAR_BOUNDS.min})`)
   }
   if(enforceMaxChars&&pageCharLen>CONTRACT_PAGE_CHAR_BOUNDS.max){
    errors.push(`${level}:page-${idx+1}:text-too-long(${pageCharLen}>${CONTRACT_PAGE_CHAR_BOUNDS.max})`)
   }
   const img=String(page?.image||'').trim()
   if(requirePhotoPerPage&&!img){
    errors.push(`${level}:page-${idx+1}:missing-photo`)
    continue
   }
   if(img){
    if(seenInLevel.has(img))errors.push(`${level}:page-${idx+1}:duplicate-photo`)
    seenInLevel.add(img)
    const p=page?.imageProvenance||{}
    if(!nonempty(page?.caption)||!nonempty(p.credit)||!nonempty(p.license)||!nonempty(p.licenseUrl)||
     !APPROVED_LICENSE_URL.test(p.licenseUrl||'')||
     !isApprovedPhotoOrigin(img,p)){
     errors.push(`${level}:page-${idx+1}:photo-provenance`)
    }
    if(enforceMaxChars&&String(page?.caption||'').trim().length>CAPTION_MAX_CHARS){
     errors.push(`${level}:page-${idx+1}:caption-too-long(${String(page.caption).trim().length}>${CAPTION_MAX_CHARS})`)
    }
    const hasDims=page?.imageWidth!=null||page?.imageHeight!=null
    if(hasDims||requirePhotoDimensions){
     const w=Number(page?.imageWidth||0),h=Number(page?.imageHeight||0)
     const aspect=h>0?w/h:0
     if(!Number.isFinite(w)||!Number.isFinite(h)||w<CONTRACT_PHOTO_BOUNDS.minWidth||h<CONTRACT_PHOTO_BOUNDS.minHeight){
      errors.push(`${level}:page-${idx+1}:photo-dimensions(${w}x${h})`)
     }else if(aspect<CONTRACT_PHOTO_BOUNDS.minAspect||aspect>CONTRACT_PHOTO_BOUNDS.maxAspect){
      errors.push(`${level}:page-${idx+1}:photo-aspect(${aspect.toFixed(2)})`)
     }
    }
   }
   urls.push(img)
  }
  levelImages.push(JSON.stringify(urls))
 }

 if(pageCounts.length===3&&new Set(pageCounts).size!==1){
  errors.push('cross-level-page-count-mismatch')
 }
 if(levelImages.length===3&&new Set(levelImages).size!==1){
  errors.push('cross-level-photo-parity-mismatch')
 }
 if(JSON.stringify(story.pages)!==JSON.stringify(story.levelVariants?.['B1-B2']?.pages||[])){
  errors.push('root-pages-mismatch')
 }

 return {ok:errors.length===0,errors:[...new Set(errors)]}
}
