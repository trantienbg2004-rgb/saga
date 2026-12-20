import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {searchOpenverseRelevantPhotos,verifyRealPhoto} from '../wiki/batch-media.mjs'
import {makeWikiStory,readWikiCatalog,rewriteWikiCatalog,validateWikiStory} from '../wiki/catalog.mjs'
import {partitionPagesBalanced,recoverStoryPhotos,repairCatalogPhotos} from '../repair_wiki_photos.mjs'
import {analyzeRgbaPixels} from '../lib/pixelDiagramDetector.mjs'
import {validateStoryContract} from '../lib/storyContract.mjs'

const sha256=t=>createHash('sha256').update(t).digest('hex')

const makeInfo=(title,width=1200,height=800,desc='Clear historical photograph of the landmark.')=>({
 title,
 imageinfo:[{
  width,height,mime:'image/jpeg',
  thumburl:`https://upload.wikimedia.org/wikipedia/commons/a/ab/${encodeURIComponent(title.replace(/^File:/,''))}`,
  descriptionurl:`https://commons.wikimedia.org/wiki/File:${encodeURIComponent(title.replace(/^File:/,''))}`,
  extmetadata:{
   LicenseShortName:{value:'CC BY-SA 4.0'},
   LicenseUrl:{value:'https://creativecommons.org/licenses/by-sa/4.0/'},
   Artist:{value:'Test Photographer'},
   ImageDescription:{value:desc},
   ObjectName:{value:title.replace(/^File:/,'')},
   Categories:{value:'Photographs'}
  }
 }]
})

function makeTestStory(pageId,photoCount,totalPages=5){
 const source={
  pageId,sourceRevisionId:9000+pageId,sourceTitle:`Bridge ${pageId}`,
  sourceUrl:`https://en.wikipedia.org/wiki/Bridge_${pageId}`,
  sourceRevisionUrl:`https://en.wikipedia.org/w/index.php?oldid=${9000+pageId}`,
  sourceRetrievedAt:'2026-12-01T00:00:00.000Z'
 }
 const aText='The old stone bridge crossed the wide river. Workers built strong arches from grey stone. People walked across every morning with fresh food. Heavy carts rolled safely over the stones. Boats passed under high arches.'
 const bText='Engineers designed this stone bridge to carry heavy wagons across the wide river. Local masons shaped granite blocks from nearby quarries during dry seasons. They also strengthened central piers against winter floods and swift currents.'
 const cText='Nineteenth-century municipal records clearly show how the stone masonry bridge stabilized regional commerce across unpredictable currents. Hydraulic engineers anchored deep granite caissons beneath central piers to preserve navigable channels during floods and expand regional trade networks.'
 const ev=[{id:'P1',hash:sha256(bText),excerpt:bText.slice(0,200),heading:'Lead'}]
 const photos=Array.from({length:photoCount},(_,i)=>verifyRealPhoto(
  {fileTitle:`File:Bridge_${pageId}_photo_${i}.jpg`,caption:`Historical view ${i+1} of Bridge ${pageId}`,sectionIndex:i},
  makeInfo(`File:Bridge_${pageId}_photo_${i}.jpg`),
  {sourceUrl:source.sourceUrl,sourceRevisionUrl:source.sourceRevisionUrl}
 ).photo)
 const mkPages=txt=>Array.from({length:totalPages},(_,i)=>({
  text:txt,
  evidenceIds:['P1'],
  ...(photos[i]?{image:photos[i].url,caption:photos[i].caption,imageProvenance:{
   ...photos[i].provenance,
   evidence:{sourcePageId:source.pageId,sourceRevisionId:source.sourceRevisionId,fileTitle:photos[i].fileTitle,articleCaption:photos[i].caption,articleSection:'Lead',pageIndex:i}
  }}:{})
 }))
 return makeWikiStory({
  source,topic:'History & Geography',
  draft:{
   variants:{
    'A1-A2':{headline:`How Bridge ${pageId} Helped Local Trade`,pages:mkPages(aText)},
    'B1-B2':{headline:`Engineering and History of Bridge ${pageId}`,pages:mkPages(bText)},
    'C1-C2':{headline:`Structural Evolution of Historic Bridge ${pageId}`,pages:mkPages(cText)}
   }
  },
  photos:photos.map((p,i)=>({pageIndex:i,...p})),
  evidence:ev
 })
}

