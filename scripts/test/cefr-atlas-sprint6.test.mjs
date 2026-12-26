import test from 'node:test'
import assert from 'node:assert/strict'
import {
  computeCefrBandDepth,
  computeLevelCoverage,
  countMasteredWords,
  estimateReadingStanding,
  recordTelemetrySession,
} from '../../src/lib/cefrProfile.js'
import { VOCAB_DB_VERSION, createVocabStore } from '../../src/lib/vocabDb.js'

test('cefrProfile: Paul Nation 98% coverage threshold & anti-naive saved-word behavior', () => {
  // Advanced C1 reader: 0 saved words, 300 words read at Level C with only 3 taps (99.0% coverage)
  let c1Tel = { sessions: {}, baseline: null }
  c1Tel = recordTelemetrySession(c1Tel, { storyId: 's1', level: 'C1-C2', totalWords: 300, tappedWord: 'ephemeral', completed: true })
  c1Tel = recordTelemetrySession(c1Tel, { storyId: 's1', level: 'C1-C2', totalWords: 300, tappedWord: 'obfuscate', completed: true })
  c1Tel = recordTelemetrySession(c1Tel, { storyId: 's1', level: 'C1-C2', totalWords: 300, tappedWord: 'pragmatic', completed: true })
  // Duplicate tap must not double-count
  c1Tel = recordTelemetrySession(c1Tel, { storyId: 's1', level: 'C1-C2', totalWords: 300, tappedWord: 'ephemeral', completed: true })

  const c1Cov = computeLevelCoverage(c1Tel)
  const levelC = c1Cov.find(r => r.code === 'C')
  assert.equal(levelC.uniqueTapped, 3)
  assert.equal(levelC.coveragePct, 99)
  assert.equal(levelC.status, 'Independent')

  const c1Standing = estimateReadingStanding({ coverageByLevel: c1Cov, baseline: null })
  assert.equal(c1Standing.levelCode, 'C')
  assert.equal(c1Standing.source, 'coverage')

  // Stretching learner: many taps (24 unique taps in 300 words = 92.0% -> Stretching)
  let a2Tel = { sessions: {}, baseline: null }
  for (let i = 0; i < 24; i++) {
    a2Tel = recordTelemetrySession(a2Tel, { storyId: 's2', level: 'B1-B2', totalWords: 300, tappedWord: `word${i}`, completed: true })
  }
  const a2Cov = computeLevelCoverage(a2Tel)
  const levelB = a2Cov.find(r => r.code === 'B')
  assert.equal(levelB.coveragePct, 92)
  assert.equal(levelB.status, 'Stretching')
  const a2Standing = estimateReadingStanding({ coverageByLevel: a2Cov, baseline: null })
  assert.equal(a2Standing.levelCode, null)
})

test('cefrProfile: CEFR band mastery depth aggregates learning vs mastered accurately', () => {
  const senses = [
    { id: '1', word: 'ancient', cefr: 'A2', mastered: true },
    { id: '2', word: 'decade', cefr: 'B1', fsrs: { reps: 3, state: 2, stability: 4 } },
    { id: '3', word: 'hesitate', cefr: 'B1', fsrs: { reps: 1, state: 1, stability: 1 } },
    { id: '4', word: 'inevitable', cefr: 'B2', fsrs: { reps: 2, state: 2, stability: 9 } },
    { id: '5', word: 'pragmatic', cefr: 'C1', fsrs: { reps: 0, state: 0, stability: 0 } },
    { id: '6', word: 'obfuscate', cefr: 'C2', mastered: true },
  ]
  const depth = computeCefrBandDepth(senses)
  assert.deepEqual(
    depth.map(d => [d.band, d.mastered, d.learning, d.total]),
    [
      ['A2', 1, 0, 1],
      ['B1', 1, 1, 2],
      ['B2', 1, 0, 1],
      ['C1', 0, 1, 1],
      ['C2', 1, 0, 1],
    ]
  )
  assert.equal(countMasteredWords(senses), 4)
})

test('vocabDb v3 reading_telemetry persists alongside existing senses, preferences, and progress', async () => {
  assert.equal(VOCAB_DB_VERSION, 3)
  const mem = new Map()
  const storage = {
    getItem: k => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: k => mem.delete(k),
  }
  const store1 = createVocabStore({ storage, idb: null })
  await store1.init()
  await store1.replaceAllSenses([{ id: 's1', word: 'pragmatic', definition: 'Practical', cefr: 'C1', topic: 'Science' }])
  await store1.savePreference('defaultLevel', 'C')
  await store1.saveReadingProgress({
    completed: { 'story-1': { storyId: 'story-1', title: 'Test', category: 'Science', completedAt: 1000 } },
    streakDates: ['2026-11-30'],
    inProgress: null,
  })
  await store1.saveReadingTelemetry({
    sessions: {
      'story-1::C': { storyId: 'story-1', level: 'C', totalWords: 280, tappedWords: ['pragmatic'], updatedAt: 1000 },
    },
    baseline: { level: 'C1', score: 83, falseAlarms: 0, knownCount: 30, totalReal: 36, completedAt: 1000 },
  })

  const store2 = createVocabStore({ storage, idb: null })
  const hydrated = await store2.init()
  assert.equal(hydrated.senses.length, 1)
  assert.equal(hydrated.preferences.defaultLevel, 'C')
  assert.equal(Object.keys(hydrated.readingProgress.completed).length, 1)
  assert.equal(hydrated.readingTelemetry.baseline.level, 'C1')
  assert.equal(hydrated.readingTelemetry.sessions['story-1::C'].totalWords, 280)
})
