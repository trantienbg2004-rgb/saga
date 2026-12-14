#!/usr/bin/env node
/**
 * Automated content-inbox/ V3 batch ingestion gate.
 * - Evaluates each batch JSON through all 8 checks of runSharedPublishGate.
 * - Accepted stories are appended cleanly to public/wiki-reader/, pruned, and verified.
 * - Failed stories NEVER touch public/wiki-reader/; structured JSON + Markdown reports are written to content-inbox/reports/.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseExternalBatchJson } from './import_external_batch.mjs'
import { runSharedPublishGate } from './lib/sharedPublishGate.mjs'
import { appendWikiStories } from './wiki/catalog.mjs'
import { pruneStaleWikiIndexes, verifyWikiRelease } from './build-reader-index.mjs'
import { validateNewBatchLengthParity } from '../src/lib/v3ContentUiContract.js'

export { validateNewBatchLengthParity }

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function formatFailureMarkdown(fileName, rejected) {
  const lines = [
    `# Ingestion Rejection Report — \`${fileName}\``,
    '',
    `Rejected **${rejected.length}** story candidate(s). Catalog \`public/wiki-reader/\` was NOT modified for these items.`,
    '',
    '| ID / Title | Reason |',
    '| --- | --- |',
  ]
  for (const r of rejected) {
    const label = `${r.story?.id || r.story?.sourceUrl || 'unknown'} (${r.story?.title || r.story?.wikipediaTitle || 'untitled'})`
    lines.push(`| ${label.replace(/\|/g, '/')} | ${String(r.reason || 'unknown').replace(/\|/g, '/')} |`)
  }
  return lines.join('\n') + '\n'
}

export async function ingestContentInbox({
  rootDir = ROOT,
  file = '',
  dryRun = false,
  publishGateFn = runSharedPublishGate,
  appendFn = appendWikiStories,
  pruneFn = pruneStaleWikiIndexes,
  verifyFn = verifyWikiRelease,
} = {}) {
  const inboxDir = path.join(rootDir, 'content-inbox')
  const processedDir = path.join(inboxDir, 'processed')
  const reportsDir = path.join(inboxDir, 'reports')

  const entries = await fs.readdir(inboxDir, { withFileTypes: true }).catch(() => [])
  let files = entries
    .filter(e => e.isFile() && e.name.endsWith('.json') && !e.name.startsWith('.'))
    .map(e => e.name)
    .sort()

  if (file) {
    const base = path.basename(file)
    files = files.includes(base) ? [base] : []
  }

  const summary = { filesScanned: files.length, accepted: [], rejected: [], reports: [] }
  for (const name of files) {
    const fullPath = path.join(inboxDir, name)
    const raw = await fs.readFile(fullPath, 'utf8')
    const items = parseExternalBatchJson(raw)
    const parityRejected = []
    const parityPassed = []
    for (const item of items) {
      const parityErrors = validateNewBatchLengthParity(item)
      if (parityErrors.length > 0) {
        parityRejected.push({ story: item, reason: parityErrors.join(' | ') })
      } else {
        parityPassed.push(item)
      }
    }
    const gate = parityPassed.length > 0
      ? await publishGateFn(rootDir, parityPassed)
      : { accepted: [], rejected: [] }
    const allRejected = [...parityRejected, ...(gate.rejected || [])]

    for (const s of gate.accepted || []) {
      summary.accepted.push({ file: name, id: s.id || s.sourceUrl, title: s.title })
    }
    for (const r of allRejected) {
      summary.rejected.push({ file: name, id: r.story?.id || r.story?.sourceUrl || 'unknown', title: r.story?.title || '', reason: r.reason })
    }

    if (!dryRun && gate.accepted?.length > 0) {
      await appendFn(rootDir, gate.accepted)
      await pruneFn(rootDir)
      await verifyFn(rootDir)
    }

    if (allRejected.length > 0) {
      await fs.mkdir(reportsDir, { recursive: true })
      const stem = name.replace(/\.json$/i, '')
      const reportJson = path.join(reportsDir, `${stem}.report.json`)
      const reportMd = path.join(reportsDir, `${stem}.report.md`)
      const payload = {
        file: name,
        acceptedCount: gate.accepted?.length || 0,
        rejectedCount: allRejected.length,
        rejected: allRejected.map(r => ({ id: r.story?.id || r.story?.sourceUrl || 'unknown', title: r.story?.title || '', reason: r.reason })),
      }
      await fs.writeFile(reportJson, JSON.stringify(payload, null, 2) + '\n')
      await fs.writeFile(reportMd, formatFailureMarkdown(name, allRejected))
      summary.reports.push(reportJson)
    } else if (!dryRun && gate.accepted?.length > 0) {
      await fs.mkdir(processedDir, { recursive: true })
      await fs.rename(fullPath, path.join(processedDir, name))
    }
  }
  return summary
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const file = args.find(a => a.startsWith('--file='))?.split('=')[1] || ''
  const dryRun = args.includes('--dry-run')
  const res = await ingestContentInbox({ file, dryRun })
  console.log(JSON.stringify(res, null, 2))
  if (res.rejected.length > 0 && res.accepted.length === 0) {
    process.exitCode = 1
  }
}
