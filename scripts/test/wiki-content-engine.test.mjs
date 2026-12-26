import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
 CAPTION_LIMITS,
 DEFAULT_REGENERATE_MAX_ARTICLES,
 GeminiAuthError,
 GeminiQuotaExhausted,
 GeminiRateLimitError,
 GeminiTimeoutError,
 GeminiUnavailableError,
 HEADLINE_WORD_BOUNDS,
 LEVEL_WORD_BOUNDS,
 PAGE_COUNT_BOUNDS,
 buildBatchPrompt,
 buildRoundRobinOrder,
 buildTargetedRepairPrompt,
 callGeminiFlashLite,
 callGeminiWithFailover,
 identifyRepairTargets,
 mergeTargetedRepairs,
 normalizeDraftForCatalog,
 parseArgs,
 runPublishWikiBatch,
 trimWikipediaEvidence,
 validateArticleQuality,
 validateFactualConsistency,
 wordRangeMidpoint
} from '../publish_wiki_batch.mjs'
import {
 appendWikiStories,
 listWikiCatalogSnapshots,
 makeWikiStory,
 readWikiCatalog,
 replaceWikiStory,
 restoreWikiCatalogSnapshot
} from '../wiki/catalog.mjs'
import {
 assignBatchPhotos,
 findMainSubjectFallbackPhoto,
 formatCompleteCaption,
 verifyRealPhoto
} from '../wiki/batch-media.mjs'
import {verifyWikiRelease} from '../build-reader-index.mjs'

function makeRichSource(title,pageId,{withUncertainty=false}={}){
 const para=(lead,extra)=>`${lead} ${extra} `.repeat(10).trim()+'.'
 const p4Lead=withUncertainty
  ?`Clinical reviews note that ${title} may cause serious side effects and toxicity risks at high doses, and experts disagree on long-term safety limits.`
  :`Conservation teams launched monitoring programs around ${title} in 1998 to measure 15 percent humidity changes and visitor wear.`
 const paragraphDetails=[
  {sectionIndex:0,heading:'Lead',text:para(`${title} is a historic landmark completed in 1884 by regional builders using limestone blocks and timber framing.`,'Early engineers added deep drainage channels across the ridge.')},
  {sectionIndex:0,heading:'Lead',text:para(`Municipal records from 1892 describe how ${title} shaped spring trade routes and civic assemblies across 40 kilometers of valley roads.`,'Merchants gathered along the central terrace every spring.')},
  {sectionIndex:1,heading:'Architecture',text:para(`During the 1912 Architecture expansion, designers added vaulted stone arches, bronze gates, and shaded colonnades.`,'Artisans carved reliefs along the northern facade.')},
  {sectionIndex:2,heading:'Safety and oversight',text:para(p4Lead,'Museums and inspectors digitized hundreds of blueprints and field notes.')}
 ]
 return {
  pageId,
  sourceTitle:title,
  sourceUrl:`https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g,'_'))}`,
  sourceRevisionId:810000+pageId,
  sourceRevisionUrl:`https://en.wikipedia.org/w/index.php?oldid=${810000+pageId}`,
  sourceRetrievedAt:'2026-11-24T00:00:00.000Z',
  paragraphs:paragraphDetails.map(p=>p.text),
  paragraphDetails,
  figures:[]
 }
}

function makeVerifiedPhoto(source,{fileTitle,caption,sectionIndex=0,sectionHeading='Lead',position=0,isInfobox=sectionIndex===0,imageId='IMG_0'}){
 const cleanName=fileTitle.replace(/^File:/,'')
 const infoPage={
  title:fileTitle,
  imageinfo:[{
   mime:'image/jpeg',
   width:1280,
   height:850,
   thumburl:`https://upload.wikimedia.org/wikipedia/commons/thumb/b/b${(source.pageId+position)%9}/${encodeURIComponent(cleanName)}/960px-${encodeURIComponent(cleanName)}`,
   descriptionurl:`https://commons.wikimedia.org/wiki/File:${encodeURIComponent(cleanName)}`,
   extmetadata:{
    LicenseShortName:{value:'CC BY-SA 4.0'},
    LicenseUrl:{value:'https://creativecommons.org/licenses/by-sa/4.0/'},
    Artist:{value:'Alex Archivist'},
    ImageDescription:{value:caption},
    Restrictions:{value:''},
    NonFree:{value:''},
    Categories:{value:'Photographs'}
   }
  }]
 }
 const verified=verifyRealPhoto(
  {fileTitle,caption,sectionIndex,sectionHeading,position,isInfobox},
  infoPage,
  {sourceUrl:source.sourceUrl,sourceRevisionUrl:source.sourceRevisionUrl,originType:'wikipedia-embedded'}
 )
 assert.equal(verified.ok,true,`Fixture photo should verify: ${verified.reason}`)
 return {...verified.photo,imageId}
}

