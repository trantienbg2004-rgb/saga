import test from 'node:test'
import assert from 'node:assert/strict'
import {groundSteps,planFaults,selectStoryRows,splitPassage} from '../wiki/storyPlan.mjs'

const passages=[{id:'P1',heading:'Coins',text:'The king of Lydia stamped a lion on each lump of metal. Because the stamp promised the weight, traders stopped using scales.'},{id:'P2',heading:'Trade',text:'Markets grew quickly after coins reached the Greek cities around 600 BC.'}]
const photos=['A','B','C'].map(imageId=>({imageId}))
const step=(imageId,evidenceId,quote,link='cause')=>({imageId,evidenceId,quote,link,point:'One point.',follows:'because of it'})
const good=()=>({feasible:true,question:'Why did traders stop using scales?',answer:'The stamp promised the weight of the metal.',steps:[
 step('A','P1','stamped a lion on each lump','scene'),step('B','P1','the stamp promised the weight,'),step('C','P2','Markets grew quickly after coins','effect')]})
const bounds={photos,passages,minCards:3,maxCards:4}

test('a plan whose steps are quoted from the passages may be written',()=>{
 assert.deepEqual(planFaults(good(),bounds),[])
 const moved=good()
 moved.steps[2].evidenceId='P1'
 assert.deepEqual(planFaults({...moved,steps:groundSteps(moved.steps,passages)},bounds),[])
})
test('invented proof, reused photos, one passage for everything and plain lists are faults',()=>{
 const bad=good()
 bad.steps=[step('A','P1','stamped a lion on each lump','scene'),step('A','P1','traders stopped using scales','evidence'),step('C','P1','the emperor minted silver coins','evidence')]
 const faults=planFaults(bad,bounds).join(' | ')
 assert.match(faults,/step 2: unknown or repeated photo/)
 assert.match(faults,/step 3: the quote is not in passage P1/)
 assert.match(faults,/P1 carries 3 steps/)
 assert.match(faults,/fewer than half/)
 assert.deepEqual(planFaults({...good(),feasible:false},bounds),['the passages hold no story'])
 assert.deepEqual(planFaults(null,bounds),['the passages hold no story'])
})
test('the writer receives the stretches that explain, in article order, not one paragraph per section',()=>{
 const flat=n=>'The town has a market and a park and a long street with several old stone houses number '+n+'.'
 const why='The river flooded the town, which led to a new wall because traders feared another loss in 1861.'
 const rows=[flat(0),flat(1),flat(2),flat(3),why+' A',why+' B',flat(4),flat(5)].map((text,i)=>({text,sectionIndex:i<2?0:i<4?1:i<6?2:3}))
 const picked=selectStoryRows(rows,{maxWords:80}).map(r=>rows.indexOf(r))
 assert.deepEqual(picked,[0,1,4,5])
})
test('long paragraphs are split at sentence ends and nothing is lost',()=>{
 const text=Array.from({length:12},(_,i)=>'Sentence number '+i+' explains how the wall was built from local stone and river clay.').join(' ')
 const parts=splitPassage(text)
 assert.ok(parts.length>1&&parts.every(p=>p.length<=700&&/[.]$/.test(p)))
 assert.equal(parts.join(' '),text)
})
test('only a full-length passage may carry three steps',()=>{
 const words='One two three four five. Six seven eight nine ten. Red blue green black white. '
 const plan=text=>planFaults({...good(),steps:[step('A','P1','one two three four five','scene'),step('B','P1','six seven eight nine ten'),step('C','P1','red blue green black white','effect')]},{...bounds,passages:[{id:'P1',text}]})
 assert.match(plan(words).join(),/P1 carries 3 steps, at most 2/)
 assert.deepEqual(plan(words+'The rest of the passage tells more. '.repeat(13)),[])
})
