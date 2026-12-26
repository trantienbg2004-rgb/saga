import test from 'node:test'
import assert from 'node:assert/strict'
import {planEditorialWikiPages} from '../../src/lib/readerPagination.js'
import {
 buildBatchPrompt,
 validateArticleQuality,
 EDITORIAL_CARD_CHAR_BOUNDS,
 EDITORIAL_PARAGRAPH_BOUNDS,
} from '../publish_wiki_batch.mjs'
import {validateWikiStory} from '../wiki/catalog.mjs'
import {
 COMPACT_MICRO_FIT_FLOOR,
 COMPACT_VIEWPORTS,
 PRIMARY_VIEWPORTS,
 METER_VIEWPORTS,
 EDITORIAL_DENSITY_POLICY,
 isCompactViewport,
 calibrateEditorialBudgets,
 auditEditorialMetrics,
} from '../wiki/editorial-meter.mjs'

const levels=['A1-A2','B1-B2','C1-C2']
const pages=Array.from({length:5},(_,i)=>({
 text:i===0||i===2
  ?'This is an editorial page. It keeps its original place.'
  :'First paragraph of an editorial page.\n\nSecond paragraph keeps natural reading flow.',
 image:i===0||i===2?'photo-'+i:'',
}))
const variants=Object.fromEntries(levels.map((l,i)=>[l,{headline:['A story about an old charter','How a charter changed royal power','Constitutional legacies of a medieval charter'][i],pages:pages.map(p=>({...p}))}]))

test('shared editorial pagination preserves every slot even on a short viewport',()=>{
 const item={pages,levelVariants:variants}
 const plan=planEditorialWikiPages(item,p=>!p.image)
 assert.equal(plan.length,5)
 assert.deepEqual(plan.map(p=>[p.text,p.image]),pages.map(p=>[p.text,p.image]))
 assert.equal(plan[0].density,'dense saga-page--dense')
 assert.equal(plan[2].semanticRange.mid,.5)
 assert.equal(plan.at(-1).semanticRange.end,1)
})

test('permit independent authored maps but reject divergent covers',()=>{
 const mismatch=structuredClone(variants)
 mismatch['C1-C2'].pages[2].image=''
 assert.equal(planEditorialWikiPages({pages,levelVariants:mismatch},()=>true).length,5)
 mismatch['C1-C2'].pages[0].image='other'
 assert.equal(planEditorialWikiPages({pages,levelVariants:mismatch},()=>true),null)
})

test('layout budget uses unified 200-285 fallback bounds and 1-2 paragraph counts when editorialRhythm is enabled',()=>{
 const q=validateArticleQuality({variants},'Magna Carta',{editorialRhythm:true})
 assert.ok(q.errors.some(e=>e.includes('editorial card body')&&e.includes('200-285')))
 assert.ok(!validateArticleQuality({variants},'Magna Carta').errors.some(e=>e.includes('editorial card body')))
 assert.deepEqual(EDITORIAL_CARD_CHAR_BOUNDS.photo,[200,285])
 assert.deepEqual(EDITORIAL_CARD_CHAR_BOUNDS.text,[200,285])
 assert.deepEqual(EDITORIAL_PARAGRAPH_BOUNDS.photo,[1,2])
 assert.deepEqual(EDITORIAL_PARAGRAPH_BOUNDS.text,[1,2])

 // Single-paragraph text-only page is accepted (1-2 paragraphs)
 const singleParaText=structuredClone(variants)
 singleParaText['B1-B2'].pages[1].text='Single concise paragraph on a text-only page.'
 const qSingle=validateArticleQuality({variants:singleParaText},'Magna Carta',{editorialRhythm:true,measuredLayout:true})
 assert.ok(!qSingle.errors.some(e=>e.includes('B1-B2 page 2 (text-only): requires')))

 const badParas=structuredClone(variants)
 badParas['A1-A2'].pages[0].text='One.\n\nTwo.\n\nThree.'
 badParas['B1-B2'].pages[1].text='One.\n\nTwo.\n\nThree.'
 const qp=validateArticleQuality({variants:badParas},'Magna Carta',{editorialRhythm:true,measuredLayout:true})
 assert.ok(qp.errors.some(e=>e.includes('A1-A2 page 1 (cover): requires 1-2 paragraphs (got 3)')))
 assert.ok(qp.errors.some(e=>e.includes('B1-B2 page 2 (text-only): requires 1-2 paragraphs (got 3)')))
})

