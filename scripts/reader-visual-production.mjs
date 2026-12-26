// Read-only production audit. Select real public catalog entries; never
// replace article text, JavaScript, styles, or image responses.
import { V3_PAGE_COUNT_BOUNDS, minimumReaderPages } from '../src/lib/v3ContentUiContract.js'
import { chromium } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
const base='https://saga.id.vn/'
const out='test-results/production-baseline'
const viewports=[{width:1366,height:768},{width:390,height:844},{width:430,height:932}]
const levels=[['A1-A2','A (A1-A2 Beginner)'],['B1-B2','B (B1-B2 Intermediate)'],['C1-C2','C (C1-C2 Advanced)']]
const norm=s=>String(s||'').replace(/\s+/g,' ').replace(/\s+([.,!?;:])/g,'$1').trim()
await mkdir(out,{recursive:true})
const browser=await chromium.launch({headless:true})
const report={url:base,articles:[],errors:[]}
try{
 const context=await browser.newContext({viewport:viewports[0],serviceWorkers:'block'})
 try{
   await context.route(/firebase|identitytoolkit|securetoken|accounts\.google/,route=>route.abort())
   const page=await context.newPage()
   const shards=[]
   page.on('response',res=>{
    if(/\/wiki-reader\/.*\d{4,}\.json$/.test(new URL(res.url()).pathname)&&res.ok()){
     shards.push(res.json().catch(err=>{report.errors.push(err.message);return []}))
    }
   })
   const manifest=await (await context.request.get(base+'wiki-reader/manifest.json',{timeout:15000})).json()
   const index=await (await context.request.get(base+'wiki-reader/'+manifest.catalogIndex,{timeout:15000})).json()
   if(!manifest.contentHash||index.contentHash!==manifest.contentHash||index.entries.length!==manifest.total)throw Error('Live catalog mismatch')
   const response=await page.goto(base,{waitUntil:'domcontentloaded',timeout:20000})
   if(!response?.ok())throw Error('Production navigation failed')
   const active=page.locator('.story-layer:not(.outgoing)')
   await active.locator('.article-text').waitFor({state:'visible',timeout:20000})
   await page.evaluate(()=>document.fonts.ready)
   const seen=new Set()
   for(let n=0;n<2;n++){
    const first=norm(await active.locator('.article-text').textContent())
    // Older live builds have no data-story-id. Resolve the complete first page
    // against actual shard responses, then require one unambiguous indexed ID.
    const candidates=new Map((await Promise.all(shards)).flat().filter(s=>
     Object.values(s.levelVariants).some(v=>norm(v.pages[0].text)===first)
    ).map(s=>[s.sourceUrl,s]))
    if(candidates.size!==1)throw Error('Cannot identify active live story')
    const [[id,source]]=candidates
    if(seen.has(id)||!index.entries.some(e=>e.id===id))throw Error('Duplicate or unindexed live story '+id)
    seen.add(id)
    const name='story-'+source.sourcePageId
    for(const vp of viewports){
     await page.setViewportSize(vp)
     const article={name,id,viewport:vp,layoutVersion:source.readerLayoutVersion||0,manifestHash:manifest.contentHash,levels:[]}
     for(const [level,label] of levels){
      await active.getByRole('radio',{name:'Level '+label,exact:true}).click()
      await page.waitForTimeout(550)
      const total=Number(await active.locator('.page-control').getAttribute('data-page-total'))
      if(!Number.isInteger(total)||total<1||total>40)throw Error('Unexpected pager '+total)
      const metrics=[], texts=[]
      for(let i=1;i<=total;i++){
       await page.waitForFunction(expected=>document.querySelector('.story-layer:not(.outgoing) .page-control')?.dataset.pageNum===expected,String(i),{timeout:10000})
       await active.locator('img.hero-photo').waitFor({state:'visible',timeout:10000})
       await active.locator('img.hero-photo').evaluate(img=>img.decode())
       await page.waitForTimeout(350)
       const m=await active.evaluate(root=>{
        const get=s=>root.querySelector(s)?.getBoundingClientRect()
        const surface=get('.page-surface'),text=get('.article-text'),pager=get('.page-control')
        const nav=document.querySelector('.bottom-nav').getBoundingClientRect()
        const img=root.querySelector('img.hero-photo')
        const box=img.getBoundingClientRect(),ratio=img.naturalWidth/img.naturalHeight
        const photoArea=Math.round(Math.min(box.width/ratio,box.height)**2*ratio)
        return {photoArea,photo:Boolean(root.querySelector('.article-media:not(.article-media-empty)')),fill:(text.bottom-surface.top)/Math.max(1,pager.top-surface.top),bodyFill:text.height/Math.max(1,pager.top-12-text.top),bottomGap:pager.top-text.bottom,navOverlap:Math.max(0,text.bottom-nav.top),fontSize:parseFloat(getComputedStyle(root.querySelector('.article-text')).fontSize),dense:root.querySelector('.page-surface').classList.contains('saga-page--dense')}
       })
       metrics.push(m)
       texts.push((await active.locator('.article-text > .article-paragraph').allTextContents()).join(' '))
       await page.screenshot({path:out+'/'+name+'-'+level+'-'+vp.width+'x'+vp.height+'-'+i+'.png'})
       if(i<total)await active.getByRole('button',{name:'Next page',exact:true}).click()
      }
      const sameText=norm(texts.join(' '))===norm(source.levelVariants[level].pages.map(p=>p.text).join(' '))
      const v3=source.readerLayoutVersion===3
      if(v3&&(!sameText||total!==source.levelVariants[level].pages.length||total<4||total>(level==='A1-A2'?6:8)||metrics.some(m=>m.dense||m.bodyFill<.80||m.bottomGap<0||m.navOverlap>0)))report.errors.push(name+' '+level+' '+vp.width+'x'+vp.height+' failed approved layout')
      if(!v3&&(!sameText||total!==source.levelVariants[level].pages.length||total<minimumReaderPages(source)||total>V3_PAGE_COUNT_BOUNDS.max||metrics.some(m=>!m.photoArea||!m.photo||m.bottomGap<0||m.navOverlap>0)))report.errors.push(id+' '+level+' '+vp.width+' failed live layout')
      article.levels.push({level,total,sameText,pages:metrics})
      for(let i=total;i>1;i--){
       await active.getByRole('button',{name:'Previous page',exact:true}).click()
       await page.waitForFunction(expected=>document.querySelector('.story-layer:not(.outgoing) .page-control')?.dataset.pageNum===expected,String(i-1),{timeout:10000})
       await page.waitForTimeout(200)
      }
     }
     report.articles.push(article)
    }
    if(n===0){
     const prev=await active.locator('.article-text').textContent()
     await page.evaluate(()=>document.activeElement?.blur())
     await page.keyboard.press('ArrowDown')
     await page.waitForFunction(old=>document.querySelector('.story-layer:not(.outgoing) .article-text')?.textContent!==old,prev,{timeout:5000})
     await page.waitForTimeout(400)
    }
   }
 }finally{await context.close()}
}catch(error){report.errors.push(String(error?.message||error))}
finally{
 await browser.close()
 await writeFile(out+'/metrics.json',JSON.stringify(report,null,2))
 console.log('PRODUCTION VISUAL AUDIT',JSON.stringify(report))
 if(report.errors.length)process.exitCode=1
}
