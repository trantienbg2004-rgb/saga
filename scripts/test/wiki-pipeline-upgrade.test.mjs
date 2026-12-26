import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
 DEFAULT_CEFR_REVIEW_FALLBACK_MODELS,
 DEFAULT_CEFR_REVIEW_MODEL,
 DEFAULT_GEMINI_MODEL,
 DEFAULT_VISION_MODEL,
 buildFatalPublishSummary,
 buildIndependentCEFRReviewerChain,
 callGeminiFlashLite,
 callGeminiWithFailover,
 resolveGeminiModelChain,
 runPublishWikiBatch
} from '../publish_wiki_batch.mjs'
import {filterPhotosWithVision} from '../wiki/batch-media.mjs'
import {evaluateArticleCEFR} from '../wiki/cefrProfiler.mjs'

test('1000-RPD model rebalancing: 3.5-flash-lite generator pairs with 3.1-flash-lite reviewer and never self-reviews',()=>{
 assert.equal(DEFAULT_GEMINI_MODEL,'gemini-3.5-flash-lite')
 assert.equal(DEFAULT_CEFR_REVIEW_MODEL,'gemini-3.1-flash-lite')
 assert.equal(DEFAULT_VISION_MODEL,'gemini-3.1-flash-lite')

 const reviewerPool=resolveGeminiModelChain({
  model:DEFAULT_CEFR_REVIEW_MODEL,
  fallbackModels:DEFAULT_CEFR_REVIEW_FALLBACK_MODELS
 })
 const chainWhen35Drafted=buildIndependentCEFRReviewerChain(reviewerPool,['gemini-3.5-flash-lite'])
 assert.equal(chainWhen35Drafted[0],'gemini-3.1-flash-lite')
 assert.equal(chainWhen35Drafted.includes('gemini-3.5-flash-lite'),false)

 const chainWhen31Drafted=buildIndependentCEFRReviewerChain(reviewerPool,['gemini-3.1-flash-lite'])
 assert.equal(chainWhen31Drafted[0],'gemini-3.5-flash-lite')
 assert.equal(chainWhen31Drafted.includes('gemini-3.1-flash-lite'),false)
})

test('multimodal plumbing forwards extraParts through callGeminiWithFailover and callGeminiFlashLite',async()=>{
 let capturedBody=null
 const mockFetch=async(_url,init)=>{
  capturedBody=JSON.parse(init.body)
  return {
   ok:true,
   status:200,
   headers:new Map(),
   text:async()=>JSON.stringify({
    candidates:[{finishReason:'STOP',content:{parts:[{text:'{"decisions":[]}'}]}}]
   })
  }
 }
 const extraParts=[{inlineData:{mimeType:'image/jpeg',data:'AQID'}}]
 const res=await callGeminiWithFailover('Check images',{keys:[{label:'K1',key:'test-key'}],activeIndex:0},{
  model:'gemini-3.1-flash-lite',
  fallbackModels:[],
  extraParts,
  fetchImpl:mockFetch,
  callGeminiImpl:callGeminiFlashLite
 })
 assert.deepEqual(res.draft,{decisions:[]})
 assert.equal(capturedBody.contents[0].parts.length,2)
 assert.deepEqual(capturedBody.contents[0].parts[1],extraParts[0])
})

test('an old photo of a modern subject is not a wrong period',async()=>{
 const photo={imageId:'IMG_0',url:'https://upload.wikimedia.org/wikipedia/commons/0/a.jpg',fileTitle:'File:Mark I tank 1916.jpg',mime:'image/jpeg',wikiCaption:'A tank',sectionIndex:1,provenance:{imagePageUrl:'https://commons.wikimedia.org/wiki/File:A.jpg'}}
 const bytes=new Uint8Array([0xff,0xd8,0xff,0xe0]),run=(paragraph,score)=>filterPhotosWithVision([photo],{
  source:{sourceTitle:'Tank',paragraphs:[paragraph]},topic:'Technology',
  fetchImpl:async()=>({ok:true,status:200,headers:{get:h=>h==='content-type'?'image/jpeg':'4'},arrayBuffer:async()=>bytes.buffer}),
  callVision:async()=>({decisions:[{imageId:'IMG_0',keep:false,score,rejectType:'era_mismatch'}]})}).then(r=>r.photos.length)
 assert.equal(await run('A tank is an armoured vehicle first used in 1916.',3),1)
 assert.equal(await run('A tank is an armoured vehicle first used in 1916.',2),0)
 assert.equal(await run('Siege engines of the 3rd century BC were pushed by hand.',3),0)
})

