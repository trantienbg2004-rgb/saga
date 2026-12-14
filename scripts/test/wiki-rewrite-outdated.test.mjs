import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {
 ARTICLE_MIN_WORDS,
 CURRENT_EDITORIAL_PROFILE,
 DEFAULT_THINKING_BUDGET,
 FULL_GENERATION_MAX_OUTPUT_TOKENS,
 MAX_ARTICLE_IMAGES,
 MAX_TOKENS_RETRY_OUTPUT_TOKENS,
 PAGE_MIN_WORDS,
 REPAIR_MAX_OUTPUT_TOKENS,
 REWRITE_MAX_REPAIR_ROUNDS,
 GeminiMalformedResponseError,
 assessStoryEnrichmentNeed,
 buildCEFRReviewRepairPrompt,
 buildGeminiGenerationConfig,
 buildTargetedRepairPrompt,
 callGeminiFlashLite,
 callGeminiWithFailover,
 classifyQualityErrorBucket,
 parseArgs,
 runPublishWikiBatch,
 selectOutdatedWikiStories,
 trimWikipediaEvidence
} from '../publish_wiki_batch.mjs'
import {
 EDITORIAL_PROFILE_LORE_V1,
 appendWikiStories,
 makeWikiStory,
 readWikiCatalog
} from '../wiki/catalog.mjs'
import {MAX_ARTICLE_PHOTOS,assignBatchPhotos,verifyRealPhoto} from '../wiki/batch-media.mjs'
import {verifyWikiRelease} from '../build-reader-index.mjs'

const REPO_ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..','..')

function makeMockSource(title,pageId){
 const para=(lead,extra)=>`${lead} ${extra} `.repeat(12).trim()+'.'
 const paragraphDetails=[
  {sectionIndex:0,heading:'Lead',text:para(`${title} is a major landmark studied by historians and engineers across the region.`,'Early builders used local limestone, timber framing, and drainage channels.')},
  {sectionIndex:0,heading:'Lead',text:para(`Public records from the nineteenth century describe how ${title} shaped trade routes and civic assemblies.`,'Merchants gathered along the central terrace every spring.')},
  {sectionIndex:1,heading:'Architecture',text:para(`During the Architecture expansion, architects added stone arches, bronze gates, and shaded colonnades.`,'Restorers documented carved reliefs along the northern facade.')},
  {sectionIndex:2,heading:'Modern era',text:para(`Conservation teams launched monitoring programs around ${title} to measure humidity, rainfall, and visitor wear.`,'Museums digitized thousands of blueprints and field notes.')}
 ]
 return {
  pageId,
  sourceTitle:title,
  sourceUrl:`https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g,'_'))}`,
  sourceRevisionId:900000+pageId,
  sourceRevisionUrl:`https://en.wikipedia.org/w/index.php?oldid=${900000+pageId}`,
  sourceRetrievedAt:'2026-11-20T00:00:00.000Z',
  paragraphs:paragraphDetails.map(p=>p.text),
  paragraphDetails,
  figures:[]
 }
}

function makeMockLeadMedia(source){
 const fileTitle=`File:${source.sourceTitle.replace(/\s+/g,'_')}_${source.pageId}.jpg`
 const infoPage={
  title:fileTitle,
  imageinfo:[{
   mime:'image/jpeg',
   width:1280,
   height:850,
   thumburl:`https://upload.wikimedia.org/wikipedia/commons/thumb/a/a${source.pageId%9}/${encodeURIComponent(fileTitle.replace(/^File:/,''))}/960px-photo.jpg`,
   descriptionurl:`https://commons.wikimedia.org/wiki/File:${encodeURIComponent(fileTitle.replace(/^File:/,''))}`,
   extmetadata:{
    LicenseShortName:{value:'CC BY-SA 4.0'},
    LicenseUrl:{value:'https://creativecommons.org/licenses/by-sa/4.0/'},
    Artist:{value:'Jane Photographer'},
    ImageDescription:{value:`Historic view of ${source.sourceTitle}`},
    Restrictions:{value:''},
    NonFree:{value:''},
    Categories:{value:'Photographs'}
   }
  }]
 }
 const verified=verifyRealPhoto(
  {fileTitle,caption:`Historic view of ${source.sourceTitle}`,sectionIndex:0,sectionHeading:'Lead',position:0,isInfobox:true},
  infoPage,
  {sourceUrl:source.sourceUrl,sourceRevisionUrl:source.sourceRevisionUrl,originType:'wikipedia-embedded'}
 )
 const photo={...verified.photo,imageId:'IMG_0'}
 return {photos:[photo],leadPhotos:[photo],bodyPhotos:[],hasCoverPhoto:true,hasLeadPhoto:true,rejected:[]}
}

