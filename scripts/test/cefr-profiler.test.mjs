import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
 countSyllables,
 evaluateAbsoluteCEFRGate,
 evaluateArticleCEFR,
 getEffectiveCEFRWordlist,
 loadCEFRWordlist,
 loadLemmaMap,
 lookupWordCEFR,
 profileTextCEFR,
 splitSentences
} from '../wiki/cefrProfiler.mjs'
import {formatCompleteCaption,verifyRealPhoto} from '../wiki/batch-media.mjs'
import {
 applyCEFRReviewRepairs,
 buildCEFRReviewRepairPrompt,
 buildCEFRReviewRepairSchema,
 buildIndependentCEFRReviewerChain,
 buildQualityRetryPrompt,
 buildRoundRobinOrder,
 identifyRepairTargets,
 mergeTargetedRepairs,
 validateArticleQuality
} from '../publish_wiki_batch.mjs'
import {applyCEFRRequeue,auditStoriesCEFR} from '../audit_wiki_cefr.mjs'
import {makeWikiStory,readWikiCatalog,rewriteWikiCatalog} from '../wiki/catalog.mjs'

test('independent CEFR reviewer chain excludes every model used to generate or repair the article',()=>{
 const chain=[
  'models/gemini-3.5-flash-lite',
  'gemini-3.6-flash',
  'gemini-3.8-flash',
  'models/GEMINI-3.1-FLASH-LITE',
  'gemini-3.6-flash'
 ]
 assert.deepEqual(
  buildIndependentCEFRReviewerChain(chain,['gemini-3.5-flash-lite','models/gemini-3.1-flash-lite']),
  ['gemini-3.6-flash','gemini-3.8-flash']
 )
 assert.deepEqual(
  buildIndependentCEFRReviewerChain(['models/gemini-3.5-flash-lite'],'gemini-3.5-flash-lite'),
  []
 )
 assert.deepEqual(
  buildIndependentCEFRReviewerChain(chain,[]),
  ['models/gemini-3.5-flash-lite','gemini-3.6-flash','gemini-3.8-flash','models/GEMINI-3.1-FLASH-LITE']
 )
})

test('data/cefr_wordlist.json is compact (120-250 KB) with 8,000-12,000 lemmas across A1-C2',async()=>{
 const wordlist=loadCEFRWordlist()
 const keys=Object.keys(wordlist)
 assert.ok(keys.length>=8000&&keys.length<=12000,`Expected 8,000-12,000 lemmas, got ${keys.length}`)
 const stat=await fs.stat(path.resolve('data/cefr_wordlist.json'))
 assert.ok(stat.size>=100_000&&stat.size<=260_000,`Expected compact wordlist file (~120-250KB), got ${stat.size} bytes`)
 assert.equal(wordlist.water,'A1')
 assert.equal(wordlist.modern,'A2')
 assert.equal(wordlist.economy,'B1')
})

test('profileTextCEFR excludes proper nouns and numbers while flagging over-level words like antimicrobial and promulgated in A1-A2',()=>{
 assert.equal(countSyllables('people'),2)
 assert.equal(countSyllables('science'),2)
 assert.equal(countSyllables('antimicrobial'),6)

 const cleanA1=`Long ago, people in Warsaw and Poland loved the short poems of Pushkin. In 1848, young students read his books at home and shared stories with friends. Every cold night, families sat by the warm fire and talked about life in the city.`
 const cleanProfile=profileTextCEFR(cleanA1,{targetLevel:'A1-A2',sourceTitle:'Alexander Pushkin'})
 assert.ok(cleanProfile.fkgl<=6.8,`Expected A1 FKGL <= 6.8, got ${cleanProfile.fkgl}`)
 assert.ok(cleanProfile.lexicalProfile.a1a2Pct>=78,`Expected A1-A2 >= 78%, got ${cleanProfile.lexicalProfile.a1a2Pct}%`)
 assert.equal(cleanProfile.lexicalProfile.c1c2OrUnlistedPct,0)
 assert.deepEqual(cleanProfile.overLevelWords,[])
 assert.ok(cleanProfile.excludedProperNouns.includes('Warsaw'))
 assert.ok(cleanProfile.excludedProperNouns.includes('Poland'))
 assert.ok(cleanProfile.excludedProperNouns.includes('Pushkin'))

 // Leaked C1-C2 / unlisted jargon into A1-A2 MUST be flagged in overLevelWords
 const pollutedA1=`Doctors in Warsaw studied antimicrobial medicine that officials promulgated during socioeconomic reform in 1920s Poland. Families still needed clean water and safe food.`
 const pollutedProfile=profileTextCEFR(pollutedA1,{targetLevel:'A1-A2',sourceTitle:'Public Health'})
 assert.ok(pollutedProfile.overLevelWords.includes('antimicrobial'))
 assert.ok(pollutedProfile.overLevelWords.includes('promulgated'))
 assert.ok(pollutedProfile.overLevelWords.includes('socioeconomic'))
 assert.ok(!pollutedProfile.overLevelWords.includes('warsaw'))
 assert.ok(!pollutedProfile.overLevelWords.includes('poland'))
 assert.ok(!pollutedProfile.overLevelWords.includes('1920s'))
 assert.ok(pollutedProfile.lexicalProfile.c1c2OrUnlistedPct>7)
})

