import test from 'node:test'
import assert from 'node:assert/strict'
import { hydrateGlossaryDeterministic } from '../wiki/glossaryHydrator.mjs'

test('F2: hydrateGlossaryDeterministic resolves all public/dict-covered H1 words with zero AI calls', async () => {
  const variants = {
    'A1-A2': { pages: [{ text: 'Simple text here.' }] },
    'B1-B2': { pages: [{ text: 'Standard text here.' }] },
    'C1-C2': {
      pages: [{
        text: 'The random pyramid held a dragon statue, heavy armor, a bright crystal, a long rifle, and a distinct seal.',
      }],
    },
  }
  const res = await hydrateGlossaryDeterministic({
    variants,
    sourceTitle: 'Ancient Artifacts',
    existingGlossary: {},
  })
  assert.deepEqual(res.remainingMissing, [])
  for (const w of ['random', 'pyramid', 'dragon', 'armor', 'crystal', 'rifle', 'distinct']) {
    assert.ok(res.glossary[w]?.en, `expected ${w} hydrated from public/dict`)
  }
})