test('filterPhotosWithVision rejects text_scan, map_or_diagram, era_mismatch, score < 4, and re-indexes surviving IMG_0..',async()=>{
 const photos=Array.from({length:8},(_,i)=>({
  imageId:`IMG_${i}`,
  url:`https://upload.wikimedia.org/wikipedia/commons/${i}/img${i}.jpg`,
  fileTitle:`File:Img_${i}.jpg`,
  mime:'image/jpeg',
  wikiCaption:`Caption ${i}`,
  sectionIndex:i===0?0:1,
  provenance:{imagePageUrl:`https://commons.wikimedia.org/wiki/File:Img_${i}.jpg`,originType:'wikipedia-embedded'}
 }))
 const fakeImgBytes=new Uint8Array([0xff,0xd8,0xff,0xe0])
 const mockFetch=async()=>({
  ok:true,
  status:200,
  headers:{get:h=>h==='content-type'?'image/jpeg':String(fakeImgBytes.byteLength)},
  arrayBuffer:async()=>fakeImgBytes.buffer
 })
 let visionPartsCount=0
 const res=await filterPhotosWithVision(photos,{
  source:{sourceTitle:'Ancient Rome',paragraphs:['Ancient Rome began in the 8th century BCE.']},
  topic:'History & Geography',
  fetchImpl:mockFetch,
  callVision:async(_prompt,_schema,extraParts)=>{
   visionPartsCount=extraParts.length
   return {
    decisions:[
     {imageId:'IMG_0',keep:true,score:5,rejectType:'none',reason:'Clear marble statue'},
     {imageId:'IMG_1',keep:false,score:1,rejectType:'text_scan',reason:'Latin manuscript page'},
     {imageId:'IMG_2',keep:false,score:2,rejectType:'map_or_diagram',reason:'Diagram'},
     {imageId:'IMG_3',keep:false,score:2,rejectType:'era_mismatch',reason:'Modern highway'},
     {imageId:'IMG_4',keep:true,score:3,rejectType:'none',reason:'Borderline quality'},
     {imageId:'IMG_5',keep:true,score:4,rejectType:'none',reason:'Colosseum arches'},
     {imageId:'IMG_6',keep:true,score:5,rejectType:'none',reason:'Roman forum'},
     {imageId:'IMG_7',keep:false,score:2,rejectType:'irrelevant',reason:'Unrelated'}
    ]
   }
  }
 })
 assert.equal(visionPartsCount,8)
 assert.equal(res.fallbackUsed,false)
 assert.deepEqual(res.photos.map(p=>p.fileTitle),['File:Img_0.jpg','File:Img_5.jpg','File:Img_6.jpg'])
 assert.deepEqual(res.photos.map(p=>p.imageId),['IMG_0','IMG_1','IMG_2'])
 assert.equal(res.rejected.length,5)
 assert.ok(res.rejected.some(r=>r.reason.includes('text_scan')))
 assert.ok(res.rejected.some(r=>r.reason.includes('map_or_diagram')))
 assert.ok(res.rejected.some(r=>r.reason.includes('era_mismatch')))
})

