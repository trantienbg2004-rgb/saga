import {createHash} from 'node:crypto'
import {HEADLINE_MAX_CHARS,isTextbookColonHeadline} from '../lib/storyContract.mjs'
import {getEffectiveCEFRWordlist,loadLemmaMap,lookupWordCEFR} from './cefrProfiler.mjs'

// Code picks the opening, so consecutive articles differ even when the writer has a favourite.
export const OPENINGS=Object.freeze([
 'one person or group doing something at a named place or time',
 'a surprising measured number, then what it means in everyday terms',
 'a common belief the passages show to be wrong or incomplete',
 'two things that look alike but behave differently',
 'a direct question the reader can picture, answered in part at once',
 'a visible object or place, described by what it does rather than what it is',
 'a result or consequence first, before its cause',
])

export function openingFor(title){
 return OPENINGS[createHash('sha256').update(String(title)).digest()[0]%OPENINGS.length]
}

// These could sit above any article, so they tell the reader nothing about this one.
const VAGUE=/\b(?:secrets?|hidden|paradox|mystery|mysteries|untold|power of|legacy|world of|story of|history of|art of|journey|titans?|(?:chang|shap|transform|conquer|rul)\w* (?:(?:the|our|modern|human|whole) )*(?:world|life|history|society|future))\b/i
export const isVagueHeadline=headline=>VAGUE.test(String(headline||''))

const normal=text=>String(text||'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim()

/** Choose the writer's best headline locally; a rewrite request costs more than two spare titles. */
export function pickHeadline(options,{level,sourceTitle='',avoidStarts=[],taken=[]}={}){
 const list=(Array.isArray(options)?options:[options]).filter(o=>typeof o==='string'&&o.trim()).map(o=>o.replace(/\s+/g,' ').replace(/\.$/,'').trim())
 const words=getEffectiveCEFRWordlist(),lemmas=loadLemmaMap(),topic=new Set(normal(sourceTitle).split(' ')),used=new Set(taken.map(normal))
 const cost=h=>{
  const tokens=h.split(' ')
  const hard=tokens.filter(t=>!topic.has(normal(t))&&(level==='C1-C2'?['C2','unlisted']:['C1','C2','unlisted']).includes(lookupWordCEFR(t.replace(/[^\p{L}'’-]/gu,''),words,lemmas))).length
  const broken=h.length<8||h.length>HEADLINE_MAX_CHARS||tokens.length<5||tokens.length>11||isTextbookColonHeadline(h)||normal(h)===normal(sourceTitle)||used.has(normal(h))
  return Number(broken)*100+(level==='A1-A2'?hard:Math.max(0,hard-1))*10+Number(isVagueHeadline(h))*5+Number(avoidStarts.includes(tokens.slice(0,2).join(' ').toLowerCase()))*3
 }
 return list.map((h,i)=>({h,c:cost(h)+i/10})).sort((a,b)=>a.c-b.c)[0]?.h||''
}

/** Can this passage carry a card: mostly readable words, and a name or number to be specific about? */
export function isUsablePassage(text){
 const tokens=String(text||'').match(/[A-Za-z][A-Za-z'’-]*/g)||[]
 if(!tokens.length)return false
 const words=getEffectiveCEFRWordlist(),lemmas=loadLemmaMap()
 const plain=[...new Set(tokens.filter(w=>/^[a-z]/.test(w)&&w.length>3).map(w=>w.toLowerCase()))]
 const hard=plain.filter(w=>['C1','C2','unlisted'].includes(lookupWordCEFR(w,words,lemmas))).length
 const specific=(text.match(/(?<=[a-z,] )[A-Z][a-z]+|\d[\d.,]*/g)||[]).length
 return hard<=.25*plain.length&&specific>=.03*tokens.length
}

/** Source words above B2, most used first: the gate counts exactly these, so the writer gets them up front. */
export function hardSourceWords(texts,sourceTitle='',limit=45){
 const words=getEffectiveCEFRWordlist(),lemmas=loadLemmaMap(),topic=new Set(normal(sourceTitle).split(' ')),count=new Map()
 for(const w of texts.join(' ').match(/(?<![\p{L}-])[a-z][a-z-]{3,}(?![\p{L}-])/gu)||[]){
  if(!topic.has(w)&&['C1','C2','unlisted'].includes(lookupWordCEFR(w,words,lemmas)))count.set(w,(count.get(w)||0)+1)
 }
 return [...count].sort((a,b)=>b[1]-a[1]).slice(0,limit).map(([w])=>w)
}

export function editorialBrief(sourceTitle){
 return [
  'STORY. Choose ONE question about the subject that a curious adult would ask and these passages can answer. Card 1 raises it through its opening. Every later card must follow from an earlier one because of it, in spite of it, or as a result of it; a card that could be moved or deleted without loss does not belong. Follow cause and effect or time, not the order of the encyclopedia. A summary says what exists; this feature explains why and how. Leave out facts that do not serve the question, however odd they are: they push out what the reader should remember.',
  'EVERY CARD teaches one new thing in two steps: a specific fact (who, where, when, how much), then WHY or HOW it happens, or what followed. If the passage gives no reason, compare two of its details instead. Never invent a cause.',
  'ENDING. The last card answers the question of card 1 in plain words, with a true detail not used before, so the reader could now explain it to a friend. No slogan, no list of what came earlier, no "today it still matters".',
  'DETAIL. Each card carries at least one thing the reader can picture: a named person or place, an object, an action, a measured number, and that detail must prove the point of the card.',
  'OPENING. Card 1 starts with '+openingFor(sourceTitle)+', taken from a passage. If no passage supports that, start with the most concrete event they contain. Never start with a definition ("X is a..."), "Imagine", "Long ago" or "Many people".',
  'HEADLINES. Give 3 different options per level, 28-40 characters, 5-8 words, Title Case. Name the concrete subject and one specific surprising detail from the cards, and leave exactly one thing unexplained. Good: "Why Rain Needs a Speck of Dust", "The Flu That Spain Did Not Start". Bad, because they fit any article: "The Hidden Power of Money", "How Trains Changed the World". Never promise what the cards do not deliver. Mix forms: a claim, a question, a contrast, a number.',
 ].join('\n')
}