test('adaptive editions allow 4-8 pages across A1-A2, B1-B2, and C1-C2 in validator, reader, and v3 catalog',()=>{
 const independent=structuredClone(variants)
 for(const [l,n] of [['A1-A2',8],['B1-B2',7],['C1-C2',8]]){
  while(independent[l].pages.length<n){
   independent[l].pages.push({text:'First paragraph for depth.\n\nSecond paragraph for pacing.',image:''})
  }
 }
 const q=validateArticleQuality({variants:independent},'Magna Carta',{editorialRhythm:true,measuredLayout:true})
 assert.ok(!q.errors.some(e=>/page count|image parity|paragraphs/i.test(e)))
 for(const l of levels){
  const p=planEditorialWikiPages({pages:independent[l].pages,levelVariants:independent,readingLevel:l},()=>true)
  assert.equal(p.length,independent[l].pages.length)
 }

 // v3 catalog accepts 8-page A1-A2
 const sampleImg='https://upload.wikimedia.org/wikipedia/commons/a/a1/Example.jpg'
 const prov={
  credit:'Photographer',
  license:'CC BY-SA 4.0',
  licenseUrl:'https://creativecommons.org/licenses/by-sa/4.0/',
  imagePageUrl:'https://commons.wikimedia.org/wiki/File:Example.jpg',
  sourceImageUrl:'https://en.wikipedia.org/wiki/Magna_Carta',
  sourceRevisionUrl:'https://en.wikipedia.org/w/index.php?oldid=12345',
  evidence:{sourcePageId:100,sourceRevisionId:12345,pageIndex:0,fileTitle:'File:Example.jpg'},
 }
 const mkPages=n=>Array.from({length:n},(_,i)=>({
  text:'First paragraph of page.\n\nSecond paragraph of page.',
  image:i===0?sampleImg:'',
  caption:i===0?'Historic manuscript page':'',
  ...(i===0?{imageProvenance:prov}:{}),
  evidenceIds:['P1'],
 }))
 const v3Story={
  id:'saga-wiki:100',
  title:'How A Medieval Charter Shaped Modern Democracy',
  sourceTitle:'Magna Carta',
  sourceUrl:'https://en.wikipedia.org/wiki/Magna_Carta',
  sourcePageId:100,
  sourceRevisionId:12345,
  sourceRevisionUrl:'https://en.wikipedia.org/w/index.php?oldid=12345',
  contentType:'wiki',
  editorialVersion:2,
  readerLayoutVersion:3,
  category:'Politics',
  license:'CC BY-SA 4.0',
  attribution:'Wikipedia contributors',
  sourceEvidence:[{id:'P1',hash:'a'.repeat(64),excerpt:'Source excerpt'}],
  levelVariants:{
   'A1-A2':{headline:'How A Medieval Charter Limited Royal Power',pages:mkPages(8)},
   'B1-B2':{headline:'How A Medieval Charter Shaped Modern Democracy',pages:mkPages(6)},
   'C1-C2':{headline:'Constitutional Legacies Of The Medieval Charter',pages:mkPages(8)},
  },
  pages:mkPages(6),
 }
 assert.deepEqual(validateWikiStory(v3Story),{accepted:true,errors:[]})

 independent['A1-A2'].pages.push({text:'First.\n\nSecond.',image:''})
 assert.ok(validateArticleQuality({variants:independent},'Magna Carta',{editorialRhythm:true,measuredLayout:true}).errors.some(e=>e.includes('A1-A2: page count')))
})

