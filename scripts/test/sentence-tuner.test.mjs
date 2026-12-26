import test from 'node:test'
import assert from 'node:assert/strict'
import {applyReviewSentences,applySentences,draftDeficit,reviewRows,weakSentences} from '../wiki/sentenceTuner.mjs'

const page=text=>({pages:[{text}]})
const draft=()=>({
 'A1-A2':{headline:'How a River Helps a Town',...page('The river helps the town every day. People drink its water and grow food near it. The inhabitants utilize subterranean aqueducts. Children play by the river after school. Boats bring fish and bread to the small market. Many people work there.')},
 'B1-B2':{headline:'How a River Helps a Town',...page('The river supports the town in several ways. Residents drink its water and grow food along the banks. Boats deliver goods to the market each morning. Many local jobs depend on this traffic, so people protect the river from waste.')},
 'C1-C2':{headline:'How a River Sustains a Town',...page('The river sustains the settlement in remarkably diverse ways, irrigating fertile fields and supplying households with drinking water. Merchants rely on its steady traffic, and the prospect of contamination provokes fierce local resistance.')},
})
const same=(a,b)=>(a.match(/\d+/g)||[]).join()===(b.match(/\d+/g)||[]).join()

test('the sentence editor targets hard sentences and accepts only measured improvements',()=>{
 const variants=draft(),before=draftDeficit(variants,'River').total
 const row=weakSentences(variants,'River').find(r=>r.id==='A1_3')
 assert.ok(row.avoid.length)
 const reply={A1_3:['The inhabitants exploit subterranean conduits.','Old stone pipes under the ground also carry water.']}
 const out=applySentences(variants,[row],reply,{sourceTitle:'River',sameAnchors:same})
 assert.equal(out.applied,1)
 assert.ok(out.deficit<before)
 assert.match(out.variants['A1-A2'].pages[0].text,/near it\. Old stone pipes under the ground also carry water\. Children/)
 assert.equal(variants['A1-A2'].pages[0].text,draft()['A1-A2'].pages[0].text)
 for(const bad of [{},{A1_3:['Two parts. Not one.']},{A1_3:['Old pipes carry 5 loads of water.']},{A1_3:['No full stop']}])
  assert.equal(applySentences(variants,[row],bad,{sourceTitle:'River',sameAnchors:same}).applied,0)
})

test('review corrections touch only the quoted sentences and headlines',()=>{
 const variants=draft()
 for(const l of Object.keys(variants))variants[l].pages[0].evidenceIds=['P1']
 const issues=['A1-A2:1: unsupported claim "Many people work there" (source: "a small market"): not stated','C1-C2:1: unclear sentence "How a River Sustains a Town": vague','A1-A2:1: padding "Boats bring fish and bread": filler']
 const rows=reviewRows(variants,issues)
 assert.deepEqual(rows.map(r=>r.id),['A1_6','C_headline','A1_5'])
 assert.equal(reviewRows(variants,['A1-A2:1: padding "words that are not on the card": x']),null)
 const reply={A1_6:['Many people work there.','Shops open early in the day.'],C_headline:['Where One River Feeds a Whole Town','Where a River Feeds a Town'],A1_5:['Boats carry goods to the market.','Boats bring goods.']}
 const next=applyReviewSentences(variants,rows,reply,'River')
 assert.match(next['A1-A2'].pages[0].text,/after school\. Boats (carry goods to the market|bring goods)\. Shops open early in the day\.$/)
 assert.match(next['C1-C2'].headline,/^Where/)
 assert.deepEqual(next['B1-B2'],variants['B1-B2'])
 assert.equal(applyReviewSentences(variants,rows,{...reply,A1_6:['Many people work there.']},'River'),null)
 // A photo caption is corrected once and stays identical on the three levels.
 for(const l of Object.keys(variants))variants[l].pages[0].caption='A bridge in Rome'
 const [row]=reviewRows(variants,['B1-B2:1: wrong photo "A bridge in Rome": shows Paris'],[{record:'Bridge in Paris'}])
 assert.deepEqual([row.id,row.photoRecord],['caption_1','Bridge in Paris'])
 const fixed=applyReviewSentences(variants,[row],{caption_1:['A bridge in Paris.','x']},'River')
 assert.equal(new Set(Object.values(fixed).map(v=>v.pages[0].caption)).size,1)
})

test('corrections of one card are chosen together so that the three lengths still match',()=>{
 const variants=draft()
 for(const l of Object.keys(variants))variants[l].pages[0].evidenceIds=['P1']
 const size=l=>variants[l].pages[0].text.length
 const rows=reviewRows(variants,['B1-B2:1: unsupported claim "Boats deliver goods to the market each morning": x','C1-C2:1: unsupported claim "Merchants rely on its steady traffic": x'])
 const long='Merchants depend on the boats, and the townspeople, who remember years when the traffic stopped altogether, fiercely resist anything that could contaminate the water again.'
 const fit='Merchants depend on its steady traffic, and any sign of contamination provokes fierce local resistance.'
 const next=applyReviewSentences(variants,rows,{B1_3:['Boats bring goods.','Boats bring goods to the market every morning.'],C1_2:[long,fit]},'River')
 const sizes=Object.values(next).map(v=>v.pages[0].text.length)
 assert.ok(Math.max(...sizes)<=285&&Math.max(...sizes)-Math.min(...sizes)<=60,sizes.join())
 assert.ok(size('A1-A2')===next['A1-A2'].pages[0].text.length)
})

test('a card that says one thing twice and a clause without a main sentence are found', async () => {
 const {proseIssues,reviewRows}=await import('../wiki/sentenceTuner.mjs')
 const variants={'B1-B2':{headline:'H',pages:[
  {text:'The walls were wide at the base. Which provided a broad foundation for the city. Whereas stone broke, soil absorbed the hits.'},
  {text:'Independent traders smuggled the chests into China. Although it was illegal, independent traders smuggled the standardized chests of opium into China.'},
  {text:'Which city built it? Nobody knows. The river froze in winter, so the mill stopped. In spring the river thawed and the mill opened again.'},
 ]}}
 const found=proseIssues(variants)
 assert.deepEqual(found.map(x=>x.split(' "')[0]),['B1-B2:1: broken sentence','B1-B2:2: repeated sentence'])
 assert.deepEqual(reviewRows(variants,found).map(r=>r.id),['B1_2','B2_2'])
})

test('a sentence that tells a fact of the same card again is caught, a comparison is not', async () => {
 const {proseIssues}=await import('../wiki/sentenceTuner.mjs')
 const card=text=>proseIssues({'B1-B2':{headline:'H',pages:[{text}]}}).length
 assert.equal(card('One project will return 360 ancient stones and add 90 new pieces. One project will return up to 360 ancient stones to a wall and add just 90 new pieces of marble.'),1)
 assert.equal(card('A temple was destroyed by war. A temple used to store gunpowder was eventually destroyed by a war.'),1)
 assert.equal(card('High above the air, it could get much clearer pictures than telescopes on the ground. But its first pictures were not clear.'),0)
})
