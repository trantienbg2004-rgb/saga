import test from 'node:test'
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { computeStagingHashes, prepareIsolatedStaging, verifyCandidateBindingBeforeWrite, verifyStagedCandidateLayout } from '../lib/stagedLayoutGate.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function loadSampleV3Candidate() {
  const wikiDir = path.join(ROOT, 'public', 'wiki-reader')
  const shards = fs.readdirSync(wikiDir).filter(f => /^\d{4}\.json$/.test(f)).sort()
  for (const shard of shards) {
    const parsed = JSON.parse(fs.readFileSync(path.join(wikiDir, shard), 'utf8'))
    const arr = Array.isArray(parsed) ? parsed : [parsed]
    const v3 = arr.find(s => s?.editorialProfile === 'lore-cards-v3') || arr[0]
    if (v3) return structuredClone(v3)
  }
  throw new Error('No active V3 story found in public/wiki-reader')
}

function makeTempRootWithDist() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'saga-dist-root-'))
  fs.mkdirSync(path.join(tmp, 'dist', 'assets'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'dist', 'index.html'), '<!doctype html><html><body><div id="root"></div></body></html>')
  fs.writeFileSync(path.join(tmp, 'dist', 'assets', 'index-test.js'), 'console.log("saga");')
  return tmp
}

