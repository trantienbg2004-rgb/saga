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

// The source wiki is open to anyone: it carries empty stubs, vandalism and sex slang that no article uses.
const UNUSABLE_RE = /needs someone to add to it|\byour mom\b|master ?baiting/i
const OBSCENE_RE = /\b(?:(?:mother)?fuck\w*|(?:bull)?shit\w*|cunts?|assholes?|blowjobs?|handjobs?|masturbat\w*|orgasm\w*|porn\w*|ejaculat\w*|spank\w*|semen|penis\w*|vagina\w*|anal (?:sex|hair)|sexual intercourse|(?:have|has|having|had) sex|sexy|promiscuous|farts?|sex toy|nigg(?:a|er)\w*|faggots?|lol|incel|flaccid|bitchy)\b/i
// Health, law and history articles need these words explained.
const BODY_AND_LAW = new Set('adultery adulterous asexual cervix circumcise circumcised circumcision coitus condom contraceptive contraception copulate consummate ejaculate ejaculation erection expletive faeces feces foreskin fornicate fornication fornicator genital genitals hymen impotent incest intercourse lover mate menses menstruation episiotomy penetration penile penis phallic phallus pornographic pornography prepuce promiscuous prostitute rape reproduce rut semen seminal sexually sperm sterile succubus suppository tampon underage urethra vagina'.split(' '))
export const isUnusableSense = (word, definition) =>
  UNUSABLE_RE.test(definition) || (!BODY_AND_LAW.has(word) && OBSCENE_RE.test(definition))

/**
 * A form such as "women", "finest" or "bends" has a wiki entry for its rarest use only. Once the base word has a
 * learner entry, that rare entry must not stand in front of it. Participles keep real meanings of their own
 * ("demanding") and lose those that only point back to the verb ("having been called").
 */
export function ownMeanings(form, base, senses, baseIsVerb = true) {
  if (!/(?:ed|ing)$/.test(form)) return []
  // "forested" comes from a noun: nothing else explains it.
  if (!baseIsVerb) return senses.filter(x => x.p !== 'proper noun')
  const stem = base.slice(0, Math.max(3, base.length - 1)).toLowerCase()
  return senses.filter(({ p, d }) => p !== 'proper noun' && !new RegExp('^(?:that|having)\\b.*\\b' + stem, 'i').test(d) &&
    !/^the (?:act|action|process) (?:of|by|in)\b/i.test(d) &&
    (!d.toLowerCase().split(/[^a-z]+/).some(w => w.startsWith(stem)) || new RegExp('\\b' + form + '\\b', 'i').test(d)))
}

export function applyDictCorrections({ dictDir = path.join(ROOT, 'public', 'dict'), corrections, learner = {} }) {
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
  for (const [word, rows] of Object.entries(corrections.replaceSenses || {})) {
    const s = shard(word)
    for (const [pattern, p, d] of rows) {
      const sense = s.data[word]?.m.find(x => new RegExp(pattern).test(x.d))
      if (!sense) continue
      Object.assign(sense, { p, d })
      s.dirty = true
      changed.push(`replace:${word}`)
    }
  }
  // Extraction cut the examples off some meanings: "that farms, as." -> "that farms."
  for (const file of fs.readdirSync(dictDir).filter(f => /^[a-z_]{2}\.json$/.test(f))) {
    const s = shard(file.slice(0, 2).replace('_', ''))
    if (path.basename(s.file) !== file) continue
    for (const [word, record] of Object.entries(s.data)) {
      const usable = (record.m || []).filter(sense => !isUnusableSense(word, sense.d))
      if (usable.length !== (record.m || []).length) {
        if (usable.length) record.m = usable
        else delete s.data[word]
        s.dirty = true
        changed.push(`unusable:${word}`)
      }
      for (const sense of record.m || []) {
        if (sense.e && isUnusableSense(word, sense.e)) {
          delete sense.e
          s.dirty = true
          changed.push(`example:${word}`)
        }
        const trimmed = trimCutExample(sense.d)
        if (trimmed === sense.d) continue
        sense.d = trimmed
        s.dirty = true
        changed.push(`trim:${word}`)
      }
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
  // Meanings written for learners replace the wiki's for the same word; its sound and level stay.
  for (const [word, senses] of Object.entries(learner)) {
    if (!senses.length) continue
    const s = shard(word)
    const old = s.data[word] || {}
    const m = senses.map(({ p, d, e, k }) => {
      const i = old.m?.find(x => x.d === d)?.i
      return { p, d, e, k, ...(i ? { i } : {}) }
    })
    if (JSON.stringify(old.m) === JSON.stringify(m)) continue
    s.data[word] = { ...old, m }
    s.dirty = true
    changed.push(`learner:${word}`)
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
  // Example sentences of the other words; the ones a learner entry replaced are not needed.
  const usageFile = path.join(dictDir, 'usage-examples.json')
  if (fs.existsSync(usageFile)) {
    const usage = JSON.parse(fs.readFileSync(usageFile, 'utf8'))
    const kept = Object.fromEntries(Object.entries(usage)
      .filter(([word]) => !learner[word]?.length)
      .map(([word, notes]) => [word, notes.filter(([, d, e]) => !isUnusableSense(word, d) && !isUnusableSense(word, e))])
      .filter(([, notes]) => notes.length))
    if (JSON.stringify(kept) !== JSON.stringify(usage)) {
      fs.writeFileSync(usageFile, JSON.stringify(kept))
      changed.push('usage-examples')
    }
  }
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
  const keepForms = new Set(corrections.keepForms || [])
  for (const [form, base] of Object.entries(lemmas)) {
    if (form === base || keepForms.has(form)) continue
    const s = shard(form)
    let senses = s.data[form]?.m
    if (!senses || senses.some(x => x.k)) continue
    // "integrating: That integrates." says nothing, whoever wrote the base word.
    const said = shard(base).data[base] ? senses.filter(x => !/^That \w+(?: or \w+)?\.$/.test(x.d)) : senses
    if (said.length < senses.length) {
      if (said.length) s.data[form].m = said
      else delete s.data[form]
      s.dirty = true
      changed.push(`empty:${form}`)
      senses = said
    }
    if (!senses.length || !shard(base).data[base]?.m.some(x => x.k)) continue
    const m = ownMeanings(form, base, senses, shard(base).data[base].m.some(x => x.p === 'verb'))
    if (m.length === senses.length) continue
    if (m.length) s.data[form].m = m
    else delete s.data[form]
    s.dirty = true
    changed.push(`form:${form}`)
  }
  for (const s of shards.values()) if (s.dirty) fs.writeFileSync(s.file, JSON.stringify(s.data))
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
  const learnerFile = path.join(ROOT, 'data', 'learner_senses.json')
  const learner = fs.existsSync(learnerFile) ? JSON.parse(fs.readFileSync(learnerFile, 'utf8')) : {}
  const changed = applyDictCorrections({ corrections, learner })
  console.log(`[dict] ${changed.length} change(s)${changed.length ? `: ${changed.join(', ')}` : ''}`)
}
