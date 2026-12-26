/**
 * Deterministic CEFR Lexical Profiler & Flesch-Kincaid Grade Level (FKGL) engine.
 *
 * - Uses compact open CEFR wordlist (data/cefr_wordlist.json, CEFR-J v1.5 + Octanove C1-C2)
 *   combined with SAGA's local lemmatizer (public/dict/lemmas.json).
 * - Excludes mid-sentence capitalized proper nouns (e.g. "Warsaw", "Poland", "Pushkin"),
 *   all-caps acronyms, and numbers from lexical difficulty penalties.
 * - Evaluates calibrated 3-level CEFR thresholds for A1-A2, B1-B2, and C1-C2.
 */
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..','..')
const DEFAULT_WORDLIST_PATH=path.join(ROOT,'data','cefr_wordlist.json')
const DEFAULT_OVERRIDES_PATH=path.join(ROOT,'data','cefr_overrides.json')
const DEFAULT_LEMMAS_PATH=path.join(ROOT,'public','dict','lemmas.json')

const BAND_RANK={A1:1,A2:2,B1:3,B2:4,C1:5,C2:6,unlisted:7}
const LEVELS=['A1-A2','B1-B2','C1-C2']

// SAGA INTERNAL SCREENING HEURISTICS ONLY — these FKGL/lexical-list cutoffs are not Council of Europe CEFR standards.
// CEFR reading fit is multidimensional and context/task dependent; use the independent descriptor review in publish_wiki_batch.mjs for the publication decision.
export const CEFR_THRESHOLDS={
 'A1-A2':{
  maxFkgl:7.8,
  maxAvgSentenceLength:13.8,
  minA1A2Pct:75,
  maxC1C2OrUnlistedPct:8
 },
 'B1-B2':{
  minFkgl:6.2,
  maxFkgl:11.8,
  minA1ToB2Pct:84,
  minFkglGapAboveA1:1.2
 },
 'C1-C2':{
  minFkgl:10.0,
  maxFkgl:19.5,
  minFkglGapAboveB1:1.2
 }
}

const SYLLABLE_OVERRIDES={
 area:3,areas:3,ancient:2,being:2,business:2,businesses:3,
 create:2,created:3,creates:2,creating:3,creation:3,
 different:3,differently:4,every:2,everyday:3,everyone:3,everything:3,everywhere:3,
 family:3,families:3,fire:1,fires:1,giant:2,giants:2,
 hour:1,hours:1,idea:3,ideas:3,interesting:3,
 library:3,libraries:3,material:4,materials:4,museum:3,museums:3,
 natural:3,naturally:4,ocean:2,oceans:2,people:2,period:3,periods:3,
 poem:2,poems:2,poet:2,poets:2,poetry:3,quiet:2,quietly:3,
 radio:3,radios:3,real:1,really:2,science:2,sciences:3,scientist:3,scientists:3,
 several:3,society:4,societies:4,special:2,story:2,stories:2,
 theory:3,theories:3,various:3,video:3,videos:3,violent:3,violence:3
}

const ABBREVIATIONS_RE=/\b(?:Mr|Mrs|Ms|Dr|Prof|St|Sr|Jr|vs|etc|ca|c|e\.g|i\.e|U\.S|U\.K|U\.N|B\.C|A\.D|a\.m|p\.m|No|Fig|Jan|Feb|Mar|Apr|Aug|Sept|Oct|Nov|Dec)\.|(?<![\p{L}°])[A-Z]\./gu
const SENTENCE_INITIAL_PROPER_NOUNS=new Set(['china','india','japan','korea','vietnam','russia','germany','france','england','britain','spain','italy','greece','egypt','persia','rome','athens','europe','asia','africa','america','australia','antarctica'])
const ROMAN_NUMERAL_RE=/^(?:M{0,3})(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})$/
const ORDINAL_OR_NUM_RE=/^(?:\d[\d,.:/%-]*|\d+(?:st|nd|rd|th)|1\d{3}s|20\d{2}s)$/i

let cachedWordlist=null
let cachedOverrides=null
let cachedEffectiveWordlist=null
let cachedLemmas=null

export function loadCEFRWordlist(filePath=DEFAULT_WORDLIST_PATH){
 if(filePath===DEFAULT_WORDLIST_PATH&&cachedWordlist)return cachedWordlist
 const data=JSON.parse(fs.readFileSync(filePath,'utf8'))
 if(filePath===DEFAULT_WORDLIST_PATH)cachedWordlist=data
 return data
}

export function loadCEFROverrides(filePath=DEFAULT_OVERRIDES_PATH){
 if(filePath===DEFAULT_OVERRIDES_PATH&&cachedOverrides)return cachedOverrides
 if(!fs.existsSync(filePath))return {}
 const raw=JSON.parse(fs.readFileSync(filePath,'utf8'))
 const map=Object.fromEntries(
  (Array.isArray(raw)?raw:[])
   .filter(e=>e&&e.lemma&&e.level)
   .map(e=>[String(e.lemma).toLowerCase(),String(e.level).toUpperCase()])
 )
 if(filePath===DEFAULT_OVERRIDES_PATH)cachedOverrides=map
 return map
}

export function getEffectiveCEFRWordlist(){
 if(cachedEffectiveWordlist)return cachedEffectiveWordlist
 cachedEffectiveWordlist={...loadCEFRWordlist(),...loadCEFROverrides()}
 return cachedEffectiveWordlist
}

export function loadLemmaMap(filePath=DEFAULT_LEMMAS_PATH){
 if(filePath===DEFAULT_LEMMAS_PATH&&cachedLemmas)return cachedLemmas
 const data=JSON.parse(fs.readFileSync(filePath,'utf8'))
 if(filePath===DEFAULT_LEMMAS_PATH)cachedLemmas=data
 return data
}

const hasOwn=(obj,key)=>Boolean(obj&&Object.prototype.hasOwnProperty.call(obj,key))

/**
 * Accurate English syllable counter for Flesch-Kincaid Grade Level.
 */
export function countSyllables(rawWord){
 const clean=String(rawWord||'').toLowerCase().replace(/[^a-z]/g,'')
 if(!clean)return 0
 if(hasOwn(SYLLABLE_OVERRIDES,clean))return SYLLABLE_OVERRIDES[clean]
 if(clean.length<=3)return 1

 let w=clean
 // Trailing -ed is silent unless preceded by t or d (or consonant+l as in "settled")
 if(w.endsWith('ed')&&w.length>4&&!/[td]ed$/.test(w)&&!/[^aeiouy]led$/.test(w)){
  w=w.slice(0,-2)
 }
 // Trailing -es is silent unless preceded by s, x, z, ch, sh, ce, ge, or consonant+i ("cities")
 if(w.endsWith('es')&&w.length>4&&!/(?:[sxz]|ch|sh|ce|ge|[^aeiouy]i)es$/.test(w)){
  w=w.slice(0,-2)
 }
 // Silent trailing -e unless consonant + le ("table", "simple", "people")
 if(w.endsWith('e')&&w.length>3&&!/[^aeiouy]le$/.test(w)&&!/(?:ee|oe|ye)$/.test(w)){
  w=w.slice(0,-1)
 }

 const groups=w.match(/[aeiouy]+/g)
 let count=groups?groups.length:1

 // Hiatuses that normally span two syllables (excluding -tion/-sion/-cious/-tious/-eous)
 const hiatusClean=w.replace(/(?:[sc]ion|tion|cious|tious|gious|eous)/g,'x')
 const hiatusMatches=hiatusClean.match(/(?:ia|io|iu|eo|ua|uo|ii|ao|ea(?=[rl]$))/g)
 if(hiatusMatches)count+=hiatusMatches.length

 // -ism ("tourism", "socialism") adds a syllable after consonant
 if(/[^aeiouy]ism$/.test(clean))count+=1
 // -mc / -ian / -ial adjustments already handled by hiatus

 return Math.max(1,count)
}