test('adaptive prompt removes shared visual map conflict and uses mixed photo/text-only allocation example',()=>{
 const fakeBudgets=Object.fromEntries(levels.map(l=>[l,{
  cover:{target:280,targetWords:45,min:220,max:340},
  photo:{target:280,targetWords:45,min:220,max:340},
  text:{target:490,targetWords:78,min:420,max:560},
 }]))
 const prompt=buildBatchPrompt(
  {sourceTitle:'Magna Carta',pageId:100,sourceRevisionId:12345},
  'Politics',
  [{id:'P1',sectionIndex:0,heading:'Lead',text:'Magna Carta was sealed in 1215.'}],
  [{imageId:'IMG_0',sectionIndex:0,sectionHeading:'Lead',fileTitle:'File:Example.jpg',wikiCaption:'Charter'}],
  {editorialRhythm:true,budgets:fakeBudgets}
 )
 assert.ok(!prompt.includes('Use the shared visual page map only for page order and image alignment'))
 assert.match(prompt,/UNIFIED CARD LENGTH/)
 assert.match(prompt,/225–265 characters/)
 assert.match(prompt,/200–285 characters/)
 assert.match(prompt,/60 characters difference/)
 assert.match(prompt,/5–6 thin single-idea/)
})

test('editorial-meter enforces compact micro-fit floor, 35%-94% breathable range, 3/5 min lines, and relaxed 32% same-type imbalance',()=>{
 assert.deepEqual(COMPACT_VIEWPORTS,[{width:375,height:667}])
 assert.equal(isCompactViewport({width:375,height:667}),true)
 assert.equal(isCompactViewport({width:390,height:844}),false)
 assert.deepEqual(COMPACT_MICRO_FIT_FLOOR,{fontSizePx:15,lineHeight:1.42,photoMaxHeightDvh:18,photoMinHeightPx:105})
 assert.equal(METER_VIEWPORTS.length,4)
 assert.equal(PRIMARY_VIEWPORTS.length,3)
 assert.equal(EDITORIAL_DENSITY_POLICY.targetFill,0.72)
 assert.equal(EDITORIAL_DENSITY_POLICY.calibrationMinFill,0.35)
 assert.equal(EDITORIAL_DENSITY_POLICY.acceptanceMinFill,0.35)
 assert.equal(EDITORIAL_DENSITY_POLICY.calibrationMaxFill,0.90)
 assert.equal(EDITORIAL_DENSITY_POLICY.acceptanceMaxFill,0.94)
 assert.ok(EDITORIAL_DENSITY_POLICY.imbalanceSpread>=0.30)
 assert.deepEqual(EDITORIAL_DENSITY_POLICY.minLines,{cover:3,photo:3,'text-only':5})

 // Calibrate synthetic probes: compact 375x667 overflows at 350 chars while primary fills hit target at 275 chars
 const probes=[]
 for(const level of levels)for(const type of ['cover','photo','text'])for(const chars of [200,275,350]){
  probes.push({level,type,photo:type!=='text',cover:type==='cover',chars})
 }
 const measured=METER_VIEWPORTS.map(vp=>({
  vp,
  rows:probes.map(p=>{
   const isCompact=vp.width===375
   const fill=p.chars===200?0.48:p.chars===275?0.72:(isCompact?1.04:0.89)
   return {
    ...p,
    fill,
    overflowPx:isCompact&&p.chars===350?12:0,
    availablePx:300,
    usedPx:Math.round(300*fill),
    lineHeight:28,
    renderedLines:p.type==='text'?(p.chars===200?5:8):(p.chars===200?3:5),
   }
  }),
 }))
 const budgets=calibrateEditorialBudgets(probes,measured)
 assert.equal(budgets['A1-A2'].cover.target,275)
 assert.equal(budgets['A1-A2'].text.target,275)
 assert.equal(budgets['A1-A2'].cover.viewports.length,4)

 // Audit: breathable 38% cover (3L), 83% photo (4L), and two text-only pages with 26% spread (42% vs 68%, 5L/7L) MUST ALL PASS
 const rows=[
  {level:'A1-A2',index:0,cover:true,photo:true,pageType:'cover',text:'Cover text sample with enough words to evaluate cleanly.'},
  {level:'A1-A2',index:1,cover:false,photo:true,pageType:'photo',text:'Body photo text sample with enough words to evaluate cleanly.'},
  {level:'A1-A2',index:2,cover:false,photo:false,pageType:'text-only',text:'Text only page sample with enough words to evaluate cleanly.'},
  {level:'A1-A2',index:3,cover:false,photo:false,pageType:'text-only',text:'Second text only page sample with natural 1-2 sentence variation.'},
 ]
 const metricsOk=METER_VIEWPORTS.map(vp=>({
  vp,
  rows:[
   {level:'A1-A2',index:0,cover:true,photo:true,pageType:'cover',fill:vp.width===375?0.95:0.38,overflowPx:0,usedPx:114,availablePx:300,renderedLines:3},
   {level:'A1-A2',index:1,cover:false,photo:true,pageType:'photo',fill:vp.width===375?0.96:0.83,overflowPx:0,usedPx:249,availablePx:300,renderedLines:4},
   {level:'A1-A2',index:2,cover:false,photo:false,pageType:'text-only',fill:vp.width===375?0.92:0.42,overflowPx:0,usedPx:126,availablePx:300,renderedLines:5},
   {level:'A1-A2',index:3,cover:false,photo:false,pageType:'text-only',fill:vp.width===375?0.94:0.68,overflowPx:0,usedPx:204,availablePx:300,renderedLines:7},
  ],
 }))
 assert.deepEqual(auditEditorialMetrics(rows,metricsOk),[])

 // Now trigger genuine failures: compact overflow, primary >94%, primary <35%, text-only <5L, and extreme >32% same-type imbalance
 const metricsFail=structuredClone(metricsOk)
 metricsFail[0].rows[0].overflowPx=8 // 375x667 overflow
 metricsFail[1].rows[1].fill=0.96 // 390x844 exceeds 94% ceiling
 metricsFail[1].rows[2].fill=0.30 // 390x844 below 35% floor (and 38% spread vs 0.68 text-only -> imbalance)
 metricsFail[1].rows[2].renderedLines=4 // text-only < 5 lines
 const errs=auditEditorialMetrics(rows,metricsFail)
 assert.ok(errs.some(e=>e.includes('A1-A2 page 1 (cover)')&&e.includes('overflow 8px')))
 assert.ok(errs.some(e=>e.includes('A1-A2 page 2 (photo)')&&e.includes('96%')&&e.includes('utilization too high')))
 assert.ok(errs.some(e=>e.includes('A1-A2 page 3 (text-only)')&&e.includes('30%')&&e.includes('utilization too low')))
 assert.ok(errs.some(e=>e.includes('A1-A2 page 3 (text-only)')&&e.includes('requires at least 5 rendered lines')))
 assert.ok(errs.some(e=>e.includes('A1-A2 page 3 (text-only)')&&e.includes('same-type visual imbalance')))
})


