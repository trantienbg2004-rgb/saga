// Stage only: plan the prepared topics with the small models and print the plans.
import fs from 'node:fs'
import { planStory } from './wiki/planStory.mjs'
import { pairedPassages } from './publish_wiki_batch.mjs'
import { openingFor } from './wiki/editorialBrief.mjs'
const KEY = (process.env.GEMINI_API_KEY || process.env.GEMINI_API_KEYS || '').split(/[\s,]+/)[0]
const wait = ms => new Promise(r => setTimeout(r, ms))
let used = 0
async function invoke(prompt, { schema, modelChainOverride, maxOutputTokens, role }) {
  for (let n = 0; n < 8; n++) {
    const model = modelChainOverride[n % modelChainOverride.length]
    used++
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': KEY }, signal: AbortSignal.timeout(240000), body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json', responseJsonSchema: schema, maxOutputTokens, thinkingConfig: { thinkingLevel: role === 'plan' ? 'HIGH' : 'MINIMAL' } } }) }).catch(e => ({ status: e.name, json: async () => ({}) }))
    const j = await res.json()
    const out = (j.candidates?.[0]?.content?.parts || []).filter(p => !p.thought).map(p => p.text).join('')
    try { const draft = JSON.parse(out); console.log('HTTP', role, model, JSON.stringify(j.usageMetadata?.thoughtsTokenCount), j.usageMetadata?.candidatesTokenCount); return { draft, model } } catch { console.log('HTTP', role, model, res.status, String(j.error?.message || j.candidates?.[0]?.finishReason).slice(0, 160)) }
    await wait(res.status === 429 ? 30000 : 8000)
  }
  throw Error('no reply')
}
const pool = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')).items
await Promise.all([0, 1, 2].map(async k => { for (let i = k; i < pool.length; i += 3) {
  const { source, trimmed, verifiedPhotos } = pool[i], photos = verifiedPhotos.map((p, n) => ({ ...p, imageId: 'IMG_' + n })), passages = pairedPassages(trimmed.evidence, photos)
  try {
    const r = await planStory({ sourceTitle: source.sourceTitle, photos, passages, opening: openingFor(source.sourceTitle), minCards: 8, maxCards: Math.min(10, photos.length), invoke })
    console.log('HTTP PLAN ' + source.sourceTitle + ' | calls ' + r.calls + ' | ' + (r.plan ? JSON.stringify([r.plan.question, r.plan.answer, ...r.plan.steps.map(s => s.link + ': ' + s.point + ' [' + (photos.find(p => p.imageId === s.imageId)?.fileTitle || '').slice(5, 50) + ']')]) : 'REFUSED ' + r.reason))
  } catch (e) { console.log('HTTP PLAN ' + source.sourceTitle + ' error ' + e.message) }
} }))
console.log('HTTP used', used)