function makeSynchronizedDraft(title,{p0ImgId='IMG_0',p2ImgId=null,withUncertainty=false}={}){
 const a1P3=`Later in 1912, good workers added tall stone arches and heavy bronze gates at ${title}. Cool shaded walks blocked the hot sun for visitors. Careful artists cut neat shapes into the north wall for guests to admire.`
 const b1P3=`During the 1912 expansion, experienced builders constructed tall stone arches, strong bronze gates, and covered walks around ${title}. Those shaded halls reduced summer heat while artists carved detailed patterns.`
 const c1P3=`Throughout its 1912 architectural expansion, prominent designers incorporated vaulted stone arches, cast bronze gates, and shaded colonnades around ${title} to moderate summer heat while artisans carved stone reliefs.`

 const a1P4=withUncertainty
  ?`Doctors warn that ${title} may cause serious harm if used without care. Some experts still debate its long-term safety limits. High doses can bring real health risks, so careful teams keep checking field reports yearly.`
  :`Over many years, winter rain and steady foot steps wore down the old stone blocks. In 1998, care teams began checking 15 percent wet spots each week. Museums also saved old maps and notes to guide steady stonework care.`

 const b1P4=withUncertainty
  ?`Medical reviews warn that ${title} may cause serious side effects and toxic harm at high doses. Experts still disagree on safe long-term limits. Trained teams monitor lab notes and field reports every single year.`
  :`In 1998, trained specialists organized regular inspections around ${title} to measure humidity and 15 percent moisture shifts. Regional museums also saved historic building plans so engineers can guide repairs.`

 const c1P4=withUncertainty
  ?`Contemporary clinical reviews caution that ${title} may provoke severe adverse effects and measurable toxicity at high dosages, while specialists dispute definitive long-term safety limits through ongoing empirical review.`
  :`Faced with environmental stress in 1998, conservation teams instituted quantitative monitoring around ${title} to measure 15 percent humidity changes and wear while archival specialists digitized fragile blueprints.`

 return {
  factSheet:{
   mainSubject:title,
   coreFacts:[
    {id:'F1',fact:`${title} was completed in 1884 using limestone, timber framing, and drainage channels.`,evidenceIds:['P1'],hasUncertainty:false},
    {id:'F2',fact:`Municipal records from 1892 show ${title} anchored spring trade across 40 kilometers.`,evidenceIds:['P2'],hasUncertainty:false},
    {id:'F3',fact:`A 1912 expansion added stone arches, bronze gates, and shaded colonnades.`,evidenceIds:['P3'],hasUncertainty:false},
    {id:'F4',fact:withUncertainty?`Experts disagree on long-term safety limits and warn of toxicity risks at high doses.`:`In 1998, teams began tracking 15 percent humidity shifts and digitizing blueprints.`,evidenceIds:['P4'],hasUncertainty:withUncertainty}
   ],
   keyEntities:[title],
   keyNumbersDates:withUncertainty?['1884','1892','1912','40 kilometers']:['1884','1892','1912','1998','15 percent','40 kilometers'],
   caveatsOrUncertainty:withUncertainty?['Experts disagree on long-term safety limits; high doses carry toxicity risks.']:[]
  },
  outline:[
   {pageIndex:0,focus:`Origins of ${title} in 1884 with limestone and drainage`,factIds:['F1'],evidenceIds:['P1'],imageId:p0ImgId},
   {pageIndex:1,focus:`1892 trade routes across 40 kilometers and civic assemblies`,factIds:['F2'],evidenceIds:['P2'],imageId:null},
   {pageIndex:2,focus:`1912 Architecture expansion with stone arches and bronze gates`,factIds:['F3'],evidenceIds:['P3'],imageId:p2ImgId},
   {pageIndex:3,focus:withUncertainty?`Safety risks, side effects, and expert debate`:`1998 conservation monitoring and digitized blueprints`,factIds:['F4'],evidenceIds:['P4'],imageId:null},
   {pageIndex:4,focus:`Enduring civic legacy of ${title} today`,factIds:['F1'],evidenceIds:['P1'],imageId:null}
  ],
  variants:{
   'A1-A2':{
    headline:`How ${title} Shaped Life`,
    pages:[
     {text:`Back in 1884, local workers built ${title} from pale stone on a hill. They added strong wood beams and deep water paths. Soon, people met near the tall walls. This bold work changed daily life across the valley.`,imageId:p0ImgId,caption:`Historic view of ${title}`,evidenceIds:['P1']},
     {text:`In 1892, old town books told a warm story about trade. Traders walked 40 kilometers down long roads to reach ${title} each spring. They set up busy stalls along the wide open square to sell cloth, grain, and fresh food.`,imageId:null,caption:'',evidenceIds:['P2']},
     {text:a1P3,imageId:p2ImgId,caption:p2ImgId?'Stone arches along north wing':'',evidenceIds:['P3']},
     {text:a1P4,imageId:null,caption:'',evidenceIds:['P4']},
     {text:`Today, ${title} stands as a clear lesson in smart planning and patient care. Plain stone and wood can last for ages when towns work together to guard them. Each guest sees how past skill still shapes public spaces daily.`,imageId:null,caption:'',evidenceIds:['P1','P4']}
    ],
    glossary:[]
   },
   'B1-B2':{
    headline:`Civic Craft of ${title}`,
    pages:[
     {text:`Early builders finished ${title} in 1884 using heavy stone blocks and strong wooden frames. They also built deep drains for winter storms, creating a reliable public center for nearby valley communities.`,imageId:p0ImgId,caption:`Historic view of ${title}`,evidenceIds:['P1']},
     {text:`Town records from 1892 explain how ${title} reshaped regional trade across 40 kilometers of valley roads. Visiting merchants sold cloth, grain, and tools on the wide terrace while local councils met nearby.`,imageId:null,caption:'',evidenceIds:['P2']},
     {text:b1P3,imageId:p2ImgId,caption:p2ImgId?'Stone arches and bronze gates':'',evidenceIds:['P3']},
     {text:b1P4,imageId:null,caption:'',evidenceIds:['P4']},
     {text:`Taken together, these standing stone arches and historic records prove why ${title} still matters today. Careful public planning and steady maintenance protect shared cultural history for future generations.`,imageId:null,caption:'',evidenceIds:['P1','P4']}
    ],
    glossary:[]
   },
   'C1-C2':{
    headline:`Why ${title} Guides Urban Heritage`,
    pages:[
     {text:`When civic engineers completed ${title} in 1884, they joined pale limestone walls, sturdy timber beams, and hidden drainage channels, crafting a rare architectural anchor on a bare hill above the whole town.`,imageId:p0ImgId,caption:`Historic view of ${title}`,evidenceIds:['P1']},
     {text:`Municipal records from 1892 reveal how ${title} fostered regional commerce across 40 kilometers of seasonal roads, hosting spring merchants beside civic assemblies that set formal norms for local markets.`,imageId:null,caption:'',evidenceIds:['P2']},
     {text:c1P3,imageId:p2ImgId,caption:p2ImgId?'Vaulted arches of north facade':'',evidenceIds:['P3']},
     {text:c1P4,imageId:null,caption:'',evidenceIds:['P4']},
     {text:`Viewed in a broad institutional frame, the long endurance of ${title} exemplifies how resilient civic architecture relies on both bold original craft and sustained scientific stewardship by local towns.`,imageId:null,caption:'',evidenceIds:['P1','P4']}
    ],
    glossary:[]
   }
  }
 }
}