test('validateArticleQuality keeps profiler cutoffs advisory and retry prompt shows contextual diagnostics',()=>{
 const a1BadPages=[
  {text:`Long ago, people in Warsaw studied antimicrobial compounds that leaders promulgated for socioeconomic transformation. Early teams used contemporaneous methodologies and wrote multifaceted paradigms. Soon, many young learners wanted to understand this heterogeneous institutional framework across regional schools and public clinics, while civic planners documented their findings in detailed municipal ledgers.`,imageId:'IMG_0',evidenceIds:['P1']},
  {text:`In the first years, small teams evaluated bureaucratic protocols while officials promulgated antimicrobial rules and heterogeneous statutes across towns. They kept meticulous archival records in plain notebooks every winter. Each empirical experiment demonstrated one salient methodological insight for subsequent practitioners who checked water supplies, public clinics, and daily community records carefully.`,imageId:null,evidenceIds:['P1']},
  {text:`Later, small teams scrutinized socioeconomic reform and epistemological debates across nearby municipalities and regional councils. Advanced instrumentation accelerated analytical scrutiny and administrative accountability in public health offices. Young scholars reviewed dense monographs about constitutional governance and regulatory compliance while comparing field observations and archived reports from multiple neighboring districts.`,imageId:null,evidenceIds:['P1']},
  {text:`Today, this multifaceted historiography still shapes how contemporaneous institutions formulate bureaucratic policy and public health guidelines across cities. Analytical scrutiny can yield substantive transformation when administrators disseminate empirical documentation openly across disparate jurisdictions. Observers note that disciplined institutional evaluation remains essential for maintaining consistent standards, transparent oversight, and reliable reporting across evolving civic networks.`,imageId:null,evidenceIds:['P1']}
 ]
 const b1Pages=[
  {text:`Long before modern teams studied local towns, early thinkers saw clear patterns in how people lived. Their notes soon spread through letters, books, and public talks. What began as a small question slowly grew into a strong movement that changed how citizens viewed daily work.`,imageId:'IMG_0',evidenceIds:['P1']},
  {text:`During its early years, careful teams compared written records from several regions while testing better ways to work. They wrote down clear wins and hard setbacks in plain reports that everyday readers could follow. Those honest notes helped younger builders learn from proven facts instead of making costly old mistakes again. Across workshops and libraries, close study slowly replaced guesswork with steady standards.`,imageId:null,evidenceIds:['P1']},
  {text:`Still, fast change rarely came without tension, because different groups often argued about rules, fairness, and long-term costs. Careful critics warned leaders not to move faster than real field tests could support. Strong backers answered that smart reform could finally solve tough daily problems that older systems had ignored for years. Settling those debates took patient talks among writers and watchful citizens.`,imageId:null,evidenceIds:['P1']},
  {text:`Looking back across decades of steady trial and careful change, the lasting story shows how shared public study slowly builds stronger human knowledge. Even as modern tools and social goals shift quickly, checking bold claims against clear written records remains vital for wise choices. Curious readers and trained workers still draw real guidance from this rich record whenever new tests challenge old habits.`,imageId:null,evidenceIds:['P1']}
 ]
 const c1Pages=[
  {text:`Long before contemporary scholarship systematically categorized regional institutions, observant practitioners recognized subtle historical anomalies that quietly undermined conventional assumptions across established intellectual traditions. Over subsequent decades, those recurring methodological questions catalyzed an enduring re-evaluation of both formal theoretical frameworks and everyday institutional practice across diverse territories.`,imageId:'IMG_0',evidenceIds:['P1']},
  {text:`Throughout its foundational period, methodical investigators synthesized comparative archival documentation from disparate regions while rigorously interrogating prevailing frameworks through sustained empirical scrutiny. By publishing transparent analytical records detailing both structural breakthroughs and persistent methodological uncertainties, they established durable intellectual benchmarks that enabled subsequent scholars to distinguish verifiable causal mechanisms from speculative consensus. Within emerging scholarly networks, disciplined peer verification gradually transformed scattered regional observations into coherent comparative historical knowledge.`,imageId:null,evidenceIds:['P1']},
  {text:`Nevertheless, rapid institutional transformation invariably generated substantive intellectual tension whenever competing constituencies negotiated unfamiliar standards of public accountability, long-term civic governance, and rigorous evidentiary transparency. While cautious observers insisted that comprehensive empirical verification must necessarily precede sweeping structural reform, persistent advocates countered that delaying essential modernization carried equally severe economic and administrative consequences. Resolving those competing imperatives demanded sustained public deliberation across legislative forums and independent research committees.`,imageId:null,evidenceIds:['P1']},
  {text:`Viewed within a broader comparative historical perspective, this enduring trajectory vividly illustrates how cumulative critical inquiry continually renegotiates the boundaries between established institutional orthodoxy and empirical scientific discovery. Rather than settling into a static historical footnote, the subject still provides contemporary analysts an indispensable conceptual framework for evaluating complex social adaptation under uncertainty. Ultimately, its relevance underscores why transparent archival documentation and methodological humility remain vital during transformative historical change.`,imageId:null,evidenceIds:['P1']}
 ]

 const draft={
  variants:{
   'A1-A2':{headline:'How Simple Plans Changed Daily Town Life',pages:a1BadPages,glossary:[]},
   'B1-B2':{headline:'Inside the Steady Growth of Modern Public Standards',pages:b1Pages,glossary:[]},
   'C1-C2':{headline:'Why Comparative Institutional Reform Still Shapes Modern Governance',pages:c1Pages,glossary:[]}
  }
 }

 const quality=validateArticleQuality(draft,'Public Health')
 assert.equal(quality.ok,true,'FKGL and wordlist cutoffs are diagnostics, not a standalone CEFR verdict')
 assert.equal(quality.cefr.ok,false,'The internal profiler should still expose its heuristic warning')
 assert.ok(quality.metrics.cefrHeuristicWarnings.length>0)
 assert.ok(quality.cefr.profiles['A1-A2'].overLevelWords.includes('antimicrobial'))
 assert.ok(quality.cefr.profiles['A1-A2'].overLevelWords.includes('promulgated'))
 assert.ok(quality.cefr.profiles['A1-A2'].overLevelWords.includes('socioeconomic'))

 const retryPrompt=buildQualityRetryPrompt(
  {sourceTitle:'Public Health'},
  'Health',
  [{id:'P1',sectionIndex:0,heading:'Lead',text:'Public health reforms improved water safety across European cities.'}],
  draft,
  quality.errors,
  [{imageId:'IMG_0',sectionIndex:0,sectionHeading:'Lead',fileTitle:'File:Health.jpg',caption:'Health clinic'}],
  quality
 )
 assert.match(retryPrompt,/ADVISORY CEFR SCREENING SIGNALS/i)
 assert.match(retryPrompt,/antimicrobial/i)
 assert.match(retryPrompt,/promulgated/i)
 assert.match(retryPrompt,/socioeconomic/i)
 assert.match(retryPrompt,/NOT A PASS\/FAIL STANDARD/i)
 assert.doesNotMatch(retryPrompt,/MANDATORY A1-A2 WORD SWAPS/i)
})

