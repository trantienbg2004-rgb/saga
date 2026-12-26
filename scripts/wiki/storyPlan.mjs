import {createHash} from 'node:crypto'
import {plain} from './substance.mjs'

/** Topics with a story to tell come first; one that nobody has ranked yet waits in the middle. */
export const byStory=(a,b)=>(b.storyRank??3)-(a.storyRank??3)

const LINKS=['cause','effect','how','contrast','evidence','scene']
const EXPLAINS=new Set(['cause','effect','how','contrast'])

/** Words with which a source states a reason or a consequence, rather than only a fact. */
export const REASON_RE=/\b(?:because|due to|owing to|as a result|result(?:ed|ing) in|led to|leading to|caus(?:ed|es|ing)|therefore|thus|consequently|so that|in order to|in response|prompt(?:ed|ing)|forc(?:ed|ing)|enabl(?:ed|es|ing)|allow(?:ed|s|ing)|prevent(?:ed|s|ing)?|despite)\b/gi
const reasons=text=>Math.min(3,(String(text).match(REASON_RE)||[]).length)

/**
 * Pick the stretches of an article that explain something. One paragraph per section, the old rule, gave the writer a
 * table of contents: it dropped nearly every paragraph that says why, and the article could only list facts.
 */
export function selectStoryRows(rows,{maxWords,photoSections=new Set(),span=5}){
 const words=row=>row.text.split(/\s+/).length
 const score=row=>reasons(row.text)*2+Number(/\b(?:1[0-9]|20)\d\d\b/.test(row.text))+Number(photoSections.has(row.sectionIndex))
 const windows=[]
 for(let i=2;i<rows.length;i++){
  const run=[]
  for(let k=i;k<rows.length&&run.length<span&&rows[k].sectionIndex===rows[i].sectionIndex;k++)run.push(k)
  windows.push({run,value:run.reduce((sum,k)=>sum+score(rows[k]),0)/(run.length+1)})
 }
 windows.sort((a,b)=>b.value-a.value||a.run[0]-b.run[0])
 const chosen=new Set([0,1].filter(i=>i<rows.length))
 let total=[...chosen].reduce((sum,i)=>sum+words(rows[i]),0)
 for(const {run} of windows)for(const k of run){
  if(chosen.has(k)||total+words(rows[k])>maxWords)continue
  chosen.add(k)
  total+=words(rows[k])
 }
 return [...chosen].sort((a,b)=>a-b).map(k=>rows[k])
}

/** Whole sentences, short enough that a card and its reviewer can hold the passage. */
export function splitPassage(text,limit=580){
 const parts=[]
 let part=''
 for(const {segment} of new Intl.Segmenter('en',{granularity:'sentence'}).segment(text)){
  if(part&&part.length+segment.length>limit){parts.push(part.trim());part=''}
  part+=segment
 }
 // A leftover sentence without its context stays with the part it belongs to.
 if(part.trim()&&part.length<120&&parts.length)parts.push(parts.pop()+' '+part.trim())
 else if(part.trim())parts.push(part.trim())
 return parts
}

/** The passages a writer receives; the trial and the prepared pool must use the same ones. */
export function storyEvidence(rows,source,maxWords=3500){
 const photoSections=new Set((source?.sections||[]).filter(s=>s.embeddedImages?.length).map(s=>s.sectionIndex))
 const evidence=selectStoryRows(rows,{maxWords,photoSections}).flatMap(row=>splitPassage(row.text).map(text=>({
  sectionIndex:Number.isInteger(row.sectionIndex)?row.sectionIndex:1,heading:String(row.heading||'Lead').trim()||'Lead',text,hash:createHash('sha256').update(text).digest('hex'),excerpt:text.slice(0,140)
 }))).map((row,i)=>({id:'P'+(i+1),...row}))
 const words=evidence.reduce((sum,row)=>sum+row.text.trim().split(/\s+/).length,0)
 if(evidence.length<3||words<220)throw Error('Wikipedia source too short after trimming ('+words+' words)')
 return {evidence,wordCount:words}
}

/** The last page is asked for by name: as one more step it kept turning into one more case instead of the answer. */
export function closingSchema(photos,passages,search=false){
 const text={type:'string'}
 return {type:'object',required:['evidenceIds','imageId','follows',...(search?['photoSearch']:[])],properties:{
  evidenceIds:{type:'array',minItems:1,maxItems:3,items:{type:'string',enum:passages.map(p=>p.id)}},
  imageId:{type:'string',enum:[...photos.map(p=>p.imageId),...(search?['none']:[])]},follows:text,...(search?{photoSearch:text}:{})}}
}
export function withClosing({closing,closingCard,...draft}={}){
 if(!closing||!draft.steps?.length)return draft
 return {...draft,steps:[...draft.steps,{...closing,evidenceId:closing.evidenceIds?.[0],closing:true,link:'effect',point:draft.answer}],cards:[...(draft.cards||[]),closingCard]}
}

export function stepSchema(photos,passages,maxCards,search=false){
 const text={type:'string'}
 return {type:'array',maxItems:maxCards,items:{type:'object',required:['imageId','evidenceId','quote','link','point','follows',...(search?['photoSearch']:[])],properties:{
  imageId:{type:'string',enum:[...photos.map(p=>p.imageId),...(search?['none']:[])]},evidenceId:{type:'string',enum:passages.map(p=>p.id)},
  quote:text,link:{type:'string',enum:LINKS},point:text,follows:text,...(search?{photoSearch:text}:{})}}}
}

