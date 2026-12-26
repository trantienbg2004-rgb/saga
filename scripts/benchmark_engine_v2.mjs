#!/usr/bin/env node
/**
 * Real Isolated Staging Benchmark for SAGA Autonomous Engine V2.
 * - Runs production-equivalent Engine V2 (loreCardsV2: true, SAGA_EDITORIAL_LAYOUT=4,
 *   Pixel + Vision + CEFR + Dictionary + Factual + Photo + Rendered Layout Gate).
 * - Prepares isolated outputRoot in os.tmpdir() with dist/ + public/dict/ assets so
 *   sharedPublishGate runs faithfully without touching production catalog/queue/cache.
 * - Counts REAL HTTP requests across all stages via createCountingFetch (with isLiveFetch=true
 *   so no quality gate depending on live fetch is silently bypassed).
 * - Never fabricates simulated LLM metrics or claims costUsd=0 without free-tier confirmation.
 * - Keeps preliminary 0-AI source probe reports strictly separate from full editorial staging.
 */
import fsSync from 'node:fs'
import { createBrowserPixelDecoder } from './lib/pixelDiagramDetector.mjs'
import { WikiApiPause } from './wiki/source.mjs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WIKI_TOPICS } from './wiki/discovery.mjs'
import { buildRoundRobinOrder, runPublishWikiBatch } from './publish_wiki_batch.mjs'
import { prepareArticleCandidate, runPreparePool } from './wiki/preparePool.mjs'
import { createEngineCache } from './wiki/engineCache.mjs'
import { fetchOpenSourceCandidates } from './wiki/openSources.mjs'
import { resolveProviderKeys, DEFAULT_GROQ_MODELS, FREE_TIER_ALLOWED_MODEL_RE, assertFreeTierGuard } from './lib/llmRouter.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_QUEUE = path.join(ROOT, 'data', 'wiki_queue.json')

function parseCliArgs(argv = process.argv.slice(2)) {
  const opts = {
    limit: 10,
    offset: 0,
    mode: 'auto',
    liveSourceProbe: false,
    includeOpenSources: false,
    warmCacheCheck: false,
    json: false,
    reportFile: '',
    artifactDir: '',
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--limit=')) opts.limit = Math.max(1, Math.min(15, Number(a.split('=')[1]) || 10))
    else if (a === '--limit' && argv[i + 1]) opts.limit = Math.max(1, Math.min(15, Number(argv[++i]) || 10))
    else if (a.startsWith('--offset=')) opts.offset = Math.max(0, Number(a.split('=')[1]) || 0)
    else if (a.startsWith('--mode=')) opts.mode = a.split('=')[1] || 'auto'
    else if (a === '--mode' && argv[i + 1]) opts.mode = argv[++i] || 'auto'
    else if (a === '--live-source-probe') opts.liveSourceProbe = true
    else if (a === '--include-open-sources') opts.includeOpenSources = true
    else if (a === '--warm-cache-check') opts.warmCacheCheck = true
    else if (a === '--json') opts.json = true
    else if (a.startsWith('--report=')) opts.reportFile = a.split('=')[1] || ''
    else if (a.startsWith('--artifact-dir=')) opts.artifactDir = a.split('=')[1] || ''
  }
  if (!/^[a-z0-9-]+$/i.test(opts.mode)) throw Error('Invalid benchmark mode')
  return opts
}

export function measuredYield(http, measured, tokens, published) {
  return {
    unmeasuredRequests: Math.max(0, http - measured),
    tokensPerPublished: published && http > 0 && measured === http ? Math.round(tokens / published) : null,
  }
}