function makeLoreV1EditorialDraft(title,tag='Upgraded'){
 return {
  variants:{
   'A1-A2':{
    headline:`How This Historic Site Shaped Valley Life`,
    pages:[
     {text:`Long ago, local workers cut ${title} out of pale stone on a hill. They added strong wood beams and deep water paths.\n\nSoon, people met near the tall walls. This ${tag.toLowerCase()} story shows how it changed life.`,imageId:'IMG_0',caption:`Historic view of ${title}`,evidenceIds:['P1']},
     {text:`Each spring, busy traders walked on wide roads to reach ${title} before noon. They put up bright stalls in the open square.\n\nFamilies bought fresh food and shared news in the warm sun each market season.`,imageId:null,caption:'',evidenceIds:['P2']},
     {text:`Later, skilled builders added tall arches and strong metal gates to ${title} near the hill.\n\nWorkers cut fine plant shapes into the north wall. Visitors still stop each morning to see that patient craft work.`,imageId:null,caption:'',evidenceIds:['P3']},
     {text:`Over many years, heavy autumn rain and big crowds wore down the old stones along the steps.\n\nModern teams check the wet walls each week. Local museums also scan old maps and books to keep every clear fact safe.`,imageId:null,caption:'',evidenceIds:['P4']},
     {text:`Today, ${title} stands as a proud lesson in smart care and steady team work across local towns.\n\nPlain local stone can last for ages when towns guard it well. Past skill still guides young builders every day.`,imageId:null,caption:'',evidenceIds:['P4']}
    ],
    glossary:[]
   },
   'B1-B2':{
    headline:`Civic Craft of ${title}`,
    pages:[
     {text:`Long before modern teams protected ${title}, early builders combined heavy stone blocks with strong wooden frames.\n\nThey built deep drains for heavy storms, creating a reliable public center for nearby towns.`,imageId:'IMG_0',caption:`Historic view of ${title}`,evidenceIds:['P1']},
     {text:`Town records from the 1800s explain how ${title} reshaped regional trade across the valley each spring.\n\nMerchants sold cloth, grain, and tools on the wide square while local councils met there to set rules.`,imageId:null,caption:'',evidenceIds:['P2']},
     {text:`During a major expansion period, experienced builders raised tall stone arches, bronze gates, and covered stone walks.\n\nThose shaded halls reduced summer heat while teams recorded detailed north wall patterns.`,imageId:null,caption:'',evidenceIds:['P3']},
     {text:`In recent decades, trained specialists organized regular inspections around ${title} to measure moisture and rain.\n\nCrowds cause gradual surface wear. Regional museums also saved historic plans for future repairs.`,imageId:null,caption:'',evidenceIds:['P4']},
     {text:`Taken together, these standing stone arches and historic records prove why ${title} still matters today.\n\nCareful public planning protects shared history. Steady maintenance preserves real civic value for guests.`,imageId:null,caption:'',evidenceIds:['P4']}
    ],
    glossary:[]
   },
   'C1-C2':{
    headline:`How ${title} Guides Urban Heritage`,
    pages:[
     {text:`Before modern heritage agencies cataloged ${title}, civic engineers set pale limestone walls and sturdy timber beams.\n\nHidden drains crafted a rare architectural anchor on a bare hill above the whole town.`,imageId:'IMG_0',caption:`Historic view of ${title}`,evidenceIds:['P1']},
     {text:`Nineteenth-century town archives reveal how ${title} fostered regional trade by hosting spring merchants.\n\nCivic assemblies met beside them to set formal institutional norms for markets across the broad valley.`,imageId:null,caption:'',evidenceIds:['P2']},
     {text:`During a later architectural boom, senior designers erected vaulted stone arches, cast bronze gates, and shaded colonnades.\n\nShaded walks tempered summer heat while skilled artisans carved fine reliefs on the north wall.`,imageId:null,caption:'',evidenceIds:['P3']},
     {text:`Faced with escalating wear, heritage teams began rigorous quantitative monitoring at ${title}.\n\nSpecialists tracked damp air, heavy rain, and stone wear as local municipal archives digitized fragile old manuscripts.`,imageId:null,caption:'',evidenceIds:['P4']},
     {text:`Viewed in a broad institutional frame, the long endurance of ${title} exemplifies resilient civic architecture.\n\nSuch landmarks rely on both bold original engineering and sustained scientific stewardship by local towns.`,imageId:null,caption:'',evidenceIds:['P4']}
    ],
    glossary:[]
   }
  }
 }
}

function makeSeedStory({title,pageId,topic,slug,readerLayoutVersion=undefined,editorialProfile=undefined}){
 const source=makeMockSource(title,pageId)
 const media=makeMockLeadMedia(source)
 const trimmed=trimWikipediaEvidence(source,{targetMinWords:50,targetMaxWords:1500})
 const draft=makeLoreV1EditorialDraft(title,'Original')
 const assigned=assignBatchPhotos(draft.variants,{source,articlePhotos:media.photos,evidence:trimmed.evidence})
 assert.equal(assigned.ok,true)
 return makeWikiStory({
  source,
  topic,
  draft:{
   variants:assigned.levelVariants,
   ...(readerLayoutVersion?{readerLayoutVersion}:{}),
   ...(editorialProfile?{editorialProfile}:{}),
   ...(slug?{slug}:{})
  },
  photos:assigned.photos,
  evidence:trimmed.evidence,
  now:new Date('2026-10-01T00:00:00.000Z')
 })
}

