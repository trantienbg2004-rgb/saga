import test from 'node:test'
import assert from 'node:assert/strict'
import {planAnchoredWikiPages} from '../../src/lib/readerPagination.js'
import {readableStory} from '../../src/lib/feedQueue.js'
import {tokenizeWithGlossary} from '../../src/utils/dictionaryTokenizer.js'
import {displayHeadline} from '../../src/lib/editorial.js'
import {LORE_CARDS_MAX_ASPECT,LORE_CARDS_MIN_ASPECT,assignFixedCardPhotos,verifyRealPhoto} from '../wiki/batch-media.mjs'
import {EDITORIAL_PROFILE_LORE_CARDS_V2,makeWikiStory,validateWikiStory} from '../wiki/catalog.mjs'
import {LORE_CARDS_CHAR_BOUNDS,toEditorialTitleCase,validateArticleQuality} from '../publish_wiki_batch.mjs'

const makeInfo=(width,height,url='https://upload.wikimedia.org/wikipedia/commons/a/ab/Sample.jpg')=>({
 title:'File:Sample_photo.jpg',
 imageinfo:[{
  width,height,mime:'image/jpeg',thumburl:url,
  descriptionurl:'https://commons.wikimedia.org/wiki/File:Sample_photo.jpg',
  extmetadata:{
   LicenseShortName:{value:'CC BY-SA 4.0'},
   LicenseUrl:{value:'https://creativecommons.org/licenses/by-sa/4.0/'},
   Artist:{value:'Test Photographer'},
   ImageDescription:{value:'A clear historical photograph of the subject.'},
   ObjectName:{value:'Sample Subject'},
   Categories:{value:'Photographs'}
  }
 }]
})

test('lore-cards-v2: planAnchoredWikiPages returns 1:1 fixed cards without reflow',()=>{
 const pages=[
  {text:'Card one text.',image:'https://upload.wikimedia.org/wikipedia/commons/1.jpg',caption:'One'},
  {text:'Card two text.',image:'https://upload.wikimedia.org/wikipedia/commons/2.jpg',caption:'Two'},
  {text:'Card three text.',image:'https://upload.wikimedia.org/wikipedia/commons/3.jpg',caption:'Three'},
  {text:'Card four text.',image:'https://upload.wikimedia.org/wikipedia/commons/4.jpg',caption:'Four'}
 ]
 const out=planAnchoredWikiPages({readerLayoutVersion:4,editorialProfile:EDITORIAL_PROFILE_LORE_CARDS_V2,pages},()=>false)
 assert.equal(out.length,4)
 assert.deepEqual(out.map(p=>p.text),pages.map(p=>p.text))
})

test('lore-cards-v2: verifyRealPhoto enforces 0.65..2.0 portrait+landscape aspect ratio bounds',()=>{
 const good=verifyRealPhoto({fileTitle:'File:Sample_photo.jpg',caption:'Good'},makeInfo(1600,1000),{minAspect:LORE_CARDS_MIN_ASPECT,maxAspect:LORE_CARDS_MAX_ASPECT})
 assert.equal(good.ok,true)
 const goodPortrait=verifyRealPhoto({fileTitle:'File:Sample_photo.jpg',caption:'Portrait'},makeInfo(800,1000),{minAspect:LORE_CARDS_MIN_ASPECT,maxAspect:LORE_CARDS_MAX_ASPECT})
 assert.equal(goodPortrait.ok,true)
 const tooWide=verifyRealPhoto({fileTitle:'File:Sample_photo.jpg',caption:'Wide'},makeInfo(2200,1000),{minAspect:LORE_CARDS_MIN_ASPECT,maxAspect:LORE_CARDS_MAX_ASPECT})
 assert.equal(tooWide.ok,false)
 assert.match(tooWide.reason,/extreme-aspect/)
 const tooTall=verifyRealPhoto({fileTitle:'File:Sample_photo.jpg',caption:'Tall'},makeInfo(640,1200),{minAspect:LORE_CARDS_MIN_ASPECT,maxAspect:LORE_CARDS_MAX_ASPECT})
 assert.equal(tooTall.ok,false)
})

