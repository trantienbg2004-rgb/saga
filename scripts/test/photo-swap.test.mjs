import test from 'node:test'
import assert from 'node:assert/strict'
import {applyPhotoSwap,photoSwapPrompt,sparePhotos,withoutPhotoIssues,wrongPhotoPages} from '../wiki/photoSwap.mjs'

const LEVELS=['A1-A2','B1-B2','C1-C2']
const photo=n=>({imageId:'IMG_'+n,url:'https://x/'+n+'.jpg',provenance:{imagePageUrl:'https://x/File:'+n}})
const photos=[0,1,2,3].map(photo)
const outline=[{imageId:'IMG_0'},{imageId:'IMG_1'}]
const variants=Object.fromEntries(LEVELS.map(l=>[l,{headline:l,pages:[0,1].map(n=>({text:l+' text '+n,caption:'Old caption '+n,imageId:'IMG_'+n}))}]))

test('only the photo issues lead to a swap; the others stay for the sentence editor',()=>{
 const issues=['A1-A2:2: wrong photo "A large hailstone": not sea ice','C1-C2:2: wrong photo "A large hailstone": not sea ice','B1-B2:1: padding "It is big.": empty']
 assert.deepEqual(wrongPhotoPages(issues),[1])
 assert.deepEqual(withoutPhotoIssues(issues),[issues[2]])
})

test('spare photos leave out shown photos, photos of other articles and copies of one file',()=>{
 const copy={...photo(3),imageId:'IMG_9',url:'https://x/3-small.jpg'}
 assert.deepEqual(sparePhotos([...photos,copy],outline,new Set(['https://x/2.jpg'])).map(p=>p.imageId),['IMG_3'])
})

test('a swap changes photo and caption at all three levels and keeps every text',()=>{
 const spares=sparePhotos(photos,outline)
 assert.deepEqual(photoSwapPrompt([1],spares,variants,'Ice').schema.properties.card_2.properties.imageId.enum,['IMG_2','IMG_3','none'])
 const done=applyPhotoSwap(variants,outline,[1],{card_2:{imageId:'IMG_3',caption:'Sea ice near Greenland.'}},spares)
 for(const l of LEVELS){
  assert.deepEqual(done.variants[l].pages[1],{text:l+' text 1',caption:'Sea ice near Greenland',imageId:'IMG_3'})
  assert.deepEqual(done.variants[l].pages[0],variants[l].pages[0])
 }
 assert.deepEqual(done.outline.map(o=>o.imageId),['IMG_0','IMG_3'])
 assert.equal(outline[1].imageId,'IMG_1')
})

test('no fitting photo, or one photo for two cards, is not a repair',()=>{
 const spares=sparePhotos(photos,outline),same={imageId:'IMG_2',caption:'Sea ice near land'}
 assert.equal(applyPhotoSwap(variants,outline,[1],{card_2:{imageId:'none',caption:''}},spares),null)
 assert.equal(applyPhotoSwap(variants,outline,[0,1],{card_1:same,card_2:same},spares),null)
})