test('verifyRealPhoto rejects extreme aspect ratios and white-background diagrams by default',()=>{
 assert.equal(verifyRealPhoto({fileTitle:'File:Tall_strip.jpg',caption:'Tall'},makeInfo('File:Tall_strip.jpg',640,1400)).ok,false)
 assert.equal(verifyRealPhoto({fileTitle:'File:Wide_banner.jpg',caption:'Wide'},makeInfo('File:Wide_banner.jpg',2400,800)).ok,false)
 const whiteBg=verifyRealPhoto({fileTitle:'File:Cutout.jpg',caption:'Object'},makeInfo('File:Cutout.jpg',1200,800,'Product isolated on white background.'))
 assert.equal(whiteBg.ok,false)
 assert.equal(whiteBg.reason,'blocked-graphic-description')
 assert.equal(verifyRealPhoto({fileTitle:'File:Portrait.jpg',caption:'Portrait'},makeInfo('File:Portrait.jpg',800,1000)).ok,true)
})

test('Tier 1 refills missing photos strictly from the exact same Wikipedia source',async()=>{
 const story=makeTestStory(101,3,5)
 const extra=[3,4].map(i=>`File:Bridge_101_extra_${i}.jpg`)
 const fetchSource=async()=>({
  pageId:101,sourceRevisionId:9101,sourceTitle:'Bridge 101',
  sourceUrl:story.sourceUrl,sourceRevisionUrl:story.sourceRevisionUrl,
  sections:[{sectionIndex:1,heading:'History',embeddedImages:extra.map((fileTitle,i)=>({fileTitle,caption:`Extra view ${i+1}`,position:i+5}))}]
 })
 const fetchImpl=async url=>{
  const u=String(url)
  if(u.includes('commons.wikimedia.org/w/api.php')){
   return {ok:true,status:200,json:async()=>({query:{pages:extra.map(t=>makeInfo(t))}})}
  }
  return {ok:true,status:200}
 }
 const res=await recoverStoryPhotos(story,{fetchSource,fetchImpl,verifyHttp:true})
 assert.equal(res.action,'refill',res.reason)
 assert.equal(res.refilled,2)
 assert.equal(res.pageCount,5)
 for(const lvl of ['A1-A2','B1-B2','C1-C2']){
  const imgs=res.story.levelVariants[lvl].pages.map(p=>p.image)
  assert.equal(imgs.length,5)
  assert.equal(new Set(imgs.filter(Boolean)).size,5)
 }
})

test('Tier 2 co-shrinks 6-page story to 5 pages across A/B/C with balanced density',async()=>{
 const story=makeTestStory(202,5,6)
 const fetchSource=async()=>({pageId:202,sourceRevisionId:9202,sourceTitle:'Bridge 202',sourceUrl:story.sourceUrl,sourceRevisionUrl:story.sourceRevisionUrl,sections:[]})
 const fetchImpl=async()=>({ok:true,status:200})
 const res=await recoverStoryPhotos(story,{fetchSource,fetchImpl,verifyHttp:true})
 assert.equal(res.action,'shrink',res.reason)
 assert.equal(res.pageCount,5)
 assert.equal(res.story.photoCoShrunk,true)
 assert.equal(validateWikiStory(res.story).accepted,true)
 assert.equal(validateStoryContract(res.story,{requirePhotoPerPage:true}).ok,true)
 const groups=partitionPagesBalanced([{text:'a '.repeat(40)},{text:'b '.repeat(40)},{text:'c '.repeat(40)},{text:'d '.repeat(40)},{text:'e '.repeat(40)}],3)
 assert.deepEqual(groups.map(g=>g.length),[1,2,2])
})