test('reliability: repeated temporary 429s and mixed 429/503/timeout/auth failures are NEVER misreported as hard quota exhaustion',async()=>{
 // Case 1: Repeated temporary 429 across all models -> GeminiRateLimitError, NOT GeminiQuotaExhausted
 const rlState={keys:[{label:'GEMINI_API_KEY',key:'k1'}],activeIndex:0,exhaustedKeys:new Set()}
 await assert.rejects(
  ()=>callGeminiWithFailover('prompt',rlState,{
   model:'gemini-3.5-flash-lite',
   fallbackModels:['gemini-3.1-flash-lite'],
   unavailableRetryMs:5,
   waitImpl:async()=>{},
   callGeminiImpl:async()=>{
    throw new GeminiRateLimitError('429 RPM burst',429,{retryAfterMs:5})
   }
  }),
  err=>err instanceof GeminiRateLimitError&&!(err instanceof GeminiQuotaExhausted)
 )
 assert.equal(rlState.exhaustedKeys.size,0,'Temporary 429 must not poison exhaustedKeys')

 // Case 2: Mixed 429 quota on model 1 + 503 unavailable on model 2 + timeout on model 3 -> NOT GeminiQuotaExhausted
 const mixedState={keys:[{label:'GEMINI_API_KEY',key:'k1'}],activeIndex:0,exhaustedKeys:new Set()}
 await assert.rejects(
  ()=>callGeminiWithFailover('prompt',mixedState,{
   model:'gemini-3.5-flash-lite',
   fallbackModels:['gemini-3.1-flash-lite','gemini-3.6-flash'],
   unavailableRetryMs:5,
   waitImpl:async()=>{},
   callGeminiImpl:async(_p,{model})=>{
    if(model==='gemini-3.5-flash-lite')throw new GeminiQuotaExhausted('daily quota exceeded',429)
    if(model==='gemini-3.1-flash-lite')throw new GeminiUnavailableError('503 overloaded',503,{retryAfterMs:5})
    throw new GeminiTimeoutError('request timed out')
   }
  }),
  err=>!(err instanceof GeminiQuotaExhausted)&&(err instanceof GeminiUnavailableError||err instanceof GeminiTimeoutError)
 )

 // Case 3: Mixed 429 quota on key 1 + 401 auth on key 2 -> GeminiAuthError, NOT GeminiQuotaExhausted
 const authMixedState={
  keys:[{label:'GEMINI_API_KEY',key:'k1'},{label:'GEMINI_API_KEY_2',key:'k2'}],
  activeIndex:0,
  exhaustedKeys:new Set()
 }
 await assert.rejects(
  ()=>callGeminiWithFailover('prompt',authMixedState,{
   model:'gemini-3.5-flash-lite',
   fallbackModels:[],
   waitImpl:async()=>{},
   callGeminiImpl:async(_p,{apiKey})=>{
    if(apiKey==='k1')throw new GeminiQuotaExhausted('quota exceeded',429)
    throw new GeminiAuthError('API_KEY_INVALID',401)
   }
  }),
  err=>err instanceof GeminiAuthError&&!(err instanceof GeminiQuotaExhausted)
 )
})

test('reliability: valid 200 OK article text containing error keywords is NEVER misclassified, while explicit error envelopes ARE',async()=>{
 const mkResp=(status,body)=>({
  ok:status>=200&&status<300,
  status,
  headers:{get:()=>null},
  text:async()=>body
 })

 // Valid 200 OK response whose article prose contains "high demand", "quota exceeded", "rate limit", "model not found"
 const articleDraft={
  factSheet:{mainSubject:'Power Grid',coreFacts:[]},
  outline:[],
  variants:{
   'A1-A2':{headline:'How High Demand Shapes City Power',pages:[{text:'During summer, high demand and quota exceeded warnings test the grid rate limit while old stations are no longer available.',imageId:null,evidenceIds:['P1']}]},
   'B1-B2':{headline:'Managing Peak High Demand Safely',pages:[{text:'Engineers study high demand spikes and model not found telemetry gaps.',imageId:null,evidenceIds:['P1']}]},
   'C1-C2':{headline:'Grid Resilience Under High Demand',pages:[{text:'Operators balance high demand against resource exhausted reserve margins.',imageId:null,evidenceIds:['P1']}]}
  }
 }
 const validEnvelope=JSON.stringify({
  candidates:[{content:{parts:[{text:JSON.stringify(articleDraft)}]}}],
  usageMetadata:{promptTokenCount:100,candidatesTokenCount:200}
 })
 const parsed=await callGeminiFlashLite('p',{apiKey:'k',fetchImpl:async()=>mkResp(200,validEnvelope)})
 assert.equal(parsed.draft.variants['A1-A2'].headline,'How High Demand Shapes City Power')

 // Explicit error envelope even on HTTP 200 (no candidates) MUST be classified accurately
 const errorEnvelope=JSON.stringify({
  error:{code:503,status:'UNAVAILABLE',message:'Service is experiencing high demand'}
 })
 await assert.rejects(
  ()=>callGeminiFlashLite('p',{apiKey:'k',fetchImpl:async()=>mkResp(200,errorEnvelope)}),
  err=>err instanceof GeminiUnavailableError
 )
})