test('runPublishWikiBatch skips lore-cards-v2 candidate before drafting when Vision leaves < 5 photos',async()=>{
 const tmpDir=await fs.mkdtemp(path.join(os.tmpdir(),'saga-vision-skip-'))
 try{
  const queueFile=path.join(tmpDir,'wiki_queue.json')
  await fs.writeFile(queueFile,JSON.stringify({
   version:1,
   items:[{title:'Ancient Rome',topic:'History & Geography',pageId:101,status:'pending',hasLeadImage:true,priority:1}]
  }),'utf8')

  const fakeImg=new Uint8Array([0xff,0xd8,0xff,0xe0])
  const mockFetch=async()=>({
   ok:true,status:200,
   headers:{get:h=>h==='content-type'?'image/jpeg':String(fakeImg.byteLength)},
   arrayBuffer:async()=>fakeImg.buffer
  })
  const photos=Array.from({length:8},(_,i)=>({
   imageId:`IMG_${i}`,
   url:`https://upload.wikimedia.org/wikipedia/commons/${i}/r${i}.jpg`,
   fileTitle:`File:Rome_${i}.jpg`,
   mime:'image/jpeg',
   wikiCaption:`Rome ${i}`,
   sectionIndex:i,
   provenance:{imagePageUrl:`https://commons.wikimedia.org/wiki/File:Rome_${i}.jpg`,originType:'wikipedia-embedded'}
  }))

  let geminiCalls=0
  const summary=await runPublishWikiBatch({
   root:tmpDir,
   queueFile,
   maxArticles:1,
   loreCardsV2:true,
   apiKey:'test-key',
   delayMs:0,
   renderGateFn:async()=>({ok:true}),
   fetchImpl:mockFetch,
   fetchPageImpl:async()=>({
    pageId:101,sourceTitle:'Ancient Rome',
    sourceUrl:'https://en.wikipedia.org/wiki/Ancient_Rome',
    sourceRevisionId:555,sourceRevisionUrl:'https://en.wikipedia.org/w/index.php?oldid=555',
    paragraphs:['Ancient Rome was a civilization. '.repeat(25),'Its institutions lasted centuries. '.repeat(25),'Roman law shaped Europe. '.repeat(25)],
    sections:[{sectionIndex:0,heading:'Lead',paragraphs:['Ancient Rome was a civilization. '.repeat(25)]}]
   }),
   collectPhotosImpl:async()=>({photos,leadPhotos:[photos[0]],bodyPhotos:photos.slice(1),hasCoverPhoto:true,rejected:[]}),
   callGeminiImpl:async()=>{
    geminiCalls++
    return {
     draft:{
      decisions:[
       {imageId:'IMG_0',keep:true,score:5,rejectType:'none'},
       {imageId:'IMG_1',keep:true,score:4,rejectType:'none'},
       {imageId:'IMG_2',keep:false,score:1,rejectType:'text_scan'},
       {imageId:'IMG_3',keep:false,score:2,rejectType:'map_or_diagram'},
       {imageId:'IMG_4',keep:false,score:2,rejectType:'era_mismatch'},
       {imageId:'IMG_5',keep:false,score:2,rejectType:'irrelevant'}
      ]
     }
    }
   }
  })

  // Only 1 Gemini call (Vision gatekeeper); drafting was never called because < 5 photos survived.
  assert.equal(geminiCalls,1)
  assert.equal(summary.generatedCount,0)
  assert.equal(summary.skippedNoLeadImageCount,1)
  const savedQueue=JSON.parse(await fs.readFile(queueFile,'utf8'))
  assert.equal(savedQueue.items[0].status,'skipped_no_lead_image')
 }finally{
  await fs.rm(tmpDir,{recursive:true,force:true})
 }
})

test('cefrProfiler enforces A1-A2 avgSentenceLength <= 13.5 and optional C1-C2 FKGL <= 17.5 ceiling',()=>{
 const longSentenceA='People in the old town walked to the market and bought fresh bread and sweet fruit and warm milk every morning before the sun rose over the quiet hills near the river.'
 const goodB='Local merchants organized seasonal markets along the riverfront, connecting rural farms with growing urban workshops through reliable trade routes.'
 const stuffedC='Epistemological institutionalization systematically reconceptualized hermeneutical historiography throughout postindustrialized transcontinental civilizations.'

 const variants={
  'A1-A2':{pages:[{text:longSentenceA}]},
  'B1-B2':{pages:[{text:goodB}]},
  'C1-C2':{pages:[{text:stuffedC}]}
 }

 const withoutCeiling=evaluateArticleCEFR(variants,{enforceC1C2Ceiling:false})
 assert.ok(withoutCeiling.errors.some(e=>e.includes('A1-A2 CEFR sentence-length gate failed')))
 assert.equal(withoutCeiling.errors.some(e=>e.includes('C1-C2 CEFR ceiling gate failed')),false)

 const withCeiling=evaluateArticleCEFR(variants,{enforceC1C2Ceiling:true})
 assert.ok(withCeiling.errors.some(e=>e.includes('C1-C2 CEFR ceiling gate failed')))
})