test('selectOutdatedWikiStories selects legacy + old v3 by default, legacy-only when includeOldV3=false, and skips lore-v1',async()=>{
 assert.equal(CURRENT_EDITORIAL_PROFILE,'lore-v1')
 assert.equal(EDITORIAL_PROFILE_LORE_V1,'lore-v1')

 const sample=[
  {id:'saga-wiki:1',sourcePageId:1,title:'Legacy 1'},
  {id:'saga-wiki:2',sourcePageId:2,title:'Legacy 2',readerLayoutVersion:2},
  {id:'saga-wiki:3',sourcePageId:3,title:'Old v3',readerLayoutVersion:3},
  {id:'saga-wiki:4',sourcePageId:4,title:'Upgraded v3',readerLayoutVersion:3,editorialProfile:'lore-v1'}
 ]

 assert.deepEqual(
  selectOutdatedWikiStories(sample,{includeOldV3:true}).map(s=>s.sourcePageId),
  [1,2,3]
 )
 assert.deepEqual(
  selectOutdatedWikiStories(sample,{includeOldV3:false}).map(s=>s.sourcePageId),
  [1,2]
 )
 assert.deepEqual(
  selectOutdatedWikiStories(sample).map(s=>s.sourcePageId),
  [1,2,3]
 )

 // Verify against live repository catalog (read-only): 44 outdated with old v3, 42 legacy-only
 const repoCatalog=await readWikiCatalog(REPO_ROOT)
 const withOldV3=selectOutdatedWikiStories(repoCatalog.stories,{includeOldV3:true})
 const legacyOnly=selectOutdatedWikiStories(repoCatalog.stories,{includeOldV3:false})
 assert.ok(withOldV3.length>=legacyOnly.length)
 assert.equal(withOldV3.length-legacyOnly.length,repoCatalog.stories.filter(s=>s.readerLayoutVersion===3&&s.editorialProfile!=='lore-v1').length)
})

test('parseArgs handles --rewrite-outdated, --limit, and --include-old-v3 flags',()=>{
 const a=parseArgs(['--rewrite-outdated','--limit=3'])
 assert.equal(a.rewriteOutdated,true)
 assert.equal(a.regenerateExisting,true)
 assert.equal(a.editorialRhythm,true)
 assert.equal(a.maxArticles,3)
 assert.equal(a.includeOldV3,true)

 const b=parseArgs(['--rewrite-outdated','--limit=10','--include-old-v3=false'])
 assert.equal(b.maxArticles,10)
 assert.equal(b.includeOldV3,false)

 const c=parseArgs(['--rewrite-outdated','--no-include-old-v3'])
 assert.equal(c.includeOldV3,false)
})