test('CEFR descriptor reviewer accepts in-band assessments, merges partial repairs and attaches an auditable excerpt',()=>{
 const dims={vocabulary:'fit',syntax:'fit',cohesion:'fit',abstraction:'fit',inference:'fit',terms:'fit'}
 const assessment=(band,quote,initialBand=band,initialVerdict='pass')=>({
  initialBand,initialVerdict,finalBand:band,finalVerdict:'pass',
  initialDimensions:{...dims},finalDimensions:{...dims},evidence:[quote],rationale:'The text matches the target reading descriptor.'
 })
 const draft={variants:{
  'A1-A2':{headline:'A Simple Story About Town Life',pages:[{text:'People built a small town near the river. Families shared food and tools.',imageId:'IMG_0',evidenceIds:['P1']}]},
  'B1-B2':{headline:'How the Town Developed Over Time',pages:[{text:'Local builders compared plans and improved the town over several years.',imageId:'IMG_0',evidenceIds:['P1']}]},
  'C1-C2':{headline:'The Town and Its Lasting Civic Influence',pages:[{text:'The settlement gradually evolved into a regional centre whose institutions shaped later civic arrangements.',imageId:'IMG_0',evidenceIds:['P1']}]}
 }}
 const passPayload={assessment:{
  'A1-A2':assessment('A2','People built a small town'),
  'B1-B2':assessment('B1','Local builders compared plans'),
  'C1-C2':assessment('C1','The settlement gradually evolved')
 },repairs:[]}
 const pass=applyCEFRReviewRepairs(draft,passPayload)
 assert.equal(pass.ok,true,pass.errors.join(' | '))

 const needsRepair=structuredClone(passPayload)
 needsRepair.assessment['B1-B2']=assessment('B1','Builders changed the town','C1','revise')
 needsRepair.repairs=[{level:'B1-B2',headline:'How Builders Changed the Town',pages:[{pageIndex:0,text:'Builders changed the town over time. They compared plans and shared useful ideas with nearby places.',evidenceIds:['P1']}]}]
 const repaired=applyCEFRReviewRepairs(draft,needsRepair)
 assert.equal(repaired.ok,true,repaired.errors.join(' | '))
 assert.match(repaired.draft.variants['B1-B2'].pages[0].text,/Builders changed the town/)
 assert.equal(repaired.draft.variants['B1-B2'].pages[0].imageId,'IMG_0','Repair must preserve image binding')

 const noOpRepair=structuredClone(passPayload)
 noOpRepair.assessment['B1-B2']=assessment('B1','Local builders compared plans','C1','revise')
 noOpRepair.repairs=[{level:'B1-B2',pages:[{pageIndex:0,text:'Local builders compared plans and improved the town over several years.',evidenceIds:['P1']}]}]
 const noOp=applyCEFRReviewRepairs(draft,noOpRepair)
 assert.equal(noOp.ok,false,'A reviewer cannot mark a mismatched level as repaired without changing article text')
 assert.ok(noOp.errors.some(e=>/descriptor review required a text repair but no page text changed/.test(e)))

 const unnecessaryRepair=structuredClone(passPayload)
 unnecessaryRepair.repairs=[{level:'C1-C2',headline:'A Different Academic Title',pages:[{pageIndex:0,text:'The settlement changed through many stages and developed new civic structures.',evidenceIds:['P1']}]}]
 const ignored=applyCEFRReviewRepairs(draft,unnecessaryRepair)
 assert.equal(ignored.ok,true,ignored.errors.join(' | '))
 assert.equal(ignored.draft.variants['C1-C2'].pages[0].text,draft.variants['C1-C2'].pages[0].text,'A passing level must retain its original text')
 assert.ok(ignored.warnings.some(e=>/ignored unnecessary repair because the initial assessment passed/.test(e)))

 const badHeadline=structuredClone(passPayload)
 badHeadline.assessment['A1-A2']=assessment('A2','People built a small town','B1','revise')
 badHeadline.repairs=[{level:'A1-A2',headline:'The History of Radio',pages:[{pageIndex:0,text:'People built a small town beside the river. Families shared food and tools.',evidenceIds:['P1']}]}]
 const headlineSafe=applyCEFRReviewRepairs(draft,badHeadline)
 assert.equal(headlineSafe.ok,true,headlineSafe.errors.join(' | '))
 assert.equal(headlineSafe.draft.variants['A1-A2'].headline,'A Simple Story About Town Life','Invalid short reviewer headline must not replace a valid original')
 assert.ok(headlineSafe.warnings.some(e=>/ignored reviewer headline outside 5-11 words/.test(e)))

 const twoPageDraft=structuredClone(draft)
 for(const level of ['A1-A2','B1-B2','C1-C2'])twoPageDraft.variants[level].pages.push({text:'The next page explains another part of the story.',imageId:null,evidenceIds:['P1']})
 const partialPayload=structuredClone(passPayload)
 partialPayload.assessment['B1-B2']=assessment('B1','Builders changed the town','C1','revise')
 partialPayload.repairs=[{level:'B1-B2',pages:[{pageIndex:0,text:'Builders changed the town over time. They compared plans and shared useful ideas with nearby places.',evidenceIds:['P1']}]}]
 const partial=applyCEFRReviewRepairs(twoPageDraft,partialPayload)
 assert.equal(partial.ok,true,partial.errors.join(' | '))
 assert.equal(partial.draft.variants['B1-B2'].pages[1].text,'The next page explains another part of the story.','Untouched page must be preserved')

 const dimensionMismatch=structuredClone(passPayload)
 dimensionMismatch.assessment['B1-B2'].initialDimensions.syntax='high'
 dimensionMismatch.repairs=[{level:'B1-B2',pages:[{pageIndex:0,text:'Builders changed the town over time. They compared plans and shared useful ideas with nearby places.',evidenceIds:['P1']}]}]
 const dimensionRepair=applyCEFRReviewRepairs(draft,dimensionMismatch)
 assert.equal(dimensionRepair.ok,true,dimensionRepair.errors.join(' | '))
 assert.match(dimensionRepair.draft.variants['B1-B2'].pages[0].text,/Builders changed the town/)

 const wrongBand=structuredClone(passPayload)
 wrongBand.assessment['C1-C2'].finalBand='B2'
 const rejected=applyCEFRReviewRepairs(draft,wrongBand)
 assert.equal(rejected.ok,false)
 assert.ok(rejected.errors.some(e=>/outside its assigned CEFR group/.test(e)))

 const noModelQuotes=structuredClone(passPayload)
 for(const level of ['A1-A2','B1-B2','C1-C2'])delete noModelQuotes.assessment[level].evidence
 const audited=applyCEFRReviewRepairs(draft,noModelQuotes)
 assert.equal(audited.ok,true,audited.errors.join(' | '))
 assert.equal(audited.finalAssessment['A1-A2'].verbatimExcerpt,'People built a small town near the river.')

})