test('content engine: prompt uses single-source-of-truth midpoint targets & natural C1-C2 voice; factual consistency catches drift, fabricated dates/quantities, and unsafe overclaims',()=>{
 const source=makeRichSource('Stone Citadel',9101,{withUncertainty:true})
 const trimmed=trimWikipediaEvidence(source,{targetMinWords:300,targetMaxWords:1500})
 const leadPhoto=makeVerifiedPhoto(source,{fileTitle:'File:Stone_Citadel_view.jpg',caption:'Historic view of Stone Citadel',sectionIndex:0,imageId:'IMG_0'})

 const prompt=buildBatchPrompt(source,'History & Geography',trimmed.evidence,[leadPhoto])
 assert.match(prompt,/factSheet/)
 assert.match(prompt,/outline/)
 assert.match(prompt,/225–265 characters/)
 assert.match(prompt,/4–8 thin-slice mobile pages/)
 assert.match(prompt,new RegExp(`${HEADLINE_WORD_BOUNDS.min} to ${HEADLINE_WORD_BOUNDS.max} words`))
 assert.match(prompt,new RegExp(`${PAGE_COUNT_BOUNDS.min}-${PAGE_COUNT_BOUNDS.max} PAGE OUTLINE`))
 assert.match(prompt,new RegExp(`${CAPTION_LIMITS.maxChars} chars`))
 assert.match(prompt,/artificial academic jargon/i)
 assert.match(prompt,/Do not infer absence from silence/i)

 // Valid uncertainty-preserving draft passes both factual consistency and full quality gate
 const goodDraft=normalizeDraftForCatalog(makeSynchronizedDraft('Stone Citadel',{withUncertainty:true}),{
  source,
  evidence:trimmed.evidence,
  verifiedPhotos:[leadPhoto]
 })
 const goodFact=validateFactualConsistency(goodDraft,{source,evidence:trimmed.evidence})
 assert.equal(goodFact.ok,true,`Expected valid factual draft, got: ${goodFact.errors.join(' | ')}`)
 const goodQuality=validateArticleQuality(goodDraft,source.sourceTitle,{source,evidence:trimmed.evidence})
 assert.equal(goodQuality.ok,true,`Expected valid quality draft, got: ${goodQuality.errors.join(' | ')}`)

 const dryOpeningDraft=structuredClone(goodDraft)
 dryOpeningDraft.variants['A1-A2'].pages[0].text='Stone Citadel is a historic building made from pale stone.'
 const dryOpeningQuality=validateArticleQuality(dryOpeningDraft,source.sourceTitle,{source,evidence:trimmed.evidence})
 assert.equal(dryOpeningQuality.ok,false)
 assert.ok(dryOpeningQuality.errors.some(e=>/A1-A2 page 1: dry encyclopedia opening detected/.test(e)))

 // Natural qualification phrases such as “though” and “according to” preserve source uncertainty.
 const naturalHedgeDraft=structuredClone(goodDraft)
 for(const level of ['A1-A2','B1-B2','C1-C2']){
  naturalHedgeDraft.variants[level].pages[3].text='The source leaves this detail unresolved, though it records the event.'
 }
 const naturalHedgeCheck=validateFactualConsistency(naturalHedgeDraft,{source,evidence:trimmed.evidence})
 assert.equal(naturalHedgeCheck.errors.some(e=>/omits source uncertainty\/safety qualification|omits nuance\/caveat language/.test(e)),false,naturalHedgeCheck.errors.join(' | '))

 const approximate=structuredClone(naturalHedgeDraft)
 for(const v of Object.values(approximate.variants)){
  for(const p of v.pages)p.text='The structure dates to approximately 1884.'
 }
 assert.ok(!validateFactualConsistency(approximate,{source,evidence:trimmed.evidence}).errors.some(e=>e.includes('omits source uncertainty')))
 // 1. Fabricated year & quantity not in source evidence
 const fabDraft=structuredClone(goodDraft)
 fabDraft.variants['B1-B2'].pages[0].text=fabDraft.variants['B1-B2'].pages[0].text.replace('1884','1749')+' Builders moved 950 tons of ore.'
 const fabCheck=validateFactualConsistency(fabDraft,{source,evidence:trimmed.evidence})
 assert.equal(fabCheck.ok,false)
 assert.ok(fabCheck.errors.some(e=>/ungrounded year "1749"/i.test(e)))
 assert.ok(fabCheck.errors.some(e=>/ungrounded quantity "950 tons"/i.test(e)))
 assert.ok(fabCheck.errors.some(e=>/Cross-level date mismatch on page 1/i.test(e)))

 // 1b. Do not turn source silence into a claim that nobody else worked on the topic.
 const exclusivityDraft=structuredClone(goodDraft)
 exclusivityDraft.variants['A1-A2'].pages[2].text+=' Other inventors were not working on this idea.'
 const exclusivityCheck=validateFactualConsistency(exclusivityDraft,{source,evidence:trimmed.evidence})
 assert.equal(exclusivityCheck.ok,false)
 assert.ok(exclusivityCheck.errors.some(e=>/unsupported exclusivity claim "other inventors were not"/i.test(e)))

 // 2. Cross-level factual drift on page 2 (disjoint evidence + zero topic overlap)
 const driftDraft=structuredClone(goodDraft)
 driftDraft.variants['A1-A2'].pages[1].evidenceIds=['P4']
 driftDraft.variants['A1-A2'].pages[1].text='Purple penguins jumped over tiny plastic tables in a bright polar circus tent.'
 const driftCheck=validateFactualConsistency(driftDraft,{source,evidence:trimmed.evidence})
 assert.equal(driftCheck.ok,false)
 assert.ok(driftCheck.errors.some(e=>/Cross-level factual drift on page 2/i.test(e)))

 // 3. Absolute overclaim contradicting source uncertainty/safety caveats
 const unsafeDraft=structuredClone(goodDraft)
 unsafeDraft.variants['A1-A2'].pages[3].text='This product is always safe with zero risk and guaranteed to work cleanly for every single person in the whole world.'
 const unsafeCheck=validateFactualConsistency(unsafeDraft,{source,evidence:trimmed.evidence})
 assert.equal(unsafeCheck.ok,false)
 assert.ok(unsafeCheck.errors.some(e=>/absolute overclaim contradicts source uncertainty/i.test(e)))
})

test('content engine: independent levelPlans allow different content depth while preserving shared evidence and image order',()=>{
 const source=makeRichSource('Stone Citadel',9150)
 const trimmed=trimWikipediaEvidence(source,{targetMinWords:300,targetMaxWords:1500})
 const photo=makeVerifiedPhoto(source,{fileTitle:'File:Stone_Citadel_level-plan.jpg',caption:'Historic view of Stone Citadel',sectionIndex:0,imageId:'IMG_0'})
 const raw=makeSynchronizedDraft('Stone Citadel')
 raw.levelPlans={
  'A1-A2':{
   readerObjective:'Understand the main concrete facts using simple, explicit language.',
   selectedFactIds:['F1','F2'],
   depthNotes:'Use familiar words, concrete examples and explicit relationships; omit non-essential specialist detail.'
  },
  'B1-B2':{
   readerObjective:'Understand factual context, chronology and cause-and-effect links.',
   selectedFactIds:['F1','F2','F3'],
   depthNotes:'Develop context and relationships with natural topic vocabulary and connected explanations.'
  },
  'C1-C2':{
   readerObjective:'Understand nuance, implications and the relationship between evidence and interpretation.',
   selectedFactIds:['F2','F3','F4'],
   depthNotes:'Explore source-grounded qualifications, conceptual implications and specialist distinctions.'
  }
 }
 const normalized=normalizeDraftForCatalog(raw,{source,evidence:trimmed.evidence,verifiedPhotos:[photo]})
 assert.deepEqual(normalized.levelPlans['A1-A2'].selectedFactIds,['F1','F2'])
 assert.equal(normalized.sharedCoreFactIds.length,2)
 for(const level of ['A1-A2','B1-B2','C1-C2'])for(const id of normalized.sharedCoreFactIds)assert.ok(normalized.levelPlans[level].selectedFactIds.includes(id),level+' must retain both shared core facts')
 assert.notDeepEqual(normalized.levelPlans['A1-A2'].selectedFactIds,normalized.levelPlans['C1-C2'].selectedFactIds)
 const fact=validateFactualConsistency(normalized,{source,evidence:trimmed.evidence})
 assert.equal(fact.ok,true,fact.errors.join(' | '))
 const missingCitation=structuredClone(normalized)
 for(const page of missingCitation.variants['C1-C2'].pages)page.evidenceIds=(page.evidenceIds||[]).filter(id=>id!=='P4')
 const missingCitationCheck=validateFactualConsistency(missingCitation,{source,evidence:trimmed.evidence})
 assert.equal(missingCitationCheck.ok,false)
 assert.ok(missingCitationCheck.errors.some(e=>/C1-C2: selected core facts lack page citations: F4 \(required evidence P4\)/.test(e)),missingCitationCheck.errors.join(' | '))
 const quality=validateArticleQuality(normalized,source.sourceTitle,{source,evidence:trimmed.evidence,requireLevelPlans:true})
 assert.equal(quality.ok,true,quality.errors.join(' | '))
 const legacy=validateArticleQuality(makeSynchronizedDraft('Stone Citadel'),source.sourceTitle,{source,evidence:trimmed.evidence,requireLevelPlans:true})
 assert.equal(legacy.ok,false)
 assert.ok(legacy.errors.some(e=>/Missing independent levelPlans/.test(e)))
})

