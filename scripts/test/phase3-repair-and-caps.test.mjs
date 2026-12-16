import test from 'node:test'
import assert from 'node:assert/strict'
import {
  FAIL_FAST_MAX_ERRORS_AFTER_ROUND1,
  MAX_UNIFIED_REPAIR_ROUNDS,
  V2_MAX_AI_CALLS_PER_ARTICLE,
  buildRepairGuidanceAppendix,
  extractRequiredGlossaryHints,
  isEmptyBlueprintInfraFailure,
  shouldFailFastAfterRound1,
  suggestB2PlusUpgrades,
} from '../wiki/phase3RepairHelpers.mjs'

test('Phase 3: constants and fail-fast thresholds match 0e calibration', () => {
  assert.equal(V2_MAX_AI_CALLS_PER_ARTICLE, 12)
  assert.equal(MAX_UNIFIED_REPAIR_ROUNDS, 3)
  assert.equal(FAIL_FAST_MAX_ERRORS_AFTER_ROUND1, 5)
  assert.equal(shouldFailFastAfterRound1({ repairRound: 0, remainingErrors: ['a', 'b', 'c', 'd', 'e', 'f'] }), false)
  assert.equal(shouldFailFastAfterRound1({ repairRound: 1, remainingErrors: ['a', 'b', 'c', 'd', 'e'] }), false)
  assert.equal(shouldFailFastAfterRound1({ repairRound: 1, remainingErrors: ['a', 'b', 'c', 'd', 'e', 'f'] }), true)
})

test('Phase 3: buildRepairGuidanceAppendix includes live metrics, B2+ hints, and missing glossary', () => {
  const hints = suggestB2PlusUpgrades({
    existingText: 'People made tools from stone.',
    passages: 'Archaeologists excavated distinct artifacts demonstrating complex craftsmanship.',
    limit: 5,
  })
  assert.ok(hints.length > 0)

  const appendix = buildRepairGuidanceAppendix({
    errors: ['C1-C2 b2PlusTypesPct 28% < min 31%'],
    variants: { 'C1-C2': { pages: [{ text: 'People made tools.' }] } },
    absGate: {
      metrics: {
        'C1-C2': { b2PlusTypesPct: 28, difficulty: 4.5 },
        'B1-B2': { difficulty: 3.6 },
      },
    },
    passages: 'Archaeologists excavated distinct artifacts demonstrating complex craftsmanship.',
    missingGlossary: ['artifact', 'excavate'],
  })
  assert.match(appendix, /b2PlusTypesPct=28% \(target >=31%\)/)
  assert.match(appendix, /Suggested B2\/C1 words/)
  assert.match(appendix, /missing Tier 1 glossary lemmas.*artifact, excavate/)

  const req = extractRequiredGlossaryHints('Empirical paradigm shifts revolutionized metallurgy.', 'Metallurgy')
  assert.ok(Array.isArray(req))

  assert.equal(isEmptyBlueprintInfraFailure({ outline: [], model: 'groq:openai/gpt-oss-120b' }), true)
  assert.equal(isEmptyBlueprintInfraFailure({ outline: [{}, {}, {}], model: 'groq:openai/gpt-oss-120b' }), true)
  assert.equal(isEmptyBlueprintInfraFailure({ outline: [{}, {}, {}, {}], model: 'gemini:gemini-3.5-flash-lite' }), false)
})