test('identifyRepairTargets scopes descriptor-review failures to only the affected CEFR levels',()=>{
 const pages=Array.from({length:4},(_,index)=>({text:`Page ${index+1} has source-grounded content.`,imageId:null}))
 const draft={variants:{
  'A1-A2':{pages:structuredClone(pages)},
  'B1-B2':{pages:structuredClone(pages)},
  'C1-C2':{pages:structuredClone(pages)}
 }}
 const targets=identifyRepairTargets(draft,{errors:[
  'CEFR descriptor review: B1-B2: review identified a mismatch but did not return any changed pages',
  'CEFR descriptor review after targeted retry: C1-C2: final descriptor assessment is not a confident pass across all six dimensions'
 ]})
 assert.equal(targets.structuralParityFailed,false)
 assert.equal(targets.useTargetedPatch,true)
 assert.deepEqual(targets.cefrLevels,['B1-B2','C1-C2'])
 assert.deepEqual(targets.targetSummary.map(item=>item.level),['B1-B2','C1-C2'])
 assert.deepEqual(targets.targetSummary[0].pageIndexes,[0,1,2,3])
 assert.deepEqual(targets.targetSummary[1].pageIndexes,[0,1,2,3])

 const planTargets=identifyRepairTargets(draft,{errors:['B1-B2: level plan references unknown factId F8']})
 assert.equal(planTargets.useTargetedPatch,true)
 assert.deepEqual(planTargets.targetSummary,[{level:'B1-B2',headline:false,levelPlan:true,pageIndexes:[]}])
})

