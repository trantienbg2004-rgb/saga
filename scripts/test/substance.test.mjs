import test from 'node:test'
import assert from 'node:assert/strict'
import {interleaveRefresh,refreshOrder,substanceFaults,substancePrompt,isNarrowQuestion,widerQuestionPrompt,applyWiderQuestion} from '../wiki/substance.mjs'

const texts=['Farmers near Lydia weighed metal before every sale, so trade was slow. Why did coins end that?','Kings stamped a lion on each piece because the mark promised its weight.','Traders stopped weighing metal, so markets grew quickly.','A coin worked because people trusted the stamp, not the metal.']
const good={answerInFull:'Coins ended weighing because a stamp promised the weight.',links:[{page:2,link:'cause'},{page:3,link:'effect'},{page:4,link:'proof'}],
 strayPages:[],listPages:[],answerQuote:'A coin worked because people trusted the stamp, not the metal.',emptySentences:[],contradictions:[],brokenSentences:[]}
const faults=change=>substanceFaults({...good,...change},texts).join(' | ')

test('a feature with a question, a causal chain and an answer passes',()=>{
 assert.deepEqual(substanceFaults(good,texts),[])
 assert.equal(faults({strayPages:[1,3],listPages:[2],brokenSentences:['Traders stopped weighing metal, so markets grew quickly.']}),'','one doubt does not cost an article')
 assert.ok(substancePrompt('Coin','H',texts).prompt.includes(texts[2]))
})
test('a list of facts, a missing answer and pages about another subject are faults',()=>{
 const flat=['Coins are old.','They are round.','They are made of metal.','People use them in shops.']
 assert.match(substanceFaults({...good,answerQuote:flat[3]},flat).join(),/reads as a summary/)
 assert.match(faults({answerQuote:'Coins changed the world.'}),/last page does not answer/)
 assert.match(faults({answerQuote:texts[2]}),/last page does not answer/)
 assert.match(faults({strayPages:[2,3]}),/pages 2, 3 do not serve the question/)
})
test('a contradiction counts only when both sentences are really in the text',()=>{
 assert.match(faults({contradictions:[{first:texts[1],second:texts[3],why:'x'}]}),/^contradiction: "Kings stamped/)
 assert.equal(faults({contradictions:[{first:texts[1],second:'Kings never used a stamp at all.',why:'x'}]}),'')
})
test('photo records are judged only when given',()=>{
 assert.equal(substancePrompt('Coin','H',texts).schema.properties.wrongPhotos,undefined)
 const {schema,prompt}=substancePrompt('Coin','H',texts,'',['Rani Kot Fort'])
 assert.ok(schema.required.includes('wrongPhotos')&&prompt.includes('"photo":"Rani Kot Fort"'))
})
test('an incomplete verdict is not a verdict',()=>assert.equal(substanceFaults({...good,links:undefined},texts),null))
test('old articles are refreshed weakest first, failed ones last, and new topics keep their places',()=>{
 const old=(id,texts,extra={})=>({id,sourcePageId:id.length,sourceTitle:id,cardFloorVersion:2,publishedAt:'2026-11-01',levelVariants:{'A1-A2':{pages:texts.map(text=>({text}))}},...extra})
 const linked=old('linked',['It fell because of rain.','So they left.']),flat=old('flatt',['It is old.','It is big.']),half=old('hal',['It is old.','So they left.'])
 const done=old('new-standard',['It is old.'],{cardFloorVersion:3})
 assert.deepEqual(refreshOrder([linked,done,half,flat]).map(s=>s.id),['flatt','hal','linked'])
 assert.deepEqual(refreshOrder([linked,half,flat],{flatt:'2026-12-26T00:00:00.000Z'}).map(s=>s.id),['hal','linked','flatt'])
 assert.deepEqual(interleaveRefresh([1,2,3,4,5,6,7],['a','b','c'],4),[1,2,3,'a',4,5,6,'b',7,'c'])
 assert.deepEqual(interleaveRefresh([1,2],['a'],0),[1,2])
})

test('a question that covers half of the pages is widened without touching the other text',()=>{
 assert.ok(isNarrowQuestion(['pages 2, 3 do not serve the question: word it']))
 assert.ok(!isNarrowQuestion(['pages 2 do not serve the question','empty sentences: "x"']))
 const levels=['A1-A2','B1-B2','C1-C2'],pages=Object.fromEntries(levels.map(l=>[l,['One. Why?','Two.']]))
 assert.match(widerQuestionPrompt('Tank','Why?',pages).prompt,/Old question: Why\?/)
 const draft=()=>({question:'Why?',cards:[{'A1-A2':['It lost.','Why?'],'B1-B2':'It lost. Why did it?','C1-C2':'It lost.'},{'B1-B2':'Two.'}]})
 const reply={question:'What makes tanks win?',fits:true,'A1-A2':'What wins?','B1-B2':'So what makes tanks win?','C1-C2':'What decides it?'}
 const d=draft();assert.ok(applyWiderQuestion(d,reply,levels))
 assert.deepEqual(d.cards[0],{'A1-A2':['It lost.','What wins?'],'B1-B2':'It lost. So what makes tanks win?','C1-C2':'It lost. What decides it?'})
 assert.equal(d.question,reply.question)
 const same=draft();assert.ok(!applyWiderQuestion(same,{...reply,fits:false},levels));assert.ok(!applyWiderQuestion(same,{...reply,'B1-B2':'No question.'},levels));assert.deepEqual(same,draft())
})

test('the last editor may only point at sentences that stand on the card', async () => {
 const {polishIssues}=await import('../wiki/substance.mjs')
 const {reviewRows}=await import('../wiki/sentenceTuner.mjs')
 const variants={'A1-A2':{headline:'H',pages:[{text:'It hit some coasts after seven hours. It took hours to reach them.',evidenceIds:['P1']}]}}
 const issues=polishIssues({faults:[{card:'A1-A2:1',kind:'repeats',quote:'It took hours to reach them.',reason:'Said before.'},{card:'A1-A2:1',kind:'repeats',quote:'Nobody knew.',reason:'x'},{card:'A1-A2:4',kind:'repeats',quote:'It took hours to reach them.',reason:'x'}]},variants)
 assert.deepEqual(issues,['A1-A2:1: repeated sentence "It took hours to reach them.": Said before.'])
 assert.deepEqual(reviewRows(variants,issues).map(r=>r.id),['A1_2'])
 assert.equal(polishIssues({},variants),null)
})
