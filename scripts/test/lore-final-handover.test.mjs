import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..')
const read=p=>fs.readFile(path.join(root,p),'utf8')
const exists=p=>fs.access(path.join(root,p)).then(()=>true,()=>false)
test('Legacy lore publisher is archived while files remain available for recovery',async()=>{
 assert.equal(await exists('.github/workflows/daily-lore-library.yml'),false,'legacy lore workflow is no longer active')
 for(const old of ['daily-stories.yml','daily-world-reader.yml','v22a-newsroom.yml']){
  assert.equal(await exists('.github/workflows/'+old),false,'old schedule is no longer active: '+old)
 }
})
test('Closing card stays minimal without Source button while full attributions remain accessible via FullArticleModal',async()=>{
 const app=await read('src/App.jsx')
 const modal=await read('src/components/FullArticleModal.jsx')
 assert.doesNotMatch(app,/className="story-end-credits story-end-attribution"/)
 assert.doesNotMatch(app,/>Source<\/button>/)
 assert.match(app,/<a className="story-end-cta"[^>]*>Read the full article<\/a>/)
 assert.doesNotMatch(app,/className="story-end-cta"[^\n]*[↗→]/)
 assert.doesNotMatch(app,/>Sources &amp; credits<\/button>/)
 assert.match(app,/setShowCredits\(true\)/)
 assert.match(modal,/className="full-article-credits-btn"/)
 assert.match(modal,/>\s*Image credits\s*<\/button>/)
 assert.match(app,/<strong>Text license:<\/strong>/)
 assert.match(app,/Image attributions/)
 assert.match(app,/Image license ↗/)
 assert.match(app,/words.*setWords/s)
})