test('targeted repair corrects an invalid level-plan fact ID without changing untouched levels or source facts',()=>{
 const factSheet={coreFacts:[{id:'F1'},{id:'F2'},{id:'F3'},{id:'F4'}]}
 const levelPlans={
  'A1-A2':{readerObjective:'Read the essential story',selectedFactIds:['F1','F2'],depthNotes:'Use concrete language'},
  'B1-B2':{readerObjective:'Understand the main developments',selectedFactIds:['F1','F8','F2'],depthNotes:'Explain cause and effect'},
  'C1-C2':{readerObjective:'Evaluate the wider implications',selectedFactIds:['F1','F2','F3'],depthNotes:'Add nuance and qualifications'}
 }
 const draft={factSheet,sharedCoreFactIds:['F1','F2'],levelPlans,variants:{
  'A1-A2':{pages:[{text:'A simple page.'}]},
  'B1-B2':{pages:[{text:'A developed page.'}]},
  'C1-C2':{pages:[{text:'A nuanced page.'}]}
 }}
 const targets=identifyRepairTargets(draft,{errors:['B1-B2: level plan references unknown factId F8']})
 const merged=mergeTargetedRepairs(draft,{repairs:{
  'B1-B2':{levelPlan:{selectedFactIds:['F1','F2','F3']}}
 }},targets)
 assert.deepEqual(merged.levelPlans['B1-B2'].selectedFactIds,['F1','F2','F3'])
 assert.deepEqual(merged.levelPlans['A1-A2'],levelPlans['A1-A2'])
 assert.deepEqual(merged.levelPlans['C1-C2'],levelPlans['C1-C2'])
 assert.deepEqual(merged.factSheet,factSheet)
 assert.deepEqual(merged.variants,draft.variants)
 assert.throws(()=>mergeTargetedRepairs(draft,{repairs:{
  'B1-B2':{levelPlan:{selectedFactIds:['F1','F8']}}
 }},targets),/unknown factId/)
})