test('content engine: targeted repair patches ONLY failing page/headline while preserving valid levels/pages and rejects invalid repair JSON',()=>{
 const source=makeRichSource('Stone Citadel',9102)
 const trimmed=trimWikipediaEvidence(source,{targetMinWords:300,targetMaxWords:1500})
 const leadPhoto=makeVerifiedPhoto(source,{fileTitle:'File:Stone_Citadel_lead.jpg',caption:'Historic view of Stone Citadel',sectionIndex:0,imageId:'IMG_0'})

 const baseDraft=normalizeDraftForCatalog(makeSynchronizedDraft('Stone Citadel'),{
  source,
  evidence:trimmed.evidence,
  verifiedPhotos:[leadPhoto]
 })
 // Break ONLY B1-B2 headline and B1-B2 page 2 (cut-off incomplete sentence) while keeping A1-A2 and C1-C2 valid
 const brokenDraft=structuredClone(baseDraft)
 brokenDraft.variants['B1-B2'].headline='Stone Citadel'
 brokenDraft.variants['B1-B2'].pages[1].text=brokenDraft.variants['B1-B2'].pages[1].text.replace(/[.!?]+$/,'')

 const qBefore=validateArticleQuality(brokenDraft,source.sourceTitle,{source,evidence:trimmed.evidence})
 assert.equal(qBefore.ok,false)

 const targets=identifyRepairTargets(brokenDraft,qBefore)
 assert.equal(targets.useTargetedPatch,true)
 assert.deepEqual(targets.failingHeadlines,['B1-B2'])
 assert.deepEqual(targets.failingPages['A1-A2'],[])
 assert.deepEqual(targets.failingPages['B1-B2'],[1])
 assert.deepEqual(targets.failingPages['C1-C2'],[])

 const repairPrompt=buildTargetedRepairPrompt(source,'History & Geography',trimmed.evidence,brokenDraft,qBefore,[leadPhoto],targets)
 assert.match(repairPrompt,/TARGETED REPAIR/)
 assert.match(repairPrompt,/If a failed check flags a dry encyclopedia opening/i)
 assert.match(repairPrompt,/FIRST sentence does not begin with the source title/i)
 assert.match(repairPrompt,/Do NOT rewrite passing levels or passing pages/)

 // Patch ONLY B1-B2 headline + page 2
 const patchPayload={
  repairs:{
   'B1-B2':{
    headline:baseDraft.variants['B1-B2'].headline,
    pages:[{pageIndex:1,text:baseDraft.variants['B1-B2'].pages[1].text,evidenceIds:['P2']}]
   }
  }
 }
 const merged=mergeTargetedRepairs(brokenDraft,patchPayload,targets)
 // Untouched levels/pages remain byte-for-byte identical
 assert.deepEqual(merged.variants['A1-A2'],brokenDraft.variants['A1-A2'])
 assert.deepEqual(merged.variants['C1-C2'],brokenDraft.variants['C1-C2'])
 assert.equal(merged.variants['B1-B2'].pages[0].text,brokenDraft.variants['B1-B2'].pages[0].text)

 const qAfter=validateArticleQuality(merged,source.sourceTitle,{source,evidence:trimmed.evidence})
 assert.equal(qAfter.ok,true,`Expected merged repair to pass, got: ${qAfter.errors.join(' | ')}`)

 // Invalid / empty repair payload must throw, never silently accept
 assert.throws(()=>mergeTargetedRepairs(brokenDraft,{},targets),/missing repairs/i)
 assert.throws(()=>mergeTargetedRepairs(brokenDraft,{repairs:{}},targets),/0 valid changes/i)
})

test('content engine: structural rebuild preserves source fact sheet and independent CEFR level plans',()=>{
 const source=makeRichSource('Stone Citadel',9104)
 const trimmed=trimWikipediaEvidence(source,{targetMinWords:300,targetMaxWords:1500})
 const leadPhoto=makeVerifiedPhoto(source,{fileTitle:'File:Stone_Citadel_structural.jpg',caption:'Historic view of Stone Citadel',sectionIndex:0,imageId:'IMG_0'})
 const raw=makeSynchronizedDraft('Stone Citadel')
 raw.levelPlans={
  'A1-A2':{readerObjective:'Understand the origin and purpose of the site.',selectedFactIds:['F1','F2'],depthNotes:'Use concrete words and short explanations.'},
  'B1-B2':{readerObjective:'Explain the site and its regional role.',selectedFactIds:['F1','F2','F3'],depthNotes:'Develop causes, details and consequences.'},
  'C1-C2':{readerObjective:'Interpret the site within regional history.',selectedFactIds:['F1','F2','F3','F4'],depthNotes:'Use precise historical interpretation and nuance.'}
 }
 raw.sharedCoreFactIds=['F1','F2']
 const draft=normalizeDraftForCatalog(raw,{source,evidence:trimmed.evidence,verifiedPhotos:[leadPhoto]})
 const before=validateArticleQuality(draft,source.sourceTitle,{source,evidence:trimmed.evidence,requireLevelPlans:true})
 assert.equal(before.ok,true,before.errors.join(' | '))
 const structuralPayload={outline:draft.outline,variants:draft.variants}
 const rebuilt=mergeTargetedRepairs(draft,structuralPayload,{useTargetedPatch:false,structuralParityFailed:true})
 assert.deepEqual(rebuilt.factSheet,draft.factSheet)
 assert.deepEqual(rebuilt.levelPlans,draft.levelPlans)
 assert.deepEqual(rebuilt.sharedCoreFactIds,draft.sharedCoreFactIds)
 const after=validateArticleQuality(rebuilt,source.sourceTitle,{source,evidence:trimmed.evidence,requireLevelPlans:true})
 assert.equal(after.ok,true,after.errors.join(' | '))
})

