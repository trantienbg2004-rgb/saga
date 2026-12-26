import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runPrebuildCleanAndGuard } from '../prebuild-clean-public.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function copyCleanFixtureRoot() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'saga-prebuild-guard-'))
  fs.cpSync(path.join(ROOT, 'public', 'wiki-reader'), path.join(tmp, 'public', 'wiki-reader'), { recursive: true })
  fs.mkdirSync(path.join(tmp, 'public', 'dict'), { recursive: true })
  fs.copyFileSync(path.join(ROOT, 'public', 'dict', 'learner-lexicon.json'), path.join(tmp, 'public', 'dict', 'learner-lexicon.json'))
  return tmp
}

test('prebuild-clean-public passes clean V3-only catalog + real learner-lexicon and skips git clean in local dev', () => {
  const tmp = copyCleanFixtureRoot()
  const cmds = []
  try {
    const res = runPrebuildCleanAndGuard({
      root: tmp,
      env: {},
      execSyncImpl: (cmd) => cmds.push(cmd),
    })
    assert.equal(res.ok, true)
    assert.equal(res.didGitClean, false)
    assert.equal(cmds.length, 0)
    assert.ok(res.lexiconBytes > 1000)
    assert.ok(res.actualStories >= 1)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('prebuild-clean-public runs git checkout/clean ONLY when CI/Cloudflare env and .git are present', () => {
  const tmp = copyCleanFixtureRoot()
  fs.mkdirSync(path.join(tmp, '.git'))
  const cmds = []
  try {
    const res = runPrebuildCleanAndGuard({
      root: tmp,
      env: { WORKERS_CI: '1' },
      execSyncImpl: (cmd) => cmds.push(cmd),
    })
    assert.equal(res.didGitClean, true)
    assert.deepEqual(cmds, [
      'git checkout HEAD -- public/wiki-reader public/dict',
      'git clean -fd public/wiki-reader public/dict',
    ])
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('prebuild-clean-public blocks 3-byte stale learner-lexicon.json and legacy lore-cards-v2 stories', () => {
  const tmp = copyCleanFixtureRoot()
  try {
    // 1. Corrupt learner-lexicon.json to 3 bytes "{}\n"
    fs.writeFileSync(path.join(tmp, 'public', 'dict', 'learner-lexicon.json'), '{}\n')
    assert.throws(
      () => runPrebuildCleanAndGuard({ root: tmp, env: {} }),
      /learner-lexicon\.json is stale\/corrupt/
    )

    // Restore valid lexicon, inject a legacy V2 story into 0000.json
    fs.copyFileSync(path.join(ROOT, 'public', 'dict', 'learner-lexicon.json'), path.join(tmp, 'public', 'dict', 'learner-lexicon.json'))
    const shard0Path = path.join(tmp, 'public', 'wiki-reader', '0000.json')
    const shard0 = JSON.parse(fs.readFileSync(shard0Path, 'utf8'))
    shard0[0].editorialProfile = 'lore-cards-v2'
    fs.writeFileSync(shard0Path, JSON.stringify(shard0))
    assert.throws(
      () => runPrebuildCleanAndGuard({ root: tmp, env: {} }),
      /non-V3 story/
    )
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