test('final reviewer must be independent and cover all cited cells of the actual final text', async () => {
 const {reviewFinalCards}=await import('../publish_wiki_batch.mjs')
 const levels=['A1-A2','B1-B2','C1-C2']
 const story={levelVariants:Object.fromEntries(levels.map(level=>[level,{headline:'One headline for '+level,pages:[{text:'Final revision',evidenceIds:['P1']}]}]))}
 const check=(model,draft)=>reviewFinalCards(story,[{id:'P1',text:'Primary passage about the first windmill'}],new Set(['gemini:writer']),['writer','reviewer'],async(prompt,options)=>{
  assert.deepEqual(options.modelChainOverride,['reviewer'])
  assert.match(prompt,/Final revision/)
  const payload=JSON.parse(prompt.split('\n').at(-1))
  assert.equal(payload.articleHeadlines['B1-B2'],'One headline for B1-B2')
  assert.ok(payload.cells.every(c=>!('headline' in c)))
  assert.match(prompt,/Primary passage/)
  return {model,draft}
 })
 const ok={anchors:['Primary passage about the first windmill'],approved:levels.map(l=>l+':1'),issues:[],bands:{'A1-A2':'A2','B1-B2':'B1','C1-C2':'C1'}}
 await check('gemini:reviewer',ok)
 await assert.rejects(check('reviewer',{...ok,anchors:['Made up text not in the source']}),/source anchors/)
 await assert.rejects(check('reviewer',{...ok,bands:{}}),/incomplete/)
 await assert.rejects(check('reviewer',{...ok,bands:{...ok.bands,'C1-C2':'B2'}}),e=>e.reviewRejected&&e.message.includes('C1-C2 rated B2'))
 await assert.rejects(check('writer',ok),/not independent/)
 await assert.rejects(check('reviewer',{...ok,approved:ok.approved.slice(1)}),/incomplete/)
 await assert.rejects(check('reviewer',{...ok,issues:['B1-B2:1: unsupported date']}),e=>e.reviewRejected&&e.missing.join()==='B1-B2:1')
 await assert.rejects(check('reviewer',{...ok,issues:['unsupported date']}),/rejected/)
 await assert.rejects(check('reviewer',{approved:ok.approved.slice(1),issues:['unsupported date']}),e=>e.reviewRejected&&e.message.includes('A1-A2:1'))
 await assert.rejects(check('reviewer',{approved:[],issues:[null]}),e=>!e.reviewRejected&&e.message.includes('incomplete'))
})