test('content engine: structural rebuild preserves source fact sheet and independent CEFR plans',()=>{
 const source=makeRichSource('Stone Citadel',9104)
 const trimmed=trimWikipediaEvidence(source,{targetMinWords:300,targetMaxWords:1500})
 const leadPhoto=makeVerifiedPhoto(source,{fileTitle:'File:Stone_Citadel_structural.jpg',caption:'Historic view of Stone Citadel',sectionIndex:0,imageId:'IMG_0'})
 const raw=makeSynchronizedDraft('Stone Citadel')
 raw.levelPlans={
  'A1-A2':{readerObjective:'Understand the site origins and purpose.',selectedFactIds:['F1','F2'],depthNotes:'Use concrete words and short explanations.'},
  'B1-B2':{readerObjective:'Explain the site and its regional role.',selectedFactIds:['F1','F2','F3'],depthNotes:'Develop causes, details and consequences.'},
  'C1-C2':{readerObjective:'Interpret the site within regional history.',selectedFactIds:['F1','F2','F3','F4'],depthNotes:'Use precise historical interpretation and nuance.'}
 }
 raw.sharedCoreFactIds=['F1','F2']
 const draft=normalizeDraftForCatalog(raw,{source,evidence:trimmed.evidence,verifiedPhotos:[leadPhoto]})
 const before=validateArticleQuality(draft,source.sourceTitle,{source,evidence:trimmed.evidence,requireLevelPlans:true})
 assert.equal(before.ok,true,before.errors.join(' | '))
 const rebuilt=mergeTargetedRepairs(draft,{outline:draft.outline,variants:draft.variants},{useTargetedPatch:false,structuralParityFailed:true})
 assert.deepEqual(rebuilt.factSheet,draft.factSheet)
 assert.deepEqual(rebuilt.levelPlans,draft.levelPlans)
 assert.deepEqual(rebuilt.sharedCoreFactIds,draft.sharedCoreFactIds)
 const after=validateArticleQuality(rebuilt,source.sourceTitle,{source,evidence:trimmed.evidence,requireLevelPlans:true})
 assert.equal(after.ok,true,after.errors.join(' | '))
})

test('media & captions: word-safe captions, verified main-subject body fallback, outline alignment, and post-strip revalidation',async()=>{
 // 1. Word-safe caption formatting (no mid-word slicing or dangling prepositions)
 const cap1=formatCompleteCaption('Stone arches of the northern colonnade in the old valley town [1] during summer festivals',{maxChars:45,maxWords:8})
 assert.ok(cap1.length<=45)
 assert.ok(!cap1.includes('[1]'))
 assert.ok(!/\b(?:of|in|at|the|a|an|for|with|and|to)$/i.test(cap1),`Caption should not end with dangling word: "${cap1}"`)
 assert.ok(!cap1.endsWith('colonn'),`Caption must never cut mid-word: "${cap1}"`)

 // 2. Verified main-subject body fallback photo when Section 0 has 0 lead photos
 const source=makeRichSource('Stone Citadel',9103)
 const trimmed=trimWikipediaEvidence(source,{targetMinWords:300,targetMaxWords:1500})
 const unrelatedBodyPhoto=makeVerifiedPhoto(source,{
  fileTitle:'File:Random_pottery_bowl.jpg',
  caption:'Painted pottery bowl from a distant workshop',
  sectionIndex:1,
  sectionHeading:'Architecture',
  position:1,
  imageId:'IMG_0'
 })
 assert.equal(findMainSubjectFallbackPhoto([unrelatedBodyPhoto],source),null,'Unrelated body photo must NOT be promoted as main-subject cover')

 const mainSubjectBodyPhoto=makeVerifiedPhoto(source,{
  fileTitle:'File:Stone_Citadel_panorama.jpg',
  caption:'Panoramic view of Stone Citadel above the limestone valley',
  sectionIndex:1,
  sectionHeading:'Architecture',
  position:2,
  imageId:'IMG_1'
 })
 const promoted=findMainSubjectFallbackPhoto([unrelatedBodyPhoto,mainSubjectBodyPhoto],source)
 assert.equal(promoted?.imageId,'IMG_1')

 const draftWithFallback=makeSynchronizedDraft('Stone Citadel',{p0ImgId:'IMG_1',p2ImgId:null})
 const assignedFallback=assignBatchPhotos(draftWithFallback.variants,{
  source,
  articlePhotos:[unrelatedBodyPhoto,mainSubjectBodyPhoto],
  evidence:trimmed.evidence,
  usedImages:new Set(),
  outline:draftWithFallback.outline
 })
 assert.equal(assignedFallback.ok,true)
 assert.equal(assignedFallback.photos[0].imageId,'IMG_1')
 assert.equal(assignedFallback.photos[0].isMainSubjectFallback,true)

 // 3. Post-strip revalidation: stripping a misaligned body image removes IMG_1 cleanly across A/B/C
 //    and passes quality validation under flexible paragraph-based length without wasted repair calls.
 const tmpDir=await fs.mkdtemp(path.join(os.tmpdir(),'saga-poststrip-'))
 const queueFile=path.join(tmpDir,'data','wiki_queue.json')
 await fs.mkdir(path.dirname(queueFile),{recursive:true})
 try{
  await fs.writeFile(queueFile,JSON.stringify({
   version:1,
   items:[{title:'Stone Citadel',pageId:9103,topic:'History & Geography',priority:1,hasLeadImage:true,status:'pending'}]
  },null,2))

  const leadPhoto=makeVerifiedPhoto(source,{fileTitle:'File:Stone_Citadel_cover.jpg',caption:'Stone Citadel historic exterior',sectionIndex:0,imageId:'IMG_0'})
  const misalignedBodyPhoto=makeVerifiedPhoto(source,{
   fileTitle:'File:Unrelated_volcano_crater.jpg',
   caption:'Volcanic lava crater in the Pacific ocean',
   sectionIndex:2,
   sectionHeading:'Volcanology',
   position:3,
   imageId:'IMG_1'
  })

  const initialDraft=makeSynchronizedDraft('Stone Citadel',{p0ImgId:'IMG_0',p2ImgId:'IMG_1'})
  let geminiCallCount=0

  const summary=await runPublishWikiBatch({
   root:tmpDir,
   queueFile,
   maxArticles:1,
   delayMs:0,
   renderGateFn:async()=>({ok:true}),
   apiKeys:[{label:'GEMINI_API_KEY',key:'test-key'}],
   waitImpl:async()=>{},
   fetchPageImpl:async()=>source,
   collectPhotosImpl:async()=>({
    photos:[leadPhoto,misalignedBodyPhoto],
    leadPhotos:[leadPhoto],
    bodyPhotos:[misalignedBodyPhoto],
    mainSubjectFallbackPhoto:null,
    hasLeadPhoto:true,
    hasCoverPhoto:true,
    rejected:[]
   }),
   callGeminiImpl:async()=>{
    geminiCallCount++
    return {draft:initialDraft,usage:null}
   }
  })

  assert.equal(geminiCallCount,1,'Stripping misaligned body photo should revalidate cleanly without triggering fixed-word-count repair')
  assert.equal(summary.generatedCount,1)
  assert.equal(summary.stories[0].pages[2].image||'','','Stripped image must stay removed in published story')
  const verify=await verifyWikiRelease(tmpDir)
  assert.equal(verify.total,1)
 }finally{
  await fs.rm(tmpDir,{recursive:true,force:true})
 }
})

