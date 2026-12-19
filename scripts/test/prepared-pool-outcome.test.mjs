import test from 'node:test'
import assert from 'node:assert/strict'
import {bindPreparedPackets,deferFailedCandidate,syncPreparedOutcomes} from '../publish_wiki_batch.mjs'
import {canonicalStoryKey} from '../../scripts/wiki/catalog.mjs'

const NOW=Date.parse('2026-12-19T00:00:00Z')
const packet=item=>({key:canonicalStoryKey({sourcePageId:item.pageId,sourceOrigin:item.sourceOrigin,sourceId:item.sourceId,sourceUrl:item.sourceUrl}),item:{...item}})

test('a rejected prepared candidate is recorded on the queue item and never returns first',()=>{
 const queue=[{title:'Theft',pageId:30757,topic:'Politics',status:'pending'}]
 const packets=[packet(queue[0])]
 const [entry]=bindPreparedPackets(packets,queue,NOW)
 entry.status='skipped_quality'
 entry.qualityErrors=['caption_truncated']
 syncPreparedOutcomes([entry],queue)
 assert.equal(queue.length,1)
 assert.equal(queue[0].status,'skipped_quality')
 assert.deepEqual(queue[0].qualityErrors,['caption_truncated'])
 assert.ok(!Object.keys(queue[0]).some(k=>k.startsWith('_')),'transient fields must not reach the queue file')
 assert.equal(bindPreparedPackets(packets,queue,NOW).length,0)
})

test('a candidate queued by title keeps the page id resolved while preparing',()=>{
 const queue=[{title:'Theft',pageId:null,topic:'Politics',status:'pending'}]
 const [entry]=bindPreparedPackets([packet({...queue[0],pageId:30757})],queue,NOW)
 assert.equal(entry.pageId,30757)
 entry.status='published'
 syncPreparedOutcomes([entry],queue)
 assert.equal(queue[0].pageId,30757)
 assert.equal(queue[0].status,'published')
})

test('a deferred prepared candidate waits for its retry time',()=>{
 const queue=[{title:'Pet',pageId:25079,topic:'Society',status:'pending'}]
 const packets=[packet(queue[0])]
 const [entry]=bindPreparedPackets(packets,queue,NOW)
 deferFailedCandidate(entry,'boom',NOW)
 syncPreparedOutcomes([entry],queue)
 assert.equal(bindPreparedPackets(packets,queue,NOW+3600_000).length,0)
 assert.equal(bindPreparedPackets(packets,queue,NOW+7*3600_000).length,1)
})

test('an open-source candidate outside the queue is added only once it has an outcome',()=>{
 const queue=[]
 const item={title:'Reef',sourceOrigin:'plos',sourceId:'p1',sourceUrl:'https://example.org/p1',topic:'Nature',status:'pending'}
 const [entry]=bindPreparedPackets([packet(item)],queue,NOW)
 syncPreparedOutcomes([entry],queue)
 assert.equal(queue.length,0)
 entry.status='skipped_quality'
 syncPreparedOutcomes([entry],queue);syncPreparedOutcomes([entry],queue)
 assert.equal(queue.length,1)
 assert.equal(queue[0].status,'skipped_quality')
})
