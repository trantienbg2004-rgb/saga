#!/usr/bin/env node
/**
 * Applies data/dict_corrections.json to the static dictionary. Safe to run again:
 * a second run changes nothing. Existing headwords are never overwritten.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { shardKeyFor } from '../src/services/dictionaryService.js'
import { arpabetToIpa } from './lib/arpabetToIpa.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const ipaOf = row => {
  if (row.ipa) return row.ipa
  if (!row.arpabet) return ''
  return `/${String(arpabetToIpa(row.arpabet)).replace(/^\/|\/$/g, '')}/`
}

export function trimCutExample(definition) {
  const text = String(definition || '')
  const cut = text.replace(/(?:\s*[,;:(]\s*(?:such as|as|e\.g|i\.e|viz)|\s+such as|\s+e\.g|\s+i\.e|\s*[,;])\.$/i, '.')
  return cut.length >= 12 ? cut : text
}

export function applyDictCorrections({ dictDir = path.join(ROOT, 'public', 'dict'), corrections }) {
  const changed = []
  const shards = new Map()
  const shard = word => {
    const key = shardKeyFor(word)
    if (!shards.has(key)) {
      const file = path.join(dictDir, `${key}.json`)
      shards.set(key, { file, data: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}, dirty: false })
    }
    return shards.get(key)
  }

  for (const word of Object.keys(corrections.remove || {})) {
    const s = shard(word)
    if (!s.data[word]) continue
    delete s.data[word]
    s.dirty = true
    changed.push(`-${word}`)
  }
  const ipaRows = {
    ...Object.fromEntries(Object.entries(corrections.arpabet || {}).map(([w, arpabet]) => [w, { arpabet }])),
    ...(corrections.ipa || {}),
  }
  for (const [word, row] of Object.entries(ipaRows)) {
    const s = shard(word)
    if (!s.data[word] || s.data[word].ipa) continue
    s.data[word].ipa = ipaOf(row)
    s.dirty = true
    changed.push(`ipa:${word}`)
  }
  for (const [word, row] of Object.entries(corrections.entries || {})) {
    const s = shard(word)
    if (s.data[word]) continue
    const ipa = ipaOf(row)
    s.data[word] = { m: row.m.map(([p, d]) => ({ p, d })), ...(ipa ? { ipa } : {}) }
    s.dirty = true
    changed.push(`+${word}`)
  }
  // Extraction cut the examples off some meanings: "that farms, as." -> "that farms."
  for (const file of fs.readdirSync(dictDir).filter(f => /^[a-z_]{2}\.json$/.test(f))) {
    const s = shard(file.slice(0, 2).replace('_', ''))
    if (path.basename(s.file) !== file) continue
    for (const [word, record] of Object.entries(s.data)) {
      for (const sense of record.m || []) {
        const trimmed = trimCutExample(sense.d)
        if (trimmed === sense.d) continue
        sense.d = trimmed
        s.dirty = true
        changed.push(`trim:${word}`)
      }
    }
  }
  // Same spelling, different sound: store the pronunciation on each meaning ("i").
  for (const [word, rule] of Object.entries(corrections.heteronyms || {})) {
    const s = shard(word)
    for (const sense of s.data[word]?.m || []) {
      const special = (rule.when || []).find(([re]) => new RegExp(re, 'i').test(sense.d))
      const ipa = special ? special[1] : rule[sense.p]
      if (!ipa || sense.i === ipa) continue
      sense.i = ipa
      s.dirty = true
      changed.push(`sound:${word}`)
    }
  }
  for (const [word, patterns] of Object.entries(corrections.excludeSenses || {})) {
    const s = shard(word)
    const senses = s.data[word]?.m
    if (!senses) continue
    const kept = senses.filter(sense => !patterns.some(re => new RegExp(re).test(sense.d)))
    if (!kept.length) throw Error('No valid senses remain for ' + word)
    if (kept.length === senses.length) continue
    s.data[word].m = kept
    s.dirty = true
    changed.push('sense:' + word)
  }
  for (const [word, patterns] of Object.entries(corrections.first || {})) {
    const s = shard(word)
    const senses = s.data[word]?.m
    if (!senses) continue
    const rank = sense => {
      const i = patterns.findIndex(re => new RegExp(re).test(sense.d))
      return i < 0 ? patterns.length : i
    }
    // Only meanings of the same part of speech trade places: which part of speech leads stays as it was.
    const queues = {}
    for (const [i, sense] of senses.entries()) (queues[sense.p] ||= []).push([rank(sense), i, sense])
    for (const queue of Object.values(queues)) queue.sort((a, b) => a[0] - b[0] || a[1] - b[1])
    const ordered = senses.map(sense => queues[sense.p].shift()[2])
    if (ordered.every((sense, i) => sense === senses[i])) continue
    s.data[word].m = ordered
    s.dirty = true
    changed.push(`order:${word}`)
  }
  for (const s of shards.values()) if (s.dirty) fs.writeFileSync(s.file, JSON.stringify(s.data))

  const lemmaFile = path.join(dictDir, 'lemmas.json')
  const lemmas = JSON.parse(fs.readFileSync(lemmaFile, 'utf8'))
  let lemmasDirty = false
  for (const [form, lemma] of Object.entries(corrections.lemmas || {})) {
    if (lemmas[form]) continue
    lemmas[form] = lemma
    lemmasDirty = true
    changed.push(`lemma:${form}`)
  }
  for (const [form, wrong] of Object.entries(corrections.removeLemmaLinks || {})) {
    if (lemmas[form] !== wrong) continue
    delete lemmas[form]
    lemmasDirty = true
    changed.push('-lemma:' + form)
  }
  for (const [form, lemma] of Object.entries(corrections.overrideLemmas || {})) {
    if (lemmas[form] === lemma) continue
    lemmas[form] = lemma
    lemmasDirty = true
    changed.push('lemma:' + form)
  }
  if (lemmasDirty) fs.writeFileSync(lemmaFile, JSON.stringify(lemmas))
  const phraseFile = path.join(dictDir, 'phrases.json')
  const phrases = JSON.parse(fs.readFileSync(phraseFile, 'utf8'))
  let phrasesDirty = false
  for (const [phrase, [p, d]] of Object.entries(corrections.phraseSenses || {})) {
    const senses = phrases[phrase]?.m
    if (!senses || senses.some(sense => sense.d === d)) continue
    senses.unshift({ p, d })
    phrasesDirty = true
    changed.push(`phrase:${phrase}`)
  }
  if (phrasesDirty) fs.writeFileSync(phraseFile, JSON.stringify(phrases))
  return changed
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const corrections = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'dict_corrections.json'), 'utf8'))
  const changed = applyDictCorrections({ corrections })
  console.log(`[dict] ${changed.length} change(s)${changed.length ? `: ${changed.join(', ')}` : ''}`)
}
