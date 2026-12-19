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
  if (lemmasDirty) fs.writeFileSync(lemmaFile, JSON.stringify(lemmas))
  return changed
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const corrections = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'dict_corrections.json'), 'utf8'))
  const changed = applyDictCorrections({ corrections })
  console.log(`[dict] ${changed.length} change(s)${changed.length ? `: ${changed.join(', ')}` : ''}`)
}