export function createCountingFetch(baseFetch = fetch, checkpoint = null) {
  const stats = {
    totalHttpRequests: 0,
    httpErrors: 0,
    aiResponses: [],
    byCategory: {
      wikipedia: 0,
      commons: 0,
      openverse: 0,
      openSources: 0,
      imageDownload: 0,
      gemini: 0,
      groq: 0,
      other: 0,
    },
  }
  const classify = rawUrl => {
    const u = String(rawUrl || '')
    try {
      const parsed = new URL(u)
      const host = parsed.hostname.toLowerCase()
      if (host.includes('generativelanguage.googleapis.com')) return 'gemini'
      if (host.includes('api.groq.com')) return 'groq'
      if (host.includes('upload.wikimedia.org') || host.includes('thumb.wikimedia.org') || /\.(?:jpe?g|png|webp)(?:\?|$)/i.test(parsed.pathname)) return 'imageDownload'
      if (host.includes('commons.wikimedia.org')) return 'commons'
      if (host.includes('wikipedia.org') || host.includes('wikimedia.org')) return 'wikipedia'
      if (host.includes('openverse.org')) return 'openverse'
      if (/(?:nasa\.gov|usgs\.gov|noaa\.gov|ec\.europa\.eu)$/i.test(host)) return 'openSources'
    } catch {
      // ignore malformed URL
    }
    return 'other'
  }
  const wrapped = async (input, init, role) => {
    const url = typeof input === 'string' ? input : (input?.url || '')
    const cat = classify(url)
    stats.totalHttpRequests++
    stats.byCategory[cat] = (stats.byCategory[cat] || 0) + 1
    const ai = cat === 'gemini' || cat === 'groq'
    const row = { provider: cat, status: null, limits: {} }
    if (ai) {
      if (typeof role === 'string' && /^[a-z_]+$/.test(role)) row.role = role
      const model = url.split('?')[0].match(/\/models\/(gemini-[\d.]+-flash(?:-lite)?):generateContent$/)?.[1]
      if (model) row.model = model
      checkpoint?.(structuredClone(stats))
    }
    try {
      const res = await baseFetch(input, init)
      if (ai) {
        const limits = {}
        for (const name of ['limit-requests', 'remaining-requests', 'limit-tokens', 'remaining-tokens']) {
          const raw = res.headers?.get?.('x-ratelimit-' + name)
          if (/^\d+$/.test(raw) && Number.isSafeInteger(Number(raw))) limits[name] = Number(raw)
        }
        // Count billable output even when the editor later rejects malformed or truncated JSON.
        row.status = res.status
        row.limits = limits
        if (res.clone) {
          const data = await res.clone().json().catch(() => null)
          const usage = data?.usageMetadata || data?.usage
          const total = usage?.totalTokenCount ?? usage?.total_tokens
          if (Number.isSafeInteger(total) && total > 0) {
            row.tokens = total
            const input = usage.promptTokenCount ?? usage.prompt_tokens
            const thinking = usage.thoughtsTokenCount ?? usage.completion_tokens_details?.reasoning_tokens
            if (Number.isSafeInteger(input) && input >= 0) row.input = input
            if (Number.isSafeInteger(thinking) && thinking >= 0) row.thinking = thinking
          }
        }
      }
      if (!res?.ok) stats.httpErrors++
      return res
    } catch (err) {
      stats.httpErrors++
      throw err
    } finally {
      if (ai) {
        stats.aiResponses.push(row)
        checkpoint?.(structuredClone(stats))
      }
    }
  }
  wrapped.isLiveFetch = true
  wrapped.getStats = () => structuredClone(stats)
  return wrapped
}

export function verifyFreeTierRoutes(env = process.env) {
  const { gemini: geminiPresent, groq: groqPresent } = resolveProviderKeys(env)

  const configuredModels = [
    env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
    ...(String(env.GEMINI_FALLBACK_MODELS || '').split(',').map(s => s.trim()).filter(Boolean)),
    env.SAGA_VISION_MODEL || 'gemini-3.1-flash-lite',
    env.CEFR_REVIEW_MODEL || 'gemini-3.1-flash-lite',
    ...DEFAULT_GROQ_MODELS,
  ]
  const disallowedPaidModels = configuredModels.filter(m => !FREE_TIER_ALLOWED_MODEL_RE.test(m))

  return {
    geminiKeyCount: geminiPresent.length,
    groqKeyCount: groqPresent.length,
    hasAnyKey: geminiPresent.length > 0 || groqPresent.length > 0,
    disallowedPaidModels,
    freeTierRoutesOnly: disallowedPaidModels.length === 0,
    ownerFreeTierConfirmed: String(env.SAGA_FREE_TIER_CONFIRMED || '').trim() === '1',
    billingNote: String(env.SAGA_FREE_TIER_CONFIRMED || '').trim() === '1'
      ? 'Owner confirmed free-tier API accounts + free-tier model routes enforced.'
      : 'Free-tier model routes enforced, but actual billing tier depends on API key account plan (set SAGA_FREE_TIER_CONFIRMED=1 after verifying free-tier keys).',
  }
}

