import test from 'node:test'
import assert from 'node:assert/strict'
import { extractSingleSentence, buildClozeCard } from '../../src/lib/cloze.js'
import { buildDueReviewQueue, formatIntervalLabel, previewReviewIntervals, rateSense } from '../../src/lib/srs.js'
import { normalizeSenseRecord } from '../../src/lib/vocabDb.js'

test('cloze.js extracts single sentence, blanks inflected target word preserving punctuation, and generates 1st-letter hint', () => {
  const multi = 'Early rockets appeared in China. Engineers deployed solid gunpowder casings, creating bright trails. Later teams refined them.'
  const single = extractSingleSentence(multi, 'deploy')
  assert.equal(single, 'Engineers deployed solid gunpowder casings, creating bright trails.')

  const cloze = buildClozeCard({
    word: 'deploy',
    displayWord: 'deploy',
    contextSentence: multi,
    definition: 'To put into action.',
  })
  assert.equal(cloze.hasCloze, true)
  assert.equal(cloze.before, 'Engineers ')
  assert.equal(cloze.blanked, 'deployed')
  assert.equal(cloze.after, ' solid gunpowder casings, creating bright trails.')
  assert.equal(cloze.hint, 'd___')

  // Punctuation preservation around blanked word
  const punct = buildClozeCard({
    word: 'rocket',
    contextSentence: 'They launched a "rocket," which climbed rapidly.',
    definition: 'A propelled projectile.',
  })
  assert.equal(punct.hasCloze, true)
  assert.equal(punct.before, 'They launched a "')
  assert.equal(punct.blanked, 'rocket')
  assert.equal(punct.after, '," which climbed rapidly.')

  // Graceful fallback when context is missing or does not contain word
  const missing = buildClozeCard({
    word: 'propulsion',
    contextSentence: '',
    definition: 'Force driving an object forward.',
  })
  assert.equal(buildClozeCard({ word: 'river', vietnamese: 'dòng sông' }).fallbackPrompt, 'Recall this word')
  assert.equal(missing.hasCloze, false)
  assert.equal(missing.hint, 'p___')
  assert.equal(missing.fallbackPrompt, 'Force driving an object forward.')
})

test('srs.js schedules FSRS intervals across Again/Hard/Good and sorts due review queue oldest-first', () => {
  const now = 1700000000000
  const s1 = normalizeSenseRecord({ word: 'alpha', definition: 'first', savedAt: now - 5000 })
  const s2 = normalizeSenseRecord({ word: 'beta', definition: 'second', savedAt: now - 10000 })
  const s3 = normalizeSenseRecord({
    word: 'gamma',
    definition: 'third',
    savedAt: now - 2000,
    fsrs: { state: 2, due: now + 86400000 * 5, reps: 3, stability: 5, difficulty: 4, lapses: 0, elapsed_days: 1, scheduled_days: 5, last_review: now - 1000 },
  })

  // Oldest due first, future-due excluded unless practiceAhead
  assert.deepEqual(buildDueReviewQueue([s1, s2, s3], { now }), [s2.id, s1.id])
  assert.equal(buildDueReviewQueue([s1, s2, s3], { now, practiceAhead: true }).length, 3)

  // Interval labels
  const previews = previewReviewIntervals(s1, now)
  assert.ok(previews.again && previews.hard && previews.good)
  assert.equal(formatIntervalLabel(now + 600000, now), '10m')
  assert.equal(formatIntervalLabel(now + 86400000 * 4, now), '4d')
  assert.equal(formatIntervalLabel(now + 86400000 * 14, now), '2w')

  // Rating progression: Good schedules further out than Again; repeated Good progresses reps
  const afterAgain = rateSense(s1, 'again', now)
  const afterGood = rateSense(s1, 'good', now)
  assert.equal(afterGood.fsrs.reps, 1)
  assert.ok(afterGood.fsrs.due > afterAgain.fsrs.due)
  assert.equal(afterGood.fsrs.last_review, now)
})