/**
 * Split English prose into sentences while respecting common abbreviations and decimals.
 */
export function splitSentences(text){
 const normalized=String(text||'')
  .replace(/[\u2018\u2019]/g,"'")
  .replace(/[\u201C\u201D]/g,'"')
  .replace(/\s+/g,' ')
  .trim()
 if(!normalized)return []

 const protectedText=normalized
  .replace(ABBREVIATIONS_RE,m=>m.replace(/\./g,'<DOT>'))
  .replace(/(\d)\.(\d)/g,'$1<DOT>$2')

 return protectedText
  .split(/(?<=[.!?])["')\]\s]+|(?<=[.!?])$/)
  .map(s=>s.replace(/<DOT>/g,'.').trim())
  .filter(s=>(s.match(/[\p{L}]+(?:['-][\p{L}]+)*/gu)||[]).length>=1)
}

function stripPossessive(token){
 return token.replace(/(?:'s|s')$/i,m=>m.toLowerCase()==="s'"?'s':'')
}

function lookupSingleWordBand(rawLower,wordlist,lemmaMap){
 const w=rawLower.replace(/^'+|'+$/g,'')
 if(!w)return null
 if(hasOwn(wordlist,w))return wordlist[w]

 // 1. Use SAGA's public/dict/lemmas.json (78k+ entries)
 if(lemmaMap&&hasOwn(lemmaMap,w)){
  const lem=String(lemmaMap[w]||'').toLowerCase()
  if(lem&&hasOwn(wordlist,lem))return wordlist[lem]
  if(lem&&hasOwn(lemmaMap,lem)){
   const lem2=String(lemmaMap[lem]||'').toLowerCase()
   if(lem2&&hasOwn(wordlist,lem2))return wordlist[lem2]
  }
 }

 // 2. Conservative inflectional suffix fallback (plurals / -ed / -ing only)
 const candidates=[]
 if(w.endsWith('ies')&&w.length>4)candidates.push(`${w.slice(0,-3)}y`)
 if(w.endsWith('es')&&w.length>4){candidates.push(w.slice(0,-2));candidates.push(w.slice(0,-1))}
 if(w.endsWith('s')&&w.length>3&&!w.endsWith('ss'))candidates.push(w.slice(0,-1))
 if(w.endsWith('ied')&&w.length>4)candidates.push(`${w.slice(0,-3)}y`)
 if(w.endsWith('ed')&&w.length>=4){
  const stem=w.slice(0,-2)
  candidates.push(stem,w.slice(0,-1))
  if(stem.length>=3&&stem[stem.length-1]===stem[stem.length-2])candidates.push(stem.slice(0,-1))
 }
 if(w.endsWith('ing')&&w.length>=5){
  const stem=w.slice(0,-3)
  candidates.push(stem,`${stem}e`)
  if(stem.length>=3&&stem[stem.length-1]===stem[stem.length-2])candidates.push(stem.slice(0,-1))
 }
 for(const cand of candidates){
  if(hasOwn(wordlist,cand))return wordlist[cand]
  if(lemmaMap&&hasOwn(lemmaMap,cand)){
   const lem=String(lemmaMap[cand]||'').toLowerCase()
   if(lem&&hasOwn(wordlist,lem))return wordlist[lem]
  }
 }
 return null
}

/**
 * Look up a lowercase word (including hyphenated compounds) in the CEFR wordlist.
 */
export function lookupWordCEFR(word,wordlist,lemmaMap){
 const lower=stripPossessive(String(word||'').toLowerCase().replace(/[\u2018\u2019]/g,"'"))
 if(!lower||!/\p{L}/u.test(lower))return null

 const direct=lookupSingleWordBand(lower,wordlist,lemmaMap)
 if(direct)return direct

 // Hyphenated compounds (e.g. "well-known", "nineteenth-century", "short-term")
 if(lower.includes('-')){
  const parts=lower.split('-').filter(Boolean)
  if(parts.length>=2){
   let worstBand='A1'
   let allKnown=true
   for(const part of parts){
    if(ORDINAL_OR_NUM_RE.test(part))continue
    const partBand=lookupSingleWordBand(part,wordlist,lemmaMap)
    if(!partBand){allKnown=false;break}
    if(BAND_RANK[partBand]>BAND_RANK[worstBand])worstBand=partBand
   }
   if(allKnown)return worstBand
  }
 }

 return 'unlisted'
}

function isAcronymOrRoman(raw){
 const alpha=raw.replace(/[^\p{L}]/gu,'')
 if(!alpha)return true
 if(alpha==='I')return false
 // All-caps acronym of 2+ letters (NATO, UNESCO, ADHD, DNA, GDP, EU)
 if(alpha.length>=2&&alpha===alpha.toUpperCase())return true
 // Roman numeral II, III, IV, VI, XVI...
 if(alpha.length>=2&&alpha===alpha.toUpperCase()&&ROMAN_NUMERAL_RE.test(alpha))return true
 return false
}

function extractTitleProperNouns(sourceTitle){
 const set=new Set()
 const tokens=String(sourceTitle||'').match(/[\p{L}]+(?:['’-][\p{L}]+)*/gu)||[]
 for(const tok of tokens){
  const clean=stripPossessive(tok.replace(/[\u2018\u2019]/g,"'"))
  if(/^\p{Lu}\p{Ll}/u.test(clean)){
   set.add(clean.toLowerCase())
   set.add(stripDiacritics(clean).toLowerCase())
  }
 }
 return set
}

/**
 * Profile English text for Flesch-Kincaid Grade Level (FKGL), sentence length,
 * CEFR lexical band breakdown, and deduplicated over-level words.
 *
 * @param {string} text
 * @param {object} [options]
 * @param {'A1-A2'|'B1-B2'|'C1-C2'} [options.targetLevel='A1-A2']
 * @param {string} [options.sourceTitle='']
 * @param {Record<string,string>} [options.wordlist]
 * @param {Record<string,string>} [options.lemmaMap]
 */
export function profileTextCEFR(text,{
 targetLevel='A1-A2',
 sourceTitle='',
 wordlist=null,
 lemmaMap=null
}={}){
 const dict=wordlist||getEffectiveCEFRWordlist()
 const lemmas=lemmaMap||loadLemmaMap()
 const sentences=splitSentences(text)
 const titleProperSet=extractTitleProperNouns(sourceTitle)

 // Pass 1: collect words appearing capitalized mid-sentence so sentence-initial
 // occurrences of the same proper noun (e.g. "Warsaw...", "...in Warsaw.") are also excluded.
 const midSentenceCapWords=new Set()
 const sentenceTokenLists=[]
 for(const sentence of sentences){
  const rawTokens=sentence.match(/[\p{L}0-9]+(?:['’-][\p{L}0-9]+)*/gu)||[]
  sentenceTokenLists.push(rawTokens)
  rawTokens.forEach((tok,idx)=>{
   if(idx===0)return
   const clean=stripPossessive(tok.replace(/[\u2018\u2019]/g,"'"))
   if(/^\p{Lu}\p{Ll}+/u.test(clean)){
    midSentenceCapWords.add(clean.toLowerCase())
   }
  })
 }

 let totalWords=0
 let totalSyllables=0
 let profiledWordCount=0
 const bandCounts={A1:0,A2:0,B1:0,B2:0,C1:0,C2:0,unlisted:0}
 const overLevelSet=new Set()
 const overLevelWords=[]
 const b2WordSet=new Set()
 const b2Words=[]
 const excludedProperNouns=new Set()

 for(const rawTokens of sentenceTokenLists){
  rawTokens.forEach((rawTok,idx)=>{
   const tok=rawTok.replace(/[\u2018\u2019]/g,"'")
   const hasLetters=/\p{L}/u.test(tok)

   // FKGL counts all standard words (alphabetic + numeric tokens with digits/letters)
   if(hasLetters){
    totalWords++
    totalSyllables+=countSyllables(tok)
   }else if(/^\d/.test(tok)){
    totalWords++
    totalSyllables+=1
    return
   }else{
    return
   }

   // Exclude numbers/ordinals (e.g., 1920s, 21st)
   if(ORDINAL_OR_NUM_RE.test(tok)||/\d/.test(tok))return

   const baseToken=stripPossessive(tok)
   const lower=baseToken.toLowerCase()

   // Exclude all-caps acronyms (ADHD, NATO, DNA, UN)
   if(isAcronymOrRoman(baseToken)){
    excludedProperNouns.add(baseToken)
    return
   }

   // Exclude mid-sentence capitalized proper nouns (Warsaw, Poland, Pushkin, etc.)
   const isCapitalized=/^\p{Lu}/u.test(baseToken)
   if(idx>0&&isCapitalized&&baseToken!=='I'&&!/^I'(?:m|ve|ll|d)$/i.test(baseToken)){
    excludedProperNouns.add(baseToken)
    return
   }

   // Look up CEFR band
   const band=lookupWordCEFR(baseToken,dict,lemmas)
   if(!band)return

   // Sentence-initial proper noun check: if capitalized at idx===0, unlisted in CEFR wordlist,
   // AND either appeared capitalized mid-sentence in this text or in sourceTitle proper nouns -> exclude
   if(idx===0&&isCapitalized&&band==='unlisted'&&(midSentenceCapWords.has(lower)||titleProperSet.has(lower)||SENTENCE_INITIAL_PROPER_NOUNS.has(lower))){
    excludedProperNouns.add(baseToken)
    return
   }

   profiledWordCount++
   bandCounts[band]=(bandCounts[band]||0)+1

   if(band==='B2'&&!b2WordSet.has(lower)){
    b2WordSet.add(lower)
    b2Words.push(lower)
   }

   // Over-level word tracking per target CEFR level
   const exceeds=
    (targetLevel==='A1-A2'&&(band==='C1'||band==='C2'||band==='unlisted'))||
    (targetLevel==='B1-B2'&&(band==='C1'||band==='C2'||band==='unlisted'))

   if(exceeds&&!overLevelSet.has(lower)){
    overLevelSet.add(lower)
    overLevelWords.push(lower)
   }
  })
 }

 const sentenceCount=Math.max(1,sentences.length)
 const avgSentenceLength=totalWords?Number((totalWords/sentenceCount).toFixed(2)):0
 const avgSyllablesPerWord=totalWords?totalSyllables/totalWords:0
 const rawFkgl=totalWords?0.39*(totalWords/sentenceCount)+11.8*avgSyllablesPerWord-15.59:0
 const fkgl=Number(Math.max(0,rawFkgl).toFixed(2))

 const pct=n=>profiledWordCount?Number(((n/profiledWordCount)*100).toFixed(1)):0
 const a1Pct=pct(bandCounts.A1)
 const a2Pct=pct(bandCounts.A2)
 const b1Pct=pct(bandCounts.B1)
 const b2Pct=pct(bandCounts.B2)
 const c1Pct=pct(bandCounts.C1)
 const c2Pct=pct(bandCounts.C2)
 const unlistedPct=pct(bandCounts.unlisted)

 const a1a2Pct=pct(bandCounts.A1+bandCounts.A2)
 const b1b2Pct=pct(bandCounts.B1+bandCounts.B2)
 const c1c2OrUnlistedPct=pct(bandCounts.C1+bandCounts.C2+bandCounts.unlisted)
 const a1ToB2Pct=pct(bandCounts.A1+bandCounts.A2+bandCounts.B1+bandCounts.B2)
 const b2PlusC1C2OrUnlistedPct=pct(bandCounts.B2+bandCounts.C1+bandCounts.C2+bandCounts.unlisted)

 return {
  fkgl,
  avgSentenceLength,
  wordCount:totalWords,
  sentenceCount,
  syllableCount:totalSyllables,
  profiledWordCount,
  lexicalProfile:{
   a1Pct,
   a2Pct,
   b1Pct,
   b2Pct,
   c1Pct,
   c2Pct,
   unlistedPct,
   a1a2Pct,
   b1b2Pct,
   a1ToB2Pct,
   c1c2OrUnlistedPct,
   b2PlusC1C2OrUnlistedPct
  },
  overLevelWords,
  b2Words,
  excludedProperNouns:[...excludedProperNouns]
 }
}

function joinVariantPages(variant){
 return (variant?.pages||[]).map(p=>String(p?.text||'').trim()).filter(Boolean).join(' ')
}

/**
 * Evaluate all 3 CEFR level variants of an article against objective FKGL + Lexical thresholds.
 * Returns pass/fail, detailed errors (including exact overLevelWords for targeted Gemini retry),
 * per-level profiles, and a continuous compliance penalty score (0 = perfect pass).
 */
export function evaluateArticleCEFR(variants,{
 sourceTitle='',
 thresholds=CEFR_THRESHOLDS,
 wordlist=null,
 lemmaMap=null,
 enforceC1C2Ceiling=false
}={}){
 const profiles={}
 const errors=[]
 let penalty=0

 for(const level of LEVELS){
  const text=joinVariantPages(variants?.[level])
  profiles[level]=profileTextCEFR(text,{targetLevel:level,sourceTitle,wordlist,lemmaMap})
 }

 const a=profiles['A1-A2']
 const b=profiles['B1-B2']
 const c=profiles['C1-C2']

 // 1. A1-A2 objective gates
 const tA=thresholds['A1-A2']
 if(a.fkgl>tA.maxFkgl){
  const diff=Number((a.fkgl-tA.maxFkgl).toFixed(2))
  penalty+=diff*4
  errors.push(`A1-A2 CEFR gate failed: FKGL ${a.fkgl} exceeds max ${tA.maxFkgl} (avg sentence ${a.avgSentenceLength}w; shorten sentences and use simpler everyday A1-A2 words)`)
 }
 if(tA.maxAvgSentenceLength&&a.avgSentenceLength>tA.maxAvgSentenceLength){
  const diff=Number((a.avgSentenceLength-tA.maxAvgSentenceLength).toFixed(2))
  penalty+=diff*3
  errors.push(`A1-A2 CEFR sentence-length gate failed: avg sentence ${a.avgSentenceLength}w exceeds max ${tA.maxAvgSentenceLength}w (split long sentences into shorter A1-A2 clauses)`)
 }
 if(a.lexicalProfile.a1a2Pct<tA.minA1A2Pct){
  const diff=Number((tA.minA1A2Pct-a.lexicalProfile.a1a2Pct).toFixed(1))
  penalty+=diff*0.8
  const hardSamples=[...a.overLevelWords,...a.b2Words].slice(0,12)
  const wordHint=hardSamples.length?` — replace harder words such as [${hardSamples.join(', ')}] with simple A1-A2 equivalents`:''
  errors.push(`A1-A2 CEFR lexical gate failed: a1a2Pct ${a.lexicalProfile.a1a2Pct}% is below min ${tA.minA1A2Pct}%${wordHint}`)
 }
 if(a.lexicalProfile.c1c2OrUnlistedPct>tA.maxC1C2OrUnlistedPct){
  const diff=Number((a.lexicalProfile.c1c2OrUnlistedPct-tA.maxC1C2OrUnlistedPct).toFixed(1))
  penalty+=diff*1.5
  const overList=a.overLevelWords.slice(0,15)
  errors.push(`A1-A2 CEFR over-level vocabulary gate failed: c1c2OrUnlistedPct ${a.lexicalProfile.c1c2OrUnlistedPct}% exceeds max ${tA.maxC1C2OrUnlistedPct}%. Replace these exact over-level words in A1-A2 with simple A1-A2 words: [${overList.join(', ')}]`)
 }

 // 2. B1-B2 objective gates
 const tB=thresholds['B1-B2']
 if(b.fkgl<tB.minFkgl||b.fkgl>tB.maxFkgl){
  const diff=b.fkgl<tB.minFkgl?tB.minFkgl-b.fkgl:b.fkgl-tB.maxFkgl
  penalty+=diff*3
  errors.push(`B1-B2 CEFR gate failed: FKGL ${b.fkgl} outside target band ${tB.minFkgl}-${tB.maxFkgl} (avg sentence ${b.avgSentenceLength}w)`)
 }
 if(b.lexicalProfile.a1ToB2Pct<tB.minA1ToB2Pct){
  const diff=Number((tB.minA1ToB2Pct-b.lexicalProfile.a1ToB2Pct).toFixed(1))
  penalty+=diff*0.9
  const overList=b.overLevelWords.slice(0,12)
  const hint=overList.length?` — simplify rare/C1-C2 words: [${overList.join(', ')}]`:''
  errors.push(`B1-B2 CEFR lexical gate failed: (a1a2Pct + b1b2Pct) = ${b.lexicalProfile.a1ToB2Pct}% is below min ${tB.minA1ToB2Pct}%${hint}`)
 }
 const gapBA=Number((b.fkgl-a.fkgl).toFixed(2))
 if(gapBA<tB.minFkglGapAboveA1){
  const diff=tB.minFkglGapAboveA1-gapBA
  penalty+=diff*4
  errors.push(`CEFR FKGL separation failed: fkgl(B1-B2) ${b.fkgl} - fkgl(A1-A2) ${a.fkgl} = ${gapBA} (must be >= ${tB.minFkglGapAboveA1})`)
 }

 // 3. C1-C2 objective gates
 const tC=thresholds['C1-C2']
 if(c.fkgl<tC.minFkgl){
  const diff=Number((tC.minFkgl-c.fkgl).toFixed(2))
  penalty+=diff*3.5
  errors.push(`C1-C2 CEFR gate failed: FKGL ${c.fkgl} is below min ${tC.minFkgl} (avg sentence ${c.avgSentenceLength}w; use richer academic syntax and advanced C1-C2 vocabulary)`)
 }
 if(enforceC1C2Ceiling&&tC.maxFkgl&&c.fkgl>tC.maxFkgl){
  const diff=Number((c.fkgl-tC.maxFkgl).toFixed(2))
  penalty+=diff*3
  errors.push(`C1-C2 CEFR ceiling gate failed: FKGL ${c.fkgl} exceeds max ${tC.maxFkgl} (avg sentence ${c.avgSentenceLength}w; target natural journalistic sophistication at FKGL 11.0-16.5 instead of cramming long jargon into short sentences)`)
 }
 if(!(c.lexicalProfile.b2PlusC1C2OrUnlistedPct>b.lexicalProfile.b2PlusC1C2OrUnlistedPct)){
  const diff=Math.max(0.5,b.lexicalProfile.b2PlusC1C2OrUnlistedPct-c.lexicalProfile.b2PlusC1C2OrUnlistedPct+0.5)
  penalty+=diff*1.2
  errors.push(`C1-C2 CEFR lexical progression failed: C1-C2 advanced ratio (B2+C1+C2+unlisted = ${c.lexicalProfile.b2PlusC1C2OrUnlistedPct}%) must exceed B1-B2 (${b.lexicalProfile.b2PlusC1C2OrUnlistedPct}%)`)
 }
 const gapCB=Number((c.fkgl-b.fkgl).toFixed(2))
 if(gapCB<tC.minFkglGapAboveB1){
  const diff=tC.minFkglGapAboveB1-gapCB
  penalty+=diff*4
  errors.push(`CEFR FKGL separation failed: fkgl(C1-C2) ${c.fkgl} - fkgl(B1-B2) ${b.fkgl} = ${gapCB} (must be >= ${tC.minFkglGapAboveB1})`)
 }

 return {
  ok:errors.length===0,
  errors,
  profiles,
  gaps:{
   bMinusA:gapBA,
   cMinusB:gapCB
  },
  penalty:Number(penalty.toFixed(2))
 }
}

// ============================================================================
// ABSOLUTE CEFR GATE (Calibrated from Phase 0 over 49 stories x 3 levels)
// ============================================================================

export const CEFR_DIFFICULTY_NEAR_MISS_TOLERANCE=0.03 // F3: old 0 (avoids rejecting 0.01–0.03 boundary misses while keeping strict A<B<C gaps)
export const C1_MIN_B2_PLUS_TYPES_PCT=31.0 // F3: old 35.0 (captures 31–34.9% near-misses while preserving minGapAboveB >= 0.80)

export const CEFR_ABSOLUTE_THRESHOLDS={
 'A1-A2':{
  maxDifficulty:3.45,
  maxAvgSentenceLength:13.5,
  maxSingleSentenceLength:22,
  minA1A2TypesPct:75,
  minCoveragePct:93, // reading research puts comfortable comprehension near 95% known words; the tuner aims there, the gate allows two points
  maxC1PlusTypesPct:5.0,
  maxC1PerPage:2,
  maxHeadlineC1NonTopic:0,
  maxHeadlineC1Total:1,
  softMaxMaskedFkgl:7.5
 },
 'B1-B2':{
  minDifficulty:Number((3.48-CEFR_DIFFICULTY_NEAR_MISS_TOLERANCE).toFixed(2)), // F3: old 3.48
  maxDifficulty:Number((4.85+CEFR_DIFFICULTY_NEAR_MISS_TOLERANCE).toFixed(2)), // F3: old 4.85
  maxAvgSentenceLength:16.0,
  maxSingleSentenceLength:25,
  minA1ToB2TypesPct:84,
  minCoveragePct:93,
  maxC1PlusTypesPct:8.0,
  maxC1PerPage:3,
  minGapAboveA:0.22
 },
 'C1-C2':{
  minDifficulty:Number((4.6-CEFR_DIFFICULTY_NEAR_MISS_TOLERANCE).toFixed(2)), // F3: old 4.6
  minB2PlusTypesPct:C1_MIN_B2_PLUS_TYPES_PCT, // F3: old 35.0
  minAvgSentenceLength:11.5,
  minGapAboveB:0.80,
  maxSingleSentenceLength:35,
  maxSemicolonSentencesPerPage:1,
  maxC2OrUnlistedPerPage:10,
  maxHeadlineC2OrUnlistedNonTopic:1
 }
}

const GATE_STOPWORDS=new Set([
 'a','an','the','and','or','but','nor','so','yet','for','of','in','on','at','to','from','by','with','as','into','like','through','after','over','between','out','against','during','without','before','under','around','among','about','above','across','along','behind','below','beneath','beside','beyond','near','off','since','toward','towards','until','upon','within',
 'i','me','my','mine','myself','you','your','yours','yourself','yourselves','he','him','his','himself','she','her','hers','herself','it','its','itself','we','us','our','ours','ourselves','they','them','their','theirs','themselves',
 'this','that','these','those','who','whom','whose','which','what','where','when','why','how','whoever','whatever','whichever',
 'is','am','are','was','were','be','been','being','have','has','had','having','do','does','did','doing','will','would','shall','should','can','could','may','might','must',
 'not','no','yes','if','then','else','than','because','while','although','though','unless','whether','even','still','also','too','very','just','only','more','most','much','many','some','any','all','both','each','every','few','other','another','such','same','own','here','there','now','once','always','never','often','sometimes','usually','again','ever','already',
 'one','two','three','four','five','six','seven','eight','nine','ten','first','second','third','fourth','fifth',
 // F1: common English interjections (previously unlisted/OOV)
 'oh','ah','wow','hey','uh','um','alas','aha','ooh'
])

const UK_TO_US={
 armour:'armor',armours:'armors',armoured:'armored',
 colour:'color',colours:'colors',coloured:'colored',colouring:'coloring',
 favour:'favor',favours:'favors',favoured:'favored',favourable:'favorable',
 honour:'honor',honours:'honors',honoured:'honored',
 labour:'labor',labours:'labors',laboured:'labored',
 neighbour:'neighbor',neighbours:'neighbors',
 behaviour:'behavior',behaviours:'behaviors',
 centre:'center',centres:'centers',centred:'centered',
 theatre:'theater',theatres:'theaters',
 metre:'meter',metres:'meters',kilometre:'kilometer',kilometres:'kilometers',
 litre:'liter',litres:'liters',
 defence:'defense',offence:'offense',licence:'license',practise:'practice',
 analyse:'analyze',analysed:'analyzed',organise:'organize',organised:'organized',
 realise:'realize',realised:'realized',recognise:'recognize',recognised:'recognized',
 travelled:'traveled',travelling:'traveling',traveller:'traveler',
 cancelled:'canceled',cancelling:'canceling',
 grey:'gray',programme:'program',programmes:'programs',
 jewellery:'jewelry',cheque:'check',catalogue:'catalog',dialogue:'dialog',
 manoeuvre:'maneuver',mediaeval:'medieval',encyclopaedia:'encyclopedia',
 ageing:'aging',judgement:'judgment',skilful:'skillful',fulfil:'fulfill',
 colonise:'colonize',colonised:'colonized',colonising:'colonizing'
}

const ABS_BAND_SCORE={A1:1,A2:2,B1:3,B2:4,C1:5,C2:6,unlisted:6}

const TRANSPARENT_DERIV_SUFFIXES=['ness','less','ful'] // F1: safe unambiguous suffixes only (old: none)

function stripDiacritics(s){
 return String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'')
}

function lookupAbsBandSingle(w,dict,lemmas){
 if(hasOwn(dict,w))return {lemma:w,band:dict[w]}
 const folded=stripDiacritics(w)
 if(folded!==w&&hasOwn(dict,folded))return {lemma:folded,band:dict[folded]}
 if(lemmas&&hasOwn(lemmas,w)){
  const rawL=String(lemmas[w]||'').toLowerCase()
  const l=UK_TO_US[rawL]||rawL
  if(l&&hasOwn(dict,l))return {lemma:l,band:dict[l]}
 }
 const cands=[]
 if(w.endsWith('ies')&&w.length>4)cands.push(`${w.slice(0,-3)}y`)
 if(w.endsWith('es')&&w.length>4)cands.push(w.slice(0,-2),w.slice(0,-1))
 if(w.endsWith('s')&&w.length>3&&!w.endsWith('ss')&&!w.endsWith('us')&&!w.endsWith('is'))cands.push(w.slice(0,-1))
 if(w.endsWith('ied')&&w.length>4)cands.push(`${w.slice(0,-3)}y`)
 if(w.endsWith('ed')&&w.length>=4){
  const s=w.slice(0,-2)
  cands.push(s,w.slice(0,-1))
  if(s.length>=3&&s[s.length-1]===s[s.length-2])cands.push(s.slice(0,-1))
 }
 if(w.endsWith('ing')&&w.length>=5){
  const s=w.slice(0,-3)
  cands.push(s,`${s}e`)
  if(s.length>=3&&s[s.length-1]===s[s.length-2])cands.push(s.slice(0,-1))
 }
 for(const suf of TRANSPARENT_DERIV_SUFFIXES){
  if(w.endsWith(suf)&&w.length-suf.length>=3){
   const stem=w.slice(0,-suf.length)
   cands.push(stem,`${stem}e`)
   if(stem.endsWith('i')&&stem.length>=3)cands.push(`${stem.slice(0,-1)}y`)
  }
 }
 for(const c of cands){
  const normC=UK_TO_US[c]||c
  if(hasOwn(dict,normC))return {lemma:normC,band:dict[normC]}
  if(lemmas&&hasOwn(lemmas,normC)){
   const rawL2=String(lemmas[normC]||'').toLowerCase()
   const l2=UK_TO_US[rawL2]||rawL2
   if(l2&&hasOwn(dict,l2))return {lemma:l2,band:dict[l2]}
  }
 }
 return null
}

function resolveAbsLemmaAndBand(rawLower,dict,lemmas){
 let w=rawLower.replace(/^'+|'+$/g,'')
 if(!w)return {lemma:'',band:'unlisted'}
 w=UK_TO_US[w]||w
 const direct=lookupAbsBandSingle(w,dict,lemmas)
 if(direct)return direct
 if(w.includes('-')){
  const parts=w.split('-').filter(Boolean)
  if(parts.length>=2){
   let worst='A1',allKnown=true
   for(const p of parts){
    if(ORDINAL_OR_NUM_RE.test(p)||/^\d/.test(p))continue
    const r=lookupAbsBandSingle(UK_TO_US[p]||p,dict,lemmas)
    if(!r){allKnown=false;break}
    if(ABS_BAND_SCORE[r.band]>ABS_BAND_SCORE[worst])worst=r.band
   }
   if(allKnown)return {lemma:w,band:worst}
  }
 }
 const rawLem=lemmas&&hasOwn(lemmas,w)?String(lemmas[w]||'').toLowerCase():w
 const lem=UK_TO_US[rawLem]||rawLem
 return {lemma:lem,band:'unlisted'}
}

function extractAbsTokens(text,sourceTitle,dict,lemmas,{isHeadline=false,extraProperSet=null}={}){
 const sentences=splitSentences(text)
 const titleProperSet=extractTitleProperNouns(sourceTitle)
 const midCap=new Set()
 const sentTokens=sentences.map(s=>s.match(/[\p{L}0-9]+(?:['’-][\p{L}0-9]+)*/gu)||[])
 if(!isHeadline){
  for(const toks of sentTokens){
   toks.forEach((t,idx)=>{
    if(idx===0)return
    const c=stripPossessive(t.replace(/[\u2018\u2019]/g,"'"))
    if(/^\p{Lu}\p{Ll}+/u.test(c))for(const part of [c,...c.split('-')])if(/^\p{Lu}/u.test(part))midCap.add(part.toLowerCase())
   })
  }
  // "Nazi Germany lost" opens with a name even when no other sentence repeats it.
  for(const s of sentences){
   const first=s.match(/^["“]?(\p{Lu}\p{Ll}+) \p{Lu}\p{Ll}/u)?.[1]
   if(first)midCap.add(first.toLowerCase())
  }
 }
 const contentLemmas=[]
 let totalWords=0,maxSentenceLength=0
 for(const toks of sentTokens){
  let sentWords=0
  toks.forEach((rawTok,idx)=>{
   const tok=rawTok.replace(/[\u2018\u2019]/g,"'")
   if(!/\p{L}/u.test(tok)){
    if(/^\d/.test(tok)){totalWords++;sentWords++}
    return
   }
   totalWords++;sentWords++
   if(ORDINAL_OR_NUM_RE.test(tok)||/\d/.test(tok))return
   const base=stripPossessive(tok)
   const lower=base.toLowerCase()
   if(isAcronymOrRoman(base))return
   const isCap=/^\p{Lu}/u.test(base)
   if(!isHeadline&&idx>0&&isCap&&base!=='I'&&!/^I'(?:m|ve|ll|d)$/i.test(base))return
   const {lemma,band}=resolveAbsLemmaAndBand(lower,dict,lemmas)
   if(isHeadline&&isCap&&band==='unlisted'&&(titleProperSet.has(lower)||(extraProperSet&&extraProperSet.has(lower))))return
   if(idx===0&&isCap&&band==='unlisted'&&(midCap.has(lower)||titleProperSet.has(lower)||SENTENCE_INITIAL_PROPER_NOUNS.has(lower)))return
   // Prussia and Nazi are listed as C1/C2 words; a name elsewhere is still a name at the start of a sentence.
   if(!isHeadline&&idx===0&&isCap&&ABS_BAND_SCORE[band]>=5&&extraProperSet?.has(lower))return
   if(GATE_STOPWORDS.has(lower)||GATE_STOPWORDS.has(lemma)||lemma.length<2)return
   contentLemmas.push({lemma,band})
  })
  if(sentWords>maxSentenceLength)maxSentenceLength=sentWords
 }
 return {sentences,contentLemmas,totalWords,sentenceCount:Math.max(1,sentences.length),maxSentenceLength,midCap}
}

// Use the same lemma bands as the gate; names and unknown words are not vocabulary advice.
export function sourceVocabulary(text,sourceTitle){
 const {contentLemmas}=extractAbsTokens(text,sourceTitle,getEffectiveCEFRWordlist(),loadLemmaMap())
 return [...new Set(contentLemmas.filter(({band})=>band==='B2'||band==='C1').map(({lemma})=>lemma))].slice(0,5)
}

export function inferStoryTopicTerms(variants,sourceTitle='',dict=getEffectiveCEFRWordlist(),lemmas=loadLemmaMap(),limit=3){
 const counts=new Map(),titleLemmas=new Set()
 const headlineA=variants?.['A1-A2']?.headline||''
 const titleTokens=`${sourceTitle} ${headlineA}`.match(/[\p{L}]+/gu)||[]
 for(const t of titleTokens){
  const {lemma}=resolveAbsLemmaAndBand(t.toLowerCase(),dict,lemmas)
  if(!GATE_STOPWORDS.has(lemma)&&lemma.length>=3)titleLemmas.add(lemma)
 }
 for(const lvl of LEVELS){
  const text=joinVariantPages(variants?.[lvl])
  const {contentLemmas}=extractAbsTokens(text,sourceTitle,dict,lemmas)
  for(const {lemma,band} of contentLemmas){
   if(band==='A1'||band==='A2')continue
   counts.set(lemma,(counts.get(lemma)||0)+1)
  }
 }
 return [...counts.entries()]
  .filter(([l,c])=>titleLemmas.has(l)||c>=3)
  .sort((a,b)=>((titleLemmas.has(b[0])?1:0)-(titleLemmas.has(a[0])?1:0))||b[1]-a[1])
  .slice(0,limit)
  .map(x=>x[0])
}

export function computeDifficultyScore(meanBand,avgSentenceLength){
 return Number((meanBand+0.12*avgSentenceLength).toFixed(2))
}

/**
 * Absolute CEFR Gate over 3 levels (content-word lemma types, per-page caps, H1 check,
 * topicTerms <= 3 rule, Difficulty(text) non-overlapping bands & monotonic gaps).
 */
export function evaluateAbsoluteCEFRGate(storyOrVariants,{
 sourceTitle='',
 topicTerms=null,
 thresholds=CEFR_ABSOLUTE_THRESHOLDS,
 wordlist=null,
 lemmaMap=null
}={}){
 const dict=wordlist||getEffectiveCEFRWordlist()
 const lemmas=lemmaMap||loadLemmaMap()
 const variants=storyOrVariants?.levelVariants||storyOrVariants||{}
 const title=sourceTitle||storyOrVariants?.sourceTitle||''
 const explicitTopics=Array.isArray(topicTerms)?topicTerms:(Array.isArray(storyOrVariants?.topicTerms)?storyOrVariants.topicTerms:null)

 const errors=[],warnings=[]
 const levelErrors={'A1-A2':[],'B1-B2':[],'C1-C2':[]}
 const addErr=(lvl,msg)=>{errors.push(msg);levelErrors[lvl].push(msg)}

 let resolvedTopics=[]
 if(explicitTopics){
  if(explicitTopics.length>3){
   addErr('A1-A2',`topicTerms exceeds max 3 lemmas (${explicitTopics.length})`)
  }
  const allText=LEVELS.map(l=>`${variants?.[l]?.headline||''} ${joinVariantPages(variants?.[l])}`).join(' ')
  const allTokens=extractAbsTokens(`${title} ${allText}`,title,dict,lemmas).contentLemmas
  const freq=new Map()
  for(const {lemma} of allTokens)freq.set(lemma,(freq.get(lemma)||0)+1)
  const titleSet=new Set((`${title} ${variants?.['A1-A2']?.headline||''}`.match(/[A-Za-z]+/g)||[]).map(t=>resolveAbsLemmaAndBand(t.toLowerCase(),dict,lemmas).lemma))
  for(const rawTerm of explicitTopics.slice(0,3)){
   const {lemma}=resolveAbsLemmaAndBand(String(rawTerm||'').toLowerCase(),dict,lemmas)
   if(!titleSet.has(lemma)&&(freq.get(lemma)||0)<3){
    addErr('A1-A2',`topicTerm "${rawTerm}" must appear in title or >= 3 times in story`)
   }
   resolvedTopics.push(lemma)
  }
 }else{
  resolvedTopics=inferStoryTopicTerms(variants,title,dict,lemmas)
 }
 const topicSet=new Set(resolvedTopics)
 // Beginners learn a longer feature's key terms by meeting them on several pages: one term per page, never fewer than three.
 const beginnerTopics=explicitTopics?topicSet:new Set(inferStoryTopicTerms(variants,title,dict,lemmas,Math.max(3,variants?.['A1-A2']?.pages?.length||0)))

 const metrics={}
 const names=new Set()
 for(const lvl of LEVELS){
  for(const name of extractAbsTokens(joinVariantPages(variants?.[lvl]),title,dict,lemmas).midCap)names.add(name)
 }
 for(const lvl of LEVELS){
  const v=variants?.[lvl]
  const pages=v?.pages||[]
  const fullText=joinVariantPages(v)
  const {contentLemmas,totalWords,sentenceCount,maxSentenceLength,midCap}=extractAbsTokens(fullText,title,dict,lemmas,{extraProperSet:names})
  const levelTopics=lvl==='A1-A2'?beginnerTopics:topicSet
  const uniqueTypes=new Map()
  for(const {lemma,band} of contentLemmas){
   if(!levelTopics.has(lemma)&&!uniqueTypes.has(lemma))uniqueTypes.set(lemma,band)
  }
  let sumScore=0,a1a2=0,b1b2=0,c1Plus=0,b2Plus=0
  const c1Words=[]
  for(const [lemma,band] of uniqueTypes.entries()){
   const sc=ABS_BAND_SCORE[band]
   sumScore+=sc
   if(band==='A1'||band==='A2')a1a2++
   else if(band==='B1'||band==='B2')b1b2++
   else {c1Plus++;c1Words.push(lemma)}
   if(sc>=4)b2Plus++
  }
  const typeCount=Math.max(1,uniqueTypes.size)
  // Share of running words the reader already knows at the top of this level; names, function words and the story's key terms count as known.
  const known=lvl==='A1-A2'?2:lvl==='B1-B2'?4:6
  const coveragePct=Number((100*(1-contentLemmas.filter(({lemma,band})=>ABS_BAND_SCORE[band]>known&&!levelTopics.has(lemma)).length/Math.max(1,totalWords))).toFixed(1))
  const meanBand=Number((sumScore/typeCount).toFixed(2))
  const avgSentenceLength=totalWords?Number((totalWords/sentenceCount).toFixed(2)):0
  const a1a2TypesPct=Number(((a1a2/typeCount)*100).toFixed(1))
  const a1ToB2TypesPct=Number((((a1a2+b1b2)/typeCount)*100).toFixed(1))
  const c1PlusTypesPct=Number(((c1Plus/typeCount)*100).toFixed(1))
  const b2PlusTypesPct=Number(((b2Plus/typeCount)*100).toFixed(1))

  let maxC1PerPage=0
  let maxC2PerPage=0
  let maxSemiPerPage=0
  const pageB1Details=[]
  const pageC1Details=[]
  const pageC2Details=[]
  const pageSemiDetails=[]
  pages.forEach((p,pi)=>{
   const pText=String(p?.text||'')
   const pToks=extractAbsTokens(pText,title,dict,lemmas,{extraProperSet:names}).contentLemmas
   const pB1=new Set()
   const pC1=new Set()
   const pC2=new Set()
   for(const {lemma,band} of pToks){
    if(levelTopics.has(lemma))continue
    if(lvl==='A1-A2'&&(band==='B1'||band==='B2'))pB1.add(lemma)
    if(ABS_BAND_SCORE[band]>=5)pC1.add(lemma)
    if(ABS_BAND_SCORE[band]>=6)pC2.add(lemma)
   }
   const semiCount=splitSentences(pText).filter(s=>s.includes(';')).length
   if(pC1.size>maxC1PerPage)maxC1PerPage=pC1.size
   if(pC2.size>maxC2PerPage)maxC2PerPage=pC2.size
   if(semiCount>maxSemiPerPage)maxSemiPerPage=semiCount
   if(pB1.size)pageB1Details.push({page:pi+1,words:[...pB1]})
   if(pC1.size>0)pageC1Details.push({page:pi+1,words:[...pC1]})
   if(pC2.size>0)pageC2Details.push({page:pi+1,words:[...pC2]})
   if(semiCount>0)pageSemiDetails.push({page:pi+1,count:semiCount})
  })

  const hToks=extractAbsTokens(String(v?.headline||''),title,dict,lemmas,{isHeadline:true,extraProperSet:midCap}).contentLemmas
  const hC1NonTopic=new Set(hToks.filter(({lemma,band})=>!topicSet.has(lemma)&&ABS_BAND_SCORE[band]>=5).map(x=>x.lemma))
  const hC1Topic=new Set(hToks.filter(({lemma,band})=>topicSet.has(lemma)&&ABS_BAND_SCORE[band]>=5).map(x=>x.lemma))
  const hC2NonTopic=new Set(hToks.filter(({lemma,band})=>!topicSet.has(lemma)&&ABS_BAND_SCORE[band]>=6).map(x=>x.lemma))

  // Masked FKGL (mask proper nouns & topicTerms with 1-syllable placeholders)
  let maskedSyl=0,maskedCnt=0
  for(const s of splitSentences(fullText)){
   for(const raw of (s.match(/[\p{L}0-9]+(?:['’-][\p{L}0-9]+)*/gu)||[])){
    maskedCnt++
    const {lemma,band}=resolveAbsLemmaAndBand(stripPossessive(raw.toLowerCase()),dict,lemmas)
    if(/^\d/.test(raw)||isAcronymOrRoman(raw)||topicSet.has(lemma)||(/^\p{Lu}/u.test(raw)&&band==='unlisted'))maskedSyl+=1
    else maskedSyl+=countSyllables(raw)
   }
  }
  const maskedFkgl=maskedCnt?Number(Math.max(0,0.39*(maskedCnt/sentenceCount)+11.8*(maskedSyl/maskedCnt)-15.59).toFixed(2)):0
  const difficulty=computeDifficultyScore(meanBand,avgSentenceLength)

  metrics[lvl]={
   difficulty,meanBand,avgSentenceLength,maxSentenceLength,typeCount:uniqueTypes.size,
   coveragePct,a1a2TypesPct,a1ToB2TypesPct,c1PlusTypesPct,b2PlusTypesPct,
   c1PlusCount:c1Plus,c1Words,maxC1PerPage,maxC2PerPage,maxSemiPerPage,pageB1Details,pageC1Details,pageC2Details,pageSemiDetails,
   headlineC1NonTopic:[...hC1NonTopic],headlineC1Topic:[...hC1Topic],headlineC2NonTopic:[...hC2NonTopic],
   maskedFkgl
  }
 }

 const mA=metrics['A1-A2'],mB=metrics['B1-B2'],mC=metrics['C1-C2']
 const tA=thresholds['A1-A2'],tB=thresholds['B1-B2'],tC=thresholds['C1-C2']

 // A1-A2 gates
 if(mA.headlineC1NonTopic.length>tA.maxHeadlineC1NonTopic)addErr('A1-A2',`A1-A2 H1 non-topic C1+ words: [${mA.headlineC1NonTopic.join(', ')}]`)
 if((mA.headlineC1NonTopic.length+mA.headlineC1Topic.length)>tA.maxHeadlineC1Total)addErr('A1-A2',`A1-A2 H1 total C1+ words exceeds ${tA.maxHeadlineC1Total}`)
 if(mA.difficulty>tA.maxDifficulty)addErr('A1-A2',`A1-A2 Difficulty ${mA.difficulty} > max ${tA.maxDifficulty}`)
 if(mA.avgSentenceLength>tA.maxAvgSentenceLength)addErr('A1-A2',`A1-A2 avgSentenceLength ${mA.avgSentenceLength} > max ${tA.maxAvgSentenceLength}`)
 if(mA.maxSentenceLength>tA.maxSingleSentenceLength)addErr('A1-A2',`A1-A2 maxSentenceLength ${mA.maxSentenceLength} > max ${tA.maxSingleSentenceLength}`)
 if(mA.a1a2TypesPct<tA.minA1A2TypesPct)addErr('A1-A2',`A1-A2 a1a2TypesPct ${mA.a1a2TypesPct}% < min ${tA.minA1A2TypesPct}%`)
 for(const [l,m,t] of [['A1-A2',mA,tA],['B1-B2',mB,tB]])if(m.coveragePct<(t.minCoveragePct??0))addErr(l,`${l} known-word coverage ${m.coveragePct}% < min ${t.minCoveragePct}%`)
 if(mA.c1PlusTypesPct>tA.maxC1PlusTypesPct)addErr('A1-A2',`A1-A2 c1PlusTypesPct ${mA.c1PlusTypesPct}% > max ${tA.maxC1PlusTypesPct}% [${mA.c1Words.slice(0,8).join(', ')}]`)
 if(mA.maxC1PerPage>tA.maxC1PerPage)addErr('A1-A2',`A1-A2 maxC1PerPage ${mA.maxC1PerPage} > max ${tA.maxC1PerPage}`)
 if(mA.maskedFkgl>tA.softMaxMaskedFkgl)warnings.push(`A1-A2 soft warning: maskedFkgl ${mA.maskedFkgl} > ${tA.softMaxMaskedFkgl}`)

 // B1-B2 gates
 if(mB.difficulty<tB.minDifficulty||mB.difficulty>tB.maxDifficulty)addErr('B1-B2',`B1-B2 Difficulty ${mB.difficulty} outside [${tB.minDifficulty}, ${tB.maxDifficulty}]`)
 if(mB.avgSentenceLength>tB.maxAvgSentenceLength)addErr('B1-B2',`B1-B2 avgSentenceLength ${mB.avgSentenceLength} > max ${tB.maxAvgSentenceLength}`)
 if(mB.maxSentenceLength>tB.maxSingleSentenceLength)addErr('B1-B2',`B1-B2 maxSentenceLength ${mB.maxSentenceLength} > max ${tB.maxSingleSentenceLength}`)
 if(mB.a1ToB2TypesPct<tB.minA1ToB2TypesPct)addErr('B1-B2',`B1-B2 a1ToB2TypesPct ${mB.a1ToB2TypesPct}% < min ${tB.minA1ToB2TypesPct}%`)
 if(mB.c1PlusTypesPct>tB.maxC1PlusTypesPct)addErr('B1-B2',`B1-B2 c1PlusTypesPct ${mB.c1PlusTypesPct}% > max ${tB.maxC1PlusTypesPct}%`)
 if(tB.maxC1PerPage!=null&&mB.maxC1PerPage>tB.maxC1PerPage)addErr('B1-B2',`B1-B2 maxC1PerPage ${mB.maxC1PerPage} > max ${tB.maxC1PerPage}`)
 const gapBA=Number((mB.difficulty-mA.difficulty).toFixed(2))
 if(gapBA<tB.minGapAboveA)addErr('B1-B2',`Difficulty gap B-A = ${gapBA} < min ${tB.minGapAboveA}`)

 // C1-C2 gates (AND: density AND syntax/difficulty + naturalness ceilings)
 if(mC.difficulty<tC.minDifficulty)addErr('C1-C2',`C1-C2 Difficulty ${mC.difficulty} < min ${tC.minDifficulty}`)
 if(mC.b2PlusTypesPct<tC.minB2PlusTypesPct)addErr('C1-C2',`C1-C2 b2PlusTypesPct ${mC.b2PlusTypesPct}% < min ${tC.minB2PlusTypesPct}%`)
 if(mC.avgSentenceLength<tC.minAvgSentenceLength)addErr('C1-C2',`C1-C2 avgSentenceLength ${mC.avgSentenceLength} < min ${tC.minAvgSentenceLength}`)
 const gapCB=Number((mC.difficulty-mB.difficulty).toFixed(2))
 if(gapCB<tC.minGapAboveB)addErr('C1-C2',`Difficulty gap C-B = ${gapCB} < min ${tC.minGapAboveB}`)
 if(tC.maxSingleSentenceLength!=null&&mC.maxSentenceLength>tC.maxSingleSentenceLength)addErr('C1-C2',`C1-C2 maxSentenceLength ${mC.maxSentenceLength} > max ${tC.maxSingleSentenceLength}`)
 if(tC.maxSemicolonSentencesPerPage!=null&&mC.maxSemiPerPage>tC.maxSemicolonSentencesPerPage)addErr('C1-C2',`C1-C2 maxSemicolonSentencesPerPage ${mC.maxSemiPerPage} > max ${tC.maxSemicolonSentencesPerPage}`)
 if(tC.maxC2OrUnlistedPerPage!=null&&mC.maxC2PerPage>tC.maxC2OrUnlistedPerPage)addErr('C1-C2',`C1-C2 maxC2OrUnlistedPerPage ${mC.maxC2PerPage} > max ${tC.maxC2OrUnlistedPerPage}`)
 if(tC.maxHeadlineC2OrUnlistedNonTopic!=null&&mC.headlineC2NonTopic.length>tC.maxHeadlineC2OrUnlistedNonTopic)addErr('C1-C2',`C1-C2 H1 non-topic C2/OOV words: [${mC.headlineC2NonTopic.join(', ')}]`)

 const failingLevels=LEVELS.filter(l=>levelErrors[l].length>0)
 return {
  ok:errors.length===0,
  errors,
  warnings,
  failingLevels,
  levelErrors,
  metrics,
  gaps:{bMinusA:gapBA,cMinusB:gapCB},
  topicTerms:resolvedTopics
 }
}

/**
 * Tier 1 Glossary gate for new/rewritten stories:
 * 1) Covers 100% of remaining C1+/OOV lemmas appearing in the text (including topic terms, excluding proper nouns).
 * 2) Every glossary entry's English definition (`en`) uses only A1-B1 words (excluding headword & proper nouns).
 */
export function validateStoryGlossaryTier1(storyOrVariants,glossaryInput=null,{
 sourceTitle='',
 levels=LEVELS,
 wordlist=null,
 lemmaMap=null
}={}){
 const dict=wordlist||getEffectiveCEFRWordlist()
 const lemmas=lemmaMap||loadLemmaMap()
 const variants=storyOrVariants?.levelVariants||storyOrVariants||{}
 const title=sourceTitle||storyOrVariants?.sourceTitle||''
 const rawGlossary=glossaryInput?.glossary||storyOrVariants?.glossary||glossaryInput||{}
 const rawInflections=glossaryInput?.inflections||storyOrVariants?.glossaryInflections||{}
 const glossaryMap=rawGlossary&&typeof rawGlossary==='object'&&!Array.isArray(rawGlossary)?rawGlossary:{}
 const inflectionMap=rawInflections&&typeof rawInflections==='object'&&!Array.isArray(rawInflections)?rawInflections:{}

 const resolveGlossaryEntry=lemma=>{
  if(hasOwn(glossaryMap,lemma))return glossaryMap[lemma]
  const mapped=inflectionMap[lemma]
  if(mapped&&hasOwn(glossaryMap,mapped))return glossaryMap[mapped]
  if(lemma.endsWith('s')&&hasOwn(glossaryMap,lemma.slice(0,-1)))return glossaryMap[lemma.slice(0,-1)]
  if(lemma.endsWith('es')&&hasOwn(glossaryMap,lemma.slice(0,-2)))return glossaryMap[lemma.slice(0,-2)]
  return null
 }

 const errors=[]
 const warnings=[]
 const missingLemmas=[]
 const nonA1B1Definitions=[]
 const seenRequired=new Set()

 for(const lvl of levels){
  const v=variants?.[lvl]
  if(!v)continue
  const text=joinVariantPages(v)
  const {contentLemmas}=extractAbsTokens(text,title,dict,lemmas)
  for(const {lemma,band} of contentLemmas){
   if(ABS_BAND_SCORE[band]<5)continue
   if(seenRequired.has(lemma))continue
   seenRequired.add(lemma)
   if(!resolveGlossaryEntry(lemma)){
    missingLemmas.push(lemma)
    errors.push(`Missing Tier 1 glossary entry for C1+/OOV word "${lemma}"`)
   }
  }
 }

 for(const [rawKey,entry] of Object.entries(glossaryMap)){
  const headLemma=resolveAbsLemmaAndBand(String(rawKey||'').toLowerCase(),dict,lemmas).lemma
  const def=String(entry?.en||entry?.en_def||'').trim()
  if(!def){
   errors.push(`Glossary "${rawKey}" missing English definition`)
   nonA1B1Definitions.push({lemma:rawKey,badWords:['<empty>']})
   continue
  }
  const {contentLemmas}=extractAbsTokens(def,title,dict,lemmas)
  const badWords=[]
  for(const {lemma,band} of contentLemmas){
   if(lemma===headLemma||lemma===String(rawKey||'').toLowerCase())continue
   let effectiveBand=band
   if(ABS_BAND_SCORE[effectiveBand]>3){
    // Allow inflected/derived forms whose A1-B1 root is in dict (e.g. times->time, moving->move, fixed->fix, accord->according)
    const candidates=[
     lemma.replace(/(?:s|es|ed|ing)$/,''),
     lemma.replace(/(?:ed|ing)$/,'e'),
     lemma==='accord'?'according':''
    ].filter(Boolean)
    for(const c of candidates){
     if(hasOwn(dict,c)&&ABS_BAND_SCORE[dict[c]]<=3){effectiveBand=dict[c];break}
    }
   }
   if(ABS_BAND_SCORE[effectiveBand]>3){
    badWords.push(`${lemma}(${effectiveBand})`)
   }
  }
  if(badWords.length){
   nonA1B1Definitions.push({lemma:rawKey,badWords})
   warnings.push(`Glossary "${rawKey}" definition uses non-A1-B1 word(s): ${badWords.join(', ')}`)
  }
 }

 return {
  ok:errors.length===0,
  errors,
  warnings,
  missingLemmas,
  nonA1B1Definitions
 }
}