test('regeneration, isolated pilot, retry-skipped-quality, and catalog snapshot recovery preserve IDs, metadata, and production data',async()=>{
 const prodDir=await fs.mkdtemp(path.join(os.tmpdir(),'saga-prod-'))
 const pilotDir=await fs.mkdtemp(path.join(os.tmpdir(),'saga-pilot-'))
 const queueFile=path.join(prodDir,'data','wiki_queue.json')
 await fs.mkdir(path.dirname(queueFile),{recursive:true})

 try{
  const src1=makeRichSource('Stone Citadel',9201)
  const lead1=makeVerifiedPhoto(src1,{fileTitle:'File:Stone_Citadel_9201.jpg',caption:'Historic view of Stone Citadel',sectionIndex:0,imageId:'IMG_0'})
  const trimmed1=trimWikipediaEvidence(src1,{targetMinWords:300,targetMaxWords:1500})
  const draft1=makeSynchronizedDraft('Stone Citadel',{p0ImgId:'IMG_0',p2ImgId:null})
  const assigned1=assignBatchPhotos(draft1.variants,{source:src1,articlePhotos:[lead1],evidence:trimmed1.evidence,usedImages:new Set(),outline:draft1.outline})
  const originalStory=makeWikiStory({source:src1,topic:'History & Geography',draft:{variants:assigned1.levelVariants},photos:assigned1.photos,evidence:trimmed1.evidence})
  originalStory.publishedAt='2026-01-15T10:00:00.000Z'
  await appendWikiStories(prodDir,[originalStory])

  const initialQueueText=JSON.stringify({
   version:1,
   items:[
    {title:'Stone Citadel',pageId:9201,topic:'History & Geography',priority:1,hasLeadImage:true,status:'published'},
    {title:'Tidal Bridge',pageId:9202,topic:'Science & Technology',priority:1,hasLeadImage:true,status:'skipped_quality'}
   ]
  },null,2)
  await fs.writeFile(queueFile,initialQueueText)

  // Verify buildRoundRobinOrder excludes skipped_quality by default, includes it only when opt-in
  const parsedQueue=JSON.parse(initialQueueText)
  assert.equal(buildRoundRobinOrder(parsedQueue.items,{usedPageIds:new Set([9201])}).length,0)
  const optInOrder=buildRoundRobinOrder(parsedQueue.items,{usedPageIds:new Set([9201]),includeSkippedQuality:true})
  assert.equal(optInOrder.length,1)
  assert.equal(optInOrder[0].title,'Tidal Bridge')

  // Verify CLI flag parsing for opt-in pilot & regeneration flags
  const cli=parseArgs(['--target-root=./tmp-pilot','--regenerate-existing','--retry-skipped-quality','--page-id=9201,9202','--max-articles=3'])
  assert.equal(cli.regenerateExisting,true)
  assert.equal(cli.retrySkippedQuality,true)
  assert.deepEqual(cli.pageIds,[9201,9202])
  assert.equal(cli.maxArticles,3)
  assert.ok(cli.outputRoot.endsWith('tmp-pilot'))
  assert.equal(DEFAULT_REGENERATE_MAX_ARTICLES,3)

  // 1. Isolated pilot writes to pilotDir WITHOUT mutating prodDir or queueFile
  const src2=makeRichSource('Tidal Bridge',9202)
  const lead2=makeVerifiedPhoto(src2,{fileTitle:'File:Tidal_Bridge_9202.jpg',caption:'Historic view of Tidal Bridge',sectionIndex:0,imageId:'IMG_0'})
  const pilotSummary=await runPublishWikiBatch({
   root:prodDir,
   outputRoot:pilotDir,
   queueFile,
   retrySkippedQuality:true,
   maxArticles:1,
   delayMs:0,
   renderGateFn:async()=>({ok:true}),
   apiKeys:[{label:'GEMINI_API_KEY',key:'test-key'}],
   waitImpl:async()=>{},
   fetchPageImpl:async()=>src2,
   collectPhotosImpl:async()=>({photos:[lead2],leadPhotos:[lead2],bodyPhotos:[],hasLeadPhoto:true,hasCoverPhoto:true,rejected:[]}),
   callGeminiImpl:async()=>({draft:makeSynchronizedDraft('Tidal Bridge'),usage:null})
  })
  assert.equal(pilotSummary.isolatedPilot,true)
  assert.equal(pilotSummary.generatedCount,1)
  assert.equal((await verifyWikiRelease(pilotDir)).total,1)
  assert.equal((await readWikiCatalog(prodDir)).stories.length,1,'Production catalog must remain untouched during isolated pilot')
  assert.equal(await fs.readFile(queueFile,'utf8'),initialQueueText,'Production queue must remain untouched during isolated pilot')

  // 2. Opt-in regeneration rejects invalid draft without altering existing production story
  const failedRegen=await runPublishWikiBatch({
   root:prodDir,
   queueFile,
   regenerateExisting:true,
   pageIds:[9201],
   maxArticles:1,
   delayMs:0,
   renderGateFn:async()=>({ok:true}),
   apiKeys:[{label:'GEMINI_API_KEY',key:'test-key'}],
   waitImpl:async()=>{},
   fetchPageImpl:async()=>src1,
   collectPhotosImpl:async()=>({photos:[lead1],leadPhotos:[lead1],bodyPhotos:[],hasLeadPhoto:true,hasCoverPhoto:true,rejected:[]}),
   callGeminiImpl:async()=>({
    draft:{
     variants:{
      'A1-A2':{headline:'Stone Citadel',pages:[{text:'Short.',imageId:'IMG_0',evidenceIds:['P1']},{text:'Short.',imageId:null,evidenceIds:['P1']},{text:'Short.',imageId:null,evidenceIds:['P1']},{text:'Short.',imageId:null,evidenceIds:['P1']}]},
      'B1-B2':{headline:'Stone Citadel',pages:[{text:'Short.',imageId:'IMG_0',evidenceIds:['P1']},{text:'Short.',imageId:null,evidenceIds:['P1']},{text:'Short.',imageId:null,evidenceIds:['P1']},{text:'Short.',imageId:null,evidenceIds:['P1']}]},
      'C1-C2':{headline:'Stone Citadel',pages:[{text:'Short.',imageId:'IMG_0',evidenceIds:['P1']},{text:'Short.',imageId:null,evidenceIds:['P1']},{text:'Short.',imageId:null,evidenceIds:['P1']},{text:'Short.',imageId:null,evidenceIds:['P1']}]}
     }
    },
    usage:null
   })
  })
  assert.equal(failedRegen.regeneratedCount,0)
  assert.equal((await readWikiCatalog(prodDir)).stories[0].title,originalStory.title,'Failed regeneration must not touch existing story')

  // 3. Valid opt-in regeneration replaces story in-place while preserving id, sourcePageId, category, publishedAt, and prior catalog snapshot
  const updatedDraft=makeSynchronizedDraft('Stone Citadel')
  updatedDraft.variants['A1-A2'].headline='How Stone Citadel Changed Valley Life'
  updatedDraft.variants['B1-B2'].headline='Stone Craft of Stone Citadel'
  updatedDraft.variants['C1-C2'].headline='How Stone Citadel Shapes Civic Heritage'
  const okRegen=await runPublishWikiBatch({
   root:prodDir,
   queueFile,
   regenerateExisting:true,
   pageIds:[9201],
   maxArticles:1,
   delayMs:0,
   renderGateFn:async()=>({ok:true}),
   apiKeys:[{label:'GEMINI_API_KEY',key:'test-key'}],
   waitImpl:async()=>{},
   fetchPageImpl:async()=>src1,
   collectPhotosImpl:async()=>({photos:[lead1],leadPhotos:[lead1],bodyPhotos:[],hasLeadPhoto:true,hasCoverPhoto:true,rejected:[]}),
   callGeminiImpl:async()=>({draft:updatedDraft,usage:null})
  })
  assert.equal(okRegen.regeneratedCount,1)
  assert.equal(okRegen.catalogTotal,1)
  const afterRegen=(await readWikiCatalog(prodDir)).stories[0]
  assert.equal(afterRegen.id,originalStory.id)
  assert.equal(afterRegen.sourcePageId,originalStory.sourcePageId)
  assert.equal(afterRegen.category,originalStory.category)
  assert.equal(afterRegen.publishedAt,'2026-01-15T10:00:00.000Z')
  assert.equal(afterRegen.title,'Stone Craft of Stone Citadel')
  assert.equal((await verifyWikiRelease(prodDir)).total,1)

  // 4. Previous catalog-index snapshot is preserved and can be restored atomically
  const activeIndex=(await readWikiCatalog(prodDir)).manifest.catalogIndex
  const snapshots=await listWikiCatalogSnapshots(prodDir)
  assert.ok(snapshots.length>=2,'Should preserve previous catalog-index snapshot for rollback')
  const olderSnapshot=snapshots.find(s=>s.catalogIndex!==activeIndex)
  assert.ok(olderSnapshot)
  const restored=await restoreWikiCatalogSnapshot(prodDir,olderSnapshot.catalogIndex)
  assert.equal(restored.restored,true)
  assert.equal((await readWikiCatalog(prodDir)).stories[0].title,originalStory.title)
  assert.equal((await verifyWikiRelease(prodDir)).total,1)

  // Direct replaceWikiStory rejects invalid story without mutating catalog
  await assert.rejects(()=>replaceWikiStory(prodDir,{...afterRegen,pages:[]}),/Replacement Wiki story invalid/i)
 }finally{
  await fs.rm(prodDir,{recursive:true,force:true})
  await fs.rm(pilotDir,{recursive:true,force:true})
 }
})

