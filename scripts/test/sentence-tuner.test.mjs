import test from 'node:test'
import assert from 'node:assert/strict'
import {applySentences,draftDeficit,weakSentences} from '../wiki/sentenceTuner.mjs'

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
