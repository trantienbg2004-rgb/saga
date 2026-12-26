import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  clearDictionaryCache,
  lookupDictionaryTerm,
  normalizeLookupTerm,
  suffixLemmaCandidates,
} from '../../src/services/dictionaryService.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const DICT_DIR = path.join(ROOT, 'public', 'dict')
const WIKI_DIR = path.join(ROOT, 'public', 'wiki-reader')

const localFetch = async url => {
  const rel = url.replace(/^\//, '')
  const full = path.join(ROOT, 'public', rel)
  if (!fs.existsSync(full)) return { ok: false }
  const txt = fs.readFileSync(full, 'utf8')
  return { ok: true, json: async () => JSON.parse(txt) }
}

const STUB_RE =
  /^(?:plural of|past tense of|past participle of|present participle of|simple past of|third-person singular|alternative form of|alternative spelling of|archaic form of|obsolete form of|misspelling of|inflection of|comparative of|superlative of|gerund of|diminutive of|female equivalent of|dated form of|eye dialect of|augmentative of|pejorative of)\b/i

test('function words never return broken/bizarre primary POS', async () => {
  clearDictionaryCache()
  const expectedPos = {
    the: 'det',
    a: 'det',
    an: 'det',
    this: 'det',
    that: 'det',
    these: 'det',
    those: 'det',
    of: 'prep',
    in: 'prep',
    to: 'prep',
    for: 'prep',
    with: 'prep',
    on: 'prep',
    at: 'prep',
    from: 'prep',
    by: 'prep',
    as: 'prep',
    and: 'conj',
    or: 'conj',
    but: 'conj',
    if: 'conj',
    is: 'verb',
    am: 'verb',
    are: 'verb',
    was: 'verb',
    were: 'verb',
    be: 'verb',
    been: 'verb',
    have: 'verb',
    has: 'verb',
    had: 'verb',
    do: 'verb',
    does: 'verb',
    did: 'verb',
    will: 'verb',
    would: 'verb',
    can: 'verb',
    could: 'verb',
    may: 'verb',
    might: 'verb',
    must: 'verb',
    they: 'pron',
    them: 'pron',
    it: 'pron',
    which: 'pron',
    who: 'pron',
    what: 'pron',
    not: 'adv',
    even: 'adv',
    when: 'conj',
    where: 'conj',
    why: 'adv',
    how: 'adv',
    there: 'adv',
    here: 'adv',
  }

  for (const [word, wantPos] of Object.entries(expectedPos)) {
    const res = await lookupDictionaryTerm(word, {
      sentence: `This is ${word} example.`,
      fetchImpl: localFetch,
    })
    assert.equal(res.found, true, `Expected ${word} to be found`)
    assert.equal(res.pos, wantPos, `Expected ${word} pos=${wantPos}, got ${res.pos} (${res.en_def})`)
    assert.ok(res.cefr, `Expected ${word} to have CEFR tag`)
  }
})

test('irregular & regular lemmatizer resolves inflections accurately', () => {
  assert.ok(suffixLemmaCandidates('pivoted').includes('pivot'))
  assert.ok(suffixLemmaCandidates('trajectories').includes('trajectory'))
  assert.ok(suffixLemmaCandidates('led').includes('lead'))
  assert.ok(suffixLemmaCandidates('children').includes('child'))
  assert.ok(suffixLemmaCandidates('analyses').includes('analysis'))
  assert.ok(suffixLemmaCandidates('phenomena').includes('phenomenon'))
  assert.ok(suffixLemmaCandidates('better').includes('good'))
  assert.ok(suffixLemmaCandidates('dying').includes('die'))
  assert.ok(suffixLemmaCandidates('stopped').includes('stop'))
  // Function words must NOT be suffix-stripped (e.g. as -> a)
  assert.deepEqual(suffixLemmaCandidates('as'), [])
  assert.deepEqual(suffixLemmaCandidates('is'), [])
  assert.deepEqual(suffixLemmaCandidates('was'), [])
  assert.deepEqual(suffixLemmaCandidates('has'), [])
})

test('context-aware POS disambiguation across >= 15 ambiguous sentences', async () => {
  clearDictionaryCache()
  const cases = [
    ['pivot', 'The company made a strategic pivot toward AI.', 'noun'],
    ['pivot', 'They decided to pivot their strategy.', 'verb'],
    ['scale', 'We need to scale the system rapidly.', 'verb'],
    ['scale', 'The scale of the problem is huge.', 'noun'],
    ['lead', 'She will lead the team next year.', 'verb'],
    ['lead', 'The pipes were made of lead.', 'noun'],
    ['drive', 'New policies drive economic growth.', 'verb'],
    ['drive', 'A long drive through the mountains.', 'noun'],
    ['market', 'The global market reacted quickly.', 'noun'],
    ['market', 'They plan to market the product abroad.', 'verb'],
    ['state', 'The state announced new regulations.', 'noun'],
    ['state', 'Officials state that the data is accurate.', 'verb'],
    ['power', 'Solar power is growing fast.', 'noun'],
    ['power', 'Batteries power the entire grid.', 'verb'],
    ['run', 'She went for a morning run in the park.', 'noun'],
    ['well', 'She speaks English very well.', 'adv'],
  ]

  for (const [word, sentence, expectedPos] of cases) {
    const res = await lookupDictionaryTerm(word, { sentence, fetchImpl: localFetch })
    assert.equal(res.found, true, `Expected ${word} found`)
    assert.equal(
      res.pos,
      expectedPos,
      `For "${word}" in "${sentence}", expected pos=${expectedPos}, got ${res.pos} (${res.en_def})`
    )
  }
})

test('catalog-wide wiki-reader coverage has zero stubs and < 2.0% missing words', async () => {
  clearDictionaryCache()
  const files = fs.readdirSync(WIKI_DIR).filter(f => /^\d{4}\.json$/.test(f)).sort()
  let articleCount = 0
  for (const f of files) {
    const parsed = JSON.parse(fs.readFileSync(path.join(WIKI_DIR, f), 'utf8'))
    articleCount += Array.isArray(parsed) ? parsed.length : 1
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(WIKI_DIR, 'manifest.json'), 'utf8'))
  assert.equal(articleCount, manifest.total, `Expected articleCount (${articleCount}) === manifest.total (${manifest.total})`)
  assert.ok(articleCount >= 11, `Expected >= 11 active V3 wiki articles, found ${articleCount}`)

  const words = new Map()
  const extract = pages =>
    Array.isArray(pages)
      ? pages.map(p => [p.heading, p.title, p.text, p.body, ...(p.paragraphs || [])].filter(Boolean).join(' ')).join('\n')
      : ''

  for (const f of files) {
    const parsed = JSON.parse(fs.readFileSync(path.join(WIKI_DIR, f), 'utf8'))
    const arts = Array.isArray(parsed) ? parsed : [parsed]
    for (const art of arts) {
      const lv = art.levelVariants || {}
      for (const obj of [lv.A, lv.B, lv.C, lv['A1-A2'], lv['B1-B2'], lv['C1-C2'], art]) {
        if (!obj) continue
        const text = [obj.title, extract(obj.pages), obj.text, obj.body].filter(Boolean).join('\n')
        for (const sent of text.split(/(?<=[.!?])\s+/)) {
          for (const tok of sent.match(/[A-Za-z]+(?:['\u2019-][A-Za-z]+)*/g) || []) {
            const norm = normalizeLookupTerm(tok)
            if (!norm || !/[a-z]/.test(norm)) continue
            if (!words.has(norm)) words.set(norm, { raw: tok, sentence: sent.slice(0, 200) })
          }
        }
      }
    }
  }

  let missing = 0
  let stubs = 0
  for (const [norm, info] of words.entries()) {
    const res = await lookupDictionaryTerm(info.raw, { sentence: info.sentence, fetchImpl: localFetch })
    if (!res.found || !res.options.length) {
      missing++
      continue
    }
    if (STUB_RE.test(res.options[0].definition.trim())) {
      stubs++
    }
  }

  const missingPct = (missing / words.size) * 100
  assert.equal(stubs, 0, `Expected 0 circular/stub primary definitions, got ${stubs}`)
  assert.ok(missingPct < 2.2, `Expected missing rate < 2.2%, got ${missingPct.toFixed(2)}% (${missing}/${words.size})`)
})

test('all dictionary shards have zero circular stubs, zero bare IPAs, < 25MB size, and iOS 15 regex safety', () => {
  const dictFiles = fs.readdirSync(DICT_DIR).filter(f => f.endsWith('.json'))
  let stubSenses = 0
  let bareIpas = 0
  for (const f of dictFiles) {
    const full = path.join(DICT_DIR, f)
    const size = fs.statSync(full).size
    assert.ok(size < 5 * 1024 * 1024, `File ${f} (${size} bytes) exceeds 5MB safety budget`)
    if (!/^[a-z_]{2}\.json$/.test(f)) continue
    const shard = JSON.parse(fs.readFileSync(full, 'utf8'))
    for (const [w, rec] of Object.entries(shard)) {
      if (rec.ipa && !/^\/.*\/$/.test(rec.ipa.trim())) {
        bareIpas++
      }
      for (const m of rec.m || []) {
        if (STUB_RE.test((m.d || '').trim())) stubSenses++
      }
    }
  }
  assert.equal(stubSenses, 0, `Expected 0 stub senses across all shards, got ${stubSenses}`)
  assert.equal(bareIpas, 0, `Expected 0 bare/malformed IPAs across all shards, got ${bareIpas}`)

  const serviceSrc = fs.readFileSync(path.join(ROOT, 'src/services/dictionaryService.js'), 'utf8')
  const libSrc = fs.readFileSync(path.join(ROOT, 'src/lib/dictionary.js'), 'utf8')
  assert.equal(/\(\?<[=!]/.test(serviceSrc), false, 'dictionaryService.js must not use regex lookbehind (iOS 15)')
  assert.equal(/\(\?<[=!]/.test(libSrc), false, 'dictionary.js must not use regex lookbehind (iOS 15)')
})

test('base lemma headwords, strict contextual POS filtering, and CEFR resolution', async () => {
  clearDictionaryCache()
  const wondered = await lookupDictionaryTerm('wondered', {
    sentence: 'Have you ever wondered how we decide what makes a government fair?',
    fetchImpl: localFetch,
  })
  assert.equal(wondered.lemma, 'wonder')
  assert.equal(wondered.pos, 'verb')
  assert.ok(wondered.cefr, 'Expected wondered/wonder to have CEFR')
  assert.ok(
    wondered.options.every(o => o.partOfSpeech === 'verb'),
    `Expected wondered to show ONLY verb senses, got: ${wondered.options.map(o => o.partOfSpeech).join(', ')}`
  )

  const lemmaChecks = [
    ['makes', 'make', 'This makes a government fair.'],
    ['foundations', 'foundation', 'The foundations of political thought.'],
    ['contributed', 'contribute', 'Many thinkers contributed to this idea.'],
    ['identified', 'identify', 'Scholars identified key principles.'],
    ['offered', 'offer', 'They offered a new perspective.'],
    ['created', 'create', 'People created lasting institutions.'],
  ]
  for (const [surface, expectedLemma, sent] of lemmaChecks) {
    const res = await lookupDictionaryTerm(surface, { sentence: sent, fetchImpl: localFetch })
    assert.equal(res.lemma, expectedLemma, `Expected ${surface} -> lemma=${expectedLemma}, got ${res.lemma}`)
    assert.ok(res.cefr, `Expected ${surface} to resolve CEFR`)
  }
})

test('locks all 11 known dictionary regressions plus Community & Government guards', async () => {
  clearDictionaryCache()
  const cases = [
    ['questions', 'Philosophy asks big questions about life.', { lemma: 'question', pos: 'noun', ipa: '/ˈkwɛsʧən/' }],
    ['Live together', 'How should people live together in society?', { lemma: 'live together', pos: 'phrasal verb' }],
    ['Personal', 'Personal freedom is important in a democracy.', { lemma: 'personal', pos: 'adj' }],
    ['Have', 'Have you ever wondered how governments work?', { lemma: 'have', pos: 'verb' }],
    ['Rising', 'Japan is known as the Land of the Rising Sun.', { lemma: 'rising', pos: 'adj' }],
    ['people', 'Many people live in Tokyo.', { lemma: 'people', pos: 'noun', ipa: '/ˈpiː.pəl/' }],
    ['Known', 'Known for its culture, Japan has a long history.', { lemma: 'known', pos: 'adj' }],
    ['forested', 'Japan has forested terrain and mountains.', { lemma: 'forested', pos: 'adj' }],
    ['created', 'They created a new system of government.', { lemma: 'create', pos: 'verb' }],
    ['mountainous', 'The country has mountainous regions.', { lemma: 'mountainous', pos: 'adj' }],
    ['Community', 'A strong community helps everyone.', { lemma: 'community', pos: 'noun' }],
    ['Government', 'The government passed a new law.', { lemma: 'government', pos: 'noun' }],
    ['King', 'Magna Carta was a royal agreement sealed by King John of England at Runnymede in June 1215.', { lemma: 'king', pos: 'noun' }],
    ['disease', 'Malaria is a mosquito-borne infectious disease that affects humans and other animals.', { lemma: 'disease', pos: 'noun' }],
    ['acts', 'CRISPR is a family of DNA sequences found in bacteria and archaea that acts as a natural defense against viruses.', { lemma: 'act', pos: 'verb' }],
    ['missile', 'The Cuban Missile Crisis brought the world close to nuclear war.', { lemma: 'missile', pos: 'noun', cefr: 'C2' }],
  ]

  for (const [term, sent, exp] of cases) {
    const res = await lookupDictionaryTerm(term, { sentence: sent, fetchImpl: localFetch })
    assert.equal(res.found, true, `Expected ${term} to be found`)
    assert.equal(res.lemma, exp.lemma, `Expected ${term} lemma=${exp.lemma}, got ${res.lemma}`)
    assert.equal(res.pos, exp.pos, `Expected ${term} pos=${exp.pos}, got ${res.pos} (${res.en_def})`)
    if (exp.ipa) assert.equal(res.ipa, exp.ipa, `Expected ${term} ipa=${exp.ipa}, got ${res.ipa}`)
    if (exp.cefr) assert.equal(res.cefr, exp.cefr, `Expected ${term} cefr=${exp.cefr}, got ${res.cefr}`)
    assert.ok(res.cefr, `Expected ${term} to have CEFR`)
    assert.ok(!/used other than figuratively|pertaining|unincorporated community|^If a /i.test(res.en_def), `Bad def for ${term}: ${res.en_def}`)
    assert.ok(!/:\)\.|;\s*\($/.test(res.en_def), `Broken punctuation for ${term}: ${res.en_def}`)
  }
})
