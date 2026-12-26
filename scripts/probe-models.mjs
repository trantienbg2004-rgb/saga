// One tiny request per key and model; prints status and quota names, never keys.
const keys=[...new Set([process.env.GEMINI_API_KEY,...(process.env.GEMINI_API_KEYS||'').split(/[\s,;]+/),process.env.SAGA_IMAGE_TEST_API_KEY].filter(Boolean))]
const base='https://generativelanguage.googleapis.com/v1beta/'
for(const [i,key] of keys.entries()){
 const h={'x-goog-api-key':key,'content-type':'application/json'}
 const list=await (await fetch(base+'models?pageSize=1000',{headers:h})).json()
 const names=(list.models||[]).filter(m=>m.supportedGenerationMethods?.includes('generateContent')).map(m=>m.name.slice(7))
 console.log('key',i+1,names.join(' ')||JSON.stringify(list).slice(0,200))
 for(const m of names.filter(n=>/^gemini-.*(flash|pro)|^gemma/.test(n)&&!/lite|image|tts|audio|live|robotics|computer|omni/.test(n))){
  try{const r=await fetch(base+'models/'+m+':generateContent',{method:'POST',headers:h,signal:AbortSignal.timeout(40000),body:JSON.stringify({contents:[{parts:[{text:'Reply with OK.'}]}],generationConfig:{maxOutputTokens:200}})})
   const j=await r.json();const q=JSON.stringify(j.error?.details||'').match(/"quotaId":"[^"]+"|"quotaValue":"[^"]+"|"retryDelay":"[^"]+"/g)
   console.log(' ',m,r.status,j.error?String(j.error.message).slice(0,90).replace(/\s+/g,' '):'ok',(q||[]).join(' '))
  }catch(e){console.log(' ',m,e.name)}
 }
}