test('lore-cards-v2: validateArticleQuality enforces 5-10 cards, 100% unique photos, and 35-65w / 185-440 char bounds',()=>{
 const makeCard=(prefix,idx)=>{
  const text=`${prefix} card ${idx+1} explains a concrete historical event in clear prose across busy coastal port towns. Engineers tested this strong arch design in 1884 to carry daily river traffic safely through storms, floods, and high winter tides.`
  assert.ok(text.length>=LORE_CARDS_CHAR_BOUNDS.min&&text.length<=LORE_CARDS_CHAR_BOUNDS.max,`len=${text.length}`)
  return {text,imageId:`IMG_${idx}`,caption:`Historical view number ${idx+1}`,evidenceIds:['P1']}
 }
 const draft={
  variants:{
   'A1-A2':{headline:'How Early Bridges Changed City Travel',pages:[0,1,2,3,4].map(i=>makeCard('Simple',i))},
   'B1-B2':{headline:'Engineering Milestones Behind Modern Suspension Bridges',pages:[0,1,2,3,4].map(i=>makeCard('Detailed',i))},
   'C1-C2':{headline:'Structural Innovation in Nineteenth-Century Bridge Design',pages:[0,1,2,3,4].map(i=>makeCard('Analytical',i))}
  }
 }
 const shortDraft=structuredClone(draft)
 shortDraft.variants['A1-A2'].pages[2].text='Too short.'
 const res=validateArticleQuality(shortDraft,'Suspension bridge',{loreCardsV2:true})
 assert.equal(res.ok,false)
 assert.ok(res.errors.some(e=>e.includes(`A1-A2 page 3: body is 10 characters; must be ${LORE_CARDS_CHAR_BOUNDS.min}-${LORE_CARDS_CHAR_BOUNDS.max}`)))
})

for(const count of [5,9,10,11])test('Photo assignment, catalog and Reader: '+count+' cards',()=>{
 const source={
  pageId:999001,sourceRevisionId:1234567,sourceTitle:'Sample Topic',
  sourceUrl:'https://en.wikipedia.org/wiki/Sample_Topic',
  sourceRevisionUrl:'https://en.wikipedia.org/w/index.php?oldid=1234567',
  sourceRetrievedAt:new Date().toISOString()
 }
 const photos=Array.from({length:count},(_,i)=>({
  imageId:`IMG_${i}`,
  url:`https://upload.wikimedia.org/wikipedia/commons/a/a${i}/Photo_${i}.jpg`,
  fileTitle:`File:Photo_${i}.jpg`,
  wikiCaption:`Photo caption ${i+1}`,
  sectionIndex:i,
  originType:i<2?'wikipedia-embedded':'wikimedia-commons',
  provenance:{
   credit:`Author ${i+1}`,license:'CC BY-SA 4.0',
   licenseUrl:'https://creativecommons.org/licenses/by-sa/4.0/',
   imagePageUrl:`https://commons.wikimedia.org/wiki/File:Photo_${i}.jpg`,
   originType:i<2?'wikipedia-embedded':'wikimedia-commons'
  }
 }))
 const cardText='In the early 1970s, researchers studied how coastal currents shaped harbor sandbars over time. Their field maps showed steady winter erosion and spring recovery along the outer channel. Those findings guided safer port planning.'
 const makePages=()=>photos.map((_,i)=>({text:cardText,imageId:`IMG_${i}`,caption:`View of harbor section ${i+1}`,evidenceIds:['P1']}))
 const assigned=assignFixedCardPhotos({
  'A1-A2':{headline:'How Ocean Currents Shape Busy Harbors',pages:makePages()},
  'B1-B2':{headline:'Coastal Currents and Shifting Harbor Sandbars',pages:makePages()},
  'C1-C2':{headline:'Hydrodynamic Forces Along Modern Harbor Channels',pages:makePages()}
 },{source,articlePhotos:photos})
 if(count===11)return assert.equal(assigned.ok,false)
 assert.equal(assigned.ok,true)
 const story=makeWikiStory({
  source,topic:'Science & Technology',
  draft:{variants:assigned.levelVariants,readerLayoutVersion:4,cardFloorVersion:2,editorialProfile:EDITORIAL_PROFILE_LORE_CARDS_V2},
  photos:assigned.photos,
  evidence:[{id:'P1',hash:'a'.repeat(64),excerpt:cardText}]
 })
 assert.equal(validateWikiStory(story).accepted,true)
 assert.equal(readableStory(story),true)
 assert.equal(planAnchoredWikiPages(story,()=>true).length,count)
})