test('rewrite-outdated preserves id/slug on success, leaves failed stories untouched, checkpoints incrementally, and resumes cleanly',async()=>{
 const tmpDir=await fs.mkdtemp(path.join(os.tmpdir(),'saga-rewrite-outdated-'))
 try{
  const seedStories=[
   makeSeedStory({title:'Stone Bridge',pageId:101,topic:'History & Geography',slug:'stone-bridge-legacy'}),
   makeSeedStory({title:'Ancient Harbor',pageId:102,topic:'Environment',slug:'ancient-harbor-legacy'}),
   makeSeedStory({title:'Medieval Charter',pageId:103,topic:'Politics',slug:'medieval-charter-v3',readerLayoutVersion:3}),
   makeSeedStory({title:'Modern Observatory',pageId:104,topic:'Science & Technology',slug:'modern-observatory-v1',readerLayoutVersion:3,editorialProfile:'lore-v1'})
  ]
  await appendWikiStories(tmpDir,seedStories,{now:new Date('2026-10-01T00:00:00.000Z')})

  const beforeCatalog=await readWikiCatalog(tmpDir)
  const originalStoneBridge=structuredClone(beforeCatalog.stories.find(s=>s.sourcePageId===101))
  const originalHarbor=structuredClone(beforeCatalog.stories.find(s=>s.sourcePageId===102))
  const originalCharter=structuredClone(beforeCatalog.stories.find(s=>s.sourcePageId===103))
  const originalObservatory=structuredClone(beforeCatalog.stories.find(s=>s.sourcePageId===104))

  const sourcesByTitle=new Map([
   ['Stone Bridge',makeMockSource('Stone Bridge',101)],
   ['Ancient Harbor',makeMockSource('Ancient Harbor',102)],
   ['Medieval Charter',makeMockSource('Medieval Charter',103)],
   ['Modern Observatory',makeMockSource('Modern Observatory',104)]
  ])

  const fakeMeter={
   budgets:Object.fromEntries(['A1-A2','B1-B2','C1-C2'].map(l=>[l,{
    cover:{target:280,targetWords:45,min:220,max:340},
    photo:{target:280,targetWords:45,min:220,max:340},
    text:{target:490,targetWords:78,min:420,max:560}
   }])),
   async audit(){return []}
  }

  const outputFile=path.join(tmpDir,'github_output.txt')
  const summaryFile=path.join(tmpDir,'github_summary.md')
  const attemptedRun1=[]
  let failStoneBridge=true

  const mockGemini=async prompt=>{
   const titleMatch=[...sourcesByTitle.keys()].find(t=>prompt.includes(t))
   attemptedRun1.push(titleMatch)
   if(titleMatch==='Stone Bridge'&&failStoneBridge){
    // Return structurally valid 4-page draft that fails Quality Gate (4 paragraphs on text-only page)
    const bad=makeLoreV1EditorialDraft(titleMatch,'Bad')
    bad.variants['A1-A2'].pages[1].text='First paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n\nFourth paragraph exceeds the 1-3 paragraph cap.'
    return {draft:bad,usage:null}
   }
   return {draft:makeLoreV1EditorialDraft(titleMatch,'Rewritten'),usage:null}
  }

  // Run 1: limit=2, includeOldV3=true -> Stone Bridge fails Quality Gate, Harbor + Charter succeed, Observatory skipped!
  const run1=await runPublishWikiBatch({
   root:tmpDir,
   rewriteOutdated:true,
   includeOldV3:true,
   maxArticles:2,
   editorialMeter:fakeMeter,
   apiKey:'test-key',
   delayMs:0,
   renderGateFn:async()=>({ok:true}),
   githubOutputFile:outputFile,
   githubStepSummaryFile:summaryFile,
   fetchPageImpl:async title=>sourcesByTitle.get(title),
   collectPhotosImpl:async source=>makeMockLeadMedia(source),
   callGeminiImpl:mockGemini
  })

  assert.equal(run1.rewriteOutdated,true)
  assert.equal(run1.rewrittenCount,2)
  assert.equal(run1.regeneratedCount,2)
  assert.equal(run1.failedCount,1)
  assert.equal(run1.skippedQualityCount,1)
  assert.equal(run1.initialOutdatedCount,3)
  assert.equal(run1.remainingOutdatedCount,1)
  assert.equal(run1.hasValidChanges,true)
  assert.equal(run1.stopReason,'completed')
  assert.equal(REWRITE_MAX_REPAIR_ROUNDS,2)
  assert.equal(attemptedRun1.filter(t=>t==='Stone Bridge').length,1+REWRITE_MAX_REPAIR_ROUNDS,'Stubborn failing story must stop after 2 repair rounds (1 initial + 2 repairs)')
  assert.ok(!attemptedRun1.includes('Modern Observatory'),'Already lore-v1 story must be skipped')

  const afterRun1=await readWikiCatalog(tmpDir)
  assert.equal(afterRun1.stories.length,4)
  // Failed story MUST remain completely untouched!
  assert.deepEqual(afterRun1.stories.find(s=>s.sourcePageId===101),originalStoneBridge)
  // Already lore-v1 story MUST remain untouched!
  assert.deepEqual(afterRun1.stories.find(s=>s.sourcePageId===104),originalObservatory)

  // Succeeded legacy + old v3 stories preserve id, slug, category, publishedAt and gain editorialProfile: 'lore-v1'
  const updatedHarbor=afterRun1.stories.find(s=>s.sourcePageId===102)
  assert.equal(updatedHarbor.id,originalHarbor.id)
  assert.equal(updatedHarbor.slug,'ancient-harbor-legacy')
  assert.equal(updatedHarbor.category,originalHarbor.category)
  assert.equal(updatedHarbor.publishedAt,originalHarbor.publishedAt)
  assert.equal(updatedHarbor.readerLayoutVersion,3)
  assert.equal(updatedHarbor.editorialProfile,'lore-v1')
  assert.ok(updatedHarbor.regeneratedAt)
  assert.match(updatedHarbor.levelVariants['A1-A2'].pages[0].text,/rewritten story/i)

  const updatedCharter=afterRun1.stories.find(s=>s.sourcePageId===103)
  assert.equal(updatedCharter.id,originalCharter.id)
  assert.equal(updatedCharter.slug,'medieval-charter-v3')
  assert.equal(updatedCharter.editorialProfile,'lore-v1')
  assert.equal(updatedCharter.readerLayoutVersion,3)

  // Catalog integrity check passes
  const releaseCheck=await verifyWikiRelease(tmpDir)
  assert.equal(releaseCheck.total,4)
  assert.equal(releaseCheck.ready,true)

  // GitHub outputs & step summary contain clear counts
  const ghOut=await fs.readFile(outputFile,'utf8')
  assert.match(ghOut,/rewritten_count=2/)
  assert.match(ghOut,/failed_count=1/)
  assert.match(ghOut,/remaining_outdated_count=1/)
  const ghSummary=await fs.readFile(summaryFile,'utf8')
  assert.match(ghSummary,/SAGA Rewrite Old Articles Summary/)
  assert.match(ghSummary,/Remaining Outdated Articles/)

  // Run 2: automatic resume — only Stone Bridge remains outdated; now let it succeed
  failStoneBridge=false
  const attemptedRun2=[]
  const run2=await runPublishWikiBatch({
   root:tmpDir,
   rewriteOutdated:true,
   includeOldV3:true,
   maxArticles:3,
   editorialMeter:fakeMeter,
   apiKey:'test-key',
   delayMs:0,
   renderGateFn:async()=>({ok:true}),
   fetchPageImpl:async title=>sourcesByTitle.get(title),
   collectPhotosImpl:async source=>makeMockLeadMedia(source),
   callGeminiImpl:async prompt=>{
    const titleMatch=[...sourcesByTitle.keys()].find(t=>prompt.includes(t))
    attemptedRun2.push(titleMatch)
    return {draft:makeLoreV1EditorialDraft(titleMatch,'Resumed'),usage:null}
   }
  })

  assert.deepEqual(attemptedRun2,['Stone Bridge'])
  assert.equal(run2.rewrittenCount,1)
  assert.equal(run2.failedCount,0)
  assert.equal(run2.initialOutdatedCount,1)
  assert.equal(run2.remainingOutdatedCount,0)
  const afterRun2=await readWikiCatalog(tmpDir)
  const updatedBridge=afterRun2.stories.find(s=>s.sourcePageId===101)
  assert.equal(updatedBridge.id,originalStoneBridge.id)
  assert.equal(updatedBridge.slug,'stone-bridge-legacy')
  assert.equal(updatedBridge.editorialProfile,'lore-v1')

  // Run 3: 0 outdated remaining -> exits cleanly without calling Gemini or modifying catalog
  let run3Calls=0
  const run3=await runPublishWikiBatch({
   root:tmpDir,
   rewriteOutdated:true,
   includeOldV3:true,
   maxArticles:3,
   editorialMeter:fakeMeter,
   apiKey:'test-key',
   delayMs:0,
   renderGateFn:async()=>({ok:true}),
   fetchPageImpl:async title=>sourcesByTitle.get(title),
   collectPhotosImpl:async source=>makeMockLeadMedia(source),
   callGeminiImpl:async()=>{run3Calls++;return {draft:makeLoreV1EditorialDraft('Never','Never'),usage:null}}
  })
  assert.equal(run3Calls,0)
  assert.equal(run3.rewrittenCount,0)
  assert.equal(run3.remainingOutdatedCount,0)
  assert.equal(run3.hasValidChanges,false)
  assert.equal(run3.stopReason,'no_eligible_candidates')
 }finally{
  await fs.rm(tmpDir,{recursive:true,force:true})
 }
})

