import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MIN_LEXICON_BYTES = 1000

export function isCiBuildEnv(env = process.env) {
  return Boolean(
    env.CI ||
    env.CF_PAGES ||
    env.WORKERS_CI ||
    env.WORKERS_CI_BRANCH ||
    env.CLOUDFLARE_WORKERS_CI
  )
}

/**
 * 1) In CI / Cloudflare Workers Builds (never in local dev), restores clean tracked
 *    public/wiki-reader and public/dict from HEAD and removes any stale cached files
 *    resurrected by Cloudflare Build Cache.
 * 2) Runs fail-fast Build Guard in BOTH local and CI/Cloudflare:
 *    - public/dict/learner-lexicon.json must exist and exceed 1000 bytes (blocks 3B "{}\n").
 *    - public/wiki-reader/ must contain 100% lore-cards-v3 stories matching manifest.total.
 */
export function runPrebuildCleanAndGuard({
  root = ROOT,
  env = process.env,
  execSyncImpl = execSync,
} = {}) {
  const cleanedInCi = false
  let didGitClean = cleanedInCi

  if (isCiBuildEnv(env) && String(env.SAGA_KEEP_UNCOMMITTED_PUBLIC || '') !== '1' && fs.existsSync(path.join(root, '.git'))) {
    console.log('[prebuild-guard] CI/Cloudflare environment detected with .git — restoring clean public/wiki-reader & public/dict from HEAD...')
    execSyncImpl('git checkout HEAD -- public/wiki-reader public/dict', { cwd: root, stdio: 'pipe' })
    execSyncImpl('git clean -fd public/wiki-reader public/dict', { cwd: root, stdio: 'pipe' })
    didGitClean = true
  }

  // Guard 1: learner-lexicon.json must not be missing or truncated (3-byte "{}\n" cache bug)
  const lexiconPath = path.join(root, 'public', 'dict', 'learner-lexicon.json')
  if (!fs.existsSync(lexiconPath)) {
    throw new Error(`[prebuild-guard] FAIL: Missing ${lexiconPath}`)
  }
  const lexiconBytes = fs.statSync(lexiconPath).size
  if (lexiconBytes <= MIN_LEXICON_BYTES) {
    throw new Error(
      `[prebuild-guard] FAIL: public/dict/learner-lexicon.json is stale/corrupt (${lexiconBytes} bytes <= ${MIN_LEXICON_BYTES} bytes). Likely stale build cache.`
    )
  }

  // Guard 2: public/wiki-reader/ must match manifest.json and contain 0 legacy V2 stories
  const wikiDir = path.join(root, 'public', 'wiki-reader')
  const manifestPath = path.join(wikiDir, 'manifest.json')
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`[prebuild-guard] FAIL: Missing ${manifestPath}`)
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  if (manifest.ready !== true || !Number.isInteger(manifest.total) || manifest.total < 1) {
    throw new Error(`[prebuild-guard] FAIL: Invalid manifest.json (ready=${manifest.ready}, total=${manifest.total})`)
  }

  const shardFiles = fs.readdirSync(wikiDir).filter((f) => /^\d{4,}\.json$/.test(f)).sort()
  if (shardFiles.length !== manifest.chunks) {
    throw new Error(
      `[prebuild-guard] FAIL: Shard file count (${shardFiles.length}) !== manifest.chunks (${manifest.chunks}). Stale shards detected.`
    )
  }

  let actualStories = 0
  const legacyIds = []
  for (const shard of shardFiles) {
    const parsed = JSON.parse(fs.readFileSync(path.join(wikiDir, shard), 'utf8'))
    const arr = Array.isArray(parsed) ? parsed : [parsed]
    for (const story of arr) {
      actualStories++
      if (story?.editorialProfile !== 'lore-cards-v3') {
        legacyIds.push(`${story?.id || 'unknown'}(${story?.editorialProfile || 'missing'})`)
      }
    }
  }

  if (legacyIds.length > 0) {
    throw new Error(
      `[prebuild-guard] FAIL: Found ${legacyIds.length} non-V3 story(s) in public/wiki-reader/: ${legacyIds.slice(0, 5).join(', ')}`
    )
  }
  if (actualStories !== manifest.total) {
    throw new Error(
      `[prebuild-guard] FAIL: Actual story count (${actualStories}) !== manifest.total (${manifest.total})`
    )
  }

  console.log(
    `[prebuild-guard] PASS: ${actualStories} V3-only stories, ${shardFiles.length} shards, learner-lexicon=${lexiconBytes}B, gitCleaned=${didGitClean}`
  )
  return { ok: true, actualStories, shardCount: shardFiles.length, lexiconBytes, didGitClean }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    runPrebuildCleanAndGuard()
  } catch (err) {
    console.error(err?.message || err)
    process.exit(1)
  }
}
