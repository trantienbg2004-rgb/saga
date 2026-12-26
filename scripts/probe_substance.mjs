// Staging only: runs judge prompts over labelled cases and stores the raw replies. Input data/probe_cases.json, output data/learner_more.json
import fs from 'node:fs'
import {substancePrompt} from './wiki/substance.mjs'
import {substancePromptV2} from './probe_prompts.mjs'
const KEY=(process.env.GEMINI_API_KEY||String(process.env.GEMINI_API_KEYS||'').split(/[\s,]+/)[0]||'').trim()
const cases=JSON.parse(fs.readFileSync('data/probe_cases.json')).sort((a,b)=>(a.label==="good")-(b.label==="good")),done=JSON.parse(fs.readFileSync("data/probe_done.json")),out=[...done.filter(d=>d.reply)],sleep=ms=>new Promise(r=>setTimeout(r,ms))
const versions=(process.env.PROBE_V||'v1,v2').split(','),models=(process.env.PROBE_M||'gemini-3.5-flash-lite,gemini-3.1-flash-lite').split(',')
async function ask(model,p){
 for(let i=0;i<5;i++){
  let r;try{r=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,{method:'POST',headers:{'content-type':'application/json','x-goog-api-key':KEY},body:JSON.stringify({contents:[{parts:[{text:p.prompt}]}],generationConfig:{responseMimeType:'application/json',responseJsonSchema:p.schema,maxOutputTokens:3000,temperature:0}}),signal:AbortSignal.timeout(90000)})}catch(e){console.log("HTTP network",model,e.message);await sleep(12000);continue}
  if(r.ok){const j=await r.json();try{return JSON.parse(j.candidates[0].content.parts.filter(x=>!x.thought).map(x=>x.text||'').join(''))}catch{return null}}
  const t=await r.text();console.log('HTTP',r.status,model,t.slice(0,160).replace(/\s+/g,' '))
  if(r.status===429&&/PerDay/i.test(t))return 'QUOTA'
  if(r.status===400)return null
  await sleep(r.status===429?35000:12000)
 }
 return null
}
await Promise.all(models.map(async model=>{
 for(const c of cases)for(const v of versions){
  if(out.some(d=>d.id===c.id&&d.model===model&&d.v===v))continue
  const p=(v==='v1'?substancePrompt:substancePromptV2)(c.title,c.headline,c.texts,c.question),t0=Date.now()
  const reply=await ask(model,p);if(reply==='QUOTA'){console.log('quota',model);return}
  out.push({id:c.id,label:c.label,model,v,reply});fs.writeFileSync('data/learner_more.json',JSON.stringify(out))
  await sleep(Math.max(0,4300-(Date.now()-t0)))
 }
}))
console.log('Finished',out.length)