test('CEFR reviewer prompt uses official reading descriptors and treats FKGL/wordlist as advisory diagnostics',()=>{
 const source={sourceTitle:'Sample Topic',pageId:12,sourceRevisionId:34}
 const evidence=[{id:'P1',sectionIndex:0,heading:'Lead',text:'A factual source passage about the sample topic.'}]
 const draft={factSheet:{coreFacts:[]},outline:[],levelPlans:{},variants:{
  'A1-A2':{headline:'A simple title',pages:[{text:'People use this tool every day.'}]},
  'B1-B2':{headline:'A clear factual title',pages:[{text:'People use this tool for several practical reasons.'}]},
  'C1-C2':{headline:'A nuanced title about the subject',pages:[{text:'The tool illustrates a wider institutional shift in practice.'}]}
 }}
 const quality={ok:true,errors:[],metrics:{cefrHeuristicWarnings:['FKGL outside internal band'],'A1-A2':{fkgl:8,overLevelWords:['technical']}}}
 const prompt=buildCEFRReviewRepairPrompt(source,'General',evidence,draft,quality)
 const repairSchema=buildCEFRReviewRepairSchema(draft)
 assert.equal(repairSchema.properties.repairs.items.properties.pages.minItems,1)
 assert.equal(repairSchema.properties.repairs.items.properties.pages.maxItems,1)
 assert.equal(repairSchema.properties.repairs.items.properties.pages.items.properties.pageIndex.minimum,0)
 assert.equal(repairSchema.properties.repairs.items.properties.pages.items.properties.pageIndex.maximum,0)
 assert.match(prompt,/Council of Europe CEFR Companion Volume/i)
 assert.match(prompt,/six dimensions/i)
 assert.match(prompt,/NOT CEFR DEFINITIONS/i)
 assert.match(prompt,/A1-A2/)
 assert.match(prompt,/finalVerdict/)
 assert.match(prompt,/program will attach a verbatim sentence/)
 assert.match(prompt,/Any changed headline must be 5–11 words/)
 assert.match(prompt,/preserve the existing valid headline/i)
 assert.match(prompt,/MANDATORY PAGE-1 OPENING REPAIR/i)
 assert.match(prompt,/you MUST change pageIndex 0/i)
 assert.match(prompt,/final page must no longer trigger the deterministic opening check/i)
 assert.match(prompt,/required evidence IDs/i)
 assert.match(prompt,/Do not merely append an evidence ID without explaining the fact/i)
})

