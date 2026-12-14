import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CEFR_ABSOLUTE_THRESHOLDS,
  CEFR_DIFFICULTY_NEAR_MISS_TOLERANCE,
  C1_MIN_B2_PLUS_TYPES_PCT,
} from '../wiki/cefrProfiler.mjs'

test('F3: named CEFR near-miss tolerances preserve strict A < B < C hierarchy gaps', () => {
  assert.equal(CEFR_DIFFICULTY_NEAR_MISS_TOLERANCE, 0.03)
  assert.equal(CEFR_ABSOLUTE_THRESHOLDS['B1-B2'].minDifficulty, 3.45)
  assert.equal(CEFR_ABSOLUTE_THRESHOLDS['B1-B2'].maxDifficulty, 4.88)
  assert.equal(CEFR_ABSOLUTE_THRESHOLDS['C1-C2'].minDifficulty, 4.57)
  assert.equal(CEFR_ABSOLUTE_THRESHOLDS['C1-C2'].minB2PlusTypesPct, C1_MIN_B2_PLUS_TYPES_PCT)
  // Strict monotonic gaps remain untouched
  assert.equal(CEFR_ABSOLUTE_THRESHOLDS['B1-B2'].minGapAboveA, 0.22)
  assert.equal(CEFR_ABSOLUTE_THRESHOLDS['C1-C2'].minGapAboveB, 0.80)
})
