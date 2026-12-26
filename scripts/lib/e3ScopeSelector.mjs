import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const FIXED_E3_CANARY_IDS = [
  'https://en.wikipedia.org/wiki/Hubble_Space_Telescope',
  'https://en.wikipedia.org/wiki/Blood_transfusion',
  'https://en.wikipedia.org/wiki/Hoover_Dam',
  'https://en.wikipedia.org/wiki/Bat',
  'https://en.wikipedia.org/wiki/Han_dynasty',
]

export function isContentOnlyChange(changedFiles = []) {
  if (!Array.isArray(changedFiles) || changedFiles.length === 0) return false
  return changedFiles.every(f => {
    const clean = String(f || '').replace(/\\/g, '/').trim()
    return clean.startsWith('public/wiki-reader/') || clean.startsWith('content-inbox/')
  })
}

export function selectE3Scope({ changedFiles = [], changedStoryIds = [], stories = [] } = {}) {
  const activeIds = stories.map(s => s?.sourceUrl || s?.id).filter(Boolean)
  const activeSet = new Set(activeIds)
  if (!isContentOnlyChange(changedFiles)) {
    return { mode: 'full', ids: activeIds, reason: 'code-or-non-content-change' }
  }
  const selected = new Set()
  for (const id of changedStoryIds) {
    if (activeSet.has(id)) selected.add(id)
  }
  for (const id of FIXED_E3_CANARY_IDS) {
    if (activeSet.has(id)) selected.add(id)
  }
  if (selected.size === 0) {
    return { mode: 'full', ids: activeIds, reason: 'no-active-ids-matched' }
  }
  return { mode: 'pr-fast', ids: [...selected], reason: 'content-only-diff-plus-canaries' }
}

function readShardStoryMap(ref, shardPath, cwd) {
  const raw = ref === 'WORKING_TREE'
    ? fs.readFileSync(path.join(cwd, shardPath), 'utf8')
    : execFileSync('git', ['show', `${ref}:${shardPath}`], { cwd, encoding: 'utf8' })
  const list = JSON.parse(raw)
  const map = new Map()
  for (const s of Array.isArray(list) ? list : []) {
    const key = s?.sourceUrl || s?.id
    if (key) map.set(key, JSON.stringify(s))
  }
  return map
}

export function detectGitE3Scope({ baseRef = 'origin/main', headRef = 'HEAD', cwd = process.cwd() } = {}) {
  const wikiDir = path.join(cwd, 'public', 'wiki-reader')
  const shards = fs.readdirSync(wikiDir).filter(f => /^\d{4}\.json$/.test(f)).sort()
  const stories = shards.flatMap(f => JSON.parse(fs.readFileSync(path.join(wikiDir, f), 'utf8')))

  let changedFiles = []
  try {
    const diffOut = execFileSync('git', ['diff', '--name-only', `${baseRef}...${headRef}`], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    changedFiles = diffOut.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
  } catch {
    return {
      mode: 'full',
      ids: stories.map(s => s?.sourceUrl || s?.id).filter(Boolean),
      reason: 'git-diff-fallback-full',
    }
  }

  const changedStoryIds = []
  if (isContentOnlyChange(changedFiles)) {
    for (const file of changedFiles) {
      if (!/^public\/wiki-reader\/\d{4}\.json$/.test(file)) continue
      try {
        const cur = readShardStoryMap('WORKING_TREE', file, cwd)
        let prev = new Map()
        try { prev = readShardStoryMap(baseRef, file, cwd) } catch { /* new shard */ }
        for (const [id, serialized] of cur.entries()) {
          if (prev.get(id) !== serialized) changedStoryIds.push(id)
        }
      } catch {
        // Fallback: include all stories from that shard if diff inspection fails
      }
    }
  }
  return selectE3Scope({ changedFiles, changedStoryIds, stories })
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const baseArg = args.find(a => a.startsWith('--base='))?.split('=')[1] || 'origin/main'
  const headArg = args.find(a => a.startsWith('--head='))?.split('=')[1] || 'HEAD'
  const ghOut = args.includes('--github-output') ? process.env.GITHUB_OUTPUT : ''
  const scope = detectGitE3Scope({ baseRef: baseArg, headRef: headArg })
  console.log(JSON.stringify({ mode: scope.mode, count: scope.ids.length, reason: scope.reason }))
  if (ghOut) {
    fs.appendFileSync(ghOut, `mode=${scope.mode}\ntarget_ids=${scope.mode === 'pr-fast' ? scope.ids.join(',') : ''}\n`)
  }
}
