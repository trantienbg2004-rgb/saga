#!/usr/bin/env node
/**
 * Offline gate replay tool for SAGA Auto Wiki Publish.
 * Evaluates saved failed drafts (data/failed-drafts/*.json) and published stories
 * (public/wiki-reader/*.json) through all deterministic quality gates with ZERO AI calls.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { evaluateAbsoluteCEFRGate, validateStoryGlossaryTier1 } from '../wiki/cefrProfiler.mjs'
import { hydrateGlossaryDeterministic } from '../wiki/glossaryHydrator.mjs'
import { validateNewBatchLengthParity } from '../../src/lib/v3ContentUiContract.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const WIKI_DIR = path.join(ROOT, 'public', 'wiki-reader')
const FAILED_DRAFTS_DIR = path.join(ROOT, 'data', 'failed-drafts')

function loadPublishedStories() {
  if (!fs.existsSync(WIKI_DIR)) return []
  const shards = fs.readdirSync(WIKI_DIR).filter(f => /^\d{4}\.json$/.test(f)).sort()
  const out = []
  for (const sf of shards) {
    const raw = JSON.parse(fs.readFileSync(path.join(WIKI_DIR, sf), 'utf8'))
    const arr = Array.isArray(raw) ? raw : (raw.stories || raw.items || [])
    for (const s of arr) out.push({ ...s, _source: `published:${sf}` })
  }
  return out
}

function loadFailedDrafts() {
  if (!fs.existsSync(FAILED_DRAFTS_DIR)) return []
  return fs.readdirSync(FAILED_DRAFTS_DIR)
    .filter(f => f.endsWith('.json'))
    .sort()
    .map(f => ({ ...JSON.parse(fs.readFileSync(path.join(FAILED_DRAFTS_DIR, f), 'utf8')), _source: `failed:${f}` }))
}

async function replayCollection(stories, { rehydrateGlossary = false } = {}) {
  let passedAll = 0
  let cefrOk = 0
  let glossaryOk = 0
  let parityOk = 0
  let strictHierarchyOk = 0
  const reasonCounts = {}
  const diffA = [], diffB = [], diffC = [], gapBA = [], gapCB = [], cB2Pct = []

  for (const st of stories) {
    const variants = st.levelVariants || st.variants || {}
    const storyObj = { ...st, levelVariants: variants }
    let glossary = st.glossary || {}
    let inflections = st.glossaryInflections || {}

    if (rehydrateGlossary) {
      const hyd = await hydrateGlossaryDeterministic({
        variants,
        sourceTitle: st.sourceTitle || st.title || '',
        existingGlossary: glossary,
        existingInflections: inflections,
      })
      glossary = hyd.glossary
      inflections = hyd.inflections
    }

    const cefr = evaluateAbsoluteCEFRGate(storyObj, { sourceTitle: st.sourceTitle || st.title || '' })
    const gloss = validateStoryGlossaryTier1(variants, { glossary, inflections }, { sourceTitle: st.sourceTitle || st.title || '' })
    const parityErrors = validateNewBatchLengthParity(storyObj)

    if (cefr.ok) cefrOk++
    if (gloss.ok) glossaryOk++
    if (parityErrors.length === 0) parityOk++

    const mA = cefr.metrics?.['A1-A2']?.difficulty
    const mB = cefr.metrics?.['B1-B2']?.difficulty
    const mC = cefr.metrics?.['C1-C2']?.difficulty
    if (Number.isFinite(mA) && Number.isFinite(mB) && Number.isFinite(mC)) {
      diffA.push(mA); diffB.push(mB); diffC.push(mC)
      gapBA.push(Number((mB - mA).toFixed(2)))
      gapCB.push(Number((mC - mB).toFixed(2)))
      if (mA < mB && mB < mC) strictHierarchyOk++
    }
    if (Number.isFinite(cefr.metrics?.['C1-C2']?.b2PlusTypesPct)) {
      cB2Pct.push(cefr.metrics['C1-C2'].b2PlusTypesPct)
    }

    const allErrors = [...(cefr.errors || []), ...(gloss.errors || []), ...parityErrors]
    if (allErrors.length === 0) {
      passedAll++
    } else {
      for (const e of allErrors) {
        const key = e.replace(/"[^"]+"/g, '"*"').replace(/\d+(?:\.\d+)?/g, 'N').slice(0, 72)
        reasonCounts[key] = (reasonCounts[key] || 0) + 1
      }
    }
  }

  const range = arr => arr.length
    ? { min: Math.min(...arr), median: [...arr].sort((a, b) => a - b)[Math.floor(arr.length / 2)], max: Math.max(...arr) }
    : null

  return {
    total: stories.length,
    passedAll,
    cefrOk,
    glossaryOk,
    parityOk,
    strictHierarchyOk,
    cefrDistribution: {
      A: range(diffA),
      B: range(diffB),
      C: range(diffC),
      gapBA: range(gapBA),
      gapCB: range(gapCB),
      cB2PlusTypesPct: range(cB2Pct),
    },
    topErrorPatterns: Object.entries(reasonCounts).sort((a, b) => b[1] - a[1]).slice(0, 10),
  }
}

const rehydrate = process.argv.includes('--rehydrate')
const failedDrafts = loadFailedDrafts()
const published = loadPublishedStories()

const result = {
  rehydrateGlossary: rehydrate,
  failedDraftsCount: failedDrafts.length,
  failedDrafts: failedDrafts.length ? await replayCollection(failedDrafts, { rehydrateGlossary: rehydrate }) : null,
  published: await replayCollection(published, { rehydrateGlossary: rehydrate }),
}
console.log(JSON.stringify(result, null, 2))