test('SAGA Rewrite Old Articles GitHub Action workflow is manual-only with required inputs and safety guards',async()=>{
 const workflowPath=path.join(REPO_ROOT,'.github','workflows','saga-rewrite-old-articles.yml')
 const yaml=await fs.readFile(workflowPath,'utf8')
 assert.match(yaml,/^name:\s*SAGA Rewrite Old Articles$/m)
 assert.match(yaml,/workflow_dispatch:/)
 assert.doesNotMatch(yaml,/^\s*schedule:/m)
 assert.match(yaml,/limit:[\s\S]*default:\s*'3'/)
 assert.match(yaml,/include_old_v3:[\s\S]*default:\s*true/)
 assert.match(yaml,/--rewrite-outdated/)
 assert.match(yaml,/npm run build/)
 assert.match(yaml,/GITHUB_STEP_SUMMARY/)
 assert.match(yaml,/rewritten_count != '0'/)
})

test('Gemini generationConfig raises maxOutputTokens, caps thinkingBudget on Gemini 2.5/3.x, and escalates cleanly on MAX_TOKENS',async()=>{
 assert.ok(FULL_GENERATION_MAX_OUTPUT_TOKENS>=16384)
 assert.ok(REPAIR_MAX_OUTPUT_TOKENS>=8192)
 assert.ok(MAX_TOKENS_RETRY_OUTPUT_TOKENS>=32768)

 const flashCfg=buildGeminiGenerationConfig('gemini-3.5-flash-lite')
 assert.equal(flashCfg.maxOutputTokens,FULL_GENERATION_MAX_OUTPUT_TOKENS)
 assert.deepEqual(flashCfg.thinkingConfig,{thinkingBudget:DEFAULT_THINKING_BUDGET})
 assert.equal(flashCfg.temperature,0.35)

 const g36Cfg=buildGeminiGenerationConfig('gemini-3.6-flash',{schema:{type:'object',properties:{assessment:{type:'object'},repairs:{type:'array'}}}})
 assert.equal(g36Cfg.maxOutputTokens,FULL_GENERATION_MAX_OUTPUT_TOKENS)
 assert.deepEqual(g36Cfg.thinkingConfig,{thinkingBudget:DEFAULT_THINKING_BUDGET})

 const gen4Cfg=buildGeminiGenerationConfig('gemini-4-hydrogen')
 assert.equal(gen4Cfg.maxOutputTokens,FULL_GENERATION_MAX_OUTPUT_TOKENS)
 assert.deepEqual(gen4Cfg.thinkingConfig,{thinkingLevel:'LOW'})

 // callGeminiFlashLite gracefully degrades if a model rejects thinkingBudget with HTTP 400
 const seenThinking=[]
 const res=await callGeminiFlashLite('test prompt',{
  apiKey:'test-key',
  model:'gemini-3.5-flash-lite',
  fetchImpl:async(_url,init)=>{
   const body=JSON.parse(init.body)
   seenThinking.push(body.generationConfig.thinkingConfig||null)
   if(seenThinking.length===1){
    return new Response(JSON.stringify({error:{code:400,status:'INVALID_ARGUMENT',message:'thinking_budget is not supported for this model'}}),{status:400})
   }
   return new Response(JSON.stringify({candidates:[{finishReason:'STOP',content:{parts:[{text:'{"ok":true}'}]}}]}),{status:200})
  }
 })
 assert.deepEqual(res.draft,{ok:true})
 assert.deepEqual(seenThinking,[{thinkingBudget:DEFAULT_THINKING_BUDGET},{thinkingLevel:'LOW'}])

 // callGeminiWithFailover escalates maxOutputTokens and disables thinking on MAX_TOKENS retry instead of repeating the same cap
 const state={keys:[{label:'GEMINI_API_KEY',key:'k1'}],activeIndex:0,exhaustedKeys:new Set()}
 const callOpts=[]
 const escalated=await callGeminiWithFailover('prompt',state,{
  model:'gemini-3.5-flash-lite',
  fallbackModels:['gemini-3.1-flash-lite'],
  waitImpl:async()=>{},
  callGeminiImpl:async(_prompt,opts)=>{
   callOpts.push({model:opts.model,maxOutputTokens:opts.maxOutputTokens||null,thinkingConfigOverride:opts.thinkingConfigOverride||null})
   if(callOpts.length===1){
    throw new GeminiMalformedResponseError('Gemini returned invalid story JSON (finish=MAX_TOKENS, chars=1270)',{finishReason:'MAX_TOKENS',chars:1270})
   }
   return {draft:{ok:true},usage:null}
  }
 })
 assert.deepEqual(escalated.draft,{ok:true})
 assert.equal(callOpts.length,2)
 assert.equal(callOpts[0].maxOutputTokens,null)
 assert.ok(callOpts[1].maxOutputTokens>=MAX_TOKENS_RETRY_OUTPUT_TOKENS)
 assert.deepEqual(callOpts[1].thinkingConfigOverride,{thinkingBudget:0})
})

