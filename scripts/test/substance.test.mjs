import test from 'node:test'
import assert from 'node:assert/strict'
import {interleaveRefresh,refreshOrder,substanceFaults,substancePrompt} from '../wiki/substance.mjs'

const texts=['Farmers near Lydia weighed metal before every sale, so trade was slow. Why did coins end that?','Kings stamped a lion on each piece because the mark promised its weight.','Traders stopped weighing metal, so markets grew quickly.','A coin worked because people trusted the stamp, not the metal.']
const card=(page,kind,detailQuote,servesQuestion=true)=>({page,kind,detailQuote,servesQuestion})
const good={question:'Why did coins end the weighing of metal?',answerQuote:'A coin worked because people trusted the stamp, not the metal.',emptySentences:[],
 cards:[card(1,'scene','near Lydia'),card(2,'cause','a lion on each piece'),card(3,'effect','Traders stopped weighing metal'),card(4,'cause','the stamp')]}

test('a feature with a question, a causal chain and an answer passes',()=>{
 assert.deepEqual(substanceFaults(good,texts),[])
 assert.ok(substancePrompt('Coin','H',texts).prompt.includes(texts[2]))
})
test('a list of facts, a missing answer and an invented quote are faults',()=>{
 const flat={...good,answerQuote:'Coins changed the world.',cards:good.cards.map(c=>({...c,kind:'plain_fact'}))}
 const faults=substanceFaults(flat,texts).join(' | ')
 assert.match(faults,/last page does not answer/)
 assert.match(faults,/reads as a summary/)
 assert.match(substanceFaults({...good,cards:good.cards.map((c,i)=>i<2?{...c,detailQuote:'a golden throne'}:c)},texts).join(),/1, 2 have no concrete detail/)
})
test('an answer before the last page is not an ending, and photo records are judged only when given',()=>{
 assert.match(substanceFaults({...good,answerQuote:texts[2]},texts).join(),/last page does not answer/)
 assert.equal(substancePrompt('Coin','H',texts).schema.properties.wrongPhotos,undefined)
 const {schema,prompt}=substancePrompt('Coin','H',texts,'',['Rani Kot Fort'])
 assert.ok(schema.required.includes('wrongPhotos')&&prompt.includes('"photo":"Rani Kot Fort"'))
})
test('an incomplete verdict is not a verdict',()=>assert.equal(substanceFaults({...good,cards:good.cards.slice(1)},texts),null))
test('old articles are refreshed weakest first, failed ones last, and new topics keep their places',()=>{
 const old=(id,texts,extra={})=>({id,sourcePageId:id.length,sourceTitle:id,cardFloorVersion:2,publishedAt:'2026-11-01',levelVariants:{'A1-A2':{pages:texts.map(text=>({text}))}},...extra})
 const linked=old('linked',['It fell because of rain.','So they left.']),flat=old('flatt',['It is old.','It is big.']),half=old('hal',['It is old.','So they left.'])
 const done=old('new-standard',['It is old.'],{cardFloorVersion:3})
 assert.deepEqual(refreshOrder([linked,done,half,flat]).map(s=>s.id),['flatt','hal','linked'])
 assert.deepEqual(refreshOrder([linked,half,flat],{flatt:'2026-12-26T00:00:00.000Z'}).map(s=>s.id),['hal','linked','flatt'])
 assert.deepEqual(interleaveRefresh([1,2,3,4,5,6,7],['a','b','c'],4),[1,2,3,'a',4,5,6,'b',7,'c'])
 assert.deepEqual(interleaveRefresh([1,2],['a'],0),[1,2])
})
