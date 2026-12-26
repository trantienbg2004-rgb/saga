// Build a compact, verified global catalog; full article text stays in shards.
import fs from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {canonicalStoryKey,readWikiCatalog,validateWikiStory,WIKI_TARGET_STORIES,WIKI_TARGET_PER_TOPIC} from './wiki/catalog.mjs'
import {validateStoryContract} from './lib/storyContract.mjs'
import {WIKI_TOPICS} from './wiki/discovery.mjs'
const base=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')
export async function pruneStaleWikiIndexes(root=base){
 const dir=path.join(root,'public','wiki-reader')
 const manifest=JSON.parse(await fs.readFile(path.join(dir,'manifest.json'),'utf8'))
 const files=await fs.readdir(dir).catch(()=>[])
 const removed=[]
 for(const file of files){
  if(/^catalog-index-[0-9a-f]{12}\.json$/.test(file)&&file!==manifest.catalogIndex){
   await fs.unlink(path.join(dir,file))
   removed.push(file)
  }
 }
 return removed
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 pruneStaleWikiIndexes(base)
  .then(removed=>verifyWikiRelease().then(v=>console.log(`SAGA WIKI INDEX: ${v.total} stories, ready=${v.ready}${removed.length?`, pruned=${removed.join(',')}`:''}`)))
  .catch(e=>{console.error(e);process.exitCode=1})
}

export async function verifyWikiRelease(root=base,{requirePhotoPerPage=false}={}){
 const {manifest,entries,stories}=await readWikiCatalog(root)
 if(!manifest)return {total:0,ready:false}
 const ids=new Set(),images=new Set(),counts=Object.fromEntries(WIKI_TOPICS.map(topic=>[topic,0]))
 for(const story of stories){
  const gate=validateWikiStory(story)
  const key=canonicalStoryKey(story)
  if(!gate.accepted||!key||ids.has(key))throw Error('Invalid or duplicate Wiki story')
  if(requirePhotoPerPage){
   const contract=validateStoryContract(story,{requirePhotoPerPage:true,requirePhotoDimensions:true})
   if(!contract.ok)throw Error(`Story contract failed (${story.sourcePageId??story.id}): ${contract.errors.join(',')}`)
  }
  ids.add(key);counts[story.category]++
  for(const page of story.pages)if(page.image){
   if(images.has(page.image))throw Error('Repeated Wiki photo across stories')
   images.add(page.image)
  }
 }
 if(stories.length!==entries.length||manifest.total!==stories.length)throw Error('Wiki catalog total mismatch')
 const shouldBeReady=stories.length>0
 const currentTarget=manifest.targetStories===WIKI_TARGET_STORIES&&manifest.targetPerTopic===WIKI_TARGET_PER_TOPIC
 const previousTarget=manifest.targetStories===50&&manifest.targetPerTopic===5
 const targetMet=stories.length>=manifest.targetStories&&
  WIKI_TOPICS.every(topic=>counts[topic]>=manifest.targetPerTopic)
 if((!currentTarget&&!previousTarget)||manifest.ready!==shouldBeReady||manifest.targetMet!==targetMet||
  manifest.withVerifiedPhoto!==stories.length||manifest.verifiedImageCount!==images.size)throw Error('Wiki release readiness mismatch')
 return {total:stories.length,ready:manifest.ready,targetMet,byTopic:counts,images:images.size}
}