test('Tier 3 purges articles with <5 valid photos and rebuilds shards, manifest, and catalog-index',async()=>{
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'saga-repair-'))
 try{
  const good=makeTestStory(301,5,5)
  const bad=makeTestStory(302,3,5)
  await rewriteWikiCatalog(tmp,[good,bad])
  const fetchSource=async({pageId})=>({pageId,sourceRevisionId:9000+pageId,sourceTitle:`Bridge ${pageId}`,sourceUrl:`https://en.wikipedia.org/wiki/Bridge_${pageId}`,sourceRevisionUrl:`https://en.wikipedia.org/w/index.php?oldid=${9000+pageId}`,sections:[]})
  const fetchImpl=async()=>({ok:true,status:200})
  const stats=await repairCatalogPhotos({root:tmp,apply:true,fetchSource,fetchImpl,verifyHttp:true})
  assert.equal(stats.total,2)
  assert.equal(stats.purged,1)
  assert.equal(stats.kept,1)
  const after=await readWikiCatalog(tmp)
  assert.equal(after.stories.length,1)
  assert.equal(after.stories[0].sourcePageId,301)
  assert.equal(after.manifest.total,1)
  assert.ok(after.manifest.catalogIndex.startsWith('catalog-index-'))
 }finally{
  await fs.rm(tmp,{recursive:true,force:true})
 }
})

test('searchOpenverseRelevantPhotos retrieves CC-licensed real photography and rejects diagrams/off-topic results',async()=>{
 const fetchImpl=async()=>({
  ok:true,status:200,
  json:async()=>({
   results:[
    {id:'ov1',url:'https://live.staticflickr.com/65535/test_bridge.jpg',foreign_landing_url:'https://www.flickr.com/photos/user/1',width:1200,height:900,license:'by',license_version:'2.0',creator:'Alice Photo',title:'Stone Bridge over River',tags:[{name:'bridge'}]},
    {id:'ov2',url:'https://example.org/diagram.jpg',foreign_landing_url:'https://example.org/2',width:1200,height:900,license:'by',license_version:'4.0',creator:'Bob',title:'Diagram showing Stone Bridge force',tags:[]},
    {id:'ov3',url:'https://example.org/unrelated.jpg',foreign_landing_url:'https://example.org/3',width:1200,height:900,license:'by',license_version:'4.0',creator:'Carl',title:'Tropical parrot in forest',tags:[]}
   ]
  })
 })
 const res=await searchOpenverseRelevantPhotos({sourceTitle:'Stone Bridge',sourceUrl:'https://en.wikipedia.org/wiki/Stone_Bridge',sourceRevisionUrl:'https://en.wikipedia.org/w/index.php?oldid=1'},{fetchImpl})
 assert.equal(res.photos.length,1)
 assert.equal(res.photos[0].originType,'openverse')
 assert.equal(res.photos[0].provenance.license,'CC BY 2.0')
})

