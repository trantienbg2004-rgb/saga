import test from 'node:test'
import assert from 'node:assert/strict'
import {PIXEL_POLICY_VERSION,filterPhotosByPixels} from '../lib/pixelDiagramDetector.mjs'

const N=64
const raster=fn=>{const rgba=new Uint8Array(N*N*4);for(let y=0;y<N;y++)for(let x=0;x<N;x++)rgba.set([...fn(x,y),255],(y*N+x)*4);return {width:N,height:N,rgba}}
const IMAGES={
 eclipse:raster((x,y)=>Math.hypot(x-32,y-32)<11?[250,190-y,90]:[4,4,6]),
 chart:raster((x,y)=>x>12&&x<52&&(x%8<2)&&y>20?[40,90,200]:[255,255,255]),
 street:raster((x,y)=>[(x*37+y*11)%256,(x*13+y*29)%256,(x*7+y*53)%256]),
}
const photos=['eclipse','chart','street'].map(name=>({url:`https://upload.example/${name}.jpg`,fileTitle:name}))
const decoder={decode:async buf=>IMAGES[buf.toString()]}
const makeFetch=(status=200)=>{const calls=[];const fn=async url=>{calls.push(url);const name=url.match(/(\w+)\.jpg/)[1];return {ok:status===200,status,headers:{get:()=>'image/jpeg'},arrayBuffer:async()=>Buffer.from(name)}};fn.calls=calls;return fn}
const memoryCache=()=>{const m=new Map();return {m,get:(ns,k)=>m.get(ns+k)??null,set:(ns,k,v)=>m.set(ns+k,v)}}

test('an ambiguous dark-background photo goes on to the image check, a white chart does not',async()=>{
 const refused=[]
 const out=await filterPhotosByPixels(photos,{fetchImpl:makeFetch(),browserDecoder:decoder,deferAmbiguous:true,onReject:(p,r)=>refused.push([p.fileTitle,r])})
 assert.deepEqual(out.map(p=>p.fileTitle),['street','eclipse'])
 assert.deepEqual(out.map(p=>p.imageId),['IMG_0','IMG_1'])
 assert.match(out[1].pixelSuspect,/^pixel:/)
 assert.equal(refused.length,1)
 assert.match(refused[0][1],/white-bg-diagram/)
})

test('without an image check afterwards ambiguous photos stay refused',async()=>{
 const out=await filterPhotosByPixels(photos,{fetchImpl:makeFetch(),browserDecoder:decoder})
 assert.deepEqual(out.map(p=>p.fileTitle),['street'])
})

test('verdicts are cached under the policy version, failed downloads are not cached',async()=>{
 const cache=memoryCache()
 assert.equal((await filterPhotosByPixels(photos,{fetchImpl:makeFetch(503),browserDecoder:decoder,cache})).length,0)
 assert.equal(cache.m.size,0)
 const ok=makeFetch()
 await filterPhotosByPixels(photos,{fetchImpl:ok,browserDecoder:decoder,cache})
 await filterPhotosByPixels(photos,{fetchImpl:ok,browserDecoder:decoder,cache})
 assert.equal(ok.calls.length,3)
 assert.ok([...cache.m.keys()].every(k=>k.includes(PIXEL_POLICY_VERSION)))
})

test('JPEG without decoder fails closed; rate limits stop downloads immediately',async()=>{
 assert.deepEqual(await filterPhotosByPixels(photos,{fetchImpl:makeFetch()}),[])
 const limited=makeFetch(429)
 await assert.rejects(filterPhotosByPixels(photos,{fetchImpl:limited}),{name:'WikiApiPause'})
 assert.equal(limited.calls.length,1)
})
