#!/usr/bin/env node
/**
 * Gives every word of the published stories a learner entry, so a tap never falls back to the open wiki's meanings.
 * Runs after each publishing batch: finds the words that lack one, has them written and checked, adds the sound.
 * Words that fail stay out and are tried again on the next run.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { lookupDictionaryTerm, shardKeyFor } from '../src/services/dictionaryService.js'
import { readWikiCatalog } from './wiki/catalog.mjs'
import { applyDictCorrections } from './apply_dict_corrections.mjs'
import { CMUDICT_URL, parseCmudict, pronounce } from './lib/cmuPronunciation.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const NUMBER_RE = /^(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)-/

/** [[word, [up to 4 sentences]]], most frequent first. */
export async function wordsWithoutEntry(stories, learner, lookup) {
  const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' })
  const seen = new Map()
  for (const story of stories) for (const variant of Object.values(story.levelVariants || {})) for (const page of variant.pages) {
    for (const { segment } of segmenter.segment(page.text)) {
      for (const [word] of segment.matchAll(/(?<![\p{L}'’-])\p{Ll}[\p{L}'’-]*/gu)) {
        if (!seen.has(word)) seen.set(word, new Set())
        seen.get(word).add(segment.trim())
      }
    }
  }
  const missing = new Map()
  for (const [word, sentences] of seen) {
    if (!/^[a-z][a-z-]*[a-z]$/.test(word) || NUMBER_RE.test(word) || learner[word]?.length) continue
    const lemma = word.includes('-') ? word : (await lookup(word, [...sentences][0]))?.lemma || word
    if (learner[lemma] || !/^[a-z-]+$/.test(lemma)) continue // an empty entry was judged a name or a piece of a word
    missing.set(lemma, new Set([...(missing.get(lemma) || []), ...sentences]))
  }
  return [...missing].sort((a, b) => b[1].size - a[1].size)
    .map(([word, sentences]) => [word, [...sentences].sort((a, b) => a.length - b.length).slice(0, 4)])
}

async function main() {
  const learnerFile = path.join(ROOT, 'data', 'learner_senses.json')
  const correctionsFile = path.join(ROOT, 'data', 'dict_corrections.json')
  const learner = readJson(learnerFile)
  const fetchImpl = async url => {
    const file = path.join(ROOT, 'public', decodeURIComponent(new URL(url, 'http://x').pathname))
    return fs.existsSync(file) ? { ok: true, status: 200, json: async () => readJson(file) } : { ok: false, status: 404, json: async () => ({}) }
  }
  const { stories } = await readWikiCatalog(ROOT)
  const words = await wordsWithoutEntry(stories, learner, (word, sentence) => lookupDictionaryTerm(word, { sentence, fetchImpl }).catch(() => null))
  console.log(`[dict] ${words.length} word(s) without a learner entry`)
  if (!words.length || process.argv.includes('--list')) return console.log(words.map(x => x[0]).join(' '))

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saga-learner-'))
  const input = path.join(dir, 'words.json'), output = path.join(dir, 'senses.json')
  fs.writeFileSync(input, JSON.stringify(words))
  spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'build_learner_dictionary.mjs'), `--words=${input}`, `--out=${output}`, '--minutes=12', ...process.argv.slice(2)], { stdio: 'inherit' })
  const written = fs.existsSync(output) ? readJson(output) : {}

  const response = await fetch(CMUDICT_URL, { signal: AbortSignal.timeout(60_000) })
  if (!response.ok) throw Error(`CMUdict: HTTP ${response.status}`)
  const cmu = parseCmudict(await response.text())
  const corrections = readJson(correctionsFile)
  const silent = []
  for (const [word, senses] of Object.entries(written)) {
    const file = path.join(ROOT, 'public', 'dict', `${shardKeyFor(word)}.json`)
    if (senses.length && !(fs.existsSync(file) && readJson(file)[word]?.ipa)) {
      const sound = pronounce(word, cmu, w => learner[w]?.length)
      if (!sound) { silent.push(word); continue }
      corrections.arpabet[word] = sound
    }
    learner[word] = senses
  }
  fs.writeFileSync(learnerFile, `{\n${Object.keys(learner).sort().map(w => `${JSON.stringify(w)}:${JSON.stringify(learner[w])}`).join(',\n')}\n}\n`)
  fs.writeFileSync(correctionsFile, `${JSON.stringify(corrections, null, 1)}\n`)
  // Twice: a new headword exists only after the first pass, its sound is added by the second.
  for (let i = 0; i < 2; i++) applyDictCorrections({ corrections, learner })
  console.log(`[dict] ${Object.keys(written).length - silent.length} added${silent.length ? `; no pronunciation: ${silent.join(' ')}` : ''}`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main()
