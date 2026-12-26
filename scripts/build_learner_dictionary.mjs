#!/usr/bin/env node
/**
 * Writes learner definitions for the words readers meet most, with free Gemini Flash-Lite requests.
 * One model writes, a different one checks. Finished words are kept, so a run may stop at any quota.
 * Input:  --words=<file>  [[word, [sentences from articles], [parts of speech]], ...] most frequent first (fill_learner_dictionary.mjs)
 * Output: data/learner_senses.json {word: [{p, d, e, k}]}, applied by scripts/apply_dict_corrections.mjs
 * With --extend=<file> it reads the finished entries instead and collects the everyday meanings they still lack.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SENSE_POS, senseFaults } from './lib/learnerSenseRules.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const arg = (name, fallback) => process.argv.find(a => a.startsWith(`--${name}=`))?.split('=')[1] ?? fallback
const GEMMA = 'gemma-4-31b-it' // about 1,500 free requests a day, but often overloaded: only for when the small Geminis are used up
const WRITERS = [arg('writer', 'gemini-3.5-flash-lite'), 'gemini-3.1-flash-lite', GEMMA]
const CHECKERS = [arg('checker', 'gemini-3.1-flash-lite'), 'gemini-3.5-flash-lite', GEMMA]
const BATCH = Number(arg('batch', 40))
const ROUNDS = 2 // words that fail both are left for the next run
const OUT = path.resolve(arg('out', path.join(ROOT, 'data', 'learner_senses.json')))
const KEY = (process.env.GEMINI_API_KEY || String(process.env.GEMINI_API_KEYS || '').split(/[\s,]+/)[0] || '').trim()
const EXTEND = arg('extend', '')
const DEADLINE = Date.now() + Number(arg('minutes', 45)) * 60_000

const senseSchema = {
  type: 'object',
  properties: {
    p: { type: 'string', enum: SENSE_POS },
    d: { type: 'string' },
    e: { type: 'string' },
    k: { type: 'array', items: { type: 'string' }, maxItems: 8 },
  },
  required: ['p', 'd', 'e', 'k'],
}
const writeSchema = {
  type: 'object',
  properties: { entries: { type: 'array', items: { type: 'object', properties: { w: { type: 'string' }, senses: { type: 'array', items: senseSchema, maxItems: 5 }, use: { type: 'array', items: { type: 'integer' } } }, required: ['w', 'senses', 'use'] } } },
  required: ['entries'],
}
const checkSchema = {
  type: 'object',
  properties: { problems: { type: 'array', items: { type: 'object', properties: { w: { type: 'string' }, sense: { type: 'integer' }, why: { type: 'string' } }, required: ['w', 'sense', 'why'] } } },
  required: ['problems'],
}

const WRITE_RULES = `You write entries for a small dictionary read by adults who are learning English (A2 to B1). They tap a word in a non-fiction article and need its meaning at once.
For each word give its real meanings:
- 1 to 5 senses. Put the sense that is most common in general non-fiction first: most readers only read the first one.
- If the word is common as more than one part of speech (a change / to change; a long road / to wait long), write a sense for each. Write a separate sense when the meaning is clearly different (a long road is distance, a long time is time; work is an activity and also a book or painting; a study is a piece of research).
- use: for each sentence given with the word, in order, the number of the sense that explains the word there. Read each sentence before you write: every one of them needs a sense that truly fits. Use 0 only when the word there is a name or another word.
- Leave out slang, sexual, insulting, old, dialect and very technical senses unless a given sentence uses them. Do not split one idea into two senses.
- d: at most 16 words, a complete, exact explanation using only the 2,000 most common English words. Never use the word itself or a word from its family. Start with a capital letter and end with a full stop. Verbs start with "To". Nouns start with "A", "An", "The" or the thing itself. For grammar words (can, because, of) say what the word is used for: "Used to say that...".
- Plain and concrete: a reader who does not know the word must understand it from d alone, and must not confuse it with a near word.
- e: your own natural sentence of 6 to 14 words (do not copy a given sentence) that uses the word in exactly this sense and helps to show the meaning.
- k: 4 to 8 single lower-case words that often stand near the word in this sense but not in its other senses.
- p: the part of speech of this sense.
- If the item is only a name, a letter or a piece of a word, return senses as an empty list.`

const CHECK_RULES = `You check entries of a dictionary for learners of English. List only real problems. A problem is: the definition is wrong, misleading or so vague that it fits other words; the part of speech is wrong; the example shows another sense or is unnatural; the first sense is not the most common one in non-fiction; a very common sense or part of speech is missing (use sense 0 and name it); two senses say the same thing; the entry is vulgar. Do not list matters of taste. sense is the number shown before each sense. Return an empty list when all is good.`

const EXTEND_RULES = `${WRITE_RULES}

This time the entries exist already; they were written from a few article sentences, so everyday meanings may be missing. For each word return ONLY the missing senses, 0 to 3 of them, best known first:
- another part of speech in common use (warm: to make something warm; professional: a person who does a job for pay; national: a citizen);
- another clearly different meaning that an adult learner meets in newspapers, books or daily life (match: a small stick that makes fire; branch: a part of a subject or company; lose: not to win; seal: a mark on a document).
Most words lack nothing: then return an empty list. Never repeat or rephrase a sense that is there, and add nothing rare, technical, slang or regional. There are no given sentences, so use is an empty list.`

const sleep = ms => new Promise(r => setTimeout(r, ms))
class QuotaError extends Error {}
let requests = 0
const lastCall = new Map()
const spent = new Set()
/** The first model with quota left answers; the checker is never the model that wrote. */
async function ask(models, system, prompt, schema) {
  for (const model of models) {
    if (spent.has(model)) continue
    try {
      const answer = await askModel(model, system, prompt, schema)
      if (answer) return [answer, model]
    } catch (err) {
      if (!(err instanceof QuotaError)) throw err
      spent.add(model)
      console.log(err.message)
    }
  }
  if (models.every(model => spent.has(model))) throw new QuotaError('daily quota of every model used')
  return [null, '']
}
async function askModel(model, system, prompt, schema) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const wait = (lastCall.get(model) || 0) + 6_000 - Date.now()
    if (wait > 0) await sleep(wait)
    lastCall.set(model, Date.now())
    requests++
    let res
    try {
      res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': KEY },
        signal: AbortSignal.timeout(240_000),
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.2, maxOutputTokens: 40_000, thinkingConfig: { thinkingLevel: model === GEMMA ? 'MINIMAL' : 'medium' }, responseMimeType: 'application/json', responseJsonSchema: schema },
        }),
      })
    } catch (err) {
      console.log(`${model}: ${err.name}`)
      continue
    }
    const body = await res.json().catch(() => ({}))
    if (res.ok) {
      try {
        return JSON.parse((body.candidates?.[0]?.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join(''))
      } catch {
        console.log(`${model}: unreadable answer (${body.candidates?.[0]?.finishReason})`)
        continue
      }
    }
    const details = JSON.stringify(body.error?.details || [])
    if (res.status === 429 && /PerDay/i.test(details)) throw new QuotaError(`${model}: daily quota used`)
    if (res.status === 400 || res.status === 403 || res.status === 404) throw new Error(`${model}: HTTP ${res.status} ${String(body.error?.message || '').slice(0, 200)}`)
    const retry = Number(details.match(/"retryDelay":"(\d+)/)?.[1] || res.headers.get('retry-after') || 20 * (attempt + 1))
    console.log(`${model}: HTTP ${res.status}, waiting ${retry}s`)
    await sleep(Math.min(retry + 1, 90) * 1000)
  }
  return null
}

const showSenses = (word, senses) => `${word}\n${senses.map((s, i) => `  ${i + 1}. (${s.p}) ${s.d} | ${s.e}`).join('\n')}`

async function solve(batch) {
  const done = {}
  let todo = batch.map(([word, sentences, pos = []]) => ({ word, sentences, pos, notes: [] }))
  for (let round = 0; round < ROUNDS && todo.length; round++) {
    const prompt = todo.map(({ word, sentences, pos, notes, last }) =>
      `${word}${pos.length > 1 ? ` (possible: ${pos.join(', ')}; keep only common ones)` : ''}${sentences.map((s, i) => `\n  ${i + 1}. "${s}"`).join('')}${notes.length ? `\n  Your last entry:\n${showSenses(word, last)}\n  Fix: ${notes.join('; ')}` : ''}`).join('\n')
    const [written, author] = await ask(WRITERS, WRITE_RULES, prompt, writeSchema)
    if (!written) return done
    const byWord = new Map((written.entries || []).map(x => [String(x.w).toLowerCase().replace(/ \(.*/, '').trim(), x]))
    for (const item of todo) {
      item.last = (byWord.get(item.word)?.senses || []).map(s => ({ p: s.p, d: String(s.d).trim(), e: String(s.e).trim(), k: [...new Set((s.k || []).map(x => String(x).toLowerCase().trim()).filter(x => /^[a-z]+$/.test(x) && x !== item.word))] }))
      item.notes = item.last.flatMap((s, i) => senseFaults(item.word, s).map(f => `sense ${i + 1}: ${f}`))
      const use = byWord.get(item.word)?.use || []
      item.sentences.forEach((s, i) => {
        if (item.last.some(x => x.e === s)) item.notes.push('an example copies a given sentence')
        if (round < ROUNDS - 1 && item.last.length && !(use[i] >= 1 && use[i] <= item.last.length)) item.notes.push(`no sense explains sentence ${i + 1}`)
      })
      if (byWord.has(item.word) && !item.last.length) { done[item.word] = []; item.skip = true }
      if (!byWord.has(item.word)) item.notes = []
    }
    todo = todo.filter(x => !x.skip)
    const clean = todo.filter(x => x.last.length && !x.notes.length)
    if (clean.length) {
      const [checked] = await ask(CHECKERS.filter(x => x !== author), CHECK_RULES, clean.map(x => showSenses(x.word, x.last)).join('\n'), checkSchema)
      if (!checked) return done
      for (const { w, sense, why } of checked.problems || []) {
        const item = clean.find(x => x.word === String(w).toLowerCase().trim())
        if (item) item.notes.push(`${sense > 0 ? `sense ${sense}: ` : ''}${why}`)
      }
      for (const item of clean) if (!item.notes.length) done[item.word] = item.last
      // The checker also reports taste on the last look: keep a sound entry rather than lose the word.
      if (round === ROUNDS - 1) for (const item of clean) done[item.word] ??= item.last
    }
    todo = todo.filter(x => !(x.word in done))
  }
  return done
}

/** The missing senses that pass the rules and the checker; a word that lacks nothing gets an empty list. */
async function extend(batch) {
  const [written, author] = await ask(WRITERS, EXTEND_RULES, batch.map(([word, senses]) => showSenses(word, senses)).join('\n'), writeSchema)
  if (!written) return {}
  const added = new Map((written.entries || []).map(x => [String(x.w).toLowerCase().trim(), x.senses || []]))
  const done = {}
  const rows = []
  for (const [word, senses] of batch) {
    if (!added.has(word)) continue
    done[word] = added.get(word).slice(0, 3)
      .map(s => ({ p: s.p, d: String(s.d).trim(), e: String(s.e).trim(), k: [...new Set((s.k || []).map(x => String(x).toLowerCase().trim()).filter(x => /^[a-z]+$/.test(x) && x !== word))] }))
      .filter(s => !senseFaults(word, s).length && !senses.some(x => x.d === s.d))
    if (done[word].length) rows.push([word, senses, done[word]])
  }
  if (rows.length) {
    const [checked] = await ask(CHECKERS.filter(x => x !== author), CHECK_RULES, rows.map(([word, senses, more]) => showSenses(word, [...senses, ...more])).join('\n'), checkSchema)
    if (!checked) return {}
    for (const [word, senses, more] of rows) {
      const bad = new Set((checked.problems || []).filter(x => String(x.w).toLowerCase().trim() === word).map(x => x.sense - 1 - senses.length))
      done[word] = more.filter((_, i) => !bad.has(i))
    }
  }
  return done
}

const words = EXTEND
  ? Object.entries(JSON.parse(fs.readFileSync(path.resolve(EXTEND), 'utf8'))).filter(([, senses]) => senses.length)
  : JSON.parse(fs.readFileSync(path.resolve(arg('words', '')), 'utf8'))
const result = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {}
const pending = words.filter(([w]) => !(w in result))
const batches = []
for (let i = 0; i < pending.length; i += BATCH) batches.push(pending.slice(i, i + BATCH))
console.log(`${words.length} words, ${pending.length} to write in ${batches.length} batches`)
let stop = ''
const worker = async () => {
  while (batches.length && !stop && Date.now() < DEADLINE) {
    const batch = batches.shift()
    try {
      const done = await (EXTEND ? extend(batch) : solve(batch))
      Object.assign(result, done)
      fs.writeFileSync(OUT, `{\n${Object.keys(result).sort().map(w => `${JSON.stringify(w)}:${JSON.stringify(result[w])}`).join(',\n')}\n}\n`)
      console.log(`${Object.keys(done).length}/${batch.length} kept, ${Object.keys(result).length} total, ${requests} requests`)
    } catch (err) {
      stop = err.message
    }
  }
}
await Promise.all([worker(), worker()])
console.log(`Finished: ${Object.keys(result).length} words, ${requests} requests${stop ? `, stopped: ${stop}` : ''}`)
if (stop && !/quota/.test(stop)) process.exitCode = 1
