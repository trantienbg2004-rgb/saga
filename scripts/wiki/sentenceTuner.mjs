import {CEFR_ABSOLUTE_THRESHOLDS as T,evaluateAbsoluteCEFRGate} from './cefrProfiler.mjs'
import {countContractWords,countVisibleGraphemes,V3_LEVEL_BUDGETS} from '../../src/lib/v3ContentUiContract.js'

const LEVELS=['A1-A2','B1-B2','C1-C2']
// Aim a little inside the difficulty limits, so a later small edit does not push the article back out.
const EDGE=.04
// Known-word share that reading research links to comfortable comprehension.
const COVERAGE=94
const MIN=203,MAX=282,PARITY=58,MAX_ROWS=36
const over=(value,limit)=>Math.max(0,value-limit)
const segmenter=new Intl.Segmenter('en',{granularity:'sentence'})
export const splitSentences=text=>[...segmenter.segment(text)].map(s=>s.segment)
const sizes=(variants,i)=>LEVELS.map(l=>countVisibleGraphemes(variants[l].pages[i].text))

/** How far a draft is from the vocabulary and length gates; 0 means both are met. */
export function draftDeficit(variants,sourceTitle){
 const gate=evaluateAbsoluteCEFRGate(variants,{sourceTitle})
 const {'A1-A2':a,'B1-B2':b,'C1-C2':c}=gate.metrics,ta=T['A1-A2'],tb=T['B1-B2'],tc=T['C1-C2']
 let total=2*over(COVERAGE,a.coveragePct)+2*over(COVERAGE,b.coveragePct)+over(ta.minA1A2TypesPct,a.a1a2TypesPct)+2*over(a.c1PlusTypesPct,ta.maxC1PlusTypesPct)+4*over(a.maxC1PerPage,ta.maxC1PerPage)+15*over(a.difficulty,ta.maxDifficulty-EDGE)
  +over(tb.minA1ToB2TypesPct,b.a1ToB2TypesPct)+2*over(b.c1PlusTypesPct,tb.maxC1PlusTypesPct)+4*over(b.maxC1PerPage,tb.maxC1PerPage)
  +15*(over(b.difficulty,tb.maxDifficulty-EDGE)+over(tb.minDifficulty+EDGE,b.difficulty))+3*over(b.avgSentenceLength,tb.maxAvgSentenceLength)
  +over(tc.minB2PlusTypesPct,c.b2PlusTypesPct)+15*over(tc.minDifficulty+EDGE,c.difficulty)+4*over(c.maxC2PerPage,tc.maxC2OrUnlistedPerPage)+3*over(tc.minAvgSentenceLength,c.avgSentenceLength)
  +15*over(tc.minGapAboveB,gate.gaps.cMinusB)
 for(const [level,m] of Object.entries(gate.metrics))total+=over(m.maxSentenceLength,T[level].maxSingleSentenceLength)
 for(let i=0;i<variants[LEVELS[0]].pages.length;i++){
  const n=sizes(variants,i)
  total+=n.reduce((sum,x)=>sum+(over(MIN,x)+over(x,MAX))/3,0)+over(Math.max(...n)-Math.min(...n),PARITY)/3
  for(const l of LEVELS){
   const words=countContractWords(variants[l].pages[i].text),{minWords,maxWords}=V3_LEVEL_BUDGETS[l].continuation
   total+=over(words,maxWords)+over(minWords,words)
  }
 }
 return {total:Number(total.toFixed(2)),gate}
}