test('a long article is reviewed in halves; a cleared half is not paid for twice and a malformed verdict is asked again', async () => {
 const {reviewFinalCards}=await import('../publish_wiki_batch.mjs')
 const levels=['A1-A2','B1-B2','C1-C2'],n=8,names=['alpha','bravo','delta','echo','golf','hotel','india','kilo']
 const evidence=names.map((w,i)=>({id:'P'+(i+1),text:'Passage '+w+' tells how the '+w+' mill worked'}))
 const make=()=>({levelVariants:Object.fromEntries(levels.map(l=>[l,{headline:'Mills',pages:names.map((w,i)=>({text:'The '+w+' mill worked.',evidenceIds:['P'+(i+1)]}))}]))})
 const verdict=(prompt,over={})=>{
  const cells=JSON.parse(prompt.split('\n').at(-1)).cells,pages=[...new Set(cells.map(c=>Number(c.id.split(':')[1])))].sort((a,b)=>a-b)
  return {pages,draft:{issues:[],approved:cells.map(c=>c.id),anchors:pages.map(p=>evidence[p-1].text),bands:{'A1-A2':'A2','B1-B2':'B1','C1-C2':'C1'},...over}}
 }
 const run=(story,over=()=>({}),settled=new Map())=>{
  const seen=[]
  return reviewFinalCards(story,evidence,new Set(['w']),['w','r'],async prompt=>{
   const v=verdict(prompt);seen.push(v.pages.join(''))
   // The closing card sums up the first half, so its reviewer must see what those cards said.
   assert.equal(JSON.parse(prompt.split('\n').at(-1)).earlierCards?.length,v.pages[0]===1?undefined:4)
   return {model:'r',draft:{...v.draft,...over(v.pages,seen.length)}}
  },settled).then(bands=>({bands,seen}),error=>({error,seen}))
 }
 assert.deepEqual((await run(make())).seen,['1234','5678'])
 assert.deepEqual((await run(make(),(p,call)=>call===1?{anchors:[]}:{})).seen,['1234','1234','5678'])
 const settled=new Map(),bad=await run(make(),p=>p[0]===5?{issues:['B1-B2:6: unsupported date']}:{},settled)
 assert.ok(bad.error.reviewRejected);assert.deepEqual(bad.error.missing,['B1-B2:6'])
 const fixed=make();fixed.levelVariants['B1-B2'].pages[5].text='The hotel mill then worked.'
 assert.deepEqual((await run(fixed,()=>({}),settled)).seen,['5678'])
 const rated=(first,second)=>run(make(),p=>({bands:{'A1-A2':p[0]===1?first:second,'B1-B2':'B1','C1-C2':'C1'}}))
 assert.ok((await rated('A2','B1')).bands)
 for(const pair of [['B1','B1'],['A2','B2']])assert.match((await rated(...pair)).error.message,/A1-A2 rated/)
})

test('a claim to be the only one needs the source to say so', async () => {
 const {exclusivityIssues}=await import('../publish_wiki_batch.mjs')
 const variants=Object.fromEntries(['A1-A2','B1-B2','C1-C2'].map(l=>[l,{pages:[{text:'A coin was used.'},{text:l==='C1-C2'?'It was the sole method of payment.':'People paid with it.'}]}]))
 assert.match(exclusivityIssues(variants,[{text:'Coins were used.'}]).join(),/^C1-C2:2: unsupported claim/)
 assert.deepEqual(exclusivityIssues(variants,[{text:'It was the sole method of payment.'}]),[])
})

