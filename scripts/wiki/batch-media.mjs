/** Strict section-bound real-photo verification & alignment guard for SAGA Wiki batch publishing.
 *
 * ZERO external fallbacks:
 * - Commons Category / Wikidata P373 photo lookups are DISABLED.
 * - Wikipedia prop=pageimages heuristic promotion is DISABLED.
 * - 100% of images MUST be wikipedia-embedded photos present in the source Wikipedia article's HTML.
 * - Page 1 strictly requires a Section 0 (Lead/Infobox) photo.
 * - Pages 2..N attach a photo ONLY when explicitly bound & aligned with that page's text/section.
 */
import {createHash} from 'node:crypto'
import {load} from 'cheerio'
import {wikiJson,WikiApiPause,checkWikiResponse} from './source.mjs'
import {eraCompatible} from './media.mjs'
import {CONTRACT_MAX_PAGES,CAPTION_MAX_CHARS,TITLE_CAPTION_MAX_CHARS,isTruncatedCaptionPhrase} from '../lib/storyContract.mjs'
const sha256=text=>createHash('sha256').update(String(text||'')).digest('hex')

const COMMONS_API='https://commons.wikimedia.org/w/api.php'
const LEVELS=['A1-A2','B1-B2','C1-C2']

export const ALLOWED_PHOTO_MIMES=Object.freeze(['image/jpeg','image/png','image/webp'])
export const MIN_PHOTO_WIDTH=640
export const MIN_PHOTO_HEIGHT=350
export const MAX_ARTICLE_PHOTOS=3
export const LORE_CARDS_MIN_ASPECT=0.65
export const LORE_CARDS_MAX_ASPECT=2.0
export const LORE_CARDS_MIN_PHOTOS=4
export const LORE_CARDS_MAX_PHOTOS=CONTRACT_MAX_PAGES
const isPreferredPhotoAspect=p=>{
 const r=p?.width&&p?.height?p.width/p.height:0
 return r>=0.8&&r<=1.5?1:0
}

const BLOCKED_EXT=/\.(?:svg|gif|tif|tiff|ogv|webm|mp4|pdf|djvu|xcf)$/i
const BLOCKED_FILE_NAME=/(?:^|[\s_\-/])(?:logo|icon|flag|coat[\s_-]*of[\s_-]*arms|seal[\s_-]*of|emblem|crest|insignia|symbol|question[\s_-]*mark|wikimedia|wikipedia|commons[\s_-]*logo|blank[\s_-]*map|location[\s_-]*map|locator[\s_-]*map|outline[\s_-]*map|political[\s_-]*map|world[\s_-]*map|relief[\s_-]*location|map[\s_-]*of|diagram|chart|graph|plot|flowchart|schematic|signature|autograph|wordmark|badge|stub|placeholder|nuvola|ambox|crystal[\s_-]*clear|edit[\s_-]*clear|gnome[\s_-]*|tango[\s_-]*|increase|decrease|steady|p[\s_-]*vip|red[\s_-]*pog|blue[\s_-]*pog|dot[\s_-]*yellow|col?lage|multi[\s_-]*panel|infographic)(?:$|[\s_\-/.0-9])/i
const BLOCKED_META=/\b(?:non.?commercial|no.?derivatives|fair use|all rights reserved|permission required|copyrighted free use|reuters|getty|shutterstock|alamy|associated press|agencia efe|afp|istock|dreamstime|by-nc|by-nd)\b/i
// Racist or antisemitic propaganda is no illustration for a language lesson, whatever its licence.
const HATE_IMAGERY=/\banti-?semit|\bjewish (?:facial|features|bolshevi)|\bracist\b|\bracial (?:stereotype|caricature)|\bblackface\b|\bminstrel show|\bnazi (?:german )?propaganda/i
const BLOCKED_GRAPHIC_DESC=/\b(?:blank map|locator map|location map|outline map|coat of arms|official logo|company logo|flag of|diagram showing|flowchart|bar chart|pie chart|line graph|scatter plot|vector graphic|svg version|signature of|white background|isolated on white|on a white background|transparent background|clip ?art|line ?art|multi-wavelength|spectral plot|collage of)\b/i
const BLOCKED_CLINICAL_GRAPHIC=/\b(?:barotrauma|mask[\s_-]*squeeze|subconjunctival|bloodshot|h?aemorrhag(?:e|ic)|hemorrhag(?:e|ic)|open[\s_-]*wound|gunshot[\s_-]*wound|stab[\s_-]*wound|laceration|ulcer(?:ation)?|abscess|pustule|skin[\s_-]*lesion|lesions?\b|rash(?:es)?\b|eczema|dermatitis|necrosis|gangrene|autopsy|cadaver|corpse|dissection|surgical[\s_-]*incision|open[\s_-]*surgery|amputation|bloody|gore|gory|myiasis|botfly|maggots?[\s_-]*in|tick[\s_-]*on[\s_-]*skin|parasite[\s_-]*on[\s_-]*skin|eye[\s_-]*injury|infected[\s_-]*eye|bruised[\s_-]*eye|black[\s_-]*eye|facial[\s_-]*scarring|child[\s_-]*with[\s_-]*smallpox|smallpox[\s_-]*patient|disease[\s_-]*lesions?|medical[\s_-]*procedure|smallpox[\s_-]*and[\s_-]*cowpox)\b/i
const BLOCKED_VIOLENCE_GORE=/\b(?:dead[\s_-]*bod(?:y|ies)|human[\s_-]*corpses?|beheading|decapitation|public[\s_-]*execution|execution[\s_-]*of|lynching|mutilat(?:ed|ion)|dismember(?:ed|ment)|torture[\s_-]*victim|massacre[\s_-]*victims?|war[\s_-]*casualties|dead[\s_-]*soldiers?|bloody[\s_-]*body|graphic[\s_-]*violence|self[\s_-]*harm|suicide[\s_-]*victim)\b/i
const BLOCKED_SEXUAL_EXPLICIT=/\b(?:pornograph(?:y|ic)|explicit[\s_-]*sexual|sexual[\s_-]*intercourse|human[\s_-]*genitalia|(?:male|female)[\s_-]*genitalia|genital[\s_-]*anatomy|erotic[\s_-]*photograph(?:y|s)?|nude[\s_-]*photograph(?:y|s)?|bdsm|fetishism|nudism|naturism|full[\s_-]*frontal[\s_-]*nudity|category:nudity)\b/i
const CLASSICAL_ART_EXEMPT=/\b(?:painting|sculpture|statue|fresco|marble|bronze|museum|renaissance|classical[\s_-]*art|antiquity|oil[\s_-]*on[\s_-]*canvas|engraving|relief)\b/i

