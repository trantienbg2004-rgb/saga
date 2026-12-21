import test from 'node:test'
import assert from 'node:assert/strict'
import {
  foldVietnamese,
  normalizeSenseRecord,
  filterAndGroupSenses,
  getSavedTopics,
  exportVocabJson,
  exportAnkiCsv,
  parseImportVocabJson,
  createVocabStore,
  LEGACY_WORDS_KEY,
} from '../../src/lib/vocabDb.js'

test('normalizeSenseRecord populates canonical schema and FSRS defaults for new and legacy mastered records', () => {
  const fresh = normalizeSenseRecord({
    word: 'Propulsion',
    pos: 'noun',
    ipa: '/prəˈpʌlʃn/',
    definition: 'Force driving an object forward.',
    vietnamese: 'Lực đẩy tên lửa',
    cefr: 'c1',
    contextSentence: 'Early rockets used gunpowder propulsion.',
    storyId: 'saga-wiki:1',
    articleTitle: 'History of Rockets',
    topic: 'Science & Technology',
    savedAt: 1700000000000,
  })
  assert.equal(fresh.word, 'propulsion')
  assert.equal(fresh.displayWord, 'Propulsion')
  assert.equal(fresh.cefr, 'C1')
  assert.equal(fresh.fsrs.state, 0)
  assert.equal(fresh.fsrs.reps, 0)
  assert.equal(fresh.fsrs.due, 1700000000000)
  assert.equal(fresh.mastered, false)

  const legacyMastered = normalizeSenseRecord({
    word: 'sovereign',
    definition: 'Independent ruler',
    mastered: true,
    added: 1700000000000,
  })
  assert.equal(legacyMastered.mastered, true)
  assert.equal(legacyMastered.fsrs.state, 2)
  assert.equal(legacyMastered.fsrs.reps, 3)
})

test('Vietnamese diacritic-insensitive search and multi-facet filtering/grouping', () => {
  assert.equal(foldVietnamese('Tên lửa đẩy ở Đà Nẵng'), 'ten lua day o da nang')

  const now = 1700005000000
  const senses = [
    normalizeSenseRecord({
      word: 'propulsion',
      definition: 'Force that pushes forward',
      vietnamese: 'Lực đẩy tên lửa',
      topic: 'Science & Technology',
      articleTitle: 'Early Rockets',
      savedAt: now - 1000,
      fsrs: { state: 0, reps: 0, lapses: 0, due: now - 1000 },
    }),
    normalizeSenseRecord({
      word: 'barotrauma',
      definition: 'Injury from pressure change',
      vietnamese: 'Chấn thương áp suất',
      topic: 'Health',
      articleTitle: 'Scuba Diving',
      savedAt: now - 2000,
      fsrs: { state: 2, reps: 1, lapses: 3, due: now - 500 },
    }),
    normalizeSenseRecord({
      word: 'archive',
      definition: 'Collection of historical records',
      vietnamese: 'Kho lưu trữ lịch sử',
      topic: 'History & Geography',
      articleTitle: 'Darmstadt',
      savedAt: now - 3000,
      fsrs: { state: 2, reps: 4, lapses: 0, due: now + 86400000 },
      mastered: true,
    }),
  ]

  // Diacritic-insensitive Vietnamese search
  const viHit = filterAndGroupSenses(senses, { query: 'ten lua', now })
  assert.equal(viHit.groups.length, 1)
  assert.equal(viHit.groups[0].key, 'propulsion')

  // Status filters
  assert.equal(filterAndGroupSenses(senses, { status: 'new', now }).groups.length, 1)
  assert.equal(filterAndGroupSenses(senses, { status: 'hard', now }).groups[0].key, 'barotrauma')
  assert.equal(filterAndGroupSenses(senses, { status: 'mastered', now }).groups[0].key, 'archive')
  assert.equal(filterAndGroupSenses(senses, { status: 'due', now }).groups.length, 2)

  // Topic filter
  assert.deepEqual(getSavedTopics(senses).sort(), ['Health', 'History & Geography', 'Science & Technology'])
  assert.equal(filterAndGroupSenses(senses, { topic: 'Health', now }).groups[0].key, 'barotrauma')

  // Sort A-Z & By Story
  const az = filterAndGroupSenses(senses, { sort: 'az', now })
  assert.deepEqual(az.groups.map(g => g.key), ['archive', 'barotrauma', 'propulsion'])
  const byStory = filterAndGroupSenses(senses, { sort: 'story', now })
  assert.equal(byStory.storySections.length, 3)
  assert.equal(byStory.storySections[0].storyTitle, 'Early Rockets')
})

test('JSON/Anki CSV export and Import JSON round-trip merges without duplicates', () => {
  const s1 = normalizeSenseRecord({
    word: 'rocket',
    pos: 'noun',
    ipa: '/ˈrɒk.ɪt/',
    definition: 'A projectile propelled by burning fuel.',
    vietnamese: 'Tên lửa',
    contextSentence: 'The rocket soared, leaving bright trails.',
    topic: 'Science & Technology',
    articleTitle: 'Early Rockets',
    cefr: 'B1',
  })
  const s2 = normalizeSenseRecord({
    word: 'orbit',
    pos: 'noun',
    definition: 'Curved path around a planet.',
    vietnamese: 'Quỹ đạo',
  })

  const jsonText = exportVocabJson([s1, s2], { defaultLevel: 'C', speechRate: 0.85 })
  const merged = parseImportVocabJson(jsonText, [s1])
  assert.equal(merged.added, 1)
  assert.equal(merged.skipped, 1)
  assert.equal(merged.senses.length, 2)
  assert.equal(merged.preferences.defaultLevel, 'C')
  assert.equal(merged.preferences.speechRate, 0.85)

  const csv = exportAnkiCsv([s1])
  const lines = csv.split('\n')
  assert.equal(lines.length, 2)
  assert.ok(lines[0].startsWith('Word,POS,IPA,Definition,Vietnamese,Context,Topic,Article,CEFR'))
  assert.ok(lines[1].includes('"The rocket soared, leaving bright trails."'))
})

test('createVocabStore falls back to localStorage cleanly when IndexedDB is unavailable and persists preferences', async () => {
  const map = new Map()
  const storage = {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, v),
    removeItem: k => map.delete(k),
  }
  storage.setItem(LEGACY_WORDS_KEY, JSON.stringify([{ word: 'legacy', definition: 'Old saved word.' }]))

  const store = createVocabStore({ indexedDBImpl: null, storage })
  const init1 = await store.init()
  assert.equal(init1.backend, 'localStorage')
  assert.equal(init1.senses.length, 1)
  assert.equal(init1.senses[0].word, 'legacy')

  await store.savePreference('speechRate', 0.85)
  await store.savePreference('defaultLevel', 'C')
  const init2 = await store.init()
  assert.equal(init2.preferences.speechRate, 0.85)
  assert.equal(init2.preferences.defaultLevel, 'C')
})

test('failed fallback writes surface quota errors without dropping the old collection', async () => {
  const storage = {
    getItem: () => JSON.stringify([{ word: 'before', definition: 'Earlier.' }]),
    setItem() { throw new Error('Storage full') },
  }
  const store = createVocabStore({ indexedDBImpl: null, storage })
  await assert.rejects(store.replaceAllSenses([]), /Storage full/)
  assert.equal((await store.init()).senses[0].word, 'before')
})