test('Reviewer repair is limited to rejected cells, never an unscoped rewrite', async () => {
 const {reviewPatchTargets}=await import('../publish_wiki_batch.mjs')
 assert.deepEqual(reviewPatchTargets(['B1-B2:2','C1-C2:2']),{'B1-B2':{fixHeadline:false,failingPageIndexes:[1]},'C1-C2':{fixHeadline:false,failingPageIndexes:[1]}})
 for(const rows of [undefined,[],['C1-C2:0']])assert.equal(reviewPatchTargets(rows),null)
})

test('Review edits count distinct pages and isolate wrong senses from prose',async()=>{
 const {planReviewEdit,applyReviewMeanings}=await import('../publish_wiki_batch.mjs')
 const bundle={glossary:{chamber:{en:'A bedroom.',ipa:'/test/',cefr:'C1',pos:'noun'}}}
 const missing=['C1-C2:1','A1-A2:2','B1-B2:2','C1-C2:2']
 const issues=missing.map((id,i)=>id+': '+(i?'missing qualification':'GLOSSARY[chamber] wrong sense'))
 const {targets,terms}=planReviewEdit(missing,issues,bundle.glossary)
 assert.deepEqual(terms,['chamber'])
 assert.deepEqual(targets['C1-C2'].failingPageIndexes,[1])
 assert.equal(planReviewEdit(missing,issues.slice(1),bundle.glossary),null)
 assert.equal(planReviewEdit(missing,issues,{}),null)
 const spread=['C1-C2:1','B1-B2:2','B1-B2:3','B1-B2:4']
 assert.equal(planReviewEdit(spread,spread.map(id=>id+': missing qualification'),{}),null)
 assert.deepEqual(planReviewEdit(spread,spread.map(id=>id+': GLOSSARY[chamber] wrong sense'),bundle.glossary).terms,['chamber'])
 const corrected={en:'One part of a group that makes laws.',vi:'Một viện của quốc hội.',pos:'noun',ipa:'/bad/'}
 const next=applyReviewMeanings(bundle,terms,{sense_0:corrected,sense_1:corrected})
 assert.deepEqual(next.glossary.chamber,{...bundle.glossary.chamber,en:corrected.en,vi:corrected.vi})
 assert.equal(bundle.glossary.chamber.en,'A bedroom.')
 assert.equal(applyReviewMeanings(bundle,terms,{}),null)
 assert.equal(applyReviewMeanings(bundle,terms,{sense_0:{...corrected,pos:'invalid'}}),null)
})

test('A review veto needs a real quote from the card, and from the source when it claims a contradiction',async()=>{
 const {verifiedReviewIssues}=await import('../publish_wiki_batch.mjs')
 const ctx={cells:[{id:'B1-B2:1',text:'London has 30 boroughs today.',caption:'City hall'}],passages:[{text:'London has 33 local authorities.'}],glossary:{hull:{en:'A shell.'}},headlines:{'B1-B2':'How London Grew'}}
 const issue={cell:'B1-B2:1',type:'contradicts_source',cardQuote:'30 boroughs',sourceQuote:'33 local authorities',reason:'wrong number'}
 assert.match(verifiedReviewIssues([issue],ctx)[0],/^B1-B2:1: contradicts source "30 boroughs"/)
 assert.deepEqual(verifiedReviewIssues([{...issue,cardQuote:'40 boroughs'},{...issue,sourceQuote:'35 local authorities'},{...issue,cell:'C1-C2:9'},{...issue,type:'wrong_word_sense',cardQuote:'mast'}],ctx),[])
 assert.deepEqual(verifiedReviewIssues([{...issue,type:'wrong_word_sense',cardQuote:'hull'},'B1-B2:1: plain text'],ctx),['B1-B2:1: GLOSSARY[hull] wrong number','B1-B2:1: plain text'])
})
