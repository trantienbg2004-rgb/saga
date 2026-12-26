import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  validateBatchDictionaryPreflight,
  validateStoryDictionaryPreflight,
} from '../lib/dictionaryPreflightGate.mjs'
import { importExternalBatch } from '../import_external_batch.mjs'
import { lookupDictionaryTerm, clearDictionaryCache, looksLikeName } from '../../src/services/dictionaryService.js'

function makeStory(idNum, bodyText) {
  const pages = Array.from({ length: 4 }, (_, i) => ({
    text: i === 0 ? bodyText : 'Domestic sheep are calm animals raised on farms across the world for wool and milk.',
    caption: 'Calm sheep on grass',
    image: `https://upload.wikimedia.org/wikipedia/commons/example_${idNum}_${i}.jpg`,
    imageWidth: 800,
    imageHeight: 600,
    imageProvenance: {
      credit: 'Test Author',
      license: 'CC0',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      imageAttribution: 'Test Author (CC0)',
      imagePageUrl: `https://commons.wikimedia.org/wiki/File:Example_${idNum}_${i}.jpg`,
      sourceImageUrl: `https://en.wikipedia.org/wiki/Story_${idNum}`,
      originType: 'wikipedia-embedded',
      evidence: { sourcePageId: idNum, sourceRevisionId: 1, pageIndex: i, fileTitle: `File:Example_${idNum}_${i}.jpg` },
    },
  }))
  const variant = { headline: 'Calm Sheep on Green Farms', pages }
  return {
    id: `saga-wiki:${idNum}`,
    title: `Calm Sheep on Green Farms ${idNum}`,
    sourceTitle: `Story_${idNum}`,
    sourceUrl: `https://en.wikipedia.org/wiki/Story_${idNum}`,
    sourcePageId: idNum,
    sourceRevisionId: 1,
    contentType: 'wiki',
    category: 'Environment',
    editorialVersion: '3.0',
    license: 'CC0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    attribution: 'Wikipedia contributors',
    pages,
    levelVariants: { 'A1-A2': variant, 'B1-B2': variant, 'C1-C2': variant },
  }
}

function makeFakeDictRoot(extraShards = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saga-dict-gate-'))
  const dictDir = path.join(dir, 'public', 'dict')
  fs.mkdirSync(dictDir, { recursive: true })
  fs.writeFileSync(path.join(dictDir, 'lemmas.json'), '{}')
  fs.writeFileSync(path.join(dictDir, 'phrases.json'), '{}')
  fs.writeFileSync(path.join(dictDir, 'learner-lexicon.json'), '{}')
  const baseWords = {
    ca: { calm: { ipa: '/kɑːm/', m: [{ p: 'adj', d: 'Not excited or nervous.' }] } },
    do: { domestic: { ipa: '/dəˈmɛstɪk/', m: [{ p: 'adj', d: 'Tame and kept on farms.' }] } },
    sh: {
      sheep: { ipa: '/ʃiːp/', m: [{ p: 'noun', d: 'A wool-bearing farm mammal.' }] },
      'short-term': { ipa: '/ˌʃɔːrt ˈtɜːrm/', m: [{ p: 'adj', d: 'Lasting a brief time.' }] },
    },
    ar: { are: { ipa: '/ɑːr/', m: [{ p: 'verb', d: 'Plural present of be.' }] } },
    an: {
      animal: { ipa: '/ˈænɪməl/', m: [{ p: 'noun', d: 'A living creature.' }] },
      and: { ipa: '/ænd/', m: [{ p: 'conj', d: 'Connecting words.' }] },
    },
    ra: { raise: { ipa: '/reɪz/', m: [{ p: 'verb', d: 'To care for animals.' }] } },
    on: { on: { ipa: '/ɒn/', m: [{ p: 'prep', d: 'Positioned above or upon.' }] } },
    fa: { farm: { ipa: '/fɑːrm/', m: [{ p: 'noun', d: 'Land for crops or livestock.' }] } },
    ac: { across: { ipa: '/əˈkrɒs/', m: [{ p: 'prep', d: 'From one side to another.' }] } },
    th: { the: { ipa: '/ðə/', m: [{ p: 'art', d: 'Definite article.' }] } },
    wo: {
      world: { ipa: '/wɜːrld/', m: [{ p: 'noun', d: 'The Earth and its people.' }] },
      wool: { ipa: '/wʊl/', m: [{ p: 'noun', d: 'Soft coat of sheep.' }] },
    },
    fo: { for: { ipa: '/fɔːr/', m: [{ p: 'prep', d: 'Intended to be used by.' }] } },
    mi: { milk: { ipa: '/mɪlk/', m: [{ p: 'noun', d: 'White liquid from mammals.' }] } },
    gr: { green: { ipa: '/ɡriːn/', m: [{ p: 'adj', d: 'Of the color of grass.' }] } },
    pa: { passivate: { ipa: '/ˈpæsɪveɪt/', m: [{ p: 'verb', d: 'Make metal less reactive.' }] } },
    ma: { marginalize: { ipa: '/ˈmɑːrdʒɪnəlaɪz/', m: [{ p: 'verb', d: 'Treat as unimportant.' }] } },
    ba: { bareipa: { ipa: 'bare-no-slashes', m: [{ p: 'noun', d: 'Test malformed IPA.' }] } },
    no: { noipa: { m: [{ p: 'noun', d: 'Test missing IPA.' }] } },
  }
  for (const [k, v] of Object.entries(extraShards)) {
    baseWords[k] = { ...(baseWords[k] || {}), ...v }
  }
  for (const [k, v] of Object.entries(baseWords)) {
    fs.writeFileSync(path.join(dictDir, `${k}.json`), JSON.stringify(v))
  }
  return dir
}