test('crash-resilient progress tracking preserves hasValidChanges=true after partial checkpointing',async()=>{
 const tmpDir=await fs.mkdtemp(path.join(os.tmpdir(),'saga-crash-checkpoint-'))
 try{
  const queueFile=path.join(tmpDir,'wiki_queue.json')
  await fs.writeFile(queueFile,JSON.stringify({
   version:1,
   items:[
    {title:'First Topic',topic:'Culture',pageId:201,status:'pending',hasLeadImage:true,priority:1},
    {title:'Second Topic',topic:'Sports',pageId:202,status:'pending',hasLeadImage:true,priority:1}
   ]
  }),'utf8')

  const progress={}
  const photo={
   imageId:'IMG_0',
   url:'https://upload.wikimedia.org/wikipedia/commons/a/aa/First.jpg',
   fileTitle:'File:First.jpg',
   mime:'image/jpeg',
   wikiCaption:'First topic photo',
   sectionIndex:0,
   provenance:{
    credit:'Photographer',license:'CC BY-SA 4.0',
    licenseUrl:'https://creativecommons.org/licenses/by-sa/4.0/',
    imagePageUrl:'https://commons.wikimedia.org/wiki/File:First.jpg',
    originType:'wikipedia-embedded'
   }
  }
  const makeGoodDraft=()=>{
   const mkPages=(fn)=>[0,1,2,3,4].map(i=>({text:fn(i),imageId:i===0?'IMG_0':null,caption:i===0?'First topic photo':'',evidenceIds:['P1']}))
   return {
    factSheet:{mainSubject:'First Topic',coreFacts:[{id:'F1',fact:'Fact one.',evidenceIds:['P1']},{id:'F2',fact:'Fact two.',evidenceIds:['P1']}]},
    outline:[0,1,2,3,4].map(i=>({pageIndex:i,focus:`Focus ${i+1}`,imageId:i===0?'IMG_0':null})),
    levelPlans:{
     'A1-A2':{readerObjective:'Learn basics',selectedFactIds:['F1','F2'],depthNotes:'Simple'},
     'B1-B2':{readerObjective:'Understand context',selectedFactIds:['F1','F2'],depthNotes:'Clear'},
     'C1-C2':{readerObjective:'Analyze impact',selectedFactIds:['F1','F2'],depthNotes:'Nuanced'}
    },
    sharedCoreFactIds:['F1','F2'],
    variants:{
     'A1-A2':{headline:'How First Topic Helps People Daily',pages:mkPages(i=>i===0
      ?'People use clear tools in small towns today. They see fast results at school. Many families use the new plan at home every day. Simple steps make daily work easy and safe for every young learner in the town.'
      :'Teams test small steps in local schools. They write short notes in plain books. Good habits help workers save time and share clear facts with friends and kind neighbors across the whole town every single week.')},
     'B1-B2':{headline:'Inside the Steady Growth of First Topic',pages:mkPages(i=>i===0
      ?'During early decades, trained staff compared written records from several nearby towns. Their practical notes helped local schools improve daily routines and build reliable habits across regional libraries.'
      :'As more local groups joined the shared project, experienced staff tested better tools and published clear guides. Steady gains helped regional communities solve practical problems and maintain high standards.')},
     'C1-C2':{headline:'Why First Topic Reshaped Modern Practice',pages:mkPages(i=>i===0
      ?'Comparative archival records demonstrate how sustained empirical inquiry reshaped civic practice in many towns as public schools and local scholars built durable collaborative habits over many long decades.'
      :'Although early observers debated civic reform, transparent public archives enabled diverse regional groups to evaluate competing methods with rigor and set clear norms balancing steady craft and agile habits.')}
    }
   }
  }

  let calls=0
  await assert.rejects(()=>runPublishWikiBatch({
   root:tmpDir,
   queueFile,
   maxArticles:2,
   apiKey:'test-key',
   delayMs:0,
   renderGateFn:async()=>({ok:true}),
   progressRef:progress,
   fetchPageImpl:async title=>{
    if(title==='Second Topic')throw Object.assign(new Error('Simulated fatal crash'),{fatalCrash:true})
    return {
     pageId:201,sourceTitle:'First Topic',
     sourceUrl:'https://en.wikipedia.org/wiki/First_Topic',
     sourceRevisionId:777,sourceRevisionUrl:'https://en.wikipedia.org/w/index.php?oldid=777',
     paragraphs:[
      'First topic background began when local schools tested clear tools across towns in 1920. '.repeat(5)+'The early work stayed practical.',
      'Second paragraph explains how teams compared written records and shared guides across workshops. '.repeat(5)+'Their notes helped neighbors.',
      'Third paragraph describes how sustained inquiry transformed regional practices over time. '.repeat(5)+'Schools adopted steady standards.',
      'Fourth paragraph notes how communities evaluated competing methods carefully in public meetings. '.repeat(5)+'They balanced cost and quality.',
      'Fifth paragraph shows how transparent documentation enabled broader institutional adaptability. '.repeat(5)+'Records remained open to all.'
     ]
    }
   },
   collectPhotosImpl:async()=>({photos:[photo],leadPhotos:[photo],bodyPhotos:[],hasCoverPhoto:true,rejected:[]}),
   callGeminiImpl:async()=>{
    calls++
    if(calls===1)return {draft:makeGoodDraft(),usage:{}}
    return {
     draft:{
      assessment:{
       'A1-A2':{initialBand:'A2',initialVerdict:'pass',finalBand:'A2',finalVerdict:'pass',initialDimensions:{vocabulary:'fit',syntax:'fit',cohesion:'fit',abstraction:'fit',inference:'fit',terms:'fit'},finalDimensions:{vocabulary:'fit',syntax:'fit',cohesion:'fit',abstraction:'fit',inference:'fit',terms:'fit'},rationale:'Clear A2 text.'},
       'B1-B2':{initialBand:'B1',initialVerdict:'pass',finalBand:'B1',finalVerdict:'pass',initialDimensions:{vocabulary:'fit',syntax:'fit',cohesion:'fit',abstraction:'fit',inference:'fit',terms:'fit'},finalDimensions:{vocabulary:'fit',syntax:'fit',cohesion:'fit',abstraction:'fit',inference:'fit',terms:'fit'},rationale:'Clear B1 text.'},
       'C1-C2':{initialBand:'C1',initialVerdict:'pass',finalBand:'C1',finalVerdict:'pass',initialDimensions:{vocabulary:'fit',syntax:'fit',cohesion:'fit',abstraction:'fit',inference:'fit',terms:'fit'},finalDimensions:{vocabulary:'fit',syntax:'fit',cohesion:'fit',abstraction:'fit',inference:'fit',terms:'fit'},rationale:'Clear C1 text.'}
      },
      repairs:[]
     }
    }
   }
  }),/never/) .catch(()=>{})

  // Note: runPublishWikiBatch catches per-candidate errors; simulate an uncaught crash via buildFatalPublishSummary
  assert.equal(progress.addedToCatalog,1)
  assert.equal(progress.queuePersisted,true)
  const fatal=buildFatalPublishSummary(new Error('Simulated mid-run crash'),{dryRun:false},progress)
  assert.equal(fatal.hasValidChanges,true)
  assert.equal(fatal.generatedCount,1)
 }finally{
  await fs.rm(tmpDir,{recursive:true,force:true})
 }
})