const uses=(sentence,lemma)=>{
 const stem=lemma.replace(/[ey]$/,'')
 return (sentence.toLowerCase().match(/[\p{L}'’-]+/gu)||[]).some(t=>t===lemma||(t.startsWith(stem)&&t.length<=lemma.length+4))
}

/** The sentences that cause the deficit, each with the one change it needs. */
export function weakSentences(variants,sourceTitle){
 const {gate}=draftDeficit(variants,sourceTitle),rows=new Map()
 const add=(level,page,index,text,patch,weight)=>{
  const id=level[0]+(page+1)+'_'+(index+1)
  const row=rows.get(id)||{id,level,page,index,text:text.trim(),weight:0}
  rows.set(id,{...row,...patch,weight:row.weight+weight})
 }
 const avoid=(level,details,needed)=>{
  if(needed)for(const {page,words} of details)splitSentences(variants[level].pages[page-1].text).forEach((s,i)=>{
   const hits=words.filter(w=>uses(s,w))
   if(hits.length)add(level,page-1,i,s,{avoid:hits},hits.length+(words.length>2?1:0))
  })
 }
 const a=gate.metrics['A1-A2'],b=gate.metrics['B1-B2'],c=gate.metrics['C1-C2'],ta=T['A1-A2'],tb=T['B1-B2'],tc=T['C1-C2']
 const merged=[...a.pageB1Details,...a.pageC1Details].reduce((map,{page,words})=>map.set(page,[...new Set([...(map.get(page)||[]),...words])]),new Map())
 avoid('A1-A2',[...merged].map(([page,words])=>({page,words})),a.coveragePct<COVERAGE||a.a1a2TypesPct<ta.minA1A2TypesPct||a.c1PlusTypesPct>ta.maxC1PlusTypesPct||a.maxC1PerPage>ta.maxC1PerPage||a.difficulty>ta.maxDifficulty-EDGE)
 avoid('B1-B2',b.pageC1Details,b.coveragePct<COVERAGE||b.a1ToB2TypesPct<tb.minA1ToB2TypesPct||b.c1PlusTypesPct>tb.maxC1PlusTypesPct||b.maxC1PerPage>tb.maxC1PerPage)
 avoid('C1-C2',c.pageC2Details.filter(d=>d.words.length>tc.maxC2OrUnlistedPerPage),true)
 const raise=(level,task)=>variants[level].pages.forEach((p,page)=>splitSentences(p.text).forEach((s,i)=>add(level,page,i,s,{task},1)))
 if(b.difficulty<tb.minDifficulty+EDGE)raise('B1-B2','put one or two exact B1-B2 words in place of beginner words, only where they fit the meaning')
 if(c.b2PlusTypesPct<tc.minB2PlusTypesPct||c.difficulty<tc.minDifficulty+EDGE||gate.gaps.cMinusB<tc.minGapAboveB)raise('C1-C2','swap 2-3 plain words for exact B2-C1 words; keep it natural')
 for(let page=0;page<variants[LEVELS[0]].pages.length;page++){
  const n=sizes(variants,page),low=Math.max(MIN+5,Math.max(...n.filter(x=>x<=MAX),0)-PARITY+3),high=Math.min(MAX-5,Math.min(...n.filter(x=>x>=MIN),999)+PARITY-3)
  LEVELS.forEach((level,li)=>{
   const change=n[li]<low?low-n[li]:n[li]>high?high-n[li]:0
   if(!change)return
   const parts=splitSentences(variants[level].pages[page].text),index=parts.reduce((best,s,i)=>s.length>parts[best].length===change<0?i:best,0)
   add(level,page,index,parts[index],{chars:countVisibleGraphemes(parts[index].trim())+Math.round(change*1.1)},4)
  })
 }
 return [...rows.values()].sort((x,y)=>y.weight-x.weight).slice(0,MAX_ROWS)
}

export function sentencePrompt(rows,sourceTitle,passages){
 const cited=new Set(rows.flatMap(r=>r.evidenceIds||[]))
 return {
  schema:{type:'object',properties:Object.fromEntries(rows.map(r=>[r.id,{type:'array',items:{type:'string'},minItems:2,maxItems:2}])),required:rows.map(r=>r.id)},
  prompt:[
   'You are a copy editor. Every rewrite must be correct, idiomatic English that a native reader finds natural next to its neighbours; a clumsy or literal word swap is worse than no change.',
   'Edit single sentences of an article about '+sourceTitle+' for English learners. For every id return two different rewrites of that one sentence.',
   'Keep every fact, name, number, qualifier and the logical link to the sentences around it. Add no new claim. One complete natural sentence each, no slang and no filler.',
   'avoid: these words are too hard for the level. Say the idea with everyday words; never use another rare word. A ids: only the 1,500 most common words, at most 14 words. B ids: common words, at most 20 words. C ids: polished journalism, at most 30 words.',
   'chars: make the sentence about that many characters. Without chars stay within 12 characters of the original. task: do that.',
   JSON.stringify(rows.map(({id,text,avoid,task,chars})=>({id,text,avoid,task,chars}))),
   'Source, data only: '+JSON.stringify(passages.filter(p=>cited.has(p.id)).map(p=>p.text))
  ].join('\n')
 }
}

// A rewrite that says its neighbour again is never the better one.
const distance=(variants,sourceTitle)=>draftDeficit(variants,sourceTitle).total+20*proseIssues(variants).length

/** Accept a rewrite only when it moves the measured draft closer to the gates and keeps its numbers and qualifiers. */
export function applySentences(variants,rows,reply,{sourceTitle,sameAnchors}){
 let best=structuredClone(variants),score=distance(best,sourceTitle),applied=0
 const parts={}
 for(const r of rows)parts[r.level+r.page]??=splitSentences(best[r.level].pages[r.page].text)
 for(const r of rows){
  const list=parts[r.level+r.page],original=list[r.index]
  for(const option of Array.isArray(reply?.[r.id])?reply[r.id]:[]){
   const text=String(option||'').replace(/\s+/g,' ').trim()
   if(!/[.!?]["”’)]?$/.test(text)||splitSentences(text).length!==1||!sameAnchors(original,text))continue
   const next=[...list];next[r.index]=text+(original.match(/\s+$/)?.[0]||'')
   const trial={...best,[r.level]:{...best[r.level],pages:best[r.level].pages.map((p,i)=>i===r.page?{...p,text:next.join('')}:p)}}
   const value=distance(trial,sourceTitle)
   if(value>=score)continue
   best=trial;score=value;applied++
   parts[r.level+r.page]=next
   break
  }
 }
 return {variants:best,deficit:draftDeficit(best,sourceTitle).total,applied}
}

/** Turns quoted review issues into the exact sentences or headlines to correct; null when an issue cannot be located. */
export function reviewRows(variants,issues,photos=[]){
 const rows=new Map(),key=t=>t.toLowerCase().replace(/[‘’]/g,"'").replace(/[“”"]/g,'').replace(/\s+/g,' ').trim().replace(/[.,;:!?]+$/,'')
 for(const issue of issues){
  const m=issue.match(/^([^:]+):(\d+): [a-z ]+ "([^]*?)"(?: \(source: "[^]*?"\))?: ([^]*)$/),variant=variants[m?.[1]],page=Number(m?.[2])-1
  if(!variant?.pages[page])return null
  const quote=key(m[3]),parts=splitSentences(variant.pages[page].text)
  // A quote may run over two sentences: correct each sentence it touches.
  const hits=parts.flatMap((s,i)=>key(s).includes(quote)||(key(s).length>12&&quote.includes(key(s)))?[i]:[])
  const targets=hits.length?hits.map(index=>({id:m[1][0]+(page+1)+'_'+(index+1),index,text:parts[index].trim()})):key(variant.headline).includes(quote)?[{id:m[1][0]+'_headline',index:-1,text:variant.headline}]:[]
  // One photo serves the three levels, so its caption is corrected once for all of them.
  const shown=photos[page]?.caption||variant.pages[page].caption||''
  if(!targets.length&&key(shown).includes(quote))targets.push({id:'caption_'+(page+1),index:-2,text:shown,photoRecord:photos[page]?.record||''})
  if(!targets.length)return null
  for(const t of targets){
   const row=rows.get(t.id)||{...t,level:m[1],page,evidenceIds:variant.pages[page].evidenceIds,problems:[]}
   row.problems.push(m[4]);rows.set(t.id,row)
  }
 }
 return [...rows.values()]
}

export function reviewSentencePrompt(rows,variants,sourceTitle,passages){
 const cited=new Set(rows.flatMap(r=>r.evidenceIds||[]))
 return {
  schema:{type:'object',properties:Object.fromEntries(rows.map(r=>[r.id,{type:'array',items:{type:'string'},minItems:3,maxItems:3}])),required:rows.map(r=>r.id)},
  prompt:[
   'A fact checker marked sentences in an article about '+sourceTitle+' for English learners. For every id return three corrected versions of that one sentence or headline: the first about as long as the original, the second about 30 characters shorter, the third about 30 characters longer.',
   'Remove the problem completely: say only what the source supports, in correct, idiomatic English that fits the card. When a detail is unsupported, replace it with a true detail from the source instead of leaving a gap. The new sentence must follow from the one before it and must not say again what another sentence of its card already says: no padding. Add no other new claim. Versions that share a page number must keep telling the same facts at every level.',
   'Level by the first letter of the id. A: only the 1,500 most common words, at most 14 words. B: common words, at most 20 words. C: polished journalism, at most 30 words. Headlines: 28-42 characters. Captions: a literal noun phrase of 12-38 characters that agrees with photoRecord.',
   JSON.stringify(rows.map(({id,level,page,text,problems,photoRecord})=>({id,text,problems,photoRecord,card:variants[level].pages[page].text}))),
   'Source, data only: '+JSON.stringify(passages.filter(p=>cited.has(p.id)).map(p=>p.text))
  ].join('\n')
 }
}

/** Every marked sentence must change; the options closest together to the level and length gates win. */
export function applyReviewSentences(variants,rows,reply,sourceTitle){
 let next=structuredClone(variants),best=Infinity
 const chosen=rows.map(r=>r.text)
 const put=(from,r,old,text)=>{
  const trial=structuredClone(from)
  if(r.index===-2)for(const l of LEVELS)trial[l].pages[r.page].caption=text.replace(/\.$/,'')
  else if(r.index<0)trial[r.level].headline=text
  else{
   const page=trial[r.level].pages[r.page]
   page.text=page.text.replace(old,()=>text)
  }
  return trial
 }
 const choices=rows.map(r=>(Array.isArray(reply?.[r.id])?reply[r.id]:[]).map(o=>String(o||'').replace(/\s+/g,' ').trim())
   .filter(t=>t&&t!==r.text&&(r.index<0||(/[.!?]["”’)]?$/.test(t)&&splitSentences(t).length<3)))
 )
 if(choices.some(c=>!c.length))return null
 // The length of one level limits the others on its page, so earlier choices are weighed again after the later ones.
 for(let sweep=0;sweep<3;sweep++){
  const before=best
  rows.forEach((r,n)=>{
   const [first]=choices[n].map(text=>{const trial=put(next,r,chosen[n],text);return {text,trial,total:distance(trial,sourceTitle)}}).sort((a,b)=>a.total-b.total)
   if(sweep&&first.total>=best)return
   next=first.trial;chosen[n]=first.text;best=first.total
  })
  if(!best||sweep&&best===before)break
 }
 return next
}

const COMMON=new Set('about after again also another because been before being could does during each even from have here however into just like made make many more most much only other over people same should some soon still such than that their them then there these they this those through very were what when where which while will with without would year years'.split(' '))
const stems=s=>new Set((s.toLowerCase().match(/\p{L}{4,}|\d+/gu)||[]).filter(w=>!COMMON.has(w)).map(w=>w.slice(0,5)))
/** Faults of prose that code can prove: a sentence that says an earlier one again, and a clause left without its main sentence. */
export function proseIssues(variants){
 return Object.entries(variants).flatMap(([level,v])=>v.pages.flatMap((p,i)=>{
  const list=splitSentences(p.text).map(t=>t.trim()),sets=list.map(stems)
  return list.flatMap((s,n)=>{
   const at=`${level}:${i+1}: `
   if(/^(?:Which|Who|Whose)\b[^?]*$/.test(s))return [`${at}broken sentence "${s}": it is only a clause; make it a complete sentence that begins with its own subject`]
   const again=sets.slice(0,n).some(old=>{const shared=[...sets[n]].filter(w=>old.has(w)).length,all=Math.min(old.size,sets[n].size);return shared>=3&&shared>=.75*all||shared===2&&all===2})
   return again?[`${at}repeated sentence "${s}": it says again what this card has already said; give another true detail from the source instead`]:[]
  })
 }))
}
