import test from 'node:test'
import assert from 'node:assert/strict'
import {OPENINGS,editorialBrief,isVagueHeadline,openingFor,isUsablePassage,pickHeadline} from '../wiki/editorialBrief.mjs'
import {evaluateAbsoluteCEFRGate} from '../wiki/cefrProfiler.mjs'

test('headline choice prefers a concrete title over stock mystery, invalid length and hard beginner words',()=>{
 assert.equal(pickHeadline(['The Hidden Power of Rain Clouds','Why Rain Needs a Speck of Dust'],{level:'B1-B2',sourceTitle:'Rain'}),'Why Rain Needs a Speck of Dust')
 assert.equal(pickHeadline(['Rain','Why Rain Needs a Speck of Dust'],{level:'B1-B2',sourceTitle:'Rain'}),'Why Rain Needs a Speck of Dust')
 assert.equal(pickHeadline(['Precipitation Requires Microscopic Nuclei','Why Rain Needs a Bit of Dust'],{level:'A1-A2',sourceTitle:'Rain'}),'Why Rain Needs a Bit of Dust')
 // Levels never share a title, overused openings lose, and an old single-string checkpoint still works.
 assert.equal(pickHeadline(['Why Rain Needs a Speck of Dust','Dust Turns Clouds Into Falling Rain'],{level:'B1-B2',taken:['Why Rain Needs a Speck of Dust']}),'Dust Turns Clouds Into Falling Rain')
 assert.equal(pickHeadline(['Why Rain Needs a Speck of Dust','Dust Turns Clouds Into Falling Rain'],{level:'B1-B2',avoidStarts:['why rain']}),'Dust Turns Clouds Into Falling Rain')
 assert.equal(pickHeadline('Dust Turns Clouds Into Falling Rain',{level:'B1-B2'}),'Dust Turns Clouds Into Falling Rain')
 assert.equal(pickHeadline(undefined,{level:'B1-B2'}),'')
 for(const h of ['Ancient Leaf That Conquered the World','How Tracks Shaped Modern Life','Titans of the Vast Open Ocean'])assert.ok(isVagueHeadline(h),h)
 assert.ok(!isVagueHeadline('The Flu That Spain Did Not Start'))
})

test('openings are stable for one article and varied across articles',()=>{
 const titles=['Rain','Spanish flu','Militarism','Library of Congress','Gun','Wheat','Qanat','Mumbai','Impala','Salt','Iodine','Jumping','Banana','Riot']
 assert.equal(openingFor('Rain'),openingFor('Rain'))
 assert.ok(new Set(titles.map(openingFor)).size>=OPENINGS.length-2)
 assert.ok(editorialBrief('Rain').includes(openingFor('Rain')))
})

test('CEFR profile treats a sentence-initial name as a name, not a C1 word',()=>{
 const page=text=>({text})
 const pages=[page('Prussia had a big army. Many men in Prussia worked for the king.'),page('Nazi Germany lost the war. People made new laws.')]
 const variants=Object.fromEntries(['A1-A2','B1-B2','C1-C2'].map(l=>[l,{headline:'How One Army Grew So Big',pages}]))
 assert.deepEqual(evaluateAbsoluteCEFRGate(variants,{sourceTitle:'Armies'}).metrics['A1-A2'].c1Words,[])
})

test('A passage can carry a card only when it is readable and names something specific', () => {
  assert.ok(isUsablePassage('In 1901 workers in Paris built a stone bridge over the river, and 300 people crossed it on the first day.'))
  assert.ok(!isUsablePassage('Competition is a rivalry where two or more parties strive for a common goal which cannot be shared.'))
  assert.ok(!isUsablePassage(''))
})

test('hard source words list only common-noun vocabulary above B2, most used first',async()=>{
 const {hardSourceWords}=await import('../wiki/editorialBrief.mjs')
 const words=hardSourceWords(['Farmers in Peru grow potatoes. Biotechnological pollination needs pollination and water.'],'Potato')
 assert.equal(words[0],'pollination')
 assert.ok(words.includes('biotechnological')||words.length===1)
 for(const easy of ['water','farmers','grow','peru'])assert.ok(!words.includes(easy))
})
