import { chromium } from 'playwright'
import { V3_CONTENT_UI_CONTRACT_VERSION, V3_LEVELS } from '../../src/lib/v3ContentUiContract.js'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { appendWikiStories } from '../wiki/catalog.mjs'
import { LAYOUT_GATE_VIEWPORTS, runLayoutGate } from '../layout-gate.mjs'

export function sha256Json(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function hashDirectoryFiles(dir, files) {
  const h = createHash('sha256')
  for (const rel of files.sort()) {
    const full = path.join(dir, rel)
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue
    h.update(rel)
    h.update('\0')
    h.update(fs.readFileSync(full))
    h.update('\0')
  }
  return h.digest('hex')
}

export function computeStagingHashes(wikiDir, candidates = [], distDir = null) {
  const manifestPath = path.join(wikiDir, 'manifest.json')
  const manifestHash = fs.existsSync(manifestPath)
    ? createHash('sha256').update(fs.readFileSync(manifestPath)).digest('hex')
    : null

  const wikiFiles = fs.existsSync(wikiDir)
    ? fs.readdirSync(wikiDir).filter(f => /^\d+\.json$/.test(f) || /^catalog-index.*\.json$/.test(f)).sort()
    : []
  const stagedShardsHash = wikiFiles.length > 0 ? hashDirectoryFiles(wikiDir, wikiFiles) : null

  const stagedStories = []
  for (const f of wikiFiles.filter(f => /^\d+\.json$/.test(f))) {
    const parsed = JSON.parse(fs.readFileSync(path.join(wikiDir, f), 'utf8'))
    for (const s of (Array.isArray(parsed) ? parsed : [parsed])) {
      if (s && s.id) stagedStories.push(s)
    }
  }
  const stagedStoriesHash = sha256Json(stagedStories)
  const candidateHash = sha256Json(candidates)
  const storyHashes = Object.fromEntries((candidates || []).filter(c => c?.id).map(c => [c.id, sha256Json(c)]))

  let distAssetsHash = null
  if (distDir && fs.existsSync(distDir)) {
    const assetFiles = []
    if (fs.existsSync(path.join(distDir, 'index.html'))) assetFiles.push('index.html')
    const assetsSub = path.join(distDir, 'assets')
    if (fs.existsSync(assetsSub)) {
      for (const f of fs.readdirSync(assetsSub)) assetFiles.push(path.join('assets', f))
    }
    distAssetsHash = hashDirectoryFiles(distDir, assetFiles)
  }

  return {
    manifestHash,
    stagedShardsHash,
    stagedStoriesHash,
    candidateHash,
    distAssetsHash,
    storyHashes,
  }
}

export function verifyCandidateBindingBeforeWrite(stories = [], layoutGate = null) {
  if (layoutGate?.contractVersion && layoutGate.contractVersion !== V3_CONTENT_UI_CONTRACT_VERSION) throw new Error('Stale layout contract')
  const map = layoutGate?.storyHashes
  if (!map) return true
  for (const s of stories) {
    if (!s?.id || !map[s.id]) {
      throw new Error(`Missing staged layout hash binding for candidate ${s?.id || '(unknown)'}`)
    }
    if (sha256Json(s) !== map[s.id]) {
      throw new Error(`Candidate ${s.id} mutated after staged layout verification (stale or tampered candidate)`)
    }
  }
  return true
}

export async function prepareIsolatedStaging({ root, candidates }) {
  const srcDist = path.join(root, 'dist')
  if (!fs.existsSync(path.join(srcDist, 'index.html'))) {
    throw new Error(`Staged layout gate requires built dist/index.html at ${srcDist}`)
  }

  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saga-layout-stage-'))
  const stagedDist = path.join(stagingDir, 'dist')
  // Benchmark roots link to dist. Copy the directory, never the link back to the live build.
  const build = fs.realpathSync(srcDist)
  fs.cpSync(build, stagedDist, { recursive: true, filter: src => src !== path.join(build, 'wiki-reader') })

  // Replace wiki-reader inside isolated staging dist with ONLY the candidate stories
  const stagedWiki = path.join(stagingDir, 'public', 'wiki-reader')
  const distWiki = path.join(stagedDist, 'wiki-reader')
  await appendWikiStories(stagingDir, candidates)
  fs.cpSync(stagedWiki, distWiki, { recursive: true })

  const hashes = computeStagingHashes(distWiki, candidates, stagedDist)
  return {
    stagingDir,
    distDir: stagedDist,
    wikiDir: distWiki,
    ...hashes,
    cleanup: () => fs.rmSync(stagingDir, { recursive: true, force: true }),
  }
}

// The publisher serializes render + write. Share the browser, never a context or catalog.
export function createLayoutSession() {
  let browser
  return {
    async render(options) {
      if (!browser?.isConnected()) browser = await chromium.launch({ headless: true })
      try {
        return await verifyStagedCandidateLayout({ ...options, sharedBrowser: browser })
      } catch (err) {
        await browser.close().catch(() => {})
        throw err
      }
    },
    async close() { await browser?.close() },
  }
}

export async function verifyStagedCandidateLayout({
  sharedBrowser = null,
  root,
  candidates,
  viewports = LAYOUT_GATE_VIEWPORTS,
  runLayoutGateImpl = runLayoutGate,
  screenshotsDir = null,
} = {}) {
  if (!Array.isArray(candidates) || candidates.length === 0) {
    throw new Error('Empty candidate coverage')
  }

  const staging = await prepareIsolatedStaging({ root, candidates })
  try {
    const preHashes = computeStagingHashes(staging.wikiDir, candidates, staging.distDir)
    if (preHashes.stagedStoriesHash !== preHashes.candidateHash) {
      throw new Error('Staged shard contents do not match candidate payload before layout gate execution')
    }
    const targetStoryIds = candidates.map(c => c.id).filter(Boolean)
    const gate = await runLayoutGateImpl({
      sharedBrowser,
      root,
      distDir: staging.distDir,
      wikiDir: staging.wikiDir,
      targetStoryIds,
      viewports,
      includeV2Sample: false,
      includeBoundary: false,
      screenshotsDir,
    })
    const postHashes = computeStagingHashes(staging.wikiDir, candidates, staging.distDir)
    if (
      preHashes.manifestHash !== postHashes.manifestHash ||
      preHashes.stagedShardsHash !== postHashes.stagedShardsHash ||
      preHashes.stagedStoriesHash !== postHashes.stagedStoriesHash ||
      preHashes.distAssetsHash !== postHashes.distAssetsHash ||
      preHashes.candidateHash !== postHashes.candidateHash
    ) {
      throw new Error('Staged catalog/asset hash mismatch after layout gate execution (stale or mutated staging)')
    }
    const expected = viewports.length * candidates.reduce((sum, c) =>
      sum + V3_LEVELS.reduce((n, level) => n + (c.levelVariants?.[level]?.pages?.length || 0), 0), 0)
    if (gate.ok && (!expected || gate.totalChecks !== expected || gate.passedChecks !== expected || gate.missingCoverage?.length)) {
      throw new Error('Incomplete staged layout coverage')
    }
    return {
      ...gate,
      contractVersion: V3_CONTENT_UI_CONTRACT_VERSION,
      manifestHash: postHashes.manifestHash,
      stagedShardsHash: postHashes.stagedShardsHash,
      distAssetsHash: postHashes.distAssetsHash,
      candidateHash: postHashes.candidateHash,
      storyHashes: postHashes.storyHashes,
    }
  } finally {
    staging.cleanup()
  }
}