test('classifyQualityErrorBucket categorizes all Step 2 rules explicitly (never other) and repair prompts align with Step 2 rules',()=>{
 const cases=[
  ['A1-A2 page 2 (text-only): requires 1-3 paragraphs (got 4)','paragraph_count'],
  ['A1-A2 page 3 (text-only): too few rendered lines (390x844 4L); requires at least 5 rendered lines.','rendered_lines'],
  ['A1-A2 page 1 (cover): overflow — current 350 chars / 60 words; measured 375x667 104% (312/300 px, overflow 12px, 5L); rewrite to approximately 275 chars','overflow'],
  ['A1-A2 page 2 (photo): utilization too high — current 340 chars / 58 words; measured 390x844 96% (288/300 px, 5L); rewrite to approximately 275 chars','utilization_high'],
  ['B1-B2 page 4 (text-only): utilization too low — current 210 chars / 34 words; measured 390x844 31% (93/300 px, 5L); rewrite to approximately 460 chars','utilization_low'],
  ['B1-B2 page 4 (text-only): same-type visual imbalance at 390x844, body fill 61%; target 72%.','imbalance'],
  ['A1-A2: page count must be between 4 and 8 (got 9)','page_count'],
  ['A1-A2 page 1 (photo): editorial card body 150 characters; requires 220-340 characters of source-grounded prose','editorial_card_bounds'],
  ['CEFR descriptor review: A1-A2: final descriptor assessment is not a confident pass across all six dimensions','cefr_descriptor_review']
 ]
 for(const [msg,expected] of cases){
  assert.equal(classifyQualityErrorBucket(msg),expected,`Failed bucket for: ${msg}`)
 }

 // Verify Step 2 repair prompts instruct fixing paragraph counts & rendered lines without contradicting themselves
 const source=makeMockSource('Stone Bridge',101)
 const trimmed=trimWikipediaEvidence(source,{targetMinWords:50,targetMaxWords:1500})
 const draft=makeLoreV1EditorialDraft('Stone Bridge','Check')
 const quality={
  ok:false,
  errors:[
   'A1-A2 page 2 (text-only): requires 1-3 paragraphs (got 4)',
   'A1-A2 page 3 (text-only): too few rendered lines (390x844 4L); requires at least 5 rendered lines.'
  ]
 }
 const targeted=buildTargetedRepairPrompt(source,'History & Geography',trimmed.evidence,draft,quality,[],null,{editorialRhythm:true})
 assert.match(targeted,/"requiredParagraphs":"1-3"/)
 assert.match(targeted,/"minRenderedLines":5/)
 assert.match(targeted,/merge excess paragraphs/)
 assert.doesNotMatch(targeted,/Preserve each level's page count, image placement, planned focus, paragraph boundaries/)

 const cefrReview=buildCEFRReviewRepairPrompt(source,'History & Geography',trimmed.evidence,draft,quality,{editorialRhythm:true})
 assert.match(cefrReview,/1–3 natural paragraphs/)
 assert.match(cefrReview,/at least 5 rendered lines/)
 assert.match(cefrReview,/35%–94%/)
})

test('rewrite-outdated repair cap allows success on round 2 and skips stubborn stories cleanly after 2 repairs',async()=>{
 const tmpDir=await fs.mkdtemp(path.join(os.tmpdir(),'saga-rewrite-repair-cap-'))
 try{
  const seedStories=[
   makeSeedStory({title:'Stone Bridge',pageId:201,topic:'History & Geography',slug:'stone-bridge-cap'}),
   makeSeedStory({title:'Ancient Harbor',pageId:202,topic:'Environment',slug:'ancient-harbor-cap'})
  ]
  await appendWikiStories(tmpDir,seedStories,{now:new Date('2026-10-01T00:00:00.000Z')})

  const beforeCatalog=await readWikiCatalog(tmpDir)
  const originalBridge=structuredClone(beforeCatalog.stories.find(s=>s.sourcePageId===201))
  const sourcesByTitle=new Map([
   ['Stone Bridge',makeMockSource('Stone Bridge',201)],
   ['Ancient Harbor',makeMockSource('Ancient Harbor',202)]
  ])
  const fakeMeter={
   budgets:Object.fromEntries(['A1-A2','B1-B2','C1-C2'].map(l=>[l,{
    cover:{target:280,targetWords:45,min:220,max:340},
    photo:{target:280,targetWords:45,min:220,max:340},
    text:{target:490,targetWords:78,min:420,max:560}
   }])),
   async audit(){return []}
  }

  const callsPerTitle={ 'Stone Bridge':0, 'Ancient Harbor':0 }
  const res=await runPublishWikiBatch({
   root:tmpDir,
   rewriteOutdated:true,
   maxArticles:2,
   editorialMeter:fakeMeter,
   apiKey:'test-key',
   delayMs:0,
   renderGateFn:async()=>({ok:true}),
   fetchPageImpl:async title=>sourcesByTitle.get(title),
   collectPhotosImpl:async source=>makeMockLeadMedia(source),
   callGeminiImpl:async prompt=>{
    const titleMatch=[...sourcesByTitle.keys()].find(t=>prompt.includes(t))
    callsPerTitle[titleMatch]++
    if(titleMatch==='Stone Bridge'){
     // Always fails Quality Gate -> must stop at 1 initial + 2 repairs = 3 calls
     const bad=makeLoreV1EditorialDraft(titleMatch,'AlwaysBad')
     bad.variants['A1-A2'].pages[0].text='One.\n\nTwo.\n\nThree.'
     return {draft:bad,usage:null}
    }
    if(titleMatch==='Ancient Harbor'&&callsPerTitle[titleMatch]<=2){
     // Fails initial + repair round 1, then passes on repair round 2 (call #3)
     const bad=makeLoreV1EditorialDraft(titleMatch,'NeedsTwoRepairs')
     bad.variants['A1-A2'].pages[0].text='One.\n\nTwo.\n\nThree.'
     return {draft:bad,usage:null}
    }
    return {draft:makeLoreV1EditorialDraft(titleMatch,'FixedOnRound2'),usage:null}
   }
  })

  assert.equal(callsPerTitle['Stone Bridge'],3,'Stubborn story stops after 2 repair rounds')
  assert.equal(callsPerTitle['Ancient Harbor'],3,'Recovering story succeeds on repair round 2')
  assert.equal(res.rewrittenCount,1)
  assert.equal(res.skippedQualityCount,1)
  const afterCatalog=await readWikiCatalog(tmpDir)
  assert.deepEqual(afterCatalog.stories.find(s=>s.sourcePageId===201),originalBridge)
  assert.equal(afterCatalog.stories.find(s=>s.sourcePageId===202).editorialProfile,'lore-v1')
 }finally{
  await fs.rm(tmpDir,{recursive:true,force:true})
 }
})

test('selectOutdatedWikiStories automatically queues under-length, over-imaged, and CEFR-failing articles worst-first and auto-wiki-publish uses it',async()=>{
 assert.deepEqual(ARTICLE_MIN_WORDS,{'A1-A2':140,'B1-B2':140,'C1-C2':140})
 assert.deepEqual(PAGE_MIN_WORDS,{photo:28,text:28})
 assert.equal(MAX_ARTICLE_IMAGES,3)
 assert.equal(MAX_ARTICLE_PHOTOS,3)

 assert.equal(classifyQualityErrorBucket('C1-C2: total article word count too short (142 words; requires at least 190 words)'), 'article_word_floor')
 assert.equal(classifyQualityErrorBucket('A1-A2: too many images (4; maximum is 3 images per article)'), 'image_cap')

 // Verify against a deterministic synthetic catalog (independent of production catalog size)
 const synthLegacyV2=makeSeedStory({title:'Synth Legacy V2',pageId:901,topic:'History & Geography',slug:'synth-legacy-v2',editorialProfile:CURRENT_EDITORIAL_PROFILE,readerLayoutVersion:3})
 synthLegacyV2.editorialProfile='lore-cards-v2'
 synthLegacyV2.readerLayoutVersion=4
 const synthUnderlengthV1=makeSeedStory({title:'Synth Short V1',pageId:902,topic:'History & Geography',slug:'synth-short-v1',editorialProfile:CURRENT_EDITORIAL_PROFILE,readerLayoutVersion:3})
 synthUnderlengthV1.levelVariants['A1-A2'].pages=synthUnderlengthV1.levelVariants['A1-A2'].pages.slice(0,1)
 synthUnderlengthV1.levelVariants['A1-A2'].pages[0].text='Short story text only.'
 const synthValidV3=makeSeedStory({title:'Synth Valid V3',pageId:903,topic:'History & Geography',slug:'synth-valid-v3',editorialProfile:CURRENT_EDITORIAL_PROFILE,readerLayoutVersion:3})
 synthValidV3.editorialProfile='lore-cards-v3'
 synthValidV3.readerLayoutVersion=4
 for(const lvl of ['A1-A2','B1-B2','C1-C2']){
  synthValidV3.levelVariants[lvl].headline=lvl==='A1-A2'?'How People Built Early Towns':lvl==='B1-B2'?'How Early Towns Managed Clean Water':'Hydraulic Engineering in Ancient Cities'
  synthValidV3.levelVariants[lvl].pages=Array.from({length:5},(_,pIdx)=>({
   text:lvl==='A1-A2'
    ?'Long ago, people lived near big rivers. They grew fresh food on small farms. Every morning, families walked to the market. They shared clean water and simple tools. Life was hard, but neighbors helped each other stay safe.'
    :lvl==='B1-B2'
     ?'Across generations, local communities developed practical methods to store rainwater and repair stone bridges. Workers organized seasonal harvests across nearby valleys, while town leaders protected shared wells from seasonal pollution.'
     :'Architectural historians frequently emphasize how municipal aqueducts stabilized agrarian surpluses across arid provinces. Calibrated sluice gates regulated seasonal distribution, mitigating catastrophic droughts during demographic expansion.',
   caption:`Valid caption ${pIdx+1}`,
   ...(pIdx===0?{image:'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a0/Test.jpg/800px-Test.jpg',imageProvenance:{credit:'Author',license:'CC BY-SA 4.0',originType:'wikipedia-embedded'}}:{}),
  }))
 }
 const synthQueued=selectOutdatedWikiStories([synthLegacyV2,synthUnderlengthV1,synthValidV3])
 assert.deepEqual(synthQueued.map(s=>s.sourcePageId).sort((a,b)=>a-b),[901,902],'Synthetic catalog must queue outdated v2/v1 and skip valid lore-cards-v3')

 // Verify against live repository catalog (read-only): queues every story needing enrichment while skipping valid lore-cards-v3 stories
 const repoCatalog=await readWikiCatalog(REPO_ROOT)
 const queued=selectOutdatedWikiStories(repoCatalog.stories)
 const expectedOutdated=repoCatalog.stories.filter(s=>assessStoryEnrichmentNeed(s,{includeOldV3:true}).needsEnrichment)
 const outdatedCount=repoCatalog.stories.filter(s=>s.editorialProfile!==CURRENT_EDITORIAL_PROFILE&&s.editorialProfile!=='lore-cards-v3').length
 assert.equal(queued.length,expectedOutdated.length,`Expected all ${expectedOutdated.length} outdated catalog stories in queue, got ${queued.length}`)
 assert.ok(queued.length>=outdatedCount,`Expected queued count >= outdated count (queued=${queued.length}, outdated=${outdatedCount})`)
 // Worst offenders (e.g. legacy v2 and CEFR-failing articles) must appear before CEFR-passing under-length articles
 const firstNonLegacyIdx=queued.findIndex(s=>s.editorialProfile===CURRENT_EDITORIAL_PROFILE)
 const hasCefrFailingLegacy=repoCatalog.stories.some(s=>s.editorialProfile===CURRENT_EDITORIAL_PROFILE&&!assessStoryEnrichmentNeed(s).cefrOk)
 if(firstNonLegacyIdx>=0&&hasCefrFailingLegacy){
  const firstNonLegacyCheck=assessStoryEnrichmentNeed(queued[firstNonLegacyIdx])
  assert.equal(firstNonLegacyCheck.cefrOk,false,'CEFR-failing lore-v1 stories must be prioritized ahead of CEFR-passing under-length stories')
 }

 // assignBatchPhotos enforces MAX_ARTICLE_PHOTOS (3) even when 5 verified photos are requested
 const src=makeMockSource('Five Photo Bridge',301)
 const trimmed=trimWikipediaEvidence(src,{targetMinWords:50,targetMaxWords:1500})
 const photos=Array.from({length:5},(_,i)=>{
  const fileTitle=`File:Bridge_Photo_${i}.jpg`
  const infoPage={
   title:fileTitle,
   imageinfo:[{
    mime:'image/jpeg',width:1280,height:850,
    thumburl:`https://upload.wikimedia.org/wikipedia/commons/thumb/a/a${i}/Bridge_Photo_${i}.jpg/960px-photo.jpg`,
    descriptionurl:`https://commons.wikimedia.org/wiki/File:Bridge_Photo_${i}.jpg`,
    extmetadata:{
     LicenseShortName:{value:'CC BY-SA 4.0'},
     LicenseUrl:{value:'https://creativecommons.org/licenses/by-sa/4.0/'},
     Artist:{value:'Jane Photographer'},
     ImageDescription:{value:`Stone Bridge view ${i}`},
     Restrictions:{value:''},NonFree:{value:''},Categories:{value:'Photographs'}
    }
   }]
  }
  const verified=verifyRealPhoto(
   {fileTitle,caption:`Stone Bridge view ${i}`,sectionIndex:i===0?0:1,sectionHeading:i===0?'Lead':'Architecture',position:i,isInfobox:i===0},
   infoPage,
   {sourceUrl:src.sourceUrl,sourceRevisionUrl:src.sourceRevisionUrl,originType:'wikipedia-embedded'}
  )
  return {...verified.photo,imageId:`IMG_${i}`}
 })
 const draft=makeLoreV1EditorialDraft('Five Photo Bridge','Cap')
 for(const lvl of ['A1-A2','B1-B2','C1-C2']){
  draft.variants[lvl].pages.forEach((p,idx)=>{
   p.imageId=`IMG_${idx}`
   p.caption=`Historic bridge view ${idx}`
  })
 }
 const assigned=assignBatchPhotos(draft.variants,{source:src,articlePhotos:photos,evidence:trimmed.evidence})
 assert.equal(assigned.ok,true)
 assert.ok(assigned.photos.length<=MAX_ARTICLE_PHOTOS,`Expected at most ${MAX_ARTICLE_PHOTOS} photos, got ${assigned.photos.length}`)

 // Verify auto-wiki-publish.yml focuses 100% on new articles (06 UTC regenerate slot removed)
 const autoYml=await fs.readFile(path.join(REPO_ROOT,'.github','workflows','auto-wiki-publish.yml'),'utf8')
 assert.doesNotMatch(autoYml,/--regenerate-existing/)
 assert.match(autoYml,/node scripts\/publish_wiki_batch\.mjs/)
})

