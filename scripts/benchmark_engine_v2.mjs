#!/usr/bin/env node
/**
 * Real Isolated Staging Benchmark for SAGA Autonomous Engine V2.
 * - Zero simulated LLM metrics: requires real free-tier Gemini/Groq API keys.
 * - Runs on a bounded set of representative candidates (default 10) into os.tmpdir()
 *   so production catalog (public/wiki-reader/) and data/wiki_queue.json are NEVER mutated.
 * - Counts 100% of real AI requests (including Vision, retries, repairs, and failed calls)
 *   and real input/output tokens.
 * - Optional `--live-source-probe` runs a 0-AI live source & image verification check.
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WIKI_TOPICS } from './wiki/discovery.mjs'
import { runPublishWikiBatch } from './publish_wiki_batch.mjs'
import { prepareArticleCandidate } from './wiki/preparePool.mjs'
import { createEngineCache } from './wiki/engineCache.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_QUEUE = path.join(ROOT, 'data', 'wiki_queue.json')

function parseCliArgs(argv = process.argv.slice(2)) {
  const opts = {
    limit: 10,
    mode: 'auto',
    liveSourceProbe: false,
    json: false,
    reportFile: '',
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--limit=')) opts.limit = Math.max(1, Math.min(20, Number(a.split('=')[1]) || 10))
    else if (a === '--limit' && argv[i + 1]) opts.limit = Math.max(1, Math.min(20, Number(argv[++i]) || 10))
    else if (a.startsWith('--mode=')) opts.mode = a.split('=')[1] || 'auto'
    else if (a === '--mode' && argv[i + 1]) opts.mode = argv[++i] || 'auto'
    else if (a === '--live-source-probe') opts.liveSourceProbe = true
    else if (a === '--json') opts.json = true
    else if (a.startsWith('--report=')) opts.reportFile = a.split('=')[1] || ''
  }
  return opts
}

function detectFreeTierKeys(env = process.env) {
  const geminiNames = ['GEMINI_API_KEY', 'GEMINI_API_KEYS', 'GEMINI_API_KEY_2', 'GEMINI_API_KEY_3', 'SAGA_IMAGE_TEST_API_KEY']
  const groqNames = ['GROQ_API_KEY', 'GROQ_API_KEY_2', 'GROQ_API_KEY_3']
  const geminiPresent = geminiNames.filter(k => String(env[k] || '').trim().length > 0)
  const groqPresent = groqNames.filter(k => String(env[k] || '').trim().length > 0)
  return {
    geminiPresent,
    groqPresent,
    hasAny: geminiPresent.length > 0 || groqPresent.length > 0,
  }
}

export function selectRepresentativeCandidates(queueItems = [], limit = 10) {
  const buckets = new Map(WIKI_TOPICS.map(t => [t, []]))
  for (const item of queueItems) {
    if (item?.status !== 'pending' || !buckets.has(item.topic)) continue
    buckets.get(item.topic).push(item)
  }
  for (const list of buckets.values()) {
    list.sort((a, b) =>
      ((b.readinessScore || 0) - (a.readinessScore || 0)) ||
      ((b.embeddedPhotoEstimate || 0) - (a.embeddedPhotoEstimate || 0)) ||
      (Number(!!b.hasLeadImage) - Number(!!a.hasLeadImage)) ||
      ((b.views || 0) - (a.views || 0))
    )
  }
  const picked = []
  while (picked.length < limit) {
    let advanced = false
    for (const topic of WIKI_TOPICS) {
      if (picked.length >= limit) break
      const next = buckets.get(topic)?.shift()
      if (next) {
        picked.push(next)
        advanced = true
      }
    }
    if (!advanced) break
  }
  return picked
}

async function runLiveSourceProbe({ limit = 10 } = {}) {
  const startedAt = Date.now()
  const queue = JSON.parse(await fs.readFile(DEFAULT_QUEUE, 'utf8'))
  const candidates = selectRepresentativeCandidates(queue.items || [], limit)
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-source-probe-'))
  const cache = createEngineCache(path.join(tmpDir, 'cache'))
  const usedImages = new Set()
  const bufferCache = new Map()
  const details = []
  let ready = 0
  let skippedPhotos = 0
  let errors = 0

  try {
    for (const item of candidates) {
      const t0 = Date.now()
      try {
        const res = await prepareArticleCandidate(item, {
          usedImages,
          cache,
          bufferCache,
          minPhotos: 5,
          targetPhotos: 7,
          skipPixel: true,
        })
        if (res.ok) {
          ready++
          for (const ph of res.packet.verifiedPhotos || []) {
            if (ph?.url) usedImages.add(ph.url)
            if (ph?.provenance?.imagePageUrl) usedImages.add(ph.provenance.imagePageUrl)
          }
          details.push({
            title: item.title,
            topic: item.topic,
            ok: true,
            photos: res.packet.verifiedPhotos.length,
            words: res.packet.trimmed.wordCount,
            ms: Date.now() - t0,
          })
        } else {
          skippedPhotos++
          details.push({
            title: item.title,
            topic: item.topic,
            ok: false,
            reason: res.reason,
            photos: res.verifiedPhotos?.length || 0,
            ms: Date.now() - t0,
          })
        }
      } catch (err) {
        errors++
        details.push({ title: item.title, topic: item.topic, ok: false, reason: err.message, ms: Date.now() - t0 })
      }
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
  }

  return {
    kind: 'live-source-probe-0-ai',
    costUsd: 0,
    candidatesTested: candidates.length,
    readyCount: ready,
    readyRate: candidates.length ? Number((ready / candidates.length).toFixed(3)) : 0,
    skippedPhotos,
    errors,
    elapsedSeconds: Number(((Date.now() - startedAt) / 1000).toFixed(2)),
    details,
  }
}

async function runRealStagingBenchmark({ limit = 10, mode = 'auto' } = {}) {
  const keys = detectFreeTierKeys(process.env)
  if (!keys.hasAny) {
    return {
      ok: false,
      blockedReason: 'missing_live_api_keys',
      message: 'No live Gemini or Groq free-tier API keys found in environment. Refusing to fabricate simulated LLM metrics.',
      requiredEnvVars: ['GEMINI_API_KEY (or GEMINI_API_KEYS)', 'GROQ_API_KEY'],
      costUsd: 0,
    }
  }

  const startedAt = Date.now()
  const queue = JSON.parse(await fs.readFile(DEFAULT_QUEUE, 'utf8'))
  const candidates = selectRepresentativeCandidates(queue.items || [], limit)
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-staging-v2-'))
  const outputRoot = path.join(tmpDir, 'out')
  const stagingQueueFile = path.join(tmpDir, 'staging_queue.json')
  const cacheDir = path.join(tmpDir, 'cache')

  try {
    await fs.writeFile(stagingQueueFile, JSON.stringify({
      version: queue.version || 2,
      generatedAt: new Date().toISOString(),
      items: candidates,
    }, null, 2) + '\n', 'utf8')

    const res = await runPublishWikiBatch({
      root: ROOT,
      outputRoot,
      queueFile: stagingQueueFile,
      poolFile: path.join(tmpDir, 'empty_pool.json'),
      cacheDir,
      maxArticles: candidates.length,
      maxCandidates: candidates.length,
      editorialMode: mode,
      concurrency: 'auto',
      delayMs: 1200,
    })

    const routerProviders = res.providerStats?.providers || {}
    const routerTotalCalls = Number(routerProviders.gemini?.calls || 0) + Number(routerProviders.groq?.calls || 0)
    const directCalls = Number(res.tokenStats?.directCalls || 0)
    const totalAiRequests = routerTotalCalls + directCalls
    const totalTokens = Number(res.tokenStats?.totalTokens || 0)
    const inputTokens = Number(res.tokenStats?.inputTokens || 0)
    const outputTokens = Number(res.tokenStats?.outputTokens || 0)
    const published = Number(res.generatedCount || 0)

    return {
      ok: true,
      kind: 'real-isolated-staging',
      costUsd: 0,
      freeTierKeysUsed: { gemini: keys.geminiPresent.length, groq: keys.groqPresent.length },
      editorialMode: mode,
      candidatesAttempted: candidates.length,
      scannedCount: res.scannedCount,
      publishedPassedAllGates: published,
      candidatePassRate: candidates.length ? Number((published / candidates.length).toFixed(3)) : 0,
      singlePassAttempts: res.singlePassUsed || 0,
      singlePassSuccess: res.singlePassSuccess || 0,
      singlePassSuccessRate: res.singlePassSuccessRate || 0,
      threeStepFallback: res.threeStepFallback || 0,
      totalAiRequests,
      routerCalls: routerTotalCalls,
      directAndVisionCalls: directCalls,
      directFailedCalls: Number(res.tokenStats?.directFailedCalls || 0),
      aiRequestsPerPublished: published ? Number((totalAiRequests / published).toFixed(2)) : null,
      inputTokens,
      outputTokens,
      totalTokens,
      tokensPerPublished: published ? Math.round(totalTokens / published) : null,
      byRole: res.tokenStats?.byRole || {},
      sourceRequests: res.sourceRequests || 0,
      elapsedSeconds: Number(((Date.now() - startedAt) / 1000).toFixed(2)),
      stopReason: res.stopReason,
      skippedNoLeadImage: res.skippedNoLeadImageCount || 0,
      skippedQuality: res.skippedQualityCount || 0,
      qualityErrorHistogram: res.qualityErrorHistogram || {},
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
  }
}

async function main() {
  const opts = parseCliArgs()
  const result = opts.liveSourceProbe
    ? await runLiveSourceProbe({ limit: opts.limit })
    : await runRealStagingBenchmark({ limit: opts.limit, mode: opts.mode })

  if (opts.reportFile) {
    await fs.mkdir(path.dirname(opts.reportFile), { recursive: true })
    await fs.writeFile(opts.reportFile, JSON.stringify(result, null, 2) + '\n', 'utf8')
  }

  if (opts.json || result.blockedReason) {
    console.log(JSON.stringify(result, null, 2))
  } else if (opts.liveSourceProbe) {
    console.log(`[probe] 0-AI Live Source Probe: ${result.readyCount}/${result.candidatesTested} ready (${Math.round(result.readyRate * 100)}%), skippedPhotos=${result.skippedPhotos}, errors=${result.errors}, elapsed=${result.elapsedSeconds}s`)
  } else {
    console.log('\n=== SAGA V2 REAL ISOLATED STAGING BENCHMARK ($0 FREE-TIER) ===')
    console.log(`Mode: ${result.editorialMode} | Candidates: ${result.candidatesAttempted} | Passed ALL Gates: ${result.publishedPassedAllGates} (${Math.round(result.candidatePassRate * 100)}%)`)
    console.log(`Single-Pass: ${result.singlePassSuccess}/${result.singlePassAttempts} (${Math.round(result.singlePassSuccessRate * 100)}%) | 3-Step Fallbacks: ${result.threeStepFallback}`)
    console.log(`Total AI Requests (incl. Vision/retry/repair/failed): ${result.totalAiRequests} (avg/pub=${result.aiRequestsPerPublished ?? 'n/a'})`)
    console.log(`Tokens: total=${result.totalTokens} (in=${result.inputTokens}, out=${result.outputTokens}, avg/pub=${result.tokensPerPublished ?? 'n/a'})`)
    console.log(`Elapsed: ${result.elapsedSeconds}s | StopReason: ${result.stopReason}`)
  }

  if (result.blockedReason) process.exit(2)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error('[benchmark] Fatal:', err)
    process.exit(1)
  })
}