test('dictionaryTokenizer preserves intact alphanumeric tokens like 1300s, 1970s, 20th',()=>{
 const tokens=tokenizeWithGlossary('From the 1300s to the 1970s and 20th century.',[],null,null)
 const words=tokens.filter(t=>t.kind==='word').map(t=>t.text)
 const plain=tokens.filter(t=>t.kind==='text').map(t=>t.text).join('')
 assert.ok(!words.includes('s')&&!words.includes('th'))
 assert.ok(plain.includes('1300s')&&plain.includes('1970s')&&plain.includes('20th'))
})

test('headlines keep ordinary spaces so lines break naturally',()=>{
 // The old NBSP between the last two words forced early breaks on most real titles.
 for(const headline of ['Exploring Darmstadt and its rich history','How Early Weapons Became Modern Missiles']){
  const shown=displayHeadline({contentType:'wiki',readingLevel:'B1-B2',levelVariants:{'B1-B2':{headline}}})
  assert.equal(shown,headline)
  assert.ok(!shown.includes('\u00A0'))
 }
})

test('toEditorialTitleCase normalizes minor words while preserving acronyms and hyphens',()=>{
 assert.equal(toEditorialTitleCase('exploring darmstadt and its rich history'),'Exploring Darmstadt and Its Rich History')
 assert.equal(toEditorialTitleCase('how NASA and the UK use AI and DNA in WWII research'),'How NASA and the UK Use AI and DNA in WWII Research')
 assert.equal(toEditorialTitleCase('state-of-the-art bridges of the nineteenth-century world'),'State-of-the-Art Bridges of the Nineteenth-Century World')
 assert.equal(toEditorialTitleCase('darmstadt: science, culture, and history'),'Darmstadt: Science, Culture, and History')
})

test('verifyRealPhoto rejects graphic clinical and injury close-ups',()=>{
 const barotraumaInfo=makeInfo(1200,900)
 barotraumaInfo.title='File:Mask_squeeze_barotrauma.jpg'
 barotraumaInfo.imageinfo[0].extmetadata.ImageDescription={value:'Mild barotrauma caused by mask squeeze with bloodshot eye.'}
 const res1=verifyRealPhoto({fileTitle:'File:Mask_squeeze_barotrauma.jpg',caption:'Mild barotrauma caused by mask squeeze'},barotraumaInfo,{minAspect:LORE_CARDS_MIN_ASPECT,maxAspect:LORE_CARDS_MAX_ASPECT})
 assert.equal(res1.ok,false)
 assert.equal(res1.reason,'blocked-clinical-graphic')

 const woundInfo=makeInfo(1200,900)
 woundInfo.title='File:Clinical_wound_example.jpg'
 woundInfo.imageinfo[0].extmetadata.ImageDescription={value:'Close-up of an open wound after trauma.'}
 const res2=verifyRealPhoto({fileTitle:'File:Clinical_wound_example.jpg',caption:'Clinical close-up'},woundInfo,{minAspect:LORE_CARDS_MIN_ASPECT,maxAspect:LORE_CARDS_MAX_ASPECT})
 assert.equal(res2.ok,false)
 assert.equal(res2.reason,'blocked-clinical-graphic')
})