test('dictionaryPreflightGate: validates missing word, malformed IPA, inflections, hyphenation, and proper nouns', async () => {
  const dictRoot = makeFakeDictRoot()
  try {
    // 1. Missing entry fails articleMissingPct (>3.0%)
    const missingRes = await validateStoryDictionaryPreflight(
      makeStory(1, 'Domestic sheep zxqmissingword on green farms.'),
      { dictRoot }
    )
    assert.equal(missingRes.ok, false)
    assert.ok(missingRes.missingWords.includes('zxqmissingword'))

    // 2. Malformed IPA fails immediately; an absent one is reported but the meaning still serves the reader
    const badIpaRes = await validateStoryDictionaryPreflight(
      makeStory(2, 'Domestic sheep bareipa noipa on green farms.'),
      { dictRoot }
    )
    assert.equal(badIpaRes.ok, false)
    assert.ok(badIpaRes.missingMalformedIpaWords.includes('bareipa'))
    assert.ok(badIpaRes.missingIpaWords.includes('noipa'))
    const noIpaRes = await validateStoryDictionaryPreflight(makeStory(4, 'Domestic sheep noipa on green farms.'), { dictRoot })
    assert.equal(noIpaRes.ok, true, noIpaRes.errors.join())

    // 3. Inflected, hyphenated, and mid-sentence proper noun pass (derivational -ization does not leak lemma IPA)
    const passRes = await validateStoryDictionaryPreflight(
      makeStory(3, 'Domestic sheep passivated marginalized short-term on Whitby farms.'),
      { dictRoot }
    )
    assert.equal(passRes.missingMalformedIpaWords.length, 0)
    assert.equal(passRes.missingWords.includes('passivated'), false)
    assert.equal(passRes.missingWords.includes('marginalized'), false)
    assert.equal(passRes.missingWords.includes('short-term'), false)
    assert.ok(passRes.nameWords.includes('whitby'))
  } finally {
    fs.rmSync(dictRoot, { recursive: true, force: true })
  }
})