test('stagedLayoutGate: isolated staging preserves root catalog and binds manifest, staged shards, dist assets, and pre-write candidates', async () => {
  const candidate = loadSampleV3Candidate()
  const tmpRoot = makeTempRootWithDist()
  try {
    const staging = await prepareIsolatedStaging({ root: tmpRoot, candidates: [candidate] })
    try {
      assert.ok(fs.existsSync(path.join(staging.distDir, 'index.html')))
      assert.ok(fs.existsSync(path.join(staging.wikiDir, 'manifest.json')))
      assert.ok(staging.manifestHash && staging.manifestHash.length === 64)
      assert.ok(staging.stagedShardsHash && staging.stagedShardsHash.length === 64)
      assert.ok(staging.distAssetsHash && staging.distAssetsHash.length === 64)
      assert.ok(staging.candidateHash && staging.candidateHash.length === 64)
      const after = computeStagingHashes(staging.wikiDir, [candidate], staging.distDir)
      assert.equal(after.manifestHash, staging.manifestHash)
      assert.equal(after.stagedShardsHash, staging.stagedShardsHash)
      assert.equal(after.stagedStoriesHash, staging.candidateHash)
      assert.equal(after.distAssetsHash, staging.distAssetsHash)
      assert.equal(after.candidateHash, staging.candidateHash)

      // Pre-write binding passes for unmodified candidate and throws on post-gate mutation
      assert.equal(verifyCandidateBindingBeforeWrite([candidate], { storyHashes: staging.storyHashes }), true)
      const mutatedCandidate = structuredClone(candidate)
      mutatedCandidate.title = 'Tampered After Render'
      assert.throws(() => verifyCandidateBindingBeforeWrite([mutatedCandidate], { storyHashes: staging.storyHashes }), /mutated after staged layout verification/i)

      // Tamper staged shard JSON with manifest.json UNCHANGED -> stagedShardsHash & stagedStoriesHash MUST detect it
      const shard0Path = path.join(staging.wikiDir, '0000.json')
      const shard0 = JSON.parse(fs.readFileSync(shard0Path, 'utf8'))
      shard0[0].title = 'Tampered Shard Title'
      fs.writeFileSync(shard0Path, JSON.stringify(shard0))
      const tamperedShard = computeStagingHashes(staging.wikiDir, [candidate], staging.distDir)
      assert.equal(tamperedShard.manifestHash, staging.manifestHash, 'manifest.json was unchanged')
      assert.notEqual(tamperedShard.stagedShardsHash, staging.stagedShardsHash)
      assert.notEqual(tamperedShard.stagedStoriesHash, staging.candidateHash)

      // Tamper dist/index.html -> distAssetsHash MUST detect it
      fs.appendFileSync(path.join(staging.distDir, 'index.html'), '<!-- tampered -->')
      const tamperedDist = computeStagingHashes(staging.wikiDir, [candidate], staging.distDir)
      assert.notEqual(tamperedDist.distAssetsHash, staging.distAssetsHash)
    } finally {
      staging.cleanup()
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('stagedLayoutGate: verifyStagedCandidateLayout rejects if staged shard is tampered mid-render', async () => {
  const candidate = loadSampleV3Candidate()
  const tmpRoot = makeTempRootWithDist()
  try {
    await assert.rejects(() => verifyStagedCandidateLayout({
      root: tmpRoot,
      candidates: [candidate],
      runLayoutGateImpl: async ({ wikiDir }) => {
        const shard0Path = path.join(wikiDir, '0000.json')
        const shard0 = JSON.parse(fs.readFileSync(shard0Path, 'utf8'))
        shard0[0].title = 'Mid-Render Tamper'
        fs.writeFileSync(shard0Path, JSON.stringify(shard0))
        return { ok: true, totalChecks: 1, passedChecks: 1, failedCount: 0, missingCoverage: [], failed: [] }
      },
    }), /hash mismatch/i)
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('stagedLayoutGate: real Chromium settled-state verifies valid V3 candidate and rejects overflowing candidate', async t => {
  const execPath = chromium.executablePath()
  if (!execPath || !fs.existsSync(execPath)) {
    t.skip('Playwright Chromium binary not installed in this environment')
    return
  }
  if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) {
    execSync('npm run build', { cwd: ROOT, stdio: 'pipe' })
  }

  const valid = loadSampleV3Candidate()
  const passRes = await verifyStagedCandidateLayout({
    root: ROOT,
    candidates: [valid],
    viewports: [
      { name: '390x844', width: 390, height: 844 },
    ],
  })
  assert.equal(passRes.ok, true, `Expected valid V3 candidate to pass staged layout gate at 390x844: ${JSON.stringify(passRes.failed)}`)
  assert.equal(passRes.missingCoverage.length, 0)
  assert.ok(passRes.totalChecks > 0)
  assert.equal(passRes.photoAreas.length, passRes.totalChecks)
  assert.ok(passRes.photoAreas.every(m => m.photoArea > 0))
  assert.ok(Number.isFinite(passRes.durationMs))

  // Now inject severe text overflow on C1-C2 page 1 -> real Chromium MUST reject on BOTH portrait (390x844) and 2-col landscape (844x390)
  const overflowing = structuredClone(valid)
  overflowing.levelVariants['C1-C2'].pages[0].text = 'Overflowing sentence one. '.repeat(38)
  const failRes = await verifyStagedCandidateLayout({
    root: ROOT,
    candidates: [overflowing],
    viewports: [
      { name: '390x844', width: 390, height: 844 },
      { name: '844x390', width: 844, height: 390 },
    ],
  })
  assert.equal(failRes.ok, false)
  assert.ok(failRes.failedCount >= 2, `Expected failure on both 390x844 and 844x390, got ${failRes.failedCount}`)
  assert.ok(failRes.failed.some(f => f.viewport === '844x390'), 'Expected 2-col 844x390 cardScrollOverflowY gate to reject runaway prose')
})

test('staging rejects empty and incomplete coverage even if renderer claims success', async () => {
  const root = makeTempRootWithDist()
  try {
    await assert.rejects(verifyStagedCandidateLayout({ root, candidates: [] }), /Empty candidate/)
    await assert.rejects(verifyStagedCandidateLayout({
      root, candidates: [loadSampleV3Candidate()],
      runLayoutGateImpl: async () => ({ ok: true, totalChecks: 0, passedChecks: 0 }),
    }), /Incomplete staged/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('legacy fresh-catalog CLI refuses direct replacement before reading drafts', () => {
  assert.throws(() => execSync('node scripts/wiki/build-fresh-catalog.mjs --publish', {
    cwd: ROOT, stdio: 'pipe',
  }), /Direct replacement disabled/)
})

test('staging a linked benchmark build never writes candidates through to dist', async () => {
  const root = makeTempRootWithDist()
  const linked = fs.mkdtempSync(path.join(os.tmpdir(), 'saga-linked-'))
  try {
    fs.symlinkSync(path.join(root, 'dist'), path.join(linked, 'dist'), 'junction')
    const stage = await prepareIsolatedStaging({ root: linked, candidates: [loadSampleV3Candidate()] })
    try {
      assert.ok(fs.existsSync(path.join(stage.wikiDir, 'manifest.json')))
      assert.equal(fs.lstatSync(stage.distDir).isSymbolicLink(), false)
      assert.equal(fs.existsSync(path.join(root, 'dist', 'wiki-reader')), false)
    } finally { stage.cleanup() }
  } finally {
    fs.rmSync(linked, { recursive: true, force: true })
    fs.rmSync(root, { recursive: true, force: true })
  }
})
