import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {discoverWikiCandidates} from '../wiki/discovery.mjs'

const base=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..')

test('NYT-inspired Playfair Display, Source Serif 4, and Libre Franklin fonts are loaded and stay identical across page 1 and continued pages',async()=>{
 const html=await fs.readFile(path.join(base,'index.html'),'utf8')
 const indexCss=await fs.readFile(path.join(base,'src','index.css'),'utf8')
 const css=await fs.readFile(path.join(base,'src','App.css'),'utf8')
 assert.match(html,/fonts\.googleapis\.com\/css2\?[^"]*Playfair\+Display[^"]*display=swap/)
 assert.match(html,/fonts\.googleapis\.com\/css2\?[^"]*Source\+Serif\+4[^"]*display=swap/)
 assert.match(html,/fonts\.googleapis\.com\/css2\?[^"]*Libre\+Franklin[^"]*display=swap/)
 assert.match(indexCss,/--font-head:\s*'Playfair Display'/)
 assert.match(indexCss,/--font-body:\s*'Source Serif 4'/)
 assert.match(indexCss,/--font-ui:\s*'Libre Franklin'/)
 assert.match(css,/\/\* NYT-INSPIRED SITE-WIDE FONT LAYER[\s\S]*\.lore-editorial-v5 \.reader-gesture \.article-heading h1,\s*\.lore-editorial-v5 \.reader-gesture \.article-heading\.article-heading-continued h1[\s\S]*font-family:\s*var\(--font-head\);[\s\S]*font-weight:\s*700;/)
 assert.match(css,/\/\* NYT EDITORIAL HEADLINE TYPOGRAPHY[\s\S]*text-transform:none;/)
 assert.match(css,/\/\* NYT EDITORIAL HEADLINE TYPOGRAPHY[\s\S]*opacity:1;/)
})

test('GitHub Actions workflow runs directly on main without old staging branch dependency and accepts configured API key secrets',async()=>{
 const yml=await fs.readFile(path.join(base,'.github','workflows','saga-auto-publish.yml'),'utf8')
 assert.doesNotMatch(yml,/feat\/saga-wikipedia-first-20261020/)
 assert.match(yml,/ref:\s*main/)
 assert.match(yml,/GEMINI_API_KEY:\s*\$\{\{\s*secrets\.GEMINI_API_KEY\s*\}\}/)
 assert.match(yml,/SAGA_IMAGE_TEST_API_KEY:\s*\$\{\{\s*secrets\.SAGA_IMAGE_TEST_API_KEY\s*\}\}/)
 assert.match(yml,/node scripts\/publish_wiki_batch\.mjs/)
 assert.match(yml,/node scripts\/build-reader-index\.mjs/)
})

test('category discovery follows bounded continuation pages before ranking',async()=>{
 const calls=[]
 const fetchImpl=async url=>{
  const u=new URL(url);calls.push(u)
  const data=u.searchParams.get('list')==='categorymembers'
   ?{query:{categorymembers:[{pageid:u.searchParams.has('cmcontinue')?43:42,
      title:u.searchParams.has('cmcontinue')?'Second election':'First election',ns:0}]},
     ...(!u.searchParams.has('cmcontinue')?{continue:{cmcontinue:'next-page'}}:{})}
   :{query:{pages:[{pageid:42,title:'First election',ns:0,length:30000,fullurl:'https://en.wikipedia.org/wiki/First_election'},
      {pageid:43,title:'Second election',ns:0,length:30000,fullurl:'https://en.wikipedia.org/wiki/Second_election'}]}}
  return {ok:true,status:200,json:async()=>data}
 }
 const result=await discoverWikiCandidates({topic:'Politics',fetchImpl,seedLimit:1,subcategoryLimit:0,maxCategoryPages:2})
 assert.deepEqual(new Set(result.candidates.map(row=>row.pageId)),new Set([42,43]))
 assert.equal(calls.filter(url=>url.searchParams.get('list')==='categorymembers').length,2)
})
