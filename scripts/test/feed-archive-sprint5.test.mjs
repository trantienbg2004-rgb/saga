import test from 'node:test'
import assert from 'node:assert/strict'
import { buildFeedQueue, storyId } from '../../src/lib/feedQueue.js'
import { pickGlobalCandidates } from '../../src/lib/recommendationEngine.js'
import {
  VOCAB_DB_VERSION,
  computeReadingStreak,
  createVocabStore,
  normalizeReadingProgress,
  todayDateKey,
} from '../../src/lib/vocabDb.js'

const makeStory = (n, { category = 'Science', publishedAt }) => ({
  title: `Story ${n}`,
  sourceTitle: `Story ${n}`,
  sourceUrl: `https://en.wikipedia.org/wiki/Story_${n}`,
  category,
  publishedAt,
  pages: [{ text: 'Sample', image: 'https://example.com/a.jpg' }],
})

test('buildFeedQueue: Tier 1 fresh (<=72h) newest-first, Tier 2 topic-interleaved, Tier 3 completed excluded', () => {
  const now = Date.parse('2026-11-30T12:00:00.000Z')
  const h = hours => new Date(now - hours * 3600 * 1000).toISOString()

  const catalog = [
    makeStory(1, { category: 'History', publishedAt: h(10) }),   // fresh
    makeStory(2, { category: 'Science', publishedAt: h(2) }),    // fresher
    makeStory(3, { category: 'Nature', publishedAt: h(120) }),   // backlog
    makeStory(4, { category: 'Nature', publishedAt: h(130) }),   // backlog
    makeStory(5, { category: 'Nature', publishedAt: h(140) }),   // backlog
    makeStory(6, { category: 'Art', publishedAt: h(150) }),      // backlog
    makeStory(7, { category: 'Science', publishedAt: h(160) }),  // backlog
    makeStory(8, { category: 'History', publishedAt: h(5) }),    // fresh, completed by User A
  ]

  const userACompleted = new Set([storyId(catalog[7])])
  const userAQueue = buildFeedQueue(catalog, userACompleted, now)

  // Tier 3 excluded
  assert.equal(userAQueue.length, 7)
  assert.ok(!userAQueue.some(s => storyId(s) === storyId(catalog[7])))

  // Tier 1 fresh newest-first: Story 2 (2h) then Story 1 (10h)
  assert.equal(userAQueue[0].title, 'Story 2')
  assert.equal(userAQueue[1].title, 'Story 1')

  // Tier 2 topic interleaving: no two consecutive backlog items share category
  const backlogSlice = userAQueue.slice(2)
  for (let i = 1; i < backlogSlice.length; i++) {
    assert.notEqual(
      backlogSlice[i].category,
      backlogSlice[i - 1].category,
      `Consecutive duplicate category at index ${i}: ${backlogSlice[i].category}`
    )
  }

  // Independent User B has different completed state and still sees Story 8
  const userBQueue = buildFeedQueue(catalog, new Set([storyId(catalog[1])]), now)
  assert.ok(userBQueue.some(s => s.title === 'Story 8'))
  assert.ok(!userBQueue.some(s => s.title === 'Story 2'))
})

test('vocabDb v2 reading_progress preserves senses & preferences and computes streaks', async () => {
  assert.ok(VOCAB_DB_VERSION >= 2)

  const now = Date.parse('2026-11-30T10:00:00.000Z')
  const d0 = todayDateKey(now)
  const d1 = todayDateKey(now - 86400000)
  const d2 = todayDateKey(now - 2 * 86400000)
  const dGap = todayDateKey(now - 5 * 86400000)

  assert.equal(computeReadingStreak([d2, d1, d0], now), 3)
  assert.equal(computeReadingStreak([dGap, d1], now), 1)
  assert.equal(computeReadingStreak([dGap], now), 0)

  const mem = new Map()
  const storage = {
    getItem: k => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: k => mem.delete(k),
  }
  const store = createVocabStore({ storage, idb: null })
  const init1 = await store.init()
  assert.deepEqual(init1.readingProgress, normalizeReadingProgress(null))

  await store.savePreference('defaultLevel', 'C')
  await store.saveReadingProgress({
    completed: {
      'https://en.wikipedia.org/wiki/Story_1': {
        storyId: 'https://en.wikipedia.org/wiki/Story_1',
        completedAt: now,
        level: 'B1-B2',
        title: 'Story 1',
        category: 'Science',
        cardCount: 5,
      },
    },
    streakDates: [d0],
    inProgress: null,
  })

  const store2 = createVocabStore({ storage, idb: null })
  const init2 = await store2.init()
  assert.equal(init2.preferences.defaultLevel, 'C')
  assert.equal(Object.keys(init2.readingProgress.completed).length, 1)
  assert.deepEqual(init2.readingProgress.streakDates, [d0])
})

test('articles of the current standard come before the older short ones, for the queue and for the global pick', () => {
  const now = Date.parse('2026-11-30T12:00:00.000Z')
  const old = makeStory(1, { category: 'History', publishedAt: '2026-11-20T00:00:00Z' })
  const current = { ...makeStory(2, { category: 'History', publishedAt: '2026-11-10T00:00:00Z' }), cardFloorVersion: 3 }
  assert.deepEqual(buildFeedQueue([old, current], new Set(), now).map(s => s.title), ['Story 2', 'Story 1'])
  const entries = Array.from({ length: 60 }, (_, i) => ({ id: `u${i}`, shard: '0000', category: `T${i % 5}`, contentType: 'wiki', publishedAt: '2026-11-01T00:00:00Z', cardCount: i === 41 ? 8 : 5 }))
  assert.equal(pickGlobalCandidates(entries, { now, count: 5 }).items[0].id, 'u41')
})
