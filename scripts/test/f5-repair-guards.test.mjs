import test from 'node:test'
import assert from 'node:assert/strict'
import { createRepairOscillationGuard, MAX_AI_CALLS_PER_ARTICLE } from '../publish_wiki_batch.mjs'

test('F5: MAX_AI_CALLS_PER_ARTICLE is bounded and oscillation guard catches A->B->A loops', () => {
  assert.equal(MAX_AI_CALLS_PER_ARTICLE, 12)
  const guard = createRepairOscillationGuard()
  assert.equal(guard.record(['C1-C2 page 2: body is 248 characters']), false)
  assert.equal(guard.record(['Cross-level length parity gap on page 2: 24 chars']), false)
  // Oscillated back to char bound error -> detected immediately
  assert.equal(guard.record(['C1-C2 page 2: body is 251 characters']), true)
})
