import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  DEFAULT_MAX_ARTICLE_RECORDS,
  appendPipelineStats,
  createArticleCallTracker,
  formatTelemetryMarkdown,
  parseBatchLogStats,
} from '../wiki/pipelineStats.mjs'

test('Phase 1: parseBatchLogStats matches baseline metrics on run logs and fixtures', async () => {
  const sampleLog = [
    '[batch] (1/3) Checking [Culture] "Athena"...',
    '[batch]   -> OK (checkpointed): "The Goddess Born From a Mighty Head" [model=gemini:gemini-3.5-flash-lite]',
    '[batch] (2/3) Checking [Economy] "Coin"...',
    '[batch]   -> SKIPPED_QUALITY after repair: B1-B2: headline dictionary preflight rejects [uncovering]',
    '[batch] (2/3) Checking [Health] "Neuroscience"...',
    '[batch]   -> SKIPPED_INSUFFICIENT_PHOTOS (vision_filtered_under_5; need >= 5 relevant open-license photos; got 3)',
    '[batch] Provider stats: gemini=73/84 (429=0, 5xx=6), groq=4/4 (429=0).',
    '[batch] Done [phase=MANUAL]: stop_reason=completed, published=3, scanned=12, skipped_no_lead_image=2, skipped_quality=7, elapsed=452s.',
  ].join('\n')

  const parsed = parseBatchLogStats(sampleLog)
  assert.equal(parsed.scanned, 12)
  assert.equal(parsed.published, 3)
  assert.equal(parsed.skippedQuality, 7)
  assert.equal(parsed.skippedNoLeadImage, 2)
  assert.equal(parsed.geminiCalls, 84)
  assert.equal(parsed.groqCalls, 4)
  assert.equal(parsed.stopReason, 'completed')
  assert.equal(parsed.articles.length, 3)
  assert.equal(parsed.articles[0].outcome, 'published')
  assert.equal(parsed.articles[1].outcome, 'skipped_quality')
  assert.equal(parsed.articles[2].outcome, 'skipped_no_lead_image')

  // Verify against real archived CI logs if present locally
  const log494 = 'c:/Users/fpt/daily-lore-english/reports/qa/ci-logs/run-49449350768.log'
  const log495 = 'c:/Users/fpt/daily-lore-english/reports/qa/ci-logs/run-49518363553.log'
  const hasReal = await fs.access(log495).then(() => true, () => false)
  if (hasReal) {
    const p494 = parseBatchLogStats(await fs.readFile(log494, 'utf8'))
    assert.deepEqual(
      { s: p494.scanned, p: p494.published, q: p494.skippedQuality, i: p494.skippedNoLeadImage, g: p494.geminiCalls, r: p494.groqCalls },
      { s: 12, p: 3, q: 7, i: 2, g: 84, r: 4 }
    )
    const p495 = parseBatchLogStats(await fs.readFile(log495, 'utf8'))
    assert.deepEqual(
      { s: p495.scanned, p: p495.published, q: p495.skippedQuality, i: p495.skippedNoLeadImage, g: p495.geminiCalls, r: p495.groqCalls, sr: p495.stopReason },
      { s: 75, p: 17, q: 44, i: 12, g: 505, r: 23, sr: 'budget_exhausted' }
    )
  }
})

test('Phase 1: appendPipelineStats caps history at 500 records and tracks role/provider calls cleanly', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-p1-stats-'))
  const statsFile = path.join(tmpDir, 'pipeline_stats.json')

  const t1 = createArticleCallTracker({ title: 'Athena', topic: 'Culture', pageId: 100 })
  t1.recordCall({ role: 'vision', provider: 'gemini', model: 'gemini:gemini-3.5-flash-lite' })
  t1.recordCall({ role: 'blueprint', provider: 'gemini', model: 'gemini:gemini-3.5-flash-lite' })
  t1.recordCall({ role: 'single_level', provider: 'groq', model: 'groq:openai/gpt-oss-120b' })
  const rec1 = t1.finish({ outcome: 'published', stopStage: 'completed' })
  assert.equal(rec1.totalCalls, 3)
  assert.equal(rec1.errorCategory, 'none')
  assert.equal(rec1.finalModel, 'groq:openai/gpt-oss-120b')
  assert.deepEqual(rec1.callsByRole, { vision: 1, blueprint: 1, single_level: 1 })
  assert.deepEqual(rec1.callsByProvider, { gemini: 2, groq: 1 })

  const tFail = createArticleCallTracker({ title: 'Zeus', topic: 'Culture', pageId: 101 })
  tFail.recordCall({ role: 'blueprint', provider: 'gemini', model: 'gemini:gemini-3.1-flash-lite' })
  const rFail = tFail.finish({ outcome: 'skipped_quality', stopStage: 'quality_gate', reasons: ['b2PlusTypesPct'] })
  assert.equal(rFail.errorCategory, 'quality')
  assert.equal(rFail.finalModel, 'gemini:gemini-3.1-flash-lite')
  const tInfra = createArticleCallTracker({ title: 'Hera', topic: 'Culture', pageId: 102 })
  assert.equal(tInfra.finish({ outcome: 'infra_error', stopStage: 'runtime', reasons: ['503'] }).errorCategory, 'infra')

  const many = Array.from({ length: 520 }, (_, i) => ({
    title: `Item ${i}`,
    topic: 'Culture',
    outcome: 'skipped_quality',
    stopStage: 'quality_gate',
    reasons: ['Missing Tier 1 glossary'],
    totalCalls: 7,
    callsByRole: { blueprint: 1, single_level: 3, repair: 3 },
    callsByProvider: { gemini: 7 },
    recordedAt: '2026-12-15T10:00:00.000Z',
  }))

  const saved = await appendPipelineStats(statsFile, {
    runSummary: { scannedCount: 520, generatedCount: 0, skippedQualityCount: 520, stopReason: 'quality_rejected' },
    articleRecords: many,
  })
  assert.equal(saved.articles.length, DEFAULT_MAX_ARTICLE_RECORDS)
  assert.equal(saved.articles[0].title, 'Item 20')

  const md = formatTelemetryMarkdown({
    scannedCount: 1,
    generatedCount: 1,
    skippedNoLeadImageCount: 0,
    skippedQualityCount: 0,
    stopReason: 'completed',
    articleTelemetry: [rec1],
  })
  assert.match(md, /Telemetry \(Phase 1\):/)
  assert.match(md, /gemini_calls=2/)
  assert.match(md, /groq_calls=1/)
  assert.match(md, /Calls by Role:/)

  await fs.rm(tmpDir, { recursive: true, force: true })
})