export function isUnsafePhotoMetadata(text){
 const s=String(text||'')
 if(!s)return false
 if(BLOCKED_VIOLENCE_GORE.test(s))return true
 if(BLOCKED_SEXUAL_EXPLICIT.test(s)&&!CLASSICAL_ART_EXEMPT.test(s))return true
 return false
}
const CAPTION_ABBR_RE=/\b(?:c|ca|Mr|Mrs|Ms|Dr|Prof|St|Sr|Jr|vs|etc|e\.g|i\.e|U\.S|U\.K|U\.N|B\.C|A\.D|No|Fig)\.|(?<![\p{L}])[A-Z]\./gu
function hasUnbalancedDelimiters(text){
 const s=String(text||'')
 const openP=(s.match(/\(/g)||[]).length,closeP=(s.match(/\)/g)||[]).length
 const quotes=(s.match(/"/g)||[]).length
 return openP!==closeP||quotes%2!==0
}
function trimBalancedCaption(text){
 let s=String(text||'').replace(/[,;:\-–—\s]+$/g,'').trim()
 while(s&&hasUnbalancedDelimiters(s)){
  const words=s.split(/\s+/)
  if(words.length<=1)break
  words.pop()
  s=words.join(' ').replace(/[,;:\-–—(\s]+$/g,'').trim()
 }
 while(/\s[A-Za-z]\.?$/.test(s)&&s.split(/\s+/).length>3){
  s=s.replace(/\s+[A-Za-z]\.?$/,'').replace(/[,;:\-–—\s]+$/g,'').trim()
 }
 return s
}
const APPROVED_LICENSE_URL=/^https:\/\/creativecommons\.org\/(?:licenses\/(?:by|by-sa)\/(?:2\.0|2\.5|3\.0|4\.0)|publicdomain\/(?:zero|mark)\/1\.0)(?:\/|$|[?#])/i
const PHOTO_STOPWORDS=new Set('about above after again also among article being between caption century commons during first from history image images into large main many other people photo picture shown shows some source their these this those through under which while with world years view file thumb right left center near area part'.split(' '))

const stripHtml=value=>load(`<div>${value||''}</div>`)('div').text().replace(/\s+/g,' ').trim()
const normalizeTerms=value=>new Set(
 String(value||'').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g,' ').split(/\s+/)
  .filter(word=>word.length>=4&&!PHOTO_STOPWORDS.has(word))
  .map(word=>word.endsWith('ing')&&word.length>6?word.slice(0,-3):word.endsWith('s')&&word.length>4?word.slice(0,-1):word)
)
const overlapCount=(a,b)=>[...normalizeTerms(a)].filter(word=>normalizeTerms(b).has(word)).length

function canonicalLicenseUrl(license,rawUrl){
 const normalized=String(rawUrl||'').trim().replace(/^http:\/\/(creativecommons\.org\/)/i,'https://$1')
 if(APPROVED_LICENSE_URL.test(normalized))return normalized
 const lower=String(license||'').toLowerCase()
 if(/\bcc0\b/.test(lower))return 'https://creativecommons.org/publicdomain/zero/1.0/'
 if(/^(?:public domain|pd\b|pd-)/i.test(lower))return 'https://creativecommons.org/publicdomain/mark/1.0/'
 const ccMatch=lower.match(/^cc\s+by(-sa)?\s+(2\.0|2\.5|3\.0|4\.0)\b/)
 if(ccMatch)return `https://creativecommons.org/licenses/by${ccMatch[1]||''}/${ccMatch[2]}/`
 return ''
}

function resolveSectionIndex(figure){
 if(Number.isInteger(figure?.sectionIndex)&&figure.sectionIndex>=0)return figure.sectionIndex
 if(figure?.isLeadImage===true||figure?.isInfobox===true)return 0
 const sec=String(figure?.sectionHeading||figure?.heading||figure?.section||'').trim()
 if(!sec||/^(?:lead|infobox)$/i.test(sec))return 0
 return 1
}

/**
 * Strictly validates one Wikimedia Commons imageinfo page against SAGA commercial-safe real-photo rules:
 * - Real raster photo only (JPEG/PNG/WebP; rejects SVG, GIF, video, etc.)
 * - High resolution (>= 640x350) and photo-like aspect ratio
 * - Skips icons, flags, logos, blank/locator maps, diagrams, charts, signatures
 * - Free commercial-safe license only (CC BY, CC BY-SA, CC0, Public Domain; rejects NC/ND/fair-use/non-free)
 * - Attribution credit + Commons File URL required
 */
export function verifyRealPhoto(figure,infoPage,{sourceUrl='',sourceRevisionUrl='',originType='wikipedia-embedded',minAspect=0.65,maxAspect=2.2}={}){
 const fileTitle=String(figure?.fileTitle||infoPage?.title||'').trim()
 if(!fileTitle||!/^File:/i.test(fileTitle))return {ok:false,reason:'missing-file-title',fileTitle}
 if(BLOCKED_EXT.test(fileTitle))return {ok:false,reason:'blocked-extension',fileTitle}
 if(BLOCKED_FILE_NAME.test(fileTitle.replace(/^File:/i,'')))return {ok:false,reason:'blocked-graphic-filename',fileTitle}

 const info=infoPage?.imageinfo?.[0]
 if(!info||infoPage?.missing)return {ok:false,reason:'missing-imageinfo',fileTitle}

 const mime=String(info.mime||'').toLowerCase()
 if(!ALLOWED_PHOTO_MIMES.includes(mime))return {ok:false,reason:`disallowed-mime:${mime||'unknown'}`,fileTitle}

 const width=Number(info.width||0),height=Number(info.height||0)
 if(width<MIN_PHOTO_WIDTH||height<MIN_PHOTO_HEIGHT)return {ok:false,reason:`too-small:${width}x${height}`,fileTitle}
 const ratio=width/height
 if(ratio>maxAspect||ratio<minAspect)return {ok:false,reason:`extreme-aspect:${ratio.toFixed(2)}`,fileTitle}

 const thumbUrl=String(info.thumburl||info.url||'').trim()
 const descriptionUrl=String(info.descriptionurl||'').trim()
 if(!/^https:\/\/(?:thumb|upload)\.wikimedia\.org\//i.test(thumbUrl))return {ok:false,reason:'unverified-media-host',fileTitle}
 if(!/^https:\/\/commons\.wikimedia\.org\/wiki\/File:/i.test(descriptionUrl))return {ok:false,reason:'missing-commons-page',fileTitle}

 const meta=info.extmetadata||{}
 const license=stripHtml(meta.LicenseShortName?.value||meta.License?.value)
 const restrictions=stripHtml(meta.Restrictions?.value)
 const usageTerms=stripHtml(meta.UsageTerms?.value)
 const copyrightFlag=stripHtml(meta.Copyrighted?.value)
 const nonFreeFlag=stripHtml(meta.NonFree?.value)
 const description=stripHtml(meta.ImageDescription?.value).slice(0,550)
 const objectName=stripHtml(meta.ObjectName?.value).slice(0,220)
 const categories=stripHtml(meta.Categories?.value)
 const date=stripHtml(meta.DateTimeOriginal?.value||meta.DateTime?.value).slice(0,100)
 const artist=stripHtml(meta.Artist?.value||meta.Credit?.value||meta.Attribution?.value)

 if(/^true$/i.test(nonFreeFlag))return {ok:false,reason:'non-free-flag',fileTitle}
 if(BLOCKED_META.test(`${license} ${usageTerms} ${restrictions} ${categories}`))return {ok:false,reason:'blocked-rights-terms',fileTitle}
 if(HATE_IMAGERY.test(`${fileTitle} ${description} ${figure?.caption||''} ${figure?.wikiCaption||''} ${categories}`))return {ok:false,reason:'blocked-hate-imagery',fileTitle}
 if(BLOCKED_GRAPHIC_DESC.test(`${description} ${figure?.caption||''} ${figure?.wikiCaption||''} ${categories}`))return {ok:false,reason:'blocked-graphic-description',fileTitle}
 const safetyBlob=`${fileTitle.replace(/^File:/i,'').replace(/_/g,' ')} ${objectName} ${description} ${figure?.caption||''} ${figure?.wikiCaption||''} ${categories}`
 if(BLOCKED_CLINICAL_GRAPHIC.test(safetyBlob))
  return {ok:false,reason:'blocked-clinical-graphic',fileTitle}
 if(isUnsafePhotoMetadata(safetyBlob))
  return {ok:false,reason:'blocked-unsafe-content',fileTitle}
 if(mime==='image/png'&&/\b(?:map|chart|graph|diagram|logo|flag|icon|screenshot|interface)\b/i.test(`${fileTitle} ${description} ${categories}`))
  return {ok:false,reason:'blocked-png-graphic',fileTitle}

 const isPd=/^(?:public domain|cc0\b|pd\b|pd-)/i.test(license)||(/^false$/i.test(copyrightFlag)&&/public domain/i.test(usageTerms))
 const isCc=/^cc\s+by(?:-sa)?(?:\s|$)/i.test(license)
 if(!isPd&&!isCc)return {ok:false,reason:`unsupported-license:${license||'none'}`,fileTitle}

 const licenseUrl=canonicalLicenseUrl(license,meta.LicenseUrl?.value)
 if(!licenseUrl||!APPROVED_LICENSE_URL.test(licenseUrl))return {ok:false,reason:'unverified-license-url',fileTitle}

 const credit=(artist||(isPd?'Wikimedia Commons contributor (Public Domain)':'')).slice(0,250)
 if(!credit)return {ok:false,reason:'missing-attribution',fileTitle}

 const wikiCaption=String(figure?.wikiCaption||figure?.caption||figure?.alt||description||fileTitle.replace(/^File:/i,'').replace(/\.[^.]+$/,'').replace(/_/g,' '))
  .replace(/\s+/g,' ').trim().slice(0,320)
 if(!wikiCaption)return {ok:false,reason:'missing-caption',fileTitle}

 const sectionIndex=resolveSectionIndex(figure)
 const sectionHeading=sectionIndex===0?'Lead':(String(figure?.sectionHeading||figure?.heading||figure?.section||'Body').trim()||'Body')

 return {
  ok:true,
  reason:'verified-real-photo',
  fileTitle,
  photo:{
   url:thumbUrl,
   fileTitle,
   mime,
   width,
   height,
   caption:wikiCaption,
   wikiCaption,
   alt:String(figure?.alt||'').trim(),
   description,
   objectName,
   categories:categories.slice(0,400),
   date,
   section:sectionHeading,
   sectionIndex,
   sectionHeading,
   isLeadImage:sectionIndex===0,
   isInfobox:Boolean(figure?.isInfobox),
   position:Number.isFinite(figure?.position)?figure.position:999,
   originType,
   provenance:{
    credit,
    license:license||(isPd?'Public Domain':'CC BY-SA 4.0'),
    licenseUrl,
    imageAttribution:`${credit.slice(0,180)} (${license||(isPd?'Public Domain':'CC BY-SA 4.0')})`,
    imagePageUrl:descriptionUrl,
    sourceImageUrl:sourceUrl,
    sourceRevisionUrl,
    originType
   }
  }
 }
}

/** Query Wikimedia Commons imageinfo in batches of 20 titles (with optional media cache). */
export async function fetchCommonsImageInfo(fileTitles,{fetchImpl=fetch,spacingMs=250,cache=null}={}){
 const unique=[...new Set(fileTitles.map(t=>String(t||'').trim()).filter(t=>/^File:/i.test(t)))]
 const byTitle=new Map()
 const uncached=[]
 for(const title of unique){
  const cached=cache?.get?.('media',`page:${title}`)
  if(cached&&cached.imageinfo){
   byTitle.set(title,cached)
  }else{
   uncached.push(title)
  }
 }
 for(let i=0;i<uncached.length;i+=20){
  const batch=uncached.slice(i,i+20)
  const u=new URL(COMMONS_API)
  for(const [k,v] of Object.entries({
   action:'query',format:'json',formatversion:'2',
   titles:batch.join('|'),
   prop:'imageinfo',
   iiprop:'url|size|mime|extmetadata',
   iiurlwidth:'960'
  }))u.searchParams.set(k,v)
  const data=await wikiJson(u.href,{fetchImpl,spacingMs})
  const normalized=new Map((data?.query?.normalized||[]).map(row=>[row.to,row.from]))
  for(const page of data?.query?.pages||[]){
   byTitle.set(page.title,page)
   if(page?.imageinfo&&!page.missing)cache?.set?.('media',`page:${page.title}`,page)
   if(normalized.has(page.title)){
    const orig=normalized.get(page.title)
    byTitle.set(orig,page)
    if(page?.imageinfo&&!page.missing)cache?.set?.('media',`page:${orig}`,page)
   }
  }
 }
 return byTitle
}

/**
 * Collect and strictly verify ONLY real, commercial-safe photos embedded directly in the
 * source Wikipedia article's HTML sections.
 *
 * NEVER calls prop=pageimages (which pulls Section 2/3 photos onto Lead when Lead has none)
 * and NEVER queries external Commons categories or Wikidata P373.
 */
export async function collectVerifiedArticlePhotos(source,{usedImages=new Set(),fetchImpl=fetch,spacingMs=250,limit=50,minAspect=0.65,maxAspect=2.2,cache=null}={}){
 const candidates=[]
 const seen=new Set()

 const rawFigures=Array.isArray(source?.sections)&&source.sections.length
  ?source.sections.flatMap(sec=>(sec.embeddedImages||[]).map(img=>({
    ...img,
    sectionIndex:sec.sectionIndex,
    sectionHeading:sec.heading,
    heading:sec.heading
   })))
  :(source?.figures||[])

 for(const fig of rawFigures){
  const title=String(fig?.fileTitle||'').trim()
  const key=title.toLowerCase()
  if(!title||!/^File:/i.test(title)||seen.has(key))continue
  seen.add(key)
  candidates.push(fig)
  if(candidates.length>=limit)break
 }

 if(!candidates.length){
  return {photos:[],leadPhotos:[],bodyPhotos:[],hasLeadPhoto:false,rejected:[]}
 }

 const infoMap=await fetchCommonsImageInfo(candidates.map(c=>c.fileTitle),{fetchImpl,spacingMs,cache})
 const photos=[]
 const rejected=[]

 for(const fig of candidates){
  const check=verifyRealPhoto(fig,infoMap.get(fig.fileTitle),{
   sourceUrl:source.sourceUrl,
   sourceRevisionUrl:source.sourceRevisionUrl,
   originType:'wikipedia-embedded',
   minAspect,
   maxAspect
  })
  if(!check.ok){
   rejected.push({fileTitle:fig.fileTitle,sectionIndex:resolveSectionIndex(fig),reason:check.reason})
   continue
  }
  if(usedImages.has(check.photo.url)||usedImages.has(check.photo.provenance.imagePageUrl)){
   rejected.push({fileTitle:fig.fileTitle,sectionIndex:check.photo.sectionIndex,reason:'image-already-used'})
   continue
  }
  photos.push(check.photo)
 }

 // Sort: Section 0 (Lead/Infobox) first, then body sections in exact article order
 photos.sort((a,b)=>{
  if(a.sectionIndex!==b.sectionIndex)return a.sectionIndex-b.sectionIndex
  const aInfo=a.isInfobox?1:0,bInfo=b.isInfobox?1:0
  if(aInfo!==bInfo)return bInfo-aInfo
  const aJpg=/image\/(?:jpeg|webp)/i.test(a.mime)?1:0,bJpg=/image\/(?:jpeg|webp)/i.test(b.mime)?1:0
  if(aJpg!==bJpg)return bJpg-aJpg
  const aPref=isPreferredPhotoAspect(a),bPref=isPreferredPhotoAspect(b)
  if(aPref!==bPref)return bPref-aPref
  return a.position-b.position
 })

 // Assign stable numbered image IDs (IMG_0, IMG_1, ...) for prompt binding
 const numbered=photos.map((photo,idx)=>({...photo,imageId:`IMG_${idx}`}))
 const leadPhotos=numbered.filter(p=>p.sectionIndex===0)
 const bodyPhotos=numbered.filter(p=>p.sectionIndex>0)
 const mainSubjectFallbackPhoto=leadPhotos.length===0?findMainSubjectFallbackPhoto(bodyPhotos,source):null

 return {
  photos:numbered,
  leadPhotos,
  bodyPhotos,
  hasLeadPhoto:leadPhotos.length>0,
  mainSubjectFallbackPhoto,
  hasCoverPhoto:leadPhotos.length>0||Boolean(mainSubjectFallbackPhoto),
  rejected
 }
}

/**
 * DISABLED by SAGA data-integrity policy.
 * External Commons Category / Wikidata P373 fallbacks are permanently disabled so 100% of
 * article images come exclusively from wikipedia-embedded HTML photos of the source article.
 */
export async function fetchLinkedCommonsCategoryPhotos(){
 return {category:'',photos:[],disabled:true}
}

const DANGLING_CAPTION_END=new Set(['a','an','the','of','in','on','at','to','for','by','with','from','as','and','or','but','near','into','over','under','between','during','through','about','is','are','was','were','has','have','had','can','will','be','been','being'])

/**
 * Produce a concise, complete caption without cutting words mid-word, leaving dangling
 * prepositions/articles/verbs, or changing the caption's meaning.
 */
export function formatCompleteCaption(rawCaption,{maxChars=CAPTION_MAX_CHARS,maxWords=10}={}){
 const cleaned=String(rawCaption||'')
  .replace(/\[\d+\]/g,'')
  .replace(/\s+/g,' ')
  .replace(/\s*\([^)]{24,}\)/g,'')
  .trim()
  .replace(/^[—–:\-;\s]+|[,;:\-–—\s]+$/g,'')
 if(!cleaned)return ''
 const words=cleaned.split(/\s+/).filter(Boolean)
 if(cleaned.length<=maxChars&&words.length<=maxWords)return cleaned

 // Prefer the first complete sentence/clause if it fits cleanly (protecting abbreviations)
 const protectedClean=cleaned.replace(CAPTION_ABBR_RE,m=>m.replace(/\./g,'<DOT>'))
 const clauses=protectedClean.split(/(?<=[.!?])\s+|;\s+|\s+[—–-]\s+/).map(s=>s.replace(/<DOT>/g,'.'))
 for(const clause of clauses){
  const c=clause.trim().replace(/[,;:\-–—\s]+$/g,'')
  const cw=c.split(/\s+/).filter(Boolean)
  if(cw.length>=2&&cw.length<=maxWords&&c.length<=maxChars&&!hasUnbalancedDelimiters(c))return c
 }

 // Try removing a parenthetical comma appositive (e.g. "Manaus, with 2.2M inhabitants, is the largest city" -> "Manaus is the largest city")
 const withoutAppositive=cleaned.replace(/,\s+[^,]{3,},\s+/g,' ').replace(/\s+/g,' ').trim()
 if(withoutAppositive!==cleaned){
  const aw=withoutAppositive.split(/\s+/).filter(Boolean)
  if(aw.length>=2&&aw.length<=maxWords&&withoutAppositive.length<=maxChars&&!hasUnbalancedDelimiters(withoutAppositive))return withoutAppositive
 }

 // Next try before the first comma if that yields a complete phrase
 const beforeComma=cleaned.split(/,\s+/)[0].trim().replace(/[,;:\-–—\s]+$/g,'')
 const bcWords=beforeComma.split(/\s+/).filter(Boolean)
 // "Every year on March 17, fighters honour ...": the part before the comma does not name what is shown.
 const opensWithTime=/^(?:every|each|in|on|at|during|after|before|by|from|since|when|while|as|until|around)\b/i.test(beforeComma)
 if(opensWithTime&&cleaned.includes(', '))return formatCompleteCaption(cleaned.slice(cleaned.indexOf(', ')+2).replace(/^\p{L}/u,c=>c.toUpperCase()).replace(/\.$/,''),{maxChars,maxWords})
 if(bcWords.length>=3&&bcWords.length<=maxWords&&beforeComma.length<=maxChars&&!hasUnbalancedDelimiters(beforeComma))return beforeComma

 // Try stripping a trailing participial/prepositional modifier cleanly (e.g. "Detail of an Eastern Han mural showing two officials" -> "Detail of an Eastern Han mural")
 const withoutTail=cleaned.replace(/\s+(?:showing|depicting|featuring|during|between|through|under|near|with|from)\s+.+$/i,'').trim().replace(/[,;:\-–—\s]+$/g,'')
 const wtWords=withoutTail.split(/\s+/).filter(Boolean)
 if(withoutTail&&withoutTail!==cleaned&&wtWords.length>=3&&wtWords.length<=maxWords&&withoutTail.length<=maxChars&&!hasUnbalancedDelimiters(withoutTail)&&!DANGLING_CAPTION_END.has(wtWords[wtWords.length-1].toLowerCase().replace(/[^a-z]/g,''))){
  return withoutTail
 }

 // Never mechanically slice words to fit maxChars; reject by returning '' so caller/validator triggers rewrite
 return ''
}

function normalizePhrase(value){
 return String(value||'').toLowerCase().normalize('NFKD').replace(/\([^)]*\)/g,' ').replace(/[^a-z0-9]+/g,' ').replace(/\s+/g,' ').trim()
}

function buildPhotoSubject(photo){
 const cleanFile=String(photo?.fileTitle||'').replace(/^File:/i,'').replace(/\.[^.]+$/,'').replace(/_/g,' ')
 return `${photo?.wikiCaption||''} ${photo?.caption||''} ${photo?.description||''} ${photo?.sectionHeading||photo?.section||''} ${cleanFile}`.trim()
}

/**
 * When zero Section 0 Lead photos are available, locate a directly relevant verified
 * Wikipedia-embedded body photo that depicts the article's main subject (NOT a tangential detail).
 * All commercial-safe license, attribution, resolution, and provenance checks remain strictly enforced.
 */
export function findMainSubjectFallbackPhoto(bodyPhotos,source){
 const rawTitle=String(source?.sourceTitle||'').replace(/\s*\([^)]*\)\s*/g,' ').trim()
 const titlePhrase=normalizePhrase(rawTitle)
 if(!titlePhrase||!Array.isArray(bodyPhotos)||!bodyPhotos.length)return null
 const titleTerms=[...normalizeTerms(rawTitle)]
 const leadRef=[source?.leadText||'',...(source?.paragraphs||[]).slice(0,2)].filter(Boolean)

 const ranked=[]
 for(const photo of bodyPhotos){
  const origin=photo?.provenance?.originType||photo?.originType
  if(origin!=='wikipedia-embedded')continue
  if(leadRef.length&&!eraCompatible(photo,leadRef))continue

  const captionNorm=normalizePhrase(photo.wikiCaption||photo.caption||'')
  const descNorm=normalizePhrase(photo.description||'')
  const fileNorm=normalizePhrase(String(photo.fileTitle||'').replace(/^File:/i,'').replace(/\.[^.]+$/,''))
  const combinedNorm=`${captionNorm} ${descNorm} ${fileNorm}`.trim()
  if(!combinedNorm)continue

  // Require direct depiction of the main subject: exact main-title phrase in caption/description/filename
  // (or for 1-word distinctive titles, exact word match in caption or description)
  const exactInCaption=captionNorm.includes(titlePhrase)
  const exactInDesc=descNorm.includes(titlePhrase)
  const exactInFile=fileNorm.includes(titlePhrase)
  const isMultiWord=titlePhrase.includes(' ')
  const matchedAllTerms=titleTerms.length>=2&&titleTerms.every(t=>normalizeTerms(captionNorm).has(t)||normalizeTerms(descNorm).has(t))
  const directlyDepictsSubject=isMultiWord
   ?(exactInCaption||exactInDesc||exactInFile||matchedAllTerms)
   :(titlePhrase.length>=4&&(exactInCaption||exactInDesc))
  if(!directlyDepictsSubject)continue

  const score=(exactInCaption?12:0)+(exactInDesc?8:0)+(exactInFile?6:0)+(matchedAllTerms?4:0)+(/image\/(?:jpeg|webp)/i.test(photo.mime)?2:0)
  ranked.push({photo:{...photo,isMainSubjectFallback:true},score})
 }

 ranked.sort((a,b)=>b.score-a.score||a.photo.sectionIndex-b.photo.sectionIndex||a.photo.position-b.photo.position)
 return ranked[0]?.photo||null
}

function checkBodyPhotoAlignment(photo,pageIndex,variants,{source,evidence=[],outline=null}={}){
 const texts=LEVELS.map(l=>String(variants[l]?.pages?.[pageIndex]?.text||''))
 if(!eraCompatible(photo,texts))return {ok:false,reason:'era-mismatch'}

 const photoSectionIdx=resolveSectionIndex(photo)
 const photoSectionHeading=String(photo.sectionHeading||photo.section||'').trim().toLowerCase()
 const evidenceById=new Map((evidence||[]).map(row=>[row.id,{
  sectionIndex:Number.isInteger(row.sectionIndex)?row.sectionIndex:(/^(?:lead|infobox)$/i.test(String(row.heading||''))?0:1),
  heading:String(row.heading||'Lead').trim().toLowerCase()
 }]))

 const subject=buildPhotoSubject(photo)
 const titleTerms=normalizeTerms(source?.sourceTitle||'')
 const subjectTerms=normalizeTerms(subject)
 const specificTerms=[...subjectTerms].filter(t=>!titleTerms.has(t))
 const overlaps=texts.map(t=>overlapCount(subject,t))
 const specificHits=texts.map(t=>specificTerms.filter(word=>normalizeTerms(t).has(word)).length)

 // Optional shared outline binding: if outline binds this page, verify outline focus/reason aligns with the photo's subject/section
 const outlinePage=Array.isArray(outline)?outline[pageIndex]:null
 let outlineAligned=false
 if(outlinePage&&typeof outlinePage==='object'){
  const outlineText=`${outlinePage.focus||''} ${outlinePage.imageReason||''}`.trim()
  if(outlineText){
   const outlineSpecificHits=specificTerms.filter(word=>normalizeTerms(outlineText).has(word)).length
   const outlineOverlap=overlapCount(subject,outlineText)
   outlineAligned=outlineSpecificHits>=1||outlineOverlap>=2
   // If outline explicitly specifies a focus completely unrelated to the photo's specific subject AND section doesn't match, reject
   if(!outlineAligned&&specificTerms.length>=2&&outlineOverlap===0&&Math.min(...specificHits)===0){
    return {ok:false,reason:'outline-subject-mismatch'}
   }
  }
 }

 // Check whether this page cites evidence from the exact Wikipedia section where this photo is embedded
 const sectionHitCount=LEVELS.filter(l=>{
  const ids=variants[l]?.pages?.[pageIndex]?.evidenceIds||[]
  return ids.some(id=>{
   const meta=evidenceById.get(id)
   if(!meta)return false
   if(photoSectionIdx>0&&meta.sectionIndex===photoSectionIdx)return true
   if(photoSectionHeading&&photoSectionHeading!=='lead'&&meta.heading===photoSectionHeading)return true
   return false
  })
 }).length
 const sectionMatched=photoSectionIdx>0&&sectionHitCount>=2

 // Case 1: Photo is bound to this page's exact Wikipedia section AND shares specific subject terms (not merely generic title words)
 if(sectionMatched&&(Math.max(...specificHits)>=1||(specificTerms.length===0&&Math.max(...overlaps)>=1))){
  return {ok:true,reason:'section-and-subject-match',score:8+(outlineAligned?4:0)+overlaps.reduce((a,b)=>a+b,0)+Math.min(...specificHits)*2}
 }

 // Case 2: Clear specific entity/subject overlap across all 3 CEFR levels (not merely generic article-title keywords)
 if(Math.min(...specificHits)>=1&&Math.min(...overlaps)>=1){
  if(specificTerms.length>=3&&Math.max(...specificHits)<2&&!outlineAligned&&!sectionMatched){
   return {ok:false,reason:'weak-keyword-only-overlap'}
  }
  return {ok:true,reason:'entity-overlap-match',score:(outlineAligned?4:0)+overlaps.reduce((a,b)=>a+b,0)+Math.min(...specificHits)*3}
 }
 if(specificTerms.length===0&&Math.min(...overlaps)>=2){
  return {ok:true,reason:'strong-topic-overlap',score:overlaps.reduce((a,b)=>a+b,0)}
 }

 return {ok:false,reason:'low-entity-and-section-alignment'}
}

/**
 * Programmatic alignment guard executed before saving any article.
 * Verifies:
 * (a) Every image is wikipedia-embedded from this exact article's verified photo set.
 * (b) pages[0] uses a Section 0 (Lead/Infobox) photo whenever available, or a directly relevant
 *     verified Wikipedia-embedded main-subject body photo only when zero Section 0 photos exist.
 * (c) Every image on pages[1..N] shares real subject/section/outline alignment;
 *     any failing Page 2-7 image is cleanly stripped to image: "" (text-only) consistently across A/B/C.
 */
export function validateImageAlignment(levelVariants,{source,verifiedPhotos=[],evidence=[],outline=null}={}){
 const variants=structuredClone(levelVariants)
 const pageCount=Math.min(...LEVELS.map(l=>variants[l]?.pages?.length||0))
 const strippedImages=[]

 if(pageCount<1)return {ok:false,reason:'insufficient-pages',levelVariants:variants,strippedImages}

 const embeddedByUrl=new Map()
 const embeddedList=[]
 for(const p of verifiedPhotos){
  const origin=p?.provenance?.originType||p?.originType
  if(origin!=='wikipedia-embedded')continue
  if(p?.url){
   embeddedByUrl.set(p.url,p)
   embeddedList.push(p)
  }
 }
 const hasLeadPhotos=embeddedList.some(p=>resolveSectionIndex(p)===0)
 const allowedFallbackCover=!hasLeadPhotos?findMainSubjectFallbackPhoto(embeddedList.filter(p=>resolveSectionIndex(p)>0),source):null

 // (a) & (b): Hard verify Page 1 uses a Section 0 photo (or verified main-subject fallback when zero lead photos exist)
 const p0Urls=LEVELS.map(l=>String(variants[l]?.pages?.[0]?.image||'').trim())
 const p0Url=p0Urls[0]
 if(!p0Url||!p0Urls.every(u=>u===p0Url)){
  return {ok:false,reason:'page1-missing-lead-image',levelVariants:variants,strippedImages}
 }
 const p0Photo=embeddedByUrl.get(p0Url)
 if(!p0Photo){
  return {ok:false,reason:'page1-not-section0-lead-image',levelVariants:variants,strippedImages}
 }
 const p0IsSection0=resolveSectionIndex(p0Photo)===0
 const p0IsValidFallback=!hasLeadPhotos&&allowedFallbackCover&&allowedFallbackCover.url===p0Url
 if(!p0IsSection0&&!p0IsValidFallback){
  return {ok:false,reason:'page1-not-section0-lead-image',levelVariants:variants,strippedImages}
 }

 const usedUrls=new Set([p0Url])

 // (c): Validate Pages 2..N; strip any misaligned, duplicate, or non-embedded image cleanly across A/B/C
 const stripPageImage=(pageIndex,fileTitle,reason)=>{
  for(const level of LEVELS){
   const page=variants[level].pages[pageIndex]
   page.image=''
   page.caption=''
   delete page.imageProvenance
   delete page.imageId
  }
  strippedImages.push({pageIndex,fileTitle:fileTitle||'',reason})
 }

 for(let pageIndex=1;pageIndex<pageCount;pageIndex++){
  const urls=LEVELS.map(l=>String(variants[l]?.pages?.[pageIndex]?.image||'').trim())
  const primaryUrl=urls.find(Boolean)||''
  if(!primaryUrl)continue

  if(!urls.every(u=>u===primaryUrl)){
   stripPageImage(pageIndex,primaryUrl,'level-image-mismatch')
   continue
  }
  const photo=embeddedByUrl.get(primaryUrl)
  if(!photo){
   stripPageImage(pageIndex,primaryUrl,'non-embedded-or-unverified-image')
   continue
  }
  if(usedUrls.has(primaryUrl)){
   stripPageImage(pageIndex,photo.fileTitle,'duplicate-image-across-pages')
   continue
  }
  const check=checkBodyPhotoAlignment(photo,pageIndex,variants,{source,evidence,outline})
  if(!check.ok){
   stripPageImage(pageIndex,photo.fileTitle,check.reason)
   continue
  }
  usedUrls.add(primaryUrl)
 }

 return {ok:true,levelVariants:variants,strippedImages}
}

function normalizeImageId(value){
 if(value===null||value===undefined)return null
 const str=String(value).trim().toUpperCase()
 if(!str||str==='NULL'||str==='NONE')return null
 return /^IMG_\d+$/.test(str)?str:null
}

function clampCaptionWords(value,maxChars=CAPTION_MAX_CHARS){
 const clean=String(value||'').replace(/\s+/g,' ').trim()
 if(!clean||clean.length<=maxChars)return clean
 const parts=clean.split(/\s+/)
 let acc=''
 for(const w of parts){
  const next=acc?`${acc} ${w}`:w
  if(next.length>maxChars)break
  acc=next
 }
 acc=acc.replace(/[,;:\-–—\s]+$/g,'').trim()
 while(acc&&isTruncatedCaptionPhrase(acc)){
  const cut=acc.lastIndexOf(' ')
  if(cut<=0)break
  acc=acc.slice(0,cut).replace(/[,;:\-–—\s]+$/g,'').trim()
 }
 return acc.length>=4&&acc.length<=maxChars?acc:clean.slice(0,maxChars).trim()
}
// A caption may only name people, places and events that the photo's own record names.
export function unsupportedCaptionNames(caption,record){
 const plain=t=>String(t||'').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
 const known=plain(record)
 return String(caption||'').split(/\s+/).slice(1).map(w=>w.replace(/['’]s$/,'').replace(/[^\p{L}\p{N}-]/gu,'')).filter(w=>/^\p{Lu}/u.test(w)&&!/^(?:Earth|Moon|Sun)$/.test(w)&&!known.includes(plain(w).slice(0,4)))
}
/** "A soft robot arm made in Italy" without a record of Italy is still "A soft robot arm". */
function withoutUnsupportedTail(caption,record){
 let text=caption
 for(let bad=unsupportedCaptionNames(text,record);bad.length;bad=unsupportedCaptionNames(text,record)){
  const words=text.split(/\s+/),at=words.findIndex(w=>w.includes(bad[0]))
  const cut=words.slice(0,at).findLastIndex(w=>/^(?:in|on|at|of|from|near|by|with|for|to|over|under|outside|inside|around|off)$/i.test(w))
  if(cut<2)return ''
  text=words.slice(0,/^(?:made|built|taken|found|painted|seen|shown|held)$/i.test(words[cut-1])?cut-1:cut).join(' ').replace(/[,;:]$/,'')
 }
 return text
}
const isEnglishShort=t=>t.length<=TITLE_CAPTION_MAX_CHARS&&!/[^\p{ASCII}‘’“”–—]/u.test(t)
export function chooseConciseCaption(pageCaption,photo){
 const raw=String(pageCaption||'').replace(/\s+/g,' ').trim()
 const formatted=raw?formatCompleteCaption(raw,{maxChars:CAPTION_MAX_CHARS,maxWords:10}):''
 // "D. Lyndsay" is the artist, and "Blood finally going in." and "Hubble, as seen" are cut remains: none says what is shown.
 const ofPhoto=formatCompleteCaption(photo?.caption||photo?.wikiCaption||'',{maxChars:CAPTION_MAX_CHARS,maxWords:10})
 const photoFallback=isTruncatedCaptionPhrase(ofPhoto.replace(/\.$/,''))||/^\p{Lu}\.\s*\p{Lu}\p{Ll}+$/u.test(ofPhoto)?'':ofPhoto
 if(formatted&&formatted.length>=6&&formatted.length<=CAPTION_MAX_CHARS&&formatted.split(/\s+/).length>=2&&!isTruncatedCaptionPhrase(formatted)){
  const photoSubject=buildPhotoSubject(photo)
  const photoTerms=normalizeTerms(photoSubject)
  if(!photoFallback||(!unsupportedCaptionNames(formatted,photoSubject).length&&(!photoTerms.size||overlapCount(formatted,photoSubject)>=1))){
   return formatted
  }
 }
 // The photo's own record is often long or in another language: a short caption that was written for the card reads better.
 const kept=photoFallback&&!isEnglishShort(photoFallback)&&formatted?withoutUnsupportedTail(formatted.replace(/\.$/,''),buildPhotoSubject(photo)):''
 if(kept.split(' ').length>2&&!isTruncatedCaptionPhrase(kept))return kept
 if(photoFallback)return photoFallback
 const fileTitleCaption=formatCompleteCaption(
  String(photo?.fileTitle||'').replace(/^File:/i,'').replace(/\.[a-z0-9]{2,5}$/i,'').replace(/[_\s]+/g,' ').trim(),
  {maxChars:CAPTION_MAX_CHARS,maxWords:10}
 )
 return fileTitleCaption||formatted||clampCaptionWords(photo?.caption||photo?.wikiCaption||fileTitleCaption||'',CAPTION_MAX_CHARS)
}

/**
 * Section-bound photo assignment for SAGA Wiki batch articles.
 * - Rejects ALL non-wikipedia-embedded photos (external commonsPhotos are ignored).
 * - Prefers a Section 0 (Lead/Infobox) photo for Page 1; allows a directly relevant verified
 *   Wikipedia-embedded main-subject body photo ONLY when zero Section 0 photos exist.
 * - Respects shared outline / explicit page.imageId choices (never force-assigning leftover images).
 * - Runs validateImageAlignment() to guarantee every surviving image is grounded & aligned.
 */
export function assignBatchPhotos(levelVariants,{source,articlePhotos=[],evidence=[],outline=null,usedImages=new Set(),maxPhotos=MAX_ARTICLE_PHOTOS}={}){
 const photoCap=Math.max(1,Math.floor(Number(maxPhotos)||MAX_ARTICLE_PHOTOS))
 const variants=structuredClone(levelVariants)
 const pageCount=Math.min(...LEVELS.map(l=>variants[l]?.pages?.length||0))
 if(pageCount<4)return {ok:false,reason:'insufficient-pages'}

 // Strictly enforce 100% wikipedia-embedded photos from this exact article
 const embeddedPhotos=(articlePhotos||[])
  .filter(p=>(p?.provenance?.originType||p?.originType)==='wikipedia-embedded')
  .filter(p=>p?.url&&!usedImages.has(p.url)&&!usedImages.has(p?.provenance?.imagePageUrl))
  .map((p,idx)=>({
   ...p,
   sectionIndex:resolveSectionIndex(p),
   sectionHeading:resolveSectionIndex(p)===0?'Lead':(p.sectionHeading||p.section||'Body'),
   imageId:p.imageId||`IMG_${idx}`
  }))

 const leadPhotos=embeddedPhotos.filter(p=>p.sectionIndex===0)
 const bodyPhotos=embeddedPhotos.filter(p=>p.sectionIndex>0)
 const mainSubjectFallback=!leadPhotos.length?findMainSubjectFallbackPhoto(bodyPhotos,source):null
 if(!leadPhotos.length&&!mainSubjectFallback)return {ok:false,reason:'no-lead-image'}

 const photoById=new Map(embeddedPhotos.map(p=>[p.imageId.toUpperCase(),p]))
 const hasExplicitImageIds=LEVELS.some(l=>variants[l].pages.some(p=>Object.prototype.hasOwnProperty.call(p,'imageId')))||
  (Array.isArray(outline)&&outline.some(o=>o&&Object.prototype.hasOwnProperty.call(o,'imageId')))

 const chosenPages=new Map()
 const chosenUrls=new Set(usedImages)

 // Helper to pick consensus imageId for a given pageIndex (preferring shared outline, then B1-B2)
 const requestedIdFor=pageIndex=>{
  if(Array.isArray(outline)&&outline[pageIndex]){
   const oid=normalizeImageId(outline[pageIndex].imageId)
   if(oid)return oid
  }
  for(const level of ['B1-B2','A1-A2','C1-C2']){
   const id=normalizeImageId(variants[level]?.pages?.[pageIndex]?.imageId)
   if(id)return id
  }
  return null
 }

 // 1. Page 1: Prefer Section 0 (Lead/Infobox) photo; allow main-subject fallback ONLY when zero lead photos exist
 let cover=null
 const requestedCoverId=requestedIdFor(0)
 if(requestedCoverId){
  const requested=photoById.get(requestedCoverId)
  if(requested&&requested.sectionIndex===0)cover=requested
  else if(!leadPhotos.length&&requested&&mainSubjectFallback&&requested.url===mainSubjectFallback.url)cover=mainSubjectFallback
 }
 if(!cover&&leadPhotos.length){
  const page1Texts=LEVELS.map(l=>variants[l].pages[0].text)
  const rankedLead=[...leadPhotos]
   .map(p=>{
    const subject=buildPhotoSubject(p)
    const titleMatch=overlapCount(subject,source?.sourceTitle||'')
    const textMatch=page1Texts.reduce((sum,t)=>sum+overlapCount(subject,t),0)
    const score=(p.isInfobox?10:0)+(/image\/(?:jpeg|webp)/i.test(p.mime)?3:0)+isPreferredPhotoAspect(p)+titleMatch*4+textMatch
    return {photo:p,score}
   })
   .sort((a,b)=>b.score-a.score||a.photo.position-b.photo.position)
  cover=rankedLead[0].photo
 }
 if(!cover&&mainSubjectFallback){
  cover=mainSubjectFallback
 }
 chosenPages.set(0,cover)
 chosenUrls.add(cover.url)
 chosenUrls.add(cover.provenance.imagePageUrl)

 // 2. Pages 2..N: bind explicit outline/Gemini imageIds (or aligned section photos if legacy caller omitted imageId), capped at photoCap (default 3)
 if(hasExplicitImageIds){
  for(let pageIndex=1;pageIndex<pageCount&&chosenPages.size<photoCap;pageIndex++){
   const reqId=requestedIdFor(pageIndex)
   if(!reqId)continue // Intentionally text-only; NEVER force-assign leftovers
   const candidate=photoById.get(reqId)
   if(!candidate)continue
   if(chosenUrls.has(candidate.url)||chosenUrls.has(candidate.provenance.imagePageUrl))continue
   chosenPages.set(pageIndex,candidate)
   chosenUrls.add(candidate.url)
   chosenUrls.add(candidate.provenance.imagePageUrl)
  }
 }else{
  const remaining=embeddedPhotos.filter(p=>!chosenUrls.has(p.url)&&!chosenUrls.has(p.provenance.imagePageUrl))
  for(let pageIndex=1;pageIndex<pageCount&&chosenPages.size<photoCap;pageIndex++){
   let best=null
   for(const photo of remaining){
    if(chosenUrls.has(photo.url)||chosenUrls.has(photo.provenance.imagePageUrl))continue
    const alignment=checkBodyPhotoAlignment(photo,pageIndex,variants,{source,evidence,outline})
    if(alignment.ok&&(!best||alignment.score>best.score))best={photo,score:alignment.score}
   }
   if(best){
    chosenPages.set(pageIndex,best.photo)
    chosenUrls.add(best.photo.url)
    chosenUrls.add(best.photo.provenance.imagePageUrl)
   }
  }
 }

 // Clear any pre-existing image fields before applying verified assignments
 for(const level of LEVELS){
  for(const page of variants[level].pages){
   page.image=''
   if(!chosenPages.size)page.caption=''
   delete page.imageProvenance
  }
 }

 // Apply verified images & provenance identically across all 3 CEFR levels
 for(const [pageIndex,photo] of [...chosenPages.entries()].sort((a,b)=>a[0]-b[0])){
  const provenance={
   ...photo.provenance,
   originType:'wikipedia-embedded',
   sourceImageUrl:source.sourceUrl,
   sourceRevisionUrl:source.sourceRevisionUrl,
   evidence:{
    sourcePageId:source.pageId,
    sourceRevisionId:source.sourceRevisionId,
    fileTitle:photo.fileTitle,
    imageId:photo.imageId,
    sectionIndex:photo.sectionIndex,
    articleCaption:photo.wikiCaption||photo.caption,
    articleSection:photo.sectionIndex===0?'Lead':(photo.sectionHeading||photo.section||'Body'),
    ...(photo.isMainSubjectFallback?{coverRole:'main-subject-body-fallback'}:{}),
    pageIndex
   }
  }
  for(const level of LEVELS){
   const page=variants[level].pages[pageIndex]
   Object.assign(page,{
    image:photo.url,
    caption:chooseConciseCaption(page.caption,photo),
    imageProvenance:provenance,
    ...(photo.width>0&&photo.height>0?{imageWidth:photo.width,imageHeight:photo.height}:{})
   })
  }
 }

 // Clear captions on text-only pages so text-only pages never carry stale captions
 for(let pageIndex=0;pageIndex<pageCount;pageIndex++){
  if(chosenPages.has(pageIndex))continue
  for(const level of LEVELS){
   variants[level].pages[pageIndex].caption=''
  }
 }

 // Programmatic Guard: verify cover & strip any misaligned Page 2..N image cleanly across A/B/C
 const validation=validateImageAlignment(variants,{source,verifiedPhotos:embeddedPhotos,evidence,outline})
 if(!validation.ok)return {ok:false,reason:validation.reason,strippedImages:validation.strippedImages}

 // Clean temporary imageId field and collect final surviving photos
 const finalVariants=validation.levelVariants
 for(const level of LEVELS){
  for(const page of finalVariants[level].pages)delete page.imageId
 }

 const attached=[]
 for(let pageIndex=0;pageIndex<pageCount;pageIndex++){
  const p=finalVariants['B1-B2'].pages[pageIndex]
  if(!p?.image)continue
  const photo=chosenPages.get(pageIndex)
  if(photo)attached.push({pageIndex,...photo,provenance:p.imageProvenance})
 }

 return {
  ok:true,
  levelVariants:finalVariants,
  photos:attached,
  strippedImages:validation.strippedImages,
  usedMainSubjectFallback:Boolean(cover?.isMainSubjectFallback)
 }
}


/** Independently assign each level's editorial map using the existing rights
 * and section-alignment guard. Reusing a source photo across levels is allowed;
 * reusing it twice in the same level is not. All levels keep one shared cover. */
export function assignIndependentBatchPhotos(levelVariants, options={}) {
 const result={}, photos=[], strippedImages=[]
 const commonCover=levelVariants['B1-B2']?.pages?.[0]?.imageId
 let coverUrl=null
 for(const level of LEVELS){
  const variant=structuredClone(levelVariants[level])
  if(!variant?.pages?.length)return {ok:false,reason:'missing-level'}
  if(commonCover)variant.pages[0].imageId=commonCover
  const single=Object.fromEntries(LEVELS.map(l=>[l,structuredClone(variant)]))
  const assigned=assignBatchPhotos(single,{...options,outline:null})
  if(!assigned.ok)return assigned
  const final=assigned.levelVariants[level]
  if(coverUrl&&final.pages[0].image!==coverUrl)return {ok:false,reason:'cross-level-cover-mismatch'}
  coverUrl=final.pages[0].image
  result[level]=final
  photos.push(...assigned.photos)
  for(let i=1;i<variant.pages.length;i++){
   if(variant.pages[i].imageId&&!final.pages[i].image)strippedImages.push({level,pageIndex:i,reason:'unassigned-or-misaligned'})
  }
 }
 return {ok:true,levelVariants:result,photos:[...new Map(photos.map(p=>[p.url,p])).values()],strippedImages}
}

const GENERIC_SECTION_RE=/^(?:lead|overview|introduction|history|background|etymology|references|notes|see also|external links|further reading|bibliography|sources|gallery|legacy|impact|reception|culture|modern|summary|conclusion)$/i

/** Photos an article must bring along itself; the others are searched for the cards that lack one. */
export const MIN_OWN_PHOTOS=5
const sleep=ms=>new Promise(r=>setTimeout(r,ms))

/** File titles for one search. Commons often answers "too busy" with HTTP 200, which used to look like "no photo exists". */
async function searchCommonsFiles(query,{fetchImpl,spacingMs,limit=20,waitImpl=sleep}){
 const u=new URL(COMMONS_API)
 for(const [k,v] of Object.entries({
  action:'query',format:'json',formatversion:'2',
  list:'search',srnamespace:'6',srlimit:String(limit),srsearch:query+' filetype:bitmap'
 }))u.searchParams.set(k,v)
 for(let n=1;;n++){
  try{
   const data=await wikiJson(u.href,{fetchImpl,spacingMs})
   return (data?.query?.search||[]).map(row=>String(row?.title||'').trim())
    .filter(title=>/^File:/i.test(title)&&!BLOCKED_EXT.test(title)&&!BLOCKED_FILE_NAME.test(title.replace(/^File:/i,'')))
  }catch(err){
   if(err instanceof WikiApiPause)throw err
   if(n>4||!/too-busy/.test(err.message))return []
   await waitImpl(n*4000)
  }
 }
}

/**
 * Photos for single cards: each card names what a reader should see, Commons finds files whose own page says so.
 * Rights, size, safety and period are proved exactly as for the photos of the article.
 */
export async function searchCardPhotos(source,cards,{usedImages=new Set(),fetchImpl=fetch,spacingMs=1000,perCard=5,cache=null,waitImpl=sleep}={}){
 const wanted=[]
 for(const {page,query,text} of cards){
  const words=String(query||'').replace(/[^\p{L}\p{N}' -]/gu,' ').trim().split(/\s+/).filter(Boolean).slice(0,5)
  let titles=[]
  // Every word must stand on the file page, so a search without a hit is repeated with fewer words.
  for(let k=words.length;k>=Math.min(2,words.length)&&k>0&&titles.length<3;k--)titles=[...new Set([...titles,...await searchCommonsFiles(words.slice(0,k).join(' '),{fetchImpl,spacingMs,waitImpl})])]
  wanted.push({page,text,wantedFor:words.join(' '),titles:titles.slice(0,20)})
 }
 const info=await fetchCommonsImageInfo(wanted.flatMap(w=>w.titles),{fetchImpl,spacingMs,cache})
 const taken=new Set(usedImages),photos=[]
 for(const {page,text,wantedFor,titles} of wanted){
  let n=0
  for(const fileTitle of titles){
   if(n>=perCard)break
   const check=verifyRealPhoto({fileTitle,sectionIndex:1,sectionHeading:'Commons'},info.get(fileTitle),{
    sourceUrl:source.sourceUrl,sourceRevisionUrl:source.sourceRevisionUrl,originType:'wikimedia-commons',minAspect:LORE_CARDS_MIN_ASPECT,maxAspect:LORE_CARDS_MAX_ASPECT})
   const keys=check.ok?[check.photo.url,check.photo.provenance.imagePageUrl]:[]
   if(!check.ok||keys.some(k=>taken.has(k))||!eraCompatible(check.photo,[text]))continue
   keys.forEach(k=>taken.add(k))
   photos.push({...check.photo,forPage:page,wantedFor})
   n++
  }
 }
 return photos
}

/**
 * Tier 2 (Relevant Wikimedia Commons Fallback):
 * Queries Wikimedia Commons (srnamespace=6 + imageinfo/extmetadata) using specific
 * topic/entity queries derived from the article title & concrete section headings.
 * Strictly validates open licenses, 0.85..2.1 aspect ratio, raster photos >= 640px,
 * and metadata relevance (filename, ObjectName, ImageDescription, Categories).
 */
export async function searchCommonsRelevantPhotos(source,{
 queries=[],
 existingPhotos=[],
 usedImages=new Set(),
 fetchImpl=fetch,
 spacingMs=250,
 targetCount=LORE_CARDS_MAX_PHOTOS,
 minAspect=LORE_CARDS_MIN_ASPECT,
 maxAspect=LORE_CARDS_MAX_ASPECT,
 cache=null
}={}){
 const rawTitle=String(source?.sourceTitle||'').replace(/\s*\([^)]*\)\s*/g,' ').trim()
 const titlePhrase=normalizePhrase(rawTitle)
 if(!titlePhrase)return {photos:[],rejected:[]}
 const titleTerms=[...normalizeTerms(rawTitle)]
 const leadRef=[source?.leadText||'',...(source?.paragraphs||[]).slice(0,2)].filter(Boolean)

 const searchQueries=[]
 const pushQuery=q=>{
  const clean=String(q||'').replace(/\s+/g,' ').trim()
  if(clean&&!searchQueries.some(x=>x.toLowerCase()===clean.toLowerCase()))searchQueries.push(clean)
 }
 for(const q of queries)pushQuery(q)
 pushQuery(`"${rawTitle}"`)
 if(Array.isArray(source?.sections)){
  for(const sec of source.sections){
   const heading=String(sec?.heading||'').replace(/\s*\([^)]*\)\s*/g,' ').trim()
   if(!heading||GENERIC_SECTION_RE.test(heading))continue
   pushQuery(`${rawTitle} ${heading}`)
   if(searchQueries.length>=4)break
  }
 }

 const existingTitles=new Set(existingPhotos.map(p=>String(p?.fileTitle||'').toLowerCase()))
 const existingUrls=new Set([
  ...usedImages,
  ...existingPhotos.map(p=>p?.url).filter(Boolean),
  ...existingPhotos.map(p=>p?.provenance?.imagePageUrl).filter(Boolean)
 ])

 const candidateTitles=[]
 const seenTitles=new Set(existingTitles)
 for(const q of searchQueries.slice(0,4)){
  for(const title of await searchCommonsFiles(q,{fetchImpl,spacingMs})){
   const key=title.toLowerCase()
   if(seenTitles.has(key))continue
   seenTitles.add(key)
   candidateTitles.push(title)
   if(candidateTitles.length>=40)break
  }
  if(candidateTitles.length>=40)break
 }

 if(!candidateTitles.length)return {photos:[],rejected:[]}

 const infoMap=await fetchCommonsImageInfo(candidateTitles,{fetchImpl,spacingMs,cache})
 const photos=[]
 const rejected=[]

 for(const fileTitle of candidateTitles){
  const check=verifyRealPhoto({fileTitle,sectionIndex:1,sectionHeading:'Commons'},infoMap.get(fileTitle),{
   sourceUrl:source.sourceUrl,
   sourceRevisionUrl:source.sourceRevisionUrl,
   originType:'wikimedia-commons',
   minAspect,
   maxAspect
  })
  if(!check.ok){
   rejected.push({fileTitle,reason:`tier2:${check.reason}`})
   continue
  }
  const photo=check.photo
  if(existingUrls.has(photo.url)||existingUrls.has(photo.provenance.imagePageUrl)){
   rejected.push({fileTitle,reason:'tier2:image-already-used'})
   continue
  }
  if(leadRef.length&&!eraCompatible(photo,leadRef)){
   rejected.push({fileTitle,reason:'tier2:era-mismatch'})
   continue
  }

  // Strict Relevance Gate: filename, ObjectName, ImageDescription, Categories must directly match topic
  const metaText=`${fileTitle.replace(/^File:/i,'').replace(/\.[^.]+$/,'').replace(/_/g,' ')} ${photo.objectName||''} ${photo.description||''} ${photo.categories||''}`
  const metaNorm=normalizePhrase(metaText)
  const metaTerms=normalizeTerms(metaText)
  const exactPhrase=metaNorm.includes(titlePhrase)
  const matchedTitleTerms=titleTerms.filter(t=>metaTerms.has(t)).length
  const relevant=titlePhrase.includes(' ')
   ?(exactPhrase||(titleTerms.length>=2&&matchedTitleTerms>=Math.min(2,titleTerms.length)))
   :(titlePhrase.length>=4&&(exactPhrase||matchedTitleTerms>=1))
  if(!relevant){
   rejected.push({fileTitle,reason:'tier2:off-topic-metadata'})
   continue
  }

  existingUrls.add(photo.url)
  existingUrls.add(photo.provenance.imagePageUrl)
  photos.push(photo)
  if(existingPhotos.length+photos.length>=Math.max(targetCount+3,8))break
 }

 return {photos,rejected}
}

export const VISION_FILTER_SCHEMA={
 type:'object',
 properties:{
  decisions:{
   type:'array',
   items:{
    type:'object',
    properties:{
     imageId:{type:'string'},
     keep:{type:'boolean'},
     score:{type:'integer'},
     rejectType:{type:'string',enum:['none','text_scan','map_or_diagram','era_mismatch','irrelevant','low_quality','unsafe_content']}
    },
    required:['imageId','keep','score','rejectType']
   }
  }
 },
 required:['decisions']
}

/** Bump when the vision prompt, scoring rule or model family changes. */
export const VISION_POLICY_VERSION='vision-6'
/** Rejections that hold for the image itself, whichever article uses it. */
const CONTEXT_FREE_REJECTS=new Set(['text_scan','map_or_diagram','low_quality','unsafe_content'])

const OLD_TOPIC_RE=/\b(?:BCE?|ancient|medieval|antiquity|prehistoric|(?:[1-9]|1[0-5])(?:st|nd|rd|th)[ -]centur(?:y|ies)|\d{1,3} (?:AD|CE)|1[0-4]\d\d)\b/i

/**
 * Single batched Vision relevance gatekeeper for candidate photos.
 * Fetches up to `maxImages` verified thumbnails as base64 inlineData, sends them
 * in ONE JSON-schema Gemini call, keeps only `keep === true && score >= 4 && rejectType === 'none'`,
 * and re-indexes surviving photos `IMG_0..IMG_k`.
 */
export async function filterPhotosWithVision(photos,{
 source={},
 topic='',
 callVision,
 contactSheets=null,
 fetchImpl=fetch,
 maxImages=LORE_CARDS_MAX_PHOTOS,
 timeoutMs=8000,
 maxBytes=2*1024*1024,
 cache=null,
 bufferCache=null
}={}){
 if(!Array.isArray(photos)||!photos.length||typeof callVision!=='function'){
  return {photos:Array.isArray(photos)?photos:[],rejected:[],fallbackUsed:false}
 }

 const candidates=photos.slice(0,maxImages).map((p,idx)=>({...p,imageId:p.imageId||`IMG_${idx}`}))
 const extraParts=[]
 const fetchedPhotos=[]
 const rejected=[]
 const cachedDecisions=new Map()
 const leadSnippet=String((source?.paragraphs||[]).slice(0,2).join(' ')||source?.leadText||'').replace(/\s+/g,' ').trim().slice(0,600)
 // "Wrong era" or "irrelevant" is a verdict about this article, so it is never reused for another one.
 const imageKeyFor=photo=>sha256(`${VISION_POLICY_VERSION}|image|${photo.url}`)
 const contextKeyFor=photo=>sha256(`${VISION_POLICY_VERSION}|context|${photo.url}|${source?.sourceTitle||''}|${topic||''}|${leadSnippet}`)
 const readDecision=photo=>cache?.get?.('vision',contextKeyFor(photo))||cache?.get?.('vision',imageKeyFor(photo))
 const saveDecision=(photo,row)=>{
  cache?.set?.('vision',contextKeyFor(photo),row)
  if(row?.keep!==true&&CONTEXT_FREE_REJECTS.has(row?.rejectType))cache?.set?.('vision',imageKeyFor(photo),row)
 }

 for(const photo of candidates){
  if(!photo?.url){
   rejected.push({fileTitle:photo?.fileTitle||'',imageId:photo.imageId,reason:'vision:missing-url'})
   continue
  }
  const cached=readDecision(photo)
  if(cached&&typeof cached==='object'){
   cachedDecisions.set(photo.imageId.toUpperCase(),cached)
   continue
  }
  const buffered=bufferCache instanceof Map?bufferCache.get(photo.url):null
  if(buffered&&buffered.buf){
   const mimeType=ALLOWED_PHOTO_MIMES.includes(buffered.mime)?buffered.mime:(ALLOWED_PHOTO_MIMES.includes(photo.mime)?photo.mime:'image/jpeg')
   extraParts.push({inlineData:{mimeType,data:buffered.buf.toString('base64')}})
   fetchedPhotos.push(photo)
   continue
  }
  try{
   const reqHeaders={'User-Agent':'SAGA-Editorial-Reader/1.0 (https://saga.id.vn)'}
   const res=await fetchImpl(photo.url,{headers:reqHeaders,signal:AbortSignal.timeout(timeoutMs)})
   if(res?.status===429)checkWikiResponse(res)
   if(!res?.ok){
    rejected.push({fileTitle:photo.fileTitle,imageId:photo.imageId,reason:`vision:download-http-${res?.status||0}`})
    continue
   }
   if(fetchImpl===fetch)await new Promise(r=>setTimeout(r,120))
   const contentLen=Number(res.headers?.get?.('content-length')||0)
   if(contentLen>maxBytes){
    rejected.push({fileTitle:photo.fileTitle,imageId:photo.imageId,reason:'vision:download-too-large'})
    continue
   }
   const buf=Buffer.from(await res.arrayBuffer())
   if(!buf.byteLength||buf.byteLength>maxBytes){
    rejected.push({fileTitle:photo.fileTitle,imageId:photo.imageId,reason:'vision:download-size-invalid'})
    continue
   }
   const headerMime=String(res.headers?.get?.('content-type')||'').split(';')[0].trim().toLowerCase()
   const mimeType=ALLOWED_PHOTO_MIMES.includes(headerMime)?headerMime:(ALLOWED_PHOTO_MIMES.includes(photo.mime)?photo.mime:'image/jpeg')
   if(bufferCache instanceof Map)bufferCache.set(photo.url,{buf,mime:mimeType})
   extraParts.push({inlineData:{mimeType,data:buf.toString('base64')}})
   fetchedPhotos.push(photo)
  }catch(err){
   if(err instanceof WikiApiPause)throw err
   rejected.push({fileTitle:photo.fileTitle,imageId:photo.imageId,reason:'vision:download-failed'})
  }
 }

 if(!fetchedPhotos.length&&!cachedDecisions.size){
  // Fail closed: an image nobody checked must not reach readers.
  throw Object.assign(new Error('Image check unavailable: no thumbnail could be downloaded'),{kind:'unavailable'})
 }

 const decisions=new Map(cachedDecisions)
 if(fetchedPhotos.length){
  const eraMatches=(`${source?.sourceTitle||''} ${leadSnippet}`.match(/\b(?:\d{1,4}\s*(?:BCE|BC|CE|AD)|\d{1,2}(?:st|nd|rd|th)\s+century|ancient|medieval|antiquity|1[0-9]{3}|20[0-9]{2})\b/gi)||[])
  const eraHint=[...new Set(eraMatches)].slice(0,10).join(', ')||'unspecified'
  const sheets=contactSheets&&extraParts.length>=3?await contactSheets(extraParts).catch(()=>null):null
  const manifest=fetchedPhotos.map((p,i)=>`Image #${i+1}: ${p.imageId} | ${p.fileTitle} | caption: "${String(p.wikiCaption||p.caption||'').slice(0,160)}"${p.wantedFor?` | for a page about: "${p.wantedFor}"`:''}`).join('\n')

  const prompt=[
   `Evaluate these ${fetchedPhotos.length} candidate photos for an editorial learning article about "${source?.sourceTitle||''}" (Category: ${topic||'General'}).`,
   `Era / period context: ${eraHint}`,
   leadSnippet?`Article summary: ${leadSnippet}`:'',
   '',
   sheets?'Each numbered tile is ONE separate candidate, not a collage. Match Image # to the manifest. Ignore white borders, labels and empty slots. Reject any uncertain or unclear image.':'Attached images in exact order:',
   manifest,
   '',
   'For EACH imageId, score 1..5 for visual quality & editorial relevance, set keep=true ONLY if it is a clean, relevant, era-appropriate real photograph or historical painting (score >= 4, rejectType="none").',
   'Reject with rejectType:',
   '- "text_scan": dense book pages, manuscripts, treaties, newspapers, plaques, or text-heavy documents.',
   '- "map_or_diagram": maps, charts, graphs, diagrams, schematics, dark-background scientific plots/spectra, multi-panel collages, white-background cutouts/illustrations, engravings/line-drawings, or UI screenshots. A historical painting, fresco, mosaic or colour print that clearly shows this subject is NOT a diagram: judge it like a photograph.',
   '- "era_mismatch": modern buildings/vehicles/signs/crowds mismatched onto an ancient or medieval historical topic (unless it is clearly a well-framed authentic historical artifact/ruin/museum piece). Never use it for a country, place, organisation, profession or living topic: a photo from any decade of that subject is fine there.',
   '- "irrelevant": near-duplicate views of the same scene (keep only the strongest), ambiguous subjects, tangential portraits, unrelated objects, watermarks, or off-topic scenes.',
   '- "low_quality": blurry, heavily cropped, visually cluttered/unreadable, or close-up photos of disease lesions, wounds, injuries, corpses, or medical procedures on patients.',
   '- "unsafe_content": graphic real-world violence, blood/gore, corpses, executions, torture, self-harm, or real sexual/explicit nude photography (accept non-graphic historical photos; reject paintings or illustrations).',
   'Return JSON only matching {"decisions":[{"imageId":"IMG_0","keep":true,"score":5,"rejectType":"none"}]}.'
  ].filter(Boolean).join('\n')

  let result
  try{
   result=await callVision(prompt,VISION_FILTER_SCHEMA,sheets||extraParts)
  }catch(err){
   console.warn(`[batch]   -> Image check failed (${err?.message||err}); candidate deferred.`)
   throw err
  }

  for(const row of result?.decisions||[]){
   const id=String(row?.imageId||'').trim().toUpperCase()
   if(!id)continue
   decisions.set(id,row)
   const photo=fetchedPhotos.find(p=>p.imageId.toUpperCase()===id)
   if(photo)saveDecision(photo,row)
  }
 }

 const surviving=[]
 for(const photo of candidates){
  if(!fetchedPhotos.includes(photo)&&!cachedDecisions.has(photo.imageId.toUpperCase()))continue
  const d=decisions.get(photo.imageId.toUpperCase())
  // The image model calls old photos of a modern subject (a 1916 tank) a wrong period; that rule is for ancient and medieval topics.
  const falseEra=d?.rejectType==='era_mismatch'&&Number(d.score)>=3&&!OLD_TOPIC_RE.test(`${source?.sourceTitle||''} ${leadSnippet}`)
  const keep=Boolean(d&&(falseEra||d.keep===true&&Number(d.score)>=4&&d.rejectType==='none'))
  if(keep){
   surviving.push(photo)
  }else{
   const rejectType=d?.rejectType||'unscored'
   const score=d?.score??0
   rejected.push({
    fileTitle:photo.fileTitle,
    imageId:photo.imageId,
    reason:`vision:${rejectType}(score=${score})`
   })
  }
 }

 const reindexed=surviving.map((photo,idx)=>({...photo,imageId:`IMG_${idx}`}))
 return {photos:reindexed,rejected,fallbackUsed:false,visionCalls:fetchedPhotos.length?1:0}
}

/**
 * Two-Tier Relevant & License-Clean Image Sourcing for lore-cards-v2:
 * - Tier 1: Source Wikipedia HTML photos (width >= 640, 0.85 <= ratio <= 2.1, open license).
 * - Tier 2: Relevant Wikimedia Commons fallback when Tier 1 < targetPhotos (4-5).
 * Returns combined unique numbered candidates (IMG_0..IMG_K) + hasEnoughPhotos (>= 4).
 */
/**
 * Tier 3 (Free Zero-Key External Photography Fallback via Openverse):
 * Queries Openverse API (category=photograph, commercial+modification CC/PD)
 * using the article title & concrete headings, validating resolution, aspect ratio,
 * open license + landing attribution URL, topical overlap, and era match.
 */
export async function searchOpenverseRelevantPhotos(source,{
 query='',
 existingPhotos=[],
 usedImages=new Set(),
 fetchImpl=fetch,
 targetCount=LORE_CARDS_MAX_PHOTOS,
 minAspect=LORE_CARDS_MIN_ASPECT,
 maxAspect=LORE_CARDS_MAX_ASPECT,
 timeoutMs=8000,
}={}){
 const rawTitle=String(source?.sourceTitle||'').replace(/\s*\([^)]*\)\s*/g,' ').trim()
 const titlePhrase=normalizePhrase(rawTitle)
 if(!titlePhrase||typeof fetchImpl!=='function')return {photos:[],rejected:[]}
 const titleTerms=[...normalizeTerms(rawTitle)]
 const leadRef=[source?.leadText||'',...(source?.paragraphs||[]).slice(0,2)].filter(Boolean)
 const existingUrls=new Set([
  ...usedImages,
  ...existingPhotos.map(p=>p?.url).filter(Boolean),
  ...existingPhotos.map(p=>p?.provenance?.imagePageUrl).filter(Boolean),
 ])
 const u=new URL('https://api.openverse.org/v1/images/')
 u.searchParams.set('q',query||rawTitle)
 u.searchParams.set('category','photograph')
 u.searchParams.set('license_type','commercial,modification')
 u.searchParams.set('mature','false')
 u.searchParams.set('page_size','20')
 let data=null
 try{
  const res=await fetchImpl(u.href,{headers:{'User-Agent':'SAGA-Editorial/1.0 (https://saga.id.vn)'},signal:AbortSignal.timeout(timeoutMs)})
  if(!res?.ok)return {photos:[],rejected:[]}
  data=await res.json()
 }catch{
  return {photos:[],rejected:[]}
 }
 const photos=[],rejected=[]
 for(const row of data?.results||[]){
  const url=String(row?.url||'').trim()
  const landing=String(row?.foreign_landing_url||'').trim()
  const title=String(row?.title||'').trim()
  const width=Number(row?.width||0),height=Number(row?.height||0)
  const lic=String(row?.license||'').toLowerCase(),ver=String(row?.license_version||'').trim()
  const creator=String(row?.creator||'Openverse contributor').trim().slice(0,220)
  const fileTitle=`File:Openverse_${String(row?.id||photos.length).replace(/[^a-z0-9_-]/gi,'')}.jpg`
  if(!/^https:\/\//i.test(url)||!/^https:\/\//i.test(landing)){rejected.push({fileTitle,reason:'openverse:invalid-url'});continue}
  if(existingUrls.has(url)||existingUrls.has(landing)){rejected.push({fileTitle,reason:'openverse:already-used'});continue}
  const tagText=(Array.isArray(row?.tags)?row.tags.map(t=>t?.name||''):[]).join(' ')
  const metaText=`${title} ${tagText}`.trim()
  if(BLOCKED_EXT.test(url)||BLOCKED_FILE_NAME.test(title)||BLOCKED_GRAPHIC_DESC.test(title)||BLOCKED_CLINICAL_GRAPHIC.test(metaText)){
   rejected.push({fileTitle,reason:'openverse:blocked-graphic'});continue
  }
  if(isUnsafePhotoMetadata(metaText)){
   rejected.push({fileTitle,reason:'openverse:blocked-unsafe-content'});continue
  }
  if(width<MIN_PHOTO_WIDTH||height<MIN_PHOTO_HEIGHT){rejected.push({fileTitle,reason:`openverse:too-small:${width}x${height}`});continue}
  const ratio=width/height
  if(ratio<minAspect||ratio>maxAspect){rejected.push({fileTitle,reason:`openverse:extreme-aspect:${ratio.toFixed(2)}`});continue}
  const licName=lic==='cc0'?'CC0':lic==='pdm'?'Public Domain':/^by(?:-sa)?$/.test(lic)?`CC ${lic.toUpperCase()} ${ver||'4.0'}`:''
  const licUrl=canonicalLicenseUrl(licName,row?.license_url||'')
  if(!licName||!licUrl||!APPROVED_LICENSE_URL.test(licUrl)){rejected.push({fileTitle,reason:'openverse:unsupported-license'});continue}
  const metaNorm=normalizePhrase(metaText)
  const metaTerms=normalizeTerms(metaText)
  const exact=metaNorm.includes(titlePhrase)
  const hitsCount=titleTerms.filter(t=>metaTerms.has(t)).length
  const relevant=titlePhrase.includes(' ')
   ?(exact||(titleTerms.length>=2&&hitsCount>=Math.min(2,titleTerms.length)))
   :(titlePhrase.length>=4&&(exact||hitsCount>=1))
  if(!relevant){rejected.push({fileTitle,reason:'openverse:off-topic-metadata'});continue}
  const caption=(title||`${rawTitle} photograph`).replace(/\s+/g,' ').trim().slice(0,280)
  const photo={
   url,fileTitle,mime:'image/jpeg',width,height,caption,wikiCaption:caption,alt:caption,
   description:metaText.slice(0,400),objectName:title.slice(0,180),categories:'Openverse photographs',
   date:'',section:'Openverse',sectionIndex:1,sectionHeading:'Openverse',isLeadImage:false,isInfobox:false,
   position:500+photos.length,originType:'openverse',
   provenance:{
    credit:creator,license:licName,licenseUrl:licUrl,
    imageAttribution:`${creator.slice(0,180)} (${licName})`,
    imagePageUrl:landing,sourceImageUrl:source.sourceUrl,sourceRevisionUrl:source.sourceRevisionUrl,
    originType:'openverse',
   },
  }
  if(leadRef.length&&!eraCompatible(photo,leadRef)){rejected.push({fileTitle,reason:'openverse:era-mismatch'});continue}
  existingUrls.add(url);existingUrls.add(landing)
  photos.push(photo)
  if(existingPhotos.length+photos.length>=Math.max(targetCount+3,10))break
 }
 return {photos,rejected}
}

// A thumbnail URL may change while the original photo and its licence page stay the same.
export function freshPhotoPool(photos,usedImages=new Set()){
 const seen=new Set(usedImages)
 return photos.filter(p=>{
  const meta=p?.provenance
  if(!p?.url||!meta?.imagePageUrl||!meta.licenseUrl||!meta.license||!meta.credit?.trim()||
     /^Wikimedia Commons contributor \(Public Domain\)$/i.test(meta.credit.trim()))return false
  // sourceImageUrl is the host article, shared by all its embedded photos.
  const keys=[p.url,meta.imagePageUrl]
  if(keys.some(key=>seen.has(key)))return false
  keys.forEach(key=>seen.add(key))
  return true
 }).map((p,i)=>({...p,imageId:'IMG_'+i}))
}

/** The first photo of every section before the second of any, returned in article order. */
function spreadOverSections(photos,limit){
 const seen=new Map()
 return photos.map((photo,i)=>{const n=seen.get(photo.sectionIndex)||0;seen.set(photo.sectionIndex,n+1);return {photo,i,n}})
  .sort((a,b)=>a.n-b.n||a.i-b.i).slice(0,limit).sort((a,b)=>a.i-b.i).map(x=>x.photo)
}

export async function collectTwoTierArticlePhotos(source,{
 queries=[],
 usedImages=new Set(),
 fetchImpl=fetch,
 spacingMs=250,
 minPhotos=LORE_CARDS_MIN_PHOTOS,
 targetPhotos=LORE_CARDS_MAX_PHOTOS,
 minAspect=LORE_CARDS_MIN_ASPECT,
 maxAspect=LORE_CARDS_MAX_ASPECT,
 enableOpenverse=true,
 cache=null,
 stopBuffer=2,
}={}){
 const preverified=(Array.isArray(source?.preverifiedPhotos)?source.preverifiedPhotos:[])
  .filter(p=>{
   if(!p?.url||usedImages.has(p.url)||usedImages.has(p?.provenance?.imagePageUrl))return false
   if(p.dimensionsVerified===false)return false
   const w=Number(p.width||0),h=Number(p.height||0)
   if(w<MIN_PHOTO_WIDTH||h<MIN_PHOTO_HEIGHT)return false
   const r=w/h
   if(r<minAspect||r>maxAspect)return false
   return Boolean(p?.provenance?.licenseUrl&&APPROVED_LICENSE_URL.test(p.provenance.licenseUrl))
  })
 const tier1=preverified.length
  ?{photos:preverified,rejected:[]}
  :await collectVerifiedArticlePhotos(source,{usedImages,fetchImpl,spacingMs,minAspect,maxAspect,cache})
 let combined=[...tier1.photos]
 const rejected=[...(tier1.rejected||[])]
 let tier2Count=0
 let tier3Count=0
 const stopAt=Math.max(targetPhotos,minPhotos+stopBuffer)

 if(combined.length<stopAt){
  const tier2=await searchCommonsRelevantPhotos(source,{
   queries,
   existingPhotos:combined,
   usedImages,
   fetchImpl,
   spacingMs,
   targetCount:stopAt,
   minAspect,
   maxAspect,
   cache
  })
  tier2Count=tier2.photos.length
  combined=[...combined,...tier2.photos]
  rejected.push(...tier2.rejected)
 }

 if(enableOpenverse&&combined.length<stopAt){
  const tier3=await searchOpenverseRelevantPhotos(source,{
   query:queries[0],
   existingPhotos:combined,
   usedImages,
   fetchImpl,
   targetCount:stopAt,
   minAspect,
   maxAspect
  })
  tier3Count=tier3.photos.length
  combined=[...combined,...tier3.photos]
  rejected.push(...tier3.rejected)
 }

 const numbered=spreadOverSections(combined,Math.max(12,stopAt)).map((photo,idx)=>({...photo,imageId:`IMG_${idx}`}))
 const leadPhotos=numbered.filter(p=>p.sectionIndex===0)
 const bodyPhotos=numbered.filter(p=>p.sectionIndex>0)
 return {
  photos:numbered,
  tier1Count:tier1.photos.length,
  tier2Count,
  tier3Count,
  leadPhotos,
  bodyPhotos,
  hasLeadPhoto:leadPhotos.length>0,
  hasCoverPhoto:numbered.length>0,
  hasEnoughPhotos:numbered.length>=minPhotos,
  rejected
 }
}

/** Deterministically pre-lock minCards..maxCards unique photos before Editorial AI runs. */
export function preselectCardPhotos(verifiedPhotos,{minCards=5,maxCards=6,usedImages=new Set()}={}){
 const pool=(Array.isArray(verifiedPhotos)?verifiedPhotos:[])
  .filter(p=>p?.url&&!usedImages.has(p.url)&&!usedImages.has(p?.provenance?.imagePageUrl))
 if(pool.length<minCards)return null
 const desired=Math.min(maxCards,pool.length)
 const picked=[]
 const seenUrls=new Set()
 const pickPhoto=photo=>{
  if(!photo?.url||seenUrls.has(photo.url))return false
  seenUrls.add(photo.url)
  picked.push(photo)
  return true
 }
 // Slot 0: Lead/Infobox photo first, otherwise best main-subject/JPEG photo
 const lead=pool.find(p=>p.sectionIndex===0||p.isLeadImage)
 if(lead)pickPhoto(lead)
 // Spread across distinct body sections in article order
 const seenSections=new Set()
 for(const p of pool){
  if(picked.length>=desired)break
  if(p.sectionIndex>0&&!seenSections.has(p.sectionIndex)){
   if(pickPhoto(p))seenSections.add(p.sectionIndex)
  }
 }
 // Fill remaining slots from remaining verified pool (tier 1 -> tier 2 -> tier 3)
 for(const p of pool){
  if(picked.length>=desired)break
  pickPhoto(p)
 }
 if(picked.length<minCards)return null
 // Retain the original verified-pool ID: the selected order may differ.
 return picked.map(p=>({...p,imageId:p.imageId||`IMG_${verifiedPhotos.indexOf(p)}`}))
}

/**
 * Assign 100% unique verified photos across all 4-5 fixed cards identically across A/B/C.
 * Rejects any article with missing, invalid, or duplicate card imageIds (Hard Skip Rule).
 */
export function assignFixedCardPhotos(levelVariants,{
 source,
 articlePhotos=[],
 usedImages=new Set(),
 outline=null
}={}){
 const variants=structuredClone(levelVariants)
 const counts=LEVELS.map(l=>variants?.[l]?.pages?.length||0)
 if(counts.some(c=>c<LORE_CARDS_MIN_PHOTOS||c>LORE_CARDS_MAX_PHOTOS)||new Set(counts).size!==1){
  return {ok:false,reason:'invalid-fixed-card-count'}
 }
 const pageCount=counts[0]
 const pool=(articlePhotos||[])
  .filter(p=>['wikipedia-embedded','wikimedia-commons','openverse','nasa-public-domain','noaa-public-domain','usgs-public-domain'].includes(p?.provenance?.originType||p?.originType))
  .filter(p=>p?.url&&!usedImages.has(p.url)&&!usedImages.has(p?.provenance?.imagePageUrl))
  .map((p,idx)=>({...p,imageId:p.imageId||`IMG_${idx}`}))
 const photoById=new Map(pool.map(p=>[p.imageId.toUpperCase(),p]))
 const chosenUrls=new Set(usedImages)
 const chosenPages=new Map()

 const requestedIdFor=pageIndex=>{
  if(Array.isArray(outline)&&outline[pageIndex]){
   const oid=normalizeImageId(outline[pageIndex].imageId)
   if(oid)return oid
  }
  for(const level of ['B1-B2','A1-A2','C1-C2']){
   const id=normalizeImageId(variants[level]?.pages?.[pageIndex]?.imageId)
   if(id)return id
  }
  return null
 }

 for(let pageIndex=0;pageIndex<pageCount;pageIndex++){
  const reqId=requestedIdFor(pageIndex)
  if(!reqId)return {ok:false,reason:`missing-card-image:page-${pageIndex+1}`}
  const photo=photoById.get(reqId)
  if(!photo)return {ok:false,reason:`unknown-card-image:${reqId}`}
  if(chosenUrls.has(photo.url)||chosenUrls.has(photo.provenance.imagePageUrl)){
   return {ok:false,reason:`duplicate-card-image:${reqId}`}
  }
  chosenPages.set(pageIndex,photo)
  chosenUrls.add(photo.url)
  chosenUrls.add(photo.provenance.imagePageUrl)
 }

 const attached=[]
 for(let pageIndex=0;pageIndex<pageCount;pageIndex++){
  const photo=chosenPages.get(pageIndex)
  const originType=photo?.provenance?.originType||photo?.originType||'wikipedia-embedded'
  const isOpenSource=Boolean(source?.sourceOrigin&&source.sourceOrigin!=='wikipedia')
  const provenance={
   ...photo.provenance,
   originType,
   sourceImageUrl:source.sourceUrl,
   sourceRevisionUrl:source.sourceRevisionUrl||source.sourceUrl,
   evidence:{
    ...(isOpenSource
     ?{sourceId:source.sourceId,sourceContentHash:source.sourceContentHash}
     :{sourcePageId:source.pageId,sourceRevisionId:source.sourceRevisionId}),
    fileTitle:photo.fileTitle,
    imageId:photo.imageId,
    sectionIndex:photo.sectionIndex??0,
    articleCaption:photo.wikiCaption||photo.caption,
    articleSection:photo.sectionHeading||photo.section||(originType==='wikimedia-commons'?'Commons':'Body'),
    pageIndex
   }
  }
  for(const level of LEVELS){
   const page=variants[level].pages[pageIndex]
   delete page.imageId
   Object.assign(page,{
    image:photo.url,
    caption:chooseConciseCaption(page.caption,photo),
    imageProvenance:provenance,
    ...(photo.width>0&&photo.height>0?{imageWidth:photo.width,imageHeight:photo.height}:{})
   })
  }
  attached.push({pageIndex,...photo,provenance})
 }

 return {ok:true,levelVariants:variants,photos:attached,strippedImages:[]}
}