test('paired batch sends image parts once per unavailable vision model with retries off',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'saga-vision-backoff-'))
 t.after(()=>fs.rm(root,{recursive:true,force:true}))
 const queueFile=path.join(root,'queue.json')
 const source=makeRichSource('Stone Citadel',9103)
 await fs.writeFile(queueFile,JSON.stringify({version:1,items:[{title:'Stone Citadel',pageId:9103,topic:'History & Geography',status:'pending'}]}))
 const photos=Array.from({length:9},(_,i)=>makeVerifiedPhoto(source,{
  fileTitle:'File:Stone_Citadel_'+i+'.jpg',caption:'Stone Citadel historic exterior '+i,imageId:'IMG_'+i,sectionIndex:i,
 }))
 const seen=[]
 const env={SAGA_ROUTER_TRANSIENT_RETRY:'0',SAGA_VISION_FILTER:'1',SAGA_VISION_MODEL:'gemini-3.1-flash-lite',SAGA_VISION_FALLBACK_MODELS:'gemini-3.5-flash-lite'}
 for(const [k,v] of Object.entries(env)){
  const old=process.env[k]
  t.after(()=>{if(old===undefined)delete process.env[k];else process.env[k]=old})
  process.env[k]=v
 }
 const run=()=>runPublishWikiBatch({
  root,queueFile,apiKey:'test-key',eventName:'workflow_dispatch',maxArticles:1,loreCardsV2:true,editorialMode:'paired',
  githubOutputFile:'',githubStepSummaryFile:'',delayMs:0,waitImpl:async()=>{},
  fetchPageImpl:async()=>source,collectPhotosImpl:async()=>({photos,leadPhotos:[photos[0]],bodyPhotos:photos.slice(1),hasLeadPhoto:true,rejected:[]}),
  fetchImpl:async(url,init)=>{
   if(!String(url).includes('generativelanguage.googleapis.com'))return new Response('thumbnail',{headers:{'Content-Type':'image/jpeg'}})
   const parts=JSON.parse(init.body).contents[0].parts
   seen.push([new URL(url).pathname.split('/').at(-1).split(':')[0],parts.filter(p=>p.inlineData).length])
   return Response.json({error:{message:'Unavailable',code:503,status:'UNAVAILABLE'}},{status:503})
  },
 })
 // Four specific passages cannot fill eight cards: skipped before any AI call.
 const full=source.paragraphDetails
 source.paragraphDetails=full.map(p=>({...p,text:p.text.slice(0,560)}))
 const thin=await run()
 source.paragraphDetails=full
 assert.match(thin.articleTelemetry[0].stopStage,/precheck/)
 assert.deepEqual(seen,[])
 await fs.writeFile(queueFile,JSON.stringify({version:1,items:[{title:'Stone Citadel',pageId:9103,topic:'History & Geography',status:'pending'}]}))
 for(const year of [1950,1962,1971,1988])source.paragraphDetails.push({sectionIndex:3,heading:'Visitors',text:`In ${year} the town of Alder opened the gate to visitors. About 300 people came on the first day, and most of them walked 12 kilometers from the station.`})
 const result=await run()
 assert.deepEqual(result.articleTelemetry[0].callsByRole,{vision:2})
 assert.deepEqual(seen,[['gemini-3.1-flash-lite',9],['gemini-3.5-flash-lite',9]])
})
