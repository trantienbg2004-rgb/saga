#!/usr/bin/env node
/** CLI runner for the decoupled zero-AI Image-First Prepared Article Pool. */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_PREPARED_POOL_FILE, runPreparePool } from './wiki/preparePool.mjs'

function parseArgs(argv) {
  const opts = { targetReady: 40, maxScan: 80, maxRuntimeMs: 8 * 60_000, includeOpenSources: false, poolFile: DEFAULT_PREPARED_POOL_FILE }
  for (const arg of argv) {
    if (arg.startsWith('--target=')) opts.targetReady = Math.max(1, Number(arg.split('=')[1]) || 40)
    if (arg.startsWith('--max-scan=')) opts.maxScan = Math.max(1, Number(arg.split('=')[1]) || 80)
    if (arg.startsWith('--max-runtime-ms=')) opts.maxRuntimeMs = Math.max(30_000, Number(arg.split('=')[1]) || (8 * 60_000))
    if (arg === '--include-open-sources') opts.includeOpenSources = true
    if (arg.startsWith('--pool-file=')) opts.poolFile = path.resolve(arg.split('=')[1])
  }
  return opts
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2))
  runPreparePool(opts)
    .then(res => {
      console.log(`[prepare-pool] ready=${res.ready}, added=${res.added}, skipped_no_image=${res.skippedNoImage}, scanned=${res.scanned} (${res.poolFile})`)
    })
    .catch(err => {
      console.error('[prepare-pool] Fatal error:', err)
      process.exit(1)
    })
}