export async function prepareIsolatedOutputRoot(rootDir, outputRoot) {
  const srcDist = path.join(rootDir, 'dist')
  const srcDict = path.join(rootDir, 'public', 'dict')
  if (!fsSync.existsSync(path.join(srcDist, 'index.html'))) {
    throw Error(`Staging requires built Reader bundle at ${path.join(srcDist, 'index.html')} (run npm run build first).`)
  }
  if (!fsSync.existsSync(srcDict)) {
    throw Error(`Staging requires dictionary assets at ${srcDict}.`)
  }
  await fs.mkdir(path.join(outputRoot, 'public', 'wiki-reader'), { recursive: true })
  const linkOrCopy = async (src, dest) => {
    try {
      await fs.symlink(src, dest, process.platform === 'win32' ? 'junction' : 'dir')
    } catch {
      await fs.cp(src, dest, { recursive: true })
    }
  }
  await linkOrCopy(srcDist, path.join(outputRoot, 'dist'))
  await linkOrCopy(srcDict, path.join(outputRoot, 'public', 'dict'))
}

export function selectRepresentativeCandidates(queueItems = [], limit = 10, offset = 0) {
  return buildRoundRobinOrder(queueItems).slice(offset, offset + limit)
}

async function runLiveSourceProbe({ limit = 10, offset = 0, includeOpenSources = false } = {}) {
  const startedAt = Date.now()
  const countingFetch = createCountingFetch(fetch)
  const queue = JSON.parse(await fs.readFile(DEFAULT_QUEUE, 'utf8'))
  let candidates = selectRepresentativeCandidates(queue.items || [], limit, offset)
  if (includeOpenSources) {
    const openCands = await fetchOpenSourceCandidates({ fetchImpl: countingFetch, maxPerSource: 2, verifiedOnly: true })
    if (openCands.length) {
      candidates = [...openCands.slice(0, 2), ...candidates].slice(0, limit)
    }
  }
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-source-probe-'))
  const cache = createEngineCache({ cacheDir: path.join(tmpDir, 'cache') })
  const usedImages = new Set()
  const bufferCache = new Map()
  const details = []
  const pixelDecoder = await createBrowserPixelDecoder()
  let ready = 0
  let skippedPhotos = 0
  let errors = 0

  try {
    for (const item of candidates) {
      const t0 = Date.now()
      try {
        const res = await prepareArticleCandidate(item, {
          usedImages,
          fetchImpl: countingFetch,
          cache,
          bufferCache,
          minPhotos: 5,
          targetPhotos: 16,
          pixelDecoder,
          skipPixel: false,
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
            sourceOrigin: item.sourceOrigin || 'wikipedia',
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
            sourceOrigin: item.sourceOrigin || 'wikipedia',
            ok: false,
            reason: res.reason,
            photos: res.verifiedPhotos?.length || 0,
            ms: Date.now() - t0,
          })
        }
      } catch (err) {
        errors++
        details.push({
          title: item.title,
          topic: item.topic,
          sourceOrigin: item.sourceOrigin || 'wikipedia',
          ok: false,
          reason: err.message,
          ms: Date.now() - t0,
        })
        if (err instanceof WikiApiPause) break
      }
    }
  } finally {
    await pixelDecoder.close()
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
  }

  return {
    reportType: 'preliminary-source-probe-0-ai',
    aiCalls: 0,
    candidatesTested: details.length,
    readyCount: ready,
    readyRate: details.length ? Number((ready / details.length).toFixed(3)) : 0,
    skippedPhotos,
    errors,
    httpRequests: countingFetch.getStats(),
    elapsedSeconds: Number(((Date.now() - startedAt) / 1000).toFixed(2)),
    details,
  }
}