test('src/ tight uncropped photo frames hug rendered images with object-fit: contain, 0px corners, transparent surface, and no shadows',async()=>{
 const [appCss,frameCss]=await Promise.all([
  fs.readFile(path.resolve('src/App.css'),'utf8'),
  fs.readFile(path.resolve('src/styles/page-frame.css'),'utf8'),
 ])
 assert.match(appCss,/\.lore-photo-tight-wrap[\s\S]*width:\s*fit-content;[\s\S]*background:\s*transparent(?:\s*!important)?;[\s\S]*border-radius:\s*0(?:\s*!important)?;[\s\S]*box-shadow:\s*none(?:\s*!important)?;/)
 assert.match(appCss,/img\.hero-photo[\s\S]*object-fit:\s*contain;[\s\S]*object-position:\s*center center;/)
 assert.match(frameCss,/\.saga-frame__media\s*\{[\s\S]*width:\s*fit-content;[\s\S]*background:\s*transparent;[\s\S]*border-radius:\s*0;/)
 assert.match(frameCss,/\.saga-frame__media\s*>\s*img\.saga-photo[\s\S]*object-fit:\s*contain;/)
})

test('pixelDiagramDetector rejects white/dark diagrams and multi-panel collages, accepts rich photography',()=>{
 const w=40,h=40
 const whiteBg=new Uint8Array(w*h*4).fill(255)
 for(let x=10;x<30;x++){const i=(20*w+x)*4;whiteBg[i]=20;whiteBg[i+1]=20;whiteBg[i+2]=20}
 assert.equal(analyzeRgbaPixels(whiteBg,w,h).ok,false)

 // Dark-background chart (black background + thin red/green plotted curve)
 const darkBg=new Uint8Array(w*h*4)
 for(let i=0;i<w*h;i++){darkBg[i*4]=8;darkBg[i*4+1]=8;darkBg[i*4+2]=12;darkBg[i*4+3]=255}
 for(let x=6;x<34;x++){const i=(Math.floor(20+5*Math.sin(x/4))*w+x)*4;darkBg[i]=220;darkBg[i+1]=80;darkBg[i+2]=40}
 const darkRes=analyzeRgbaPixels(darkBg,w,h)
 assert.equal(darkRes.ok,false)
 assert.match(darkRes.reason,/dark-bg-diagram|uniform-bg-diagram/)

 // Multi-panel collage with a solid white horizontal divider across y=20
 const collage=new Uint8Array(w*h*4)
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const i=(y*w+x)*4
  if(y===20){collage[i]=255;collage[i+1]=255;collage[i+2]=255;collage[i+3]=255}
  else{collage[i]=(x*17+y*31)%180;collage[i+1]=(x*29+y*13)%180;collage[i+2]=(x*11+y*23)%180;collage[i+3]=255}
 }
 const colRes=analyzeRgbaPixels(collage,w,h)
 assert.equal(colRes.ok,false)
 assert.equal(colRes.reason,'pixel:multi-panel-collage')

 // High-entropy varied photographic gradient/noise (no divider)
 const photo=new Uint8Array(w*h*4)
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const i=(y*w+x)*4
  photo[i]=(x*17+y*31)%210
  photo[i+1]=(x*29+y*13)%210
  photo[i+2]=(x*11+y*23)%210
  photo[i+3]=255
 }
 assert.equal(analyzeRgbaPixels(photo,w,h).ok,true)
})

test('validateStoryContract enforces 5-10 pages, 1:1 photo per page, and 60-120w density across A/B/C',()=>{
 const valid=makeTestStory(401,5,5)
 assert.equal(validateStoryContract(valid,{requirePhotoPerPage:true}).ok,true)
 const tooFewPages=structuredClone(valid)
 for(const l of ['A1-A2','B1-B2','C1-C2'])tooFewPages.levelVariants[l].pages=tooFewPages.levelVariants[l].pages.slice(0,3)
 assert.equal(validateStoryContract(tooFewPages,{requirePhotoPerPage:true}).ok,false)
 const missingPhoto=makeTestStory(403,4,5)
 const res1=validateStoryContract(missingPhoto,{requirePhotoPerPage:true})
 assert.equal(res1.ok,false)
 assert.ok(res1.errors.some(e=>e.includes('missing-photo')))
 const sparse=structuredClone(valid)
 sparse.levelVariants['A1-A2'].pages[0].text='Too short.'
 const res2=validateStoryContract(sparse,{requirePhotoPerPage:true})
 assert.equal(res2.ok,false)
 assert.ok(res2.errors.some(e=>e.includes('word-density')))
})
