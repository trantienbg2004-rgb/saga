// Final-reviewer benchmark: known facts of live stories are made wrong; which model notices, and what else does it object to?
import fs from 'node:fs'
import {reviewFinalCards} from './scripts/publish_wiki_batch.mjs'
import {fetchWikipediaRevision} from './scripts/wiki/source.mjs'
import {splitPassage} from './scripts/wiki/storyPlan.mjs'
import {createHash} from 'node:crypto'
const F={
'Hubble Space Telescope':[[2,'1/450','1/45'],[4,'more accurate','easier to use'],[7,'in 1993','in 1996'],[8,'so the device was no longer required','so the device became even more important']],
'Hoover Dam':[[3,'the city of Los Angeles','the city of San Francisco'],[4,'even thicker at its base than','much thinner at its base than'],[7,'Each block shrank a little as it cooled. When it had stopped shrinking','Each block grew a little as it cooled. When it had stopped growing'],[8,'more than two years ahead of schedule','more than two years behind schedule']],
'Polio vaccine':[[2,'virus that had been killed with a chemical. Dead virus','virus that had been weakened with a chemical. Weak virus'],[5,'260 cases of polio and 11 deaths','11 cases of polio and 260 deaths'],[6,'in the Soviet Union','in China'],[9,'many wealthy countries','many poor countries']],
'Eris (dwarf planet)':[[2,'moved too slowly. After identifying another extremely slow object','moved too quickly. After identifying another extremely fast object'],[3,'558 years','248 years'],[7,'more massive than Pluto','less massive than Pluto'],[8,'largest known object','smallest known object']],
'Bat':[[4,'focus the returning sound','block the returning sound'],[5,'more accurately than birds','less accurately than birds'],[8,'saves 35 percent','saves 53 percent'],[9,'millions of deaths','hundreds of deaths']]}
const stories=JSON.parse(fs.readFileSync('public/wiki-reader/0000.json')).filter(s=>F[s.sourceTitle])
const GK=(process.env.GEMINI_API_KEY||String(process.env.GEMINI_API_KEYS||'').split(/[\s,]+/)[0]||'').trim(),QK=(process.env.GROQ_API_KEY||'').trim(),sleep=ms=>new Promise(r=>setTimeout(r,ms))
const calls={}
function invokeFor(model){return async(prompt,{schema,formatHint})=>{for(let a=0;a<4;a++){calls[model]=(calls[model]||0)+1;let r,groq=/^(openai|qwen)/.test(model)
 try{r=groq?await fetch('https://api.groq.com/openai/v1/chat/completions',{method:'POST',signal:AbortSignal.timeout(180000),headers:{'Content-Type':'application/json',authorization:'Bearer '+QK},body:JSON.stringify({model,temperature:.1,max_tokens:2000,reasoning_effort:'low',response_format:{type:'json_object'},messages:[{role:'user',content:prompt+'\nReturn JSON in exactly this shape: '+formatHint}]})})
 :await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,{method:'POST',signal:AbortSignal.timeout(180000),headers:{'Content-Type':'application/json','x-goog-api-key':GK},body:JSON.stringify({contents:[{role:'user',parts:[{text:prompt}]}],generationConfig:{temperature:.1,maxOutputTokens:12000,thinkingConfig:{thinkingLevel:/gemma/.test(model)?'high':'low'},responseMimeType:'application/json',responseJsonSchema:schema}})})}catch(e){console.log('B',model,e.name);continue}
 const b=await r.json().catch(()=>({}))
 if(!r.ok){const m=JSON.stringify(b.error||b);console.log('B',model,r.status,m.replace(/org_\w+/g,'').slice(0,200));if(/PerDay|per day|TPD|RPD/.test(m))throw Error('QUOTA');await sleep(groq?65000:20000*(a+1));continue}
 const t=groq?b.choices[0].message.content:(b.candidates?.[0]?.content?.parts||[]).filter(p=>!p.thought).map(p=>p.text||'').join('')
 if(groq)await sleep(55000);else await sleep(6000)
 try{return {model,draft:JSON.parse(t)}}catch{console.log('B',model,'unreadable')}}
 throw Error('no answer')}}
const ev={};for(const s of stories){const src=await fetchWikipediaRevision({pageId:s.sourcePageId,title:s.sourceTitle,revisionId:s.sourceRevisionId}).catch(e=>(console.log('B src',e.message),{}));const m=new Map((src.paragraphDetails||[]).flatMap(r=>[r.text,...splitPassage(r.text)]).map(x=>[createHash('sha256').update(x).digest('hex'),x]));ev[s.sourceTitle]=s.sourceEvidence.filter(e=>m.has(e.hash)).map(e=>({id:e.id,text:m.get(e.hash)}));console.log('B ev',s.sourceTitle,ev[s.sourceTitle].length+'/'+s.sourceEvidence.length);await sleep(1500)}
await Promise.all((process.env.MODELS||'').split(',').map(async model=>{let hit=0,all=0,other=[],miss=[],t=Date.now()
 for(const s0 of stories){if(!ev[s0.sourceTitle])continue;const s=structuredClone(s0),cells=[];for(const [p,a,b] of F[s.sourceTitle]){const c=s.levelVariants['B1-B2'].pages[p-1];if(!c.text.includes(a)){console.log('B no text',s.sourceTitle,p);continue}c.text=c.text.replace(a,b);cells.push('B1-B2:'+p)}
  let issues=[];try{await reviewFinalCards(s,ev[s.sourceTitle],['x'],[model],invokeFor(model),new Map())}catch(e){issues=e.issues||[];if(!e.issues)console.log('B',model,s.sourceTitle,e.message.slice(0,200));if(e.message==='QUOTA')break}
  all+=cells.length;for(const c of cells)issues.some(i=>i.startsWith(c+':'))?hit++:miss.push(s.sourceTitle.slice(0,6)+c.slice(5));for(const i of issues)if(!cells.some(c=>i.startsWith(c+':')))other.push(s.sourceTitle.slice(0,6)+' '+i.slice(0,330))}
 console.log('B RESULT',model,`caught ${hit}/${all}`,'calls',calls[model],Math.round((Date.now()-t)/1000)+'s','missed',miss.join(' '),'other',other.length);for(const o of other)console.log('B   ',model.slice(0,16),o)}))