export function stepRules({opening,minCards,maxCards,search=false,angle=''}){
 return [
  'FIRST PLAN THE ARGUMENT, then write it.',
  ...(angle?['An editor suggests this question: "'+angle+'" Use it, or a narrower form of it, if the passages answer it step by step; otherwise find a better one.']:[]),
  'question: one narrow why or how question that surprises a curious adult and that these passages really answer with reasons, events or consequences. Prefer a turning point, a conflict, a failure, an invention or a puzzle about the subject over the subject as a whole: "Why did the Han stop trusting their own kings?", not "What was the Han dynasty?". Follow one people, place, invention or chain of events; a tour of countries or centuries with one fact each is a list, not a story. Leave most passages unused. Word the question only after you know the steps, wide enough that every step is part of its answer. At most 14 plain words. answer: the answer in one or two plain sentences, drawn from the passages.',
  `steps: ${minCards-1} to ${maxCards-1} steps in reading order that lead from the question to the answer; events in time order. Each step needs an earlier one. link says what the step does: scene = the concrete event that raises the question; cause = why; effect = what followed; how = the way something works or was done; contrast = a comparison that explains a difference; evidence = a case or figure that proves an earlier step. At least half are cause, effect, how or contrast. Step 1 opens with ${opening} if a passage supports it, otherwise with the most concrete event.`,
  'closing = the last page, which comes after the steps and says the answer to the whole question. evidenceIds = one to three passages that prove the answer; they may already serve steps. It brings no new case and no later event.',
  'point = the one new thing the step teaches, with its reason or result, in at most 25 words. follows = how it grows out of an earlier step (because, so, but, then, for example); in step 1, how the scene raises the question. evidenceId = the passage that states it. quote = 6 to 20 words copied exactly from that passage that prove the point; every quote is different and one passage serves two steps at most, three only if it is long. Never claim a cause that no passage states.',
  'imageId = the photo a reader would expect beside this point; use each photo once, and never one of another subject, period or place. '+(search
   ?'If no photo fits, answer none: the argument decides the steps, not the photos, and one is searched on Wikimedia Commons. photoSearch = for every step, 2 to 4 words that name the visible thing, person or place to search there, the most telling first: "Lydian electrum coin", "Durham Cathedral nave". Never an idea such as "trade growth".'
   :'If no photo fits a point, choose another point.'),
  `feasible: false only when the passages define, classify, date or list things and hold fewer than ${minCards-1} linked steps. Then return empty steps and cards. An honest false is better than a list dressed up as a story.`,
 ]
}

/** Point a step at the passage that really holds its quote; the writer often picks the neighbour. */
export function groundSteps(steps,passages){
 return (Array.isArray(steps)?steps:[]).map(step=>{
  const quote=plain(step?.quote),has=p=>p&&plain(p.text).includes(quote)
  if(!quote||has(passages.find(p=>p.id===step.evidenceId)))return step
  const home=passages.find(has)
  return home?{...step,evidenceId:home.id}:step
 })
}

/** What code can prove about a plan; an empty list means it holds. */
export function planFaults(plan,{photos,passages,minCards,maxCards,search=false}){
 const steps=Array.isArray(plan?.steps)?plan.steps:[],faults=[]
 if(plan?.feasible===false||!steps.length)return ['the passages hold no story']
 if(steps.length<minCards||steps.length>maxCards)faults.push(`${steps.length} steps, needs ${minCards}-${maxCards}`)
 if(plain(plan.question).split(' ').length<4||plain(plan.answer).split(' ').length<5)faults.push('no question or no answer')
 const images=new Set(),quotes=new Set(),uses=new Map()
 steps.forEach((c,i)=>{
  const row=passages.find(p=>p.id===c?.evidenceId),quote=plain(c?.quote),at='step '+(i+1)+': '
  if(!(search&&c?.imageId==='none')&&(!photos.some(p=>p.imageId===c?.imageId)||images.has(c.imageId)))faults.push(at+'unknown or repeated photo')
  images.add(c?.imageId)
  if(c?.closing){
   if(!c.evidenceIds?.length||c.evidenceIds.some(id=>!passages.some(p=>p.id===id)))faults.push(at+'the closing cites no known passage')
   return
  }
  // A dropped bracket or article is still a quote; invented words are not.
  const terms=quote.split(' '),source=row?new Set(plain(row.text).split(/[^\p{L}\p{N}]+/u)):new Set()
  const found=terms.filter(w=>w.split(/[^\p{L}\p{N}]+/u).every(x=>!x||source.has(x))).length
  if(!row||terms.length<4||found<terms.length*.85)faults.push(at+'the quote is not in passage '+c?.evidenceId)
  if(quotes.has(quote))faults.push(at+'repeated quote')
  quotes.add(quote)
  uses.set(c?.evidenceId,(uses.get(c?.evidenceId)||0)+1)
  if(!plain(c?.point)||!plain(c?.follows))faults.push(at+'no point or no link to an earlier step')
 })
 // A full-length passage states three separate points; a short one would be stretched over the cards.
 for(const [id,n] of uses){
  const limit=Math.max(2,Math.floor((passages.find(p=>p.id===id)?.text.length||0)/170))
  if(n>limit)faults.push('passage '+id+' carries '+n+' steps, at most '+limit)
 }
 if(steps.filter(c=>EXPLAINS.has(c?.link)).length<steps.length/2)faults.push('fewer than half of the steps explain a cause, effect, method or difference')
 return faults
}
