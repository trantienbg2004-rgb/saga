import test from 'node:test'
import assert from 'node:assert/strict'
import {substanceFaults,substancePrompt} from '../wiki/substance.mjs'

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
 assert.match(faults,/ending does not answer/)
 assert.match(faults,/reads as a summary/)
 assert.match(substanceFaults({...good,cards:good.cards.map((c,i)=>i<2?{...c,detailQuote:'a golden throne'}:c)},texts).join(),/1, 2 have no concrete detail/)
})
test('an incomplete verdict is not a verdict',()=>assert.equal(substanceFaults({...good,cards:good.cards.slice(1)},texts),null))
