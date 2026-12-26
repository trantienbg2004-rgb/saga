import test from 'node:test'
import assert from 'node:assert/strict'
import {planFaults,planPrompt} from '../wiki/storyPlan.mjs'

const passages=[{id:'P1',heading:'Coins',text:'The king of Lydia stamped a lion on each lump of metal. Because the stamp promised the weight, traders stopped using scales.'},{id:'P2',heading:'Trade',text:'Markets grew quickly after coins reached the Greek cities around 600 BC.'}]
const photos=['A','B','C'].map(imageId=>({imageId}))
const card=(imageId,evidenceId,quote,link='cause')=>({imageId,evidenceId,quote,link,point:'One point.',follows:'because of it'})
const good=()=>({feasible:true,question:'Why did traders stop using scales?',answer:'The stamp promised the weight of the metal.',cards:[
 card('A','P1','stamped a lion on each lump','scene'),card('B','P1','the stamp promised the weight,'),card('C','P2','Markets grew quickly after coins','effect')]})
const bounds={photos,passages,minCards:3,maxCards:4}

test('a plan whose steps are quoted from the passages may be written',()=>{
 assert.deepEqual(planFaults(good(),bounds),[])
 assert.match(planPrompt({...bounds,sourceTitle:'Coin',opening:'a scene',rejected:{faults:['x'],plan:good()}}).prompt,/refused: x/)
})
test('invented proof, reused photos, one passage for everything and plain lists are faults',()=>{
 const bad=good()
 bad.cards=[card('A','P1','stamped a lion on each lump','scene'),card('A','P1','traders stopped using scales','evidence'),card('C','P1','the emperor minted silver coins','evidence')]
 const faults=planFaults(bad,bounds).join(' | ')
 assert.match(faults,/card 2: unknown or repeated photo/)
 assert.match(faults,/card 3: the quote is not in passage P1/)
 assert.match(faults,/P1 carries 3 cards/)
 assert.match(faults,/fewer than half/)
 assert.deepEqual(planFaults({...good(),feasible:false},bounds),['the passages hold no story'])
 assert.deepEqual(planFaults(null,bounds),['the passages hold no story'])
})