test('applyCEFRRequeue enforces safety floor, prepends removed stories to FRONT of queue without duplicates, and buildRoundRobinOrder prioritizes them first',async()=>{
 const tmpDir=await fs.mkdtemp(path.join(os.tmpdir(),'saga-cefr-requeue-'))
 const dataDir=path.join(tmpDir,'data')
 await fs.mkdir(dataDir,{recursive:true})

 const makeStory=(idx,a1Bad)=>{
  const source={
   pageId:1000+idx,
   sourceTitle:`Sample Topic ${idx}`,
   sourceUrl:`https://en.wikipedia.org/wiki/Sample_Topic_${idx}`,
   sourceRevisionId:5000+idx,
   sourceRevisionUrl:`https://en.wikipedia.org/w/index.php?oldid=${5000+idx}`,
   sourceRetrievedAt:'2026-11-21T00:00:00.000Z'
  }
  const photo={
   pageIndex:0,
   url:`https://upload.wikimedia.org/wikipedia/commons/thumb/a/a1/Topic_${idx}.jpg/960px-Topic_${idx}.jpg`,
   caption:`Historic landmark view ${idx}`,
   provenance:{
    originType:'wikipedia-embedded',
    credit:'Jane Photographer',
    imagePageUrl:`https://commons.wikimedia.org/wiki/File:Topic_${idx}.jpg`,
    sourceImageUrl:source.sourceUrl,
    sourceRevisionUrl:source.sourceRevisionUrl,
    license:'CC BY-SA 4.0',
    licenseUrl:'https://creativecommons.org/licenses/by-sa/4.0/',
    evidence:{
     articleSection:'Lead',
     fileTitle:`File:Topic_${idx}.jpg`,
     sourcePageId:source.pageId,
     sourceRevisionId:source.sourceRevisionId,
     pageIndex:0
    }
   }
  }
  const a1Text=a1Bad
   ?'Antimicrobial socioeconomic methodologies systematically promulgated heterogeneous paradigms across contemporaneous institutional frameworks without simplifying complex terminology.'
   :'Long ago, people built strong stone walls near the river. They shared tools and fresh food each day. Families felt safe in the quiet town.'
  const b1Text='During the early years, local builders compared written notes from nearby towns while testing better ways to build walls. Their clear records helped younger workers avoid costly mistakes and create steady standards.'
  const c1Text='Throughout subsequent institutional transformations, multidisciplinary investigators synthesized comparative archival documentation while systematically interrogating prevailing theoretical frameworks through rigorous empirical scrutiny across disparate jurisdictions.'
  const makeVar=(hl,txt)=>({
   headline:hl,
   pages:[
    {text:txt,image:photo.url,caption:photo.caption,imageProvenance:photo.provenance,evidenceIds:['P1']},
    {text:txt,evidenceIds:['P1']},
    {text:txt,evidenceIds:['P1']},
    {text:txt,evidenceIds:['P1']}
   ]
  })
  return makeWikiStory({
   source,
   topic:'History & Geography',
   draft:{
    variants:{
     'A1-A2':makeVar(`How Topic ${idx} Shaped Daily Life`,a1Text),
     'B1-B2':makeVar(`Inside the Story of Topic ${idx}`,b1Text),
     'C1-C2':makeVar(`Why Topic ${idx} Still Matters Today`,c1Text)
    }
   },
   photos:[photo],
   evidence:[{id:'P1',sectionIndex:0,heading:'Lead',text:'Evidence text.',hash:'a'.repeat(64),excerpt:'Evidence text.'}]
  })
 }

 // 1 passing story + 4 failing stories; safety floor minKeep = 3 -> keep 3, requeue 2
 const stories=[
  makeStory(1,false),
  makeStory(2,true),
  makeStory(3,true),
  makeStory(4,true),
  makeStory(5,true)
 ]
 await rewriteWikiCatalog(tmpDir,stories)

 const queueFile=path.join(dataDir,'wiki_queue.json')
 await fs.writeFile(queueFile,JSON.stringify({
  version:1,
  items:[
   {title:'Existing Queue Item',pageId:9999,topic:'History & Geography',priority:1,hasLeadImage:true,views:50000,status:'pending'},
   {title:'Sample Topic 5',pageId:1005,topic:'History & Geography',priority:1,hasLeadImage:true,views:100,status:'published'}
  ]
 },null,2))

 const auditBefore=auditStoriesCEFR(stories,{minKeep:3})
 assert.equal(auditBefore.totalArticles,5)
 assert.equal(auditBefore.passedCount,1)
 assert.equal(auditBefore.plannedKeptCount,3)
 assert.equal(auditBefore.plannedRequeueCount,2)

 const applied=await applyCEFRRequeue({root:tmpDir,queueFile,minKeep:3})
 assert.equal(applied.applied,true)
 assert.equal(applied.keptCount,3)
 assert.equal(applied.requeuedCount,2)

 const updatedQueue=JSON.parse(await fs.readFile(queueFile,'utf8'))
 // Requeued items must be at the FRONT (indexes 0..1), status='pending', priority=0, zero duplicates
 assert.equal(updatedQueue.items[0].status,'pending')
 assert.equal(updatedQueue.items[0].priority,0)
 assert.equal(updatedQueue.items[1].status,'pending')
 assert.equal(updatedQueue.items[1].priority,0)
 const pageIds=updatedQueue.items.map(i=>i.pageId)
 assert.equal(new Set(pageIds).size,pageIds.length,'Queue must have zero duplicate pageIds')

 // buildRoundRobinOrder must schedule priority=0 requeued articles BEFORE priority=1 existing pending item
 const schedule=buildRoundRobinOrder(updatedQueue.items)
 assert.equal(schedule[0].priority,0)
 assert.equal(schedule[1].priority,0)
 assert.equal(schedule[2].title,'Existing Queue Item')

 await fs.rm(tmpDir,{recursive:true,force:true})
})

test('evaluateAbsoluteCEFRGate passes active V3 catalog baseline, enforces overrides (missile=C2), and fails A1-A2/B1-B2 jargon',async()=>{
 const eff=getEffectiveCEFRWordlist()
 assert.equal(eff.missile,'C2')
 assert.equal(eff.pathogenesis,'C2')
 assert.equal(eff.catastrophic,'C1')

 const {stories}=await readWikiCatalog(process.cwd())
 assert.ok(stories.length>=11,'Expected active V3 catalog stories')
 const sample=stories.find(s=>evaluateAbsoluteCEFRGate(s).ok)||stories[0]
 const badB=structuredClone(sample)
 badB.levelVariants['B1-B2'].pages[0].text='Immunological pathogenesis, catastrophic morbidity, epidemiological prophylaxis, and systemic eradication exacerbated institutional volatility across populations.'
 const bGate=evaluateAbsoluteCEFRGate(badB)
 assert.equal(bGate.ok,false)
 assert.ok(bGate.failingLevels.includes('B1-B2'))

 const badSmallpoxA=structuredClone(sample)
 badSmallpoxA.levelVariants['A1-A2'].headline='Smallpox: Variola Pathogenesis and Historic Eradication'
 badSmallpoxA.levelVariants['A1-A2'].pages[0].text='Variola pathogenesis caused catastrophic morbidity and mortality across millennia. Orthopoxvirus transmission remained contagious and inflicted acute systemic lesions before global eradication.'
 const failGate=evaluateAbsoluteCEFRGate(badSmallpoxA)
 assert.equal(failGate.ok,false)
 assert.ok(failGate.failingLevels.includes('A1-A2'))
 assert.ok(failGate.levelErrors['A1-A2'].some(e=>e.includes('H1 non-topic C1+')))

 const badTopicTerms=evaluateAbsoluteCEFRGate(sample,{topicTerms:['a','b','c','d']})
 assert.equal(badTopicTerms.ok,false)
})