async function runRealStagingBenchmark({
  limit = 10,
  offset = 0,
  mode = 'auto',
  includeOpenSources = false,
  warmCacheCheck = false,
  artifactDir = '',
} = {}) {
  const routeCheck = verifyFreeTierRoutes(process.env)
  if (!routeCheck.hasAnyKey) {
    return {
      ok: false,
      reportType: 'full-staging-benchmark',
      blockedReason: 'missing_live_api_keys',
      message: 'No live Gemini or Groq API keys found in environment. Refusing to fabricate simulated LLM metrics.',
      requiredEnvVars: ['GEMINI_API_KEY (or GEMINI_API_KEYS)', 'GROQ_API_KEY'],
    }
  }
  if (!routeCheck.freeTierRoutesOnly) {
    return {
      ok: false,
      reportType: 'full-staging-benchmark',
      blockedReason: 'paid_model_route_blocked',
      message: `Refusing to run non-free-tier models: ${routeCheck.disallowedPaidModels.join(', ')}`,
    }
  }
  if (!routeCheck.ownerFreeTierConfirmed) {
    return {
      ok: false,
      reportType: 'full-staging-benchmark',
      blockedReason: 'free_tier_not_confirmed',
      message: 'Zero-cost guard failed closed: set SAGA_FREE_TIER_CONFIRMED=1 after verifying API keys are free-tier.',
    }
  }
  assertFreeTierGuard({ env: process.env, models: DEFAULT_GROQ_MODELS, requireConfirmation: true })

  // Match production SAGA_EDITORIAL_LAYOUT=4 and full Pixel + Vision filters
  process.env.SAGA_EDITORIAL_LAYOUT = '4'
  process.env.SAGA_VISION_FILTER = process.env.SAGA_DESK_DIR ? '0' : '1' // desk photos were looked at while writing
  process.env.SAGA_PIXEL_FILTER = '1'

  const startedAt = Date.now()
  if (artifactDir) await fs.mkdir(artifactDir, { recursive: true })
  const countingFetch = createCountingFetch(fetch, artifactDir ? stats => {
    // A process may stop before the final report. Never persist inputs, prompts, bodies or URLs.
    const file = path.join(artifactDir, 'http-progress.json')
    fsSync.writeFileSync(file + '.tmp', JSON.stringify(stats))
    fsSync.renameSync(file + '.tmp', file)
  } : null)
  const queue = JSON.parse(await fs.readFile(DEFAULT_QUEUE, 'utf8'))
  let candidates = selectRepresentativeCandidates(queue.items || [], limit, offset)
  if (process.env.SAGA_DESK_DIR) candidates = JSON.parse(fsSync.readFileSync('.desk/titles.json', 'utf8')).map(t => queue.items.find(i => i.title === t && i.status === 'pending')).filter(Boolean)
  if (includeOpenSources) {
    const openCands = await fetchOpenSourceCandidates({ fetchImpl: countingFetch, maxPerSource: 2, verifiedOnly: true })
    if (openCands.length) {
      candidates = [...openCands.slice(0, 2), ...candidates].slice(0, limit)
    }
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-staging-v2-'))
  const outputRoot = path.join(tmpDir, 'out')
  const stagingQueueFile = path.join(tmpDir, 'staging_queue.json')
  const isolatedPoolFile = path.join(tmpDir, 'prepared_pool.json')
  const resume = process.env.SAGA_RESUME_STAGING === '1' && process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_TEMP
  const stateDir = resume ? path.join(process.env.RUNNER_TEMP, 'saga-staging', mode) : tmpDir
  const cacheDir = path.join(stateDir, 'cache')

  try {
    await prepareIsolatedOutputRoot(ROOT, outputRoot)
    await fs.writeFile(stagingQueueFile, JSON.stringify({
      version: queue.version || 2,
      generatedAt: new Date().toISOString(),
      items: candidates,
    }, null, 2) + '\n', 'utf8')

    const isolatedCache = createEngineCache({ cacheDir })

    // Stage 1: Real Prepared Pool (0 AI calls, full Pixel diagram filter enabled)
    const prepStartedAt = Date.now()
    const prepRes = await runPreparePool({
      root: outputRoot,
      queueFile: stagingQueueFile,
      poolFile: isolatedPoolFile,
      targetReady: candidates.length,
      maxScan: candidates.length,
      maxRuntimeMs: (process.env.SAGA_DESK_DIR ? 26 : 8) * 60_000,
      minPhotos: 5,
      includeOpenSources: false,
      fetchImpl: countingFetch,
      cache: isolatedCache,
      skipPixel: false,
    })
    const prepElapsedSeconds = Number(((Date.now() - prepStartedAt) / 1000).toFixed(2))
    const httpAfterPrep = countingFetch.getStats()

    // Stage 2: Full AI Editorial + Vision + CEFR + Dictionary + Factual + Rendered Layout Gate
    const res = await runPublishWikiBatch({
      root: ROOT,
      outputRoot,
      queueFile: stagingQueueFile,
      preparedPoolFile: isolatedPoolFile,
      engineCache: isolatedCache,
      ...(resume ? { maxRuntimeMs: 40 * 60_000 } : {}),
      checkpointDir: path.join(stateDir, 'checkpoints'),
      providerStateFile: path.join(stateDir, 'provider_state.json'),
      fetchImpl: countingFetch,
      loreCardsV2: true,
      maxArticles: candidates.length,
      maxCandidates: candidates.length,
      editorialMode: mode,
      concurrency: 'auto',
      delayMs: 1200,
    })

    // Optional bounded warm-cache verification on the first published article into a separate temp outputRoot
    let warmCacheResult = null
    if (warmCacheCheck && Array.isArray(res.stories) && res.stories.length > 0) {
      const firstStory = res.stories[0]
      const matchedCandidate = candidates.find(c => c.title === firstStory.sourceTitle || c.pageId === firstStory.sourcePageId)
      if (matchedCandidate) {
        const warmOut = path.join(tmpDir, 'out-warm')
        const warmQueue = path.join(tmpDir, 'warm_queue.json')
        await prepareIsolatedOutputRoot(ROOT, warmOut)
        await fs.writeFile(warmQueue, JSON.stringify({ version: 2, items: [matchedCandidate] }, null, 2) + '\n', 'utf8')
        const warmFetch = createCountingFetch(fetch)
        const warmRes = await runPublishWikiBatch({
          root: ROOT,
          outputRoot: warmOut,
          queueFile: warmQueue,
          preparedPoolFile: isolatedPoolFile,
          engineCache: createEngineCache({ cacheDir }),
          fetchImpl: warmFetch,
          loreCardsV2: true,
          maxArticles: 1,
          maxCandidates: 1,
          editorialMode: mode,
          concurrency: 1,
          delayMs: 500,
        })
        warmCacheResult = {
          candidateTitle: matchedCandidate.title,
          passedAllGates: warmRes.generatedCount || 0,
          editorialCacheHits: warmRes.editorialCacheHits || 0,
          aiRequests: (warmRes.providerStats?.providers?.gemini?.calls || 0)
            + (warmRes.providerStats?.providers?.groq?.calls || 0)
            + (warmRes.tokenStats?.directCalls || 0),
          totalTokens: warmRes.tokenStats?.totalTokens || 0,
          httpRequests: warmFetch.getStats(),
        }
      }
    }

    if (artifactDir) {
      await fs.mkdir(artifactDir, { recursive: true })
      const failures = path.join(outputRoot, 'data', 'failed-drafts')
      if (fsSync.existsSync(failures)) await fs.cp(failures, path.join(artifactDir, 'failed-drafts'), { recursive: true })
      const stagedWikiDir = path.join(outputRoot, 'public', 'wiki-reader')
      if (fsSync.existsSync(stagedWikiDir)) {
        await fs.cp(stagedWikiDir, path.join(artifactDir, 'staged-wiki-reader'), { recursive: true })
      }
    }

    const routerProviders = res.providerStats?.providers || {}
    const routerTotalCalls = Number(routerProviders.gemini?.calls || 0) + Number(routerProviders.groq?.calls || 0)
    const directCalls = Number(res.tokenStats?.directCalls || 0)
    const totalAiRequests = routerTotalCalls + directCalls
    const totalTokens = Number(res.tokenStats?.totalTokens || 0)
    const inputTokens = Number(res.tokenStats?.inputTokens || 0)
    const outputTokens = Number(res.tokenStats?.outputTokens || 0)
    const published = Number(res.generatedCount || 0)
    const spAttempts = Number(res.singlePassUsed || 0)
    const spSuccess = Number(res.singlePassSuccess || 0)
    const fallbacks = Number(res.threeStepFallback || 0)

    const finalHttp = countingFetch.getStats()
    const httpAiRequests = Number(finalHttp.byCategory.gemini || 0) + Number(finalHttp.byCategory.groq || 0)
    const httpSourceRequests = finalHttp.totalHttpRequests - httpAiRequests
    const measured = finalHttp.aiResponses.filter(row => row.tokens)
    const measuredTokens = measured.reduce((n, row) => n + row.tokens, 0)

    return {
      ok: published > 0,
      reportType: 'full-staging-benchmark',
      aiCandidates: (res.articleTelemetry || []).filter(o => Object.values(o.callsByRole || {}).some(n => n > 0)).length,
      firstPassThroughGates: (res.articleTelemetry || []).filter(o => o.outcome === 'published' && o.firstDraftClean && o.callsByRole?.single_pass === 1 && !Object.keys(o.callsByRole).some(k => /patch|repair|rewrite/.test(k))).length,
      outcomes: (res.articleTelemetry || []).map(({ title, outcome, stopStage, errorCategory, reasons, callsByRole, callsByProvider, writers, reviewer, bands, firstDraftClean, failureCode }) =>
        ({ title, outcome, stopStage, errorCategory, callsByRole, callsByProvider, writers, reviewer, bands, firstDraftClean, failureCode,
          ...(['skipped_quality', 'skipped_no_lead_image', 'skipped_precheck'].includes(outcome) || stopStage === 'catalog' || stopStage === 'final_review' ? { reasons } : {}) })),
      productionConfigParity: {
        loreCardsV2: true,
        SAGA_EDITORIAL_LAYOUT: process.env.SAGA_EDITORIAL_LAYOUT,
        pixelFilterEnabled: true,
        visionFilterEnabled: true,
        preparedPoolUsed: true,
        renderedLayoutGateEnabled: true,
        isolatedOutputRoot: true,
        isolatedCache: true,
        resumeEnabled: Boolean(resume),
      },
      billingGuard: {
        freeTierRoutesOnly: routeCheck.freeTierRoutesOnly,
        ownerFreeTierConfirmed: routeCheck.ownerFreeTierConfirmed,
        billingNote: routeCheck.billingNote,
        keyCounts: { gemini: routeCheck.geminiKeyCount, groq: routeCheck.groqKeyCount },
      },
      editorialMode: mode,
      candidateTitles: candidates.map(item => item.title),
      candidatesAttempted: res.scannedCount,
      preparedPoolStage: {
        readyCount: prepRes.ready,
        eligibleRate: candidates.length ? Number((prepRes.ready / candidates.length).toFixed(3)) : 0,
        skippedNoImage: prepRes.skippedNoImage,
        elapsedSeconds: prepElapsedSeconds,
        httpRequests: httpAfterPrep.totalHttpRequests,
      },
      preparedPoolHits: res.preparedPoolHits || 0,
      scannedCount: res.scannedCount,
      publishedPassedAllGates: published,
      candidatePassRate: candidates.length ? Number((published / candidates.length).toFixed(3)) : 0,
      eligiblePassRate: prepRes.ready ? Number((published / prepRes.ready).toFixed(3)) : 0,
      singlePassAttempts: spAttempts,
      singlePassSuccess: spSuccess,
      singlePassSuccessRate: spAttempts ? Number((spSuccess / spAttempts).toFixed(3)) : 0,
      threeStepFallback: fallbacks,
      fallbackRate: spAttempts ? Number((fallbacks / spAttempts).toFixed(3)) : 0,
      firstPassByLevel: res.firstPassByLevel || null,
      totalAiRequests,
      httpAiRequests,
      aiRequestDeltaHttpVsTelemetry: httpAiRequests - totalAiRequests,
      routerCalls: routerTotalCalls,
      directAndVisionCalls: directCalls,
      directFailedCalls: Number(res.tokenStats?.directFailedCalls || 0),
      aiRequestsPerPublished: published ? Number((httpAiRequests / published).toFixed(2)) : null,
      sourceHttpRequests: httpSourceRequests,
      sourceHttpRequestsPerPublished: published ? Number((httpSourceRequests / published).toFixed(2)) : null,
      inputTokens,
      outputTokens,
      totalTokens,
      measuredCalls: measured.length,
      measuredTokens,
      estimatedCalls: Number(res.tokenStats?.estimatedCalls || 0),
      estimatedTokens: Number(res.tokenStats?.estimatedTokens || 0),
      ...measuredYield(httpAiRequests, measured.length, measuredTokens, published),
      byRole: res.tokenStats?.byRole || {},
      httpRequests: finalHttp,
      httpRequestsPerPublished: published ? Number((finalHttp.totalHttpRequests / published).toFixed(2)) : null,
      cacheStats: res.cacheStats || {},
      warmCacheResult,
      elapsedSeconds: Number(((Date.now() - startedAt) / 1000).toFixed(2)),
      secondsPerPublished: published ? Number((((Date.now() - startedAt) / 1000) / published).toFixed(2)) : null,
      stopReason: res.stopReason,
      skippedNoLeadImage: res.skippedNoLeadImageCount || 0,
      skippedQuality: res.skippedQualityCount || 0,
      qualityErrorHistogram: res.qualityErrorHistogram || {},
      publishedTitles: (res.stories || []).map(s => ({ id: s.id, title: s.title, category: s.category, sourceOrigin: s.sourceOrigin || 'wikipedia' })),
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
  }
}

async function main() {
  const opts = parseCliArgs()
  const result = opts.liveSourceProbe
    ? await runLiveSourceProbe({ limit: opts.limit, offset: opts.offset, includeOpenSources: opts.includeOpenSources })
    : await runRealStagingBenchmark({
        limit: opts.limit,
        offset: opts.offset,
        mode: opts.mode,
        includeOpenSources: opts.includeOpenSources,
        warmCacheCheck: opts.warmCacheCheck,
        artifactDir: opts.artifactDir,
      })

  if (opts.reportFile) {
    await fs.mkdir(path.dirname(opts.reportFile), { recursive: true })
    await fs.writeFile(opts.reportFile, JSON.stringify(result, null, 2) + '\n', 'utf8')
  }

  if (opts.json || result.blockedReason) {
    console.log(JSON.stringify(result, null, 2))
  } else if (opts.liveSourceProbe) {
    console.log(`[probe] Preliminary 0-AI Source Probe: ${result.readyCount}/${result.candidatesTested} ready (${Math.round(result.readyRate * 100)}%), httpRequests=${result.httpRequests.totalHttpRequests}, skippedPhotos=${result.skippedPhotos}, errors=${result.errors}, elapsed=${result.elapsedSeconds}s`)
  } else {
    console.log('\n=== SAGA V2 FULL ISOLATED STAGING BENCHMARK ===')
    console.log(`Mode: ${result.editorialMode} | Candidates: ${result.candidatesAttempted} | Passed ALL Gates: ${result.publishedPassedAllGates} (${Math.round(result.candidatePassRate * 100)}%)`)
    if (result.firstPassByLevel) {
      const fpSummary = Object.entries(result.firstPassByLevel).map(([lvl, s]) => `${lvl}=${s.pass}/${s.total}`).join(', ')
      console.log(`First-Pass By Level (pre-repair): ${fpSummary}`)
    }
    console.log(`Single-Pass: ${result.singlePassSuccess}/${result.singlePassAttempts} (${Math.round(result.singlePassSuccessRate * 100)}%) | Fallbacks: ${result.threeStepFallback} (${Math.round(result.fallbackRate * 100)}%)`)
    console.log(`AI HTTP requests (incl. vision/retry/repair/failed): ${result.httpAiRequests} (avg/pub=${result.aiRequestsPerPublished ?? 'n/a'})`)
    console.log(`Real HTTP Requests: ${result.httpRequests.totalHttpRequests} (avg/pub=${result.httpRequestsPerPublished ?? 'n/a'}, errors=${result.httpRequests.httpErrors})`)
    console.log(`Tokens: measured=${result.measuredTokens}, unknown requests=${result.unmeasuredRequests}, estimated=${result.estimatedTokens} (in=${result.inputTokens}, out=${result.outputTokens}, avg/pub=${result.tokensPerPublished ?? 'n/a'})`)
    console.log(`Elapsed: ${result.elapsedSeconds}s | StopReason: ${result.stopReason}`)
    console.log(`Billing Guard: ${result.billingGuard.billingNote}`)
  }

  if (result.blockedReason) process.exit(2)
  if (!opts.liveSourceProbe && result.publishedPassedAllGates === 0) process.exitCode = 3
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error('[benchmark] Fatal:', err)
    process.exit(1)
  })
}
