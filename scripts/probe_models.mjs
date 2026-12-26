// Stage only: what does the free key really offer? Prints model names, latency and usage, never the key.
const KEY = (process.env.GEMINI_API_KEY || process.env.GEMINI_API_KEYS || '').split(/[\s,]+/)[0]
const base = 'https://generativelanguage.googleapis.com/v1beta/models'
const h = { 'content-type': 'application/json', 'x-goog-api-key': KEY }
const list = await (await fetch(base + '?pageSize=1000', { headers: h })).json()
console.log('HTTP models', (list.models || []).filter(m => m.supportedGenerationMethods?.includes('generateContent')).map(m => m.name.split('/')[1] + ':' + m.inputTokenLimit + '/' + m.outputTokenLimit).join(' '))
const s = { type: 'string' }
const schema = { type: 'object', required: ['question', 'answer', 'cards'], properties: { question: s, answer: s, cards: { type: 'array', minItems: 8, maxItems: 8, items: { type: 'object', required: ['kind', 'A', 'B', 'C'], properties: { kind: { type: 'string', enum: ['cause', 'effect', 'how', 'scene'] }, A: { type: 'array', items: s }, B: { type: 'array', items: s }, C: { type: 'array', items: s } } } } } }
const prompt = `Write an illustrated feature for curious adults learning English about why the Suez Canal was built and what it changed. Ask one why question on card 1 and answer it on card 8; each card gives a cause, an effect or a method and grows out of the one before.
Every card has three bodies that tell the same facts. A: 5 short sentences for beginners (common words only, 42-50 words). B: 3 sentences of natural magazine English (38-44 words). C: 2-3 sentences of polished journalism (34-39 words). Each body is 220-270 characters long, one sentence per array item. Return JSON only.`
for (const [model, think] of [['gemma-4-31b-it', null], ['gemma-4-31b-it', 'MINIMAL'], ['gemma-4-31b-it', 'HIGH'], ['gemma-4-26b-a4b-it', null]]) {
  const t = Date.now()
  try {
    const res = await fetch(`${base}/${model}:generateContent`, { method: 'POST', headers: h, signal: AbortSignal.timeout(420000), body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json', responseJsonSchema: schema, maxOutputTokens: 16000, ...(think ? { thinkingConfig: { thinkingLevel: think } } : {}) } }) })
    const j = await res.json()
    const out = (j.candidates?.[0]?.content?.parts || []).filter(p => !p.thought).map(p => p.text).join('')
    console.log('HTTP', res.status, model, think, Math.round((Date.now() - t) / 1000) + 's', JSON.stringify(j.usageMetadata || j.error?.message || '').slice(0, 600), j.candidates?.[0]?.finishReason)
    if (out) { let ok = false; try { ok = JSON.parse(out).cards.length } catch {} ; console.log('HTTP json cards', ok, out.slice(0, 5200)) }
    if (j.error?.details) console.log('HTTP details', JSON.stringify(j.error.details).slice(0, 700))
  } catch (e) { console.log('HTTP fail', model, think, Math.round((Date.now() - t) / 1000) + 's', e.name) }
}