test('Part 1 gates: Unicode tokenizer, -ing/-ed lemmas, abbreviation-safe captions, graphic medical rejection, and C1-C2 ceilings',async ()=>{
 const dict=getEffectiveCEFRWordlist()
 const lemmas=loadLemmaMap()
 assert.equal(lookupWordCEFR('using',dict,lemmas),'A1')
 const prof=profileTextCEFR('Frédéric Auguste Bartholdi built the statue. China helped trade.',{targetLevel:'A1-A2',sourceTitle:'Statue of Liberty'})
 assert.ok(!prof.overLevelWords.includes('d')&&!prof.overLevelWords.includes('ric'))
 assert.ok(!prof.overLevelWords.includes('china'))

 const sents=splitSentences('Portrait of a Young Woman (c. 1480) from the Solomon R. Guggenheim Museum.')
 assert.equal(sents.length,1)

 const cap1=formatCompleteCaption('Portrait of a Young Woman (c. 1480) by Sandro Botticelli in Florence',{maxChars:32,maxWords:6})
 assert.ok(!/\($/.test(cap1)&&!/\bc\.?$/.test(cap1))
 const cap2=formatCompleteCaption('Albert Gleizes, 1915, Composition for "Jazz" from the Solomon R. Guggenheim Museum',{maxChars:58,maxWords:10})
 assert.ok(!/\bR\.?$/.test(cap2)&&(cap2.match(/"/g)||[]).length%2===0)
 const cap3=formatCompleteCaption('Manaus, with 2.2 million inhabitants, is the largest city',{maxChars:44})
 assert.equal(cap3,'Manaus is the largest city')
 assert.ok(cap3.length<=44)
 const cap4=formatCompleteCaption('Ribeirinhos dwellings; Ribeirinhos are a traditional rural',{maxChars:44})
 assert.equal(cap4,'Ribeirinhos dwellings')
 assert.ok(cap4.length<=44)

 const med=verifyRealPhoto(
  {fileTitle:'File:Child with Smallpox Bangladesh.jpg',sectionIndex:0},
  {title:'File:Child with Smallpox Bangladesh.jpg',imageinfo:[{mime:'image/jpeg',width:1000,height:800,thumburl:'https://upload.wikimedia.org/wikipedia/commons/6/66/Child.jpg',descriptionurl:'https://commons.wikimedia.org/wiki/File:Child_with_Smallpox_Bangladesh.jpg',extmetadata:{LicenseShortName:{value:'Public domain'},Artist:{value:'WHO'}}}]}
 )
 assert.equal(med.ok,false)
 assert.equal(med.reason,'blocked-clinical-graphic')

 const {stories}=await readWikiCatalog(process.cwd())
 const vac=structuredClone(stories[0])
 const badVac={variants:structuredClone(vac.levelVariants)}
 badVac.variants['A1-A2'].pages[0].text='Immunological priming stimulates adaptive pathophysiology and clinical morbidity across populations.'
 const badRes=validateArticleQuality(badVac,vac.sourceTitle,{enforceAbsoluteCEFR:true})
 assert.equal(badRes.ok,false)
 assert.ok(badRes.errors.some(e=>/A1-A2/.test(e)))
})

test('level A fails when too many running words are unknown; names and key terms count as known', () => {
  const gate = text => evaluateAbsoluteCEFRGate({ 'A1-A2': { headline: 'A Day in Town', pages: [{ text }] }, 'B1-B2': { pages: [{ text }] }, 'C1-C2': { pages: [{ text }] } }, { sourceTitle: 'Town' })
  const easy = gate('In May, Anna and Tom go to the old town. They see a big house near the river. The food is good and the people are kind.')
  const hard = gate('Severe turmoil disrupted commerce. Merchants endured scarcity while magistrates imposed stringent measures on the town.')
  assert.ok(easy.metrics['A1-A2'].coveragePct >= 95)
  assert.ok(!easy.errors.some(e => e.includes('known-word coverage')))
  assert.ok(hard.errors.some(e => e.startsWith('A1-A2 known-word coverage')))
})