test('dictionaryPreflightGate: enforces catalog < 2.2% threshold, mixed PASS/FAIL batch, and preserves existing catalog', async () => {
  const dictRoot = makeFakeDictRoot()
  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'saga-dict-cat-'))
  try {
    fs.mkdirSync(path.join(workRoot, 'public', 'wiki-reader'), { recursive: true })
    const cleanStory = makeStory(10, 'Domestic sheep are calm animals on green farms.')
    fs.writeFileSync(path.join(workRoot, 'public', 'wiki-reader', '0000.json'), JSON.stringify([cleanStory]))

    const badStory = makeStory(11, 'Domestic sheep zxqbadwordone zxqbadwordtwo on green farms.')
    const goodStory = makeStory(12, 'Domestic sheep are calm animals across green farms.')

    // Mixed batch: goodStory passes, badStory rejected cleanly without altering catalog
    const batchRes = await validateBatchDictionaryPreflight(workRoot, [goodStory, badStory], { dictRoot })
    assert.equal(batchRes.accepted.length, 1)
    assert.equal(batchRes.rejected.length, 1)
    assert.equal(batchRes.rejected[0].story.sourcePageId, 11)

    // Catalog threshold exceeded test (strict maxCatalogMissingPct = 1.0% on single unknown proper noun)
    const capRes = await validateBatchDictionaryPreflight(
      workRoot,
      [makeStory(13, 'Domestic sheep are calm on Whitby farms.')],
      { dictRoot, maxArticleMissingPct: 10.0, maxCatalogMissingPct: 1.0 }
    )
    assert.equal(capRes.accepted.length, 0)
    assert.equal(capRes.rejected.length, 1)
    assert.match(capRes.rejected[0].reason, /^dict_catalog_threshold_exceeded/)

    // Real importExternalBatch dryRun/failure preserves catalog intact
    const inboxDir = path.join(workRoot, 'content-inbox')
    fs.mkdirSync(inboxDir, { recursive: true })
    fs.writeFileSync(path.join(inboxDir, 'bad.json'), JSON.stringify({ articles: [badStory] }))
    const beforeRaw = fs.readFileSync(path.join(workRoot, 'public', 'wiki-reader', '0000.json'), 'utf8')
    await importExternalBatch({
      root: workRoot,
      inboxDir,
      files: [path.join(inboxDir, 'bad.json')],
      dryRun: false,
      strictCefr: false,
    }).catch(() => {})
    const afterRaw = fs.readFileSync(path.join(workRoot, 'public', 'wiki-reader', '0000.json'), 'utf8')
    assert.equal(afterRaw, beforeRaw, 'Existing catalog must remain untouched after failed preflight')
  } finally {
    fs.rmSync(dictRoot, { recursive: true, force: true })
    fs.rmSync(workRoot, { recursive: true, force: true })
  }
})

test('dictionaryService: real Wiktionary-verified learner-lexicon resolves marginalization as noun with own IPA (not marginalize)', async () => {
  clearDictionaryCache()
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
  const lex = JSON.parse(fs.readFileSync(path.join(repoRoot, 'public', 'dict', 'learner-lexicon.json'), 'utf8'))
  const localFetch = async url => {
    const clean = String(url || '').replace(/^\/+/, '').split('?')[0]
    const p = path.join(repoRoot, 'public', clean)
    if (!fs.existsSync(p)) return { ok: false, status: 404 }
    const text = fs.readFileSync(p, 'utf8')
    return { ok: true, status: 200, text: async () => text, json: async () => JSON.parse(text) }
  }
  const marg = await lookupDictionaryTerm('marginalization', { sentence: 'Social marginalization hurts communities.', fetchImpl: localFetch })
  assert.equal(marg.found, true)
  assert.equal(marg.lemma, 'marginalization')
  assert.equal(marg.ipa, lex.marginalization.ipa)
  assert.notEqual(marg.ipa, '/ˈmɑɹdʒɪnəlaɪz/')

  for (const w of ['salicylic', 'epistolary', 'ruminant', 'vampiric']) {
    const res = await lookupDictionaryTerm(w, { sentence: `Example with ${w}.`, fetchImpl: localFetch })
    assert.equal(res.found, true, `Expected ${w} to be found`)
    assert.equal(res.ipa, lex[w].ipa, `Expected ${w} IPA=${lex[w].ipa}, got ${res.ipa}`)
  }

  // Verify both auto-publish and importer wire the shared preflight gate
  const importerSrc = fs.readFileSync(path.join(repoRoot, 'scripts', 'import_external_batch.mjs'), 'utf8')
  const publisherSrc = fs.readFileSync(path.join(repoRoot, 'scripts', 'publish_wiki_batch.mjs'), 'utf8')
  assert.match(importerSrc, /validateBatchDictionaryPreflight/)
  assert.match(publisherSrc, /validateBatchDictionaryPreflight/)
})

test('a name that no dictionary holds is explained as a name; an unknown word is still missing', async () => {
  assert.equal(looksLikeName('Genga', 'The church of Genga stands in a deep valley.'), true)
  assert.equal(looksLikeName("Vittore's", "Vittore's workshop trained many painters."), false)
  assert.equal(looksLikeName('Vittore', 'Vittore Carpaccio painted the bridge.'), true)
  assert.equal(looksLikeName('Zorblat', 'How Zorblat Trade Built Rich Towns'), false)
  const check = await validateStoryDictionaryPreflight(makeStory(9, 'The painter saw Zorgenga and Hildesplatz before the zorblat fell down. Zorgenga was quiet.'))
  assert.deepEqual(check.missingWords, ['zorblat'])
  assert.deepEqual(check.nameWords, ['zorgenga', 'hildesplatz'])
})
