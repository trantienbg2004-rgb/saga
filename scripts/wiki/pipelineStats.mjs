import fs from 'node:fs/promises'
import path from 'node:path'

export const DEFAULT_MAX_ARTICLE_RECORDS = 500
export const DEFAULT_MAX_RUN_RECORDS = 50

export function classifyOutcomeErrorCategory(outcome = '') {
  const o = String(outcome || '')
  if (o === 'published' || o === 'duplicate') return 'none'
  if (o === 'skipped_no_lead_image') return 'image'
  if (o === 'skipped_quality' || o === 'skipped_precheck') return 'quality'
  return 'infra'
}

export function createArticleCallTracker(item = {}) {
  let lastModel = null
  let lastTextModel = null
  const rec = {
    title: String(item?.title || ''),
    topic: String(item?.topic || ''),
    pageId: Number.isSafeInteger(item?.pageId) ? item.pageId : null,
    outcome: 'pending',
    errorCategory: 'none',
    stopStage: 'init',
    finalModel: null,
    reasons: [],
    totalCalls: 0,
    callsByRole: {},
    callsByProvider: {},
    recordedAt: null,
  }
  return {
    recordCall({ role = 'generate', provider = 'gemini', model = '' } = {}) {
      const r = String(role || 'generate')
      const p = String(provider || 'gemini')
      const m = String(model || '').trim()
      rec.totalCalls++
      rec.callsByRole[r] = (rec.callsByRole[r] || 0) + 1
      rec.callsByProvider[p] = (rec.callsByProvider[p] || 0) + 1
      if (m) {
        lastModel = m
        if (r !== 'vision') lastTextModel = m
      }
    },
    finish({ outcome, stopStage, reasons = [], finalModel = null, errorCategory = null } = {}) {
      rec.outcome = String(outcome || rec.outcome)
      rec.errorCategory = errorCategory ? String(errorCategory) : classifyOutcomeErrorCategory(rec.outcome)
      rec.stopStage = String(stopStage || rec.stopStage)
      rec.finalModel = String(finalModel || lastTextModel || lastModel || '').trim() || null
      rec.reasons = [...new Set((Array.isArray(reasons) ? reasons : [reasons]).map(r => String(r || '').trim()).filter(Boolean))].slice(0, 5)
      rec.recordedAt = new Date().toISOString()
      return rec
    },
    snapshot() {
      return rec
    },
  }
}

export function aggregateRoleAndProviderCalls(records = []) {
  const byRole = {}
  const byProvider = {}
  const byReason = {}
  for (const r of records || []) {
    for (const [k, v] of Object.entries(r?.callsByRole || {})) {
      byRole[k] = (byRole[k] || 0) + Number(v || 0)
    }
    for (const [k, v] of Object.entries(r?.callsByProvider || {})) {
      byProvider[k] = (byProvider[k] || 0) + Number(v || 0)
    }
    if (r?.outcome && r.outcome !== 'published' && r.outcome !== 'duplicate') {
      const reasonKey = (r.reasons && r.reasons[0]) || r.outcome
      byReason[reasonKey] = (byReason[reasonKey] || 0) + 1
    }
  }
  return { byRole, byProvider, byReason }
}

export function formatTelemetryMarkdown(summary = {}) {
  const records = Array.isArray(summary.articleTelemetry) ? summary.articleTelemetry : []
  if (!records.length && !summary.providerStats) return ''
  const agg = aggregateRoleAndProviderCalls(records)
  const totalGem = Number(summary.providerStats?.providers?.gemini?.calls ?? agg.byProvider.gemini ?? 0)
  const totalGroq = Number(summary.providerStats?.providers?.groq?.calls ?? agg.byProvider.groq ?? 0)
  const roleParts = Object.entries(agg.byRole).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`)
  const lines = [
    '',
    `**Telemetry (Phase 1):** tried=${summary.scannedCount ?? 0} · published=${summary.generatedCount ?? 0} · skipped_img=${summary.skippedNoLeadImageCount ?? 0} · skipped_quality=${summary.skippedQualityCount ?? 0} · gemini_calls=${totalGem} · groq_calls=${totalGroq} · stop_reason=\`${summary.stopReason || 'unknown'}\``,
  ]
  const http = summary.providerStats?.http
  if (http) {
    const published = Number(summary.generatedCount || 0)
    const parts = Object.entries(http.byProvider || {}).map(([k, v]) => `${k}=${v}`)
    lines.push(`**AI HTTP requests sent:** ${http.total}${parts.length ? ` (${parts.join(', ')})` : ''} · per published article: ${published ? (http.total / published).toFixed(1) : 'n/a'}`)
  }
  if (roleParts.length) {
    lines.push(`**Calls by Role:** ${roleParts.join(', ')}`)
  }
  return lines.join('\n')
}

export async function appendPipelineStats(statsFile, {
  runSummary = {},
  articleRecords = [],
  maxArticles = DEFAULT_MAX_ARTICLE_RECORDS,
  maxRuns = DEFAULT_MAX_RUN_RECORDS,
} = {}) {
  let state = { version: 1, updatedAt: null, runs: [], articles: [] }
  try {
    const raw = JSON.parse(await fs.readFile(statsFile, 'utf8'))
    if (raw && typeof raw === 'object') {
      state = {
        version: 1,
        updatedAt: raw.updatedAt || null,
        runs: Array.isArray(raw.runs) ? raw.runs : [],
        articles: Array.isArray(raw.articles) ? raw.articles : [],
      }
    }
  } catch {
    // Missing or unreadable stats file starts fresh
  }

  const agg = aggregateRoleAndProviderCalls(articleRecords)
  const runEntry = {
    at: new Date().toISOString(),
    phase: runSummary.schedulePlan?.phase || runSummary.phase || 'UNKNOWN',
    dryRun: Boolean(runSummary.dryRun),
    scanned: Number(runSummary.scannedCount || 0),
    published: Number(runSummary.generatedCount || 0),
    skippedNoLeadImage: Number(runSummary.skippedNoLeadImageCount || 0),
    skippedQuality: Number(runSummary.skippedQualityCount || 0),
    errors: Array.isArray(runSummary.errors) ? runSummary.errors.length : 0,
    geminiCalls: Number(runSummary.providerStats?.providers?.gemini?.calls ?? agg.byProvider.gemini ?? 0),
    groqCalls: Number(runSummary.providerStats?.providers?.groq?.calls ?? agg.byProvider.groq ?? 0),
    callsByRole: agg.byRole,
    stopReason: String(runSummary.stopReason || 'unknown'),
    elapsedSeconds: Number(runSummary.elapsedSeconds || 0),
  }

  state.updatedAt = runEntry.at
  state.runs = [...state.runs, runEntry].slice(-Math.max(1, maxRuns))
  state.articles = [...state.articles, ...(articleRecords || [])].slice(-Math.max(1, maxArticles))

  await fs.mkdir(path.dirname(statsFile), { recursive: true })
  const tmp = `${statsFile}.tmp-${process.pid}-${Date.now()}`
  await fs.writeFile(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8')
  await fs.rename(tmp, statsFile)
  return state
}

/** Parse historical CI log text into comparable Phase 1 run & per-article counts. */
export function parseBatchLogStats(logText = '') {
  const lines = String(logText || '').split(/\r?\n/)
  const doneLine = [...lines].reverse().find(l => l.includes('[batch] Done ['))
  const provLine = [...lines].reverse().find(l => l.includes('[batch] Provider stats:'))
  const articles = []
  let current = null

  for (const l of lines) {
    const chk = l.match(/\[batch\]\s+\(\d+\/\d+\)\s+Checking\s+\[([^\]]+)\]\s+"([^"]+)"/)
    if (chk) {
      if (current) articles.push(current)
      current = { topic: chk[1], title: chk[2], outcome: 'unknown', reasons: [] }
      continue
    }
    if (!current) continue
    if (l.includes('SKIPPED_INSUFFICIENT_PHOTOS') || l.includes('SKIPPED_NO_LEAD_IMAGE')) {
      current.outcome = 'skipped_no_lead_image'
      const m = l.match(/\(([^)]+)\)/)
      if (m) current.reasons.push(m[1])
    } else if (l.includes('SKIPPED_QUALITY')) {
      current.outcome = 'skipped_quality'
      const body = l.replace(/^.*SKIPPED_QUALITY[^:]*:\s*/, '').trim()
      if (body) current.reasons.push(...body.split(' | ').map(s => s.trim()).filter(Boolean))
    } else if (/\[batch\]\s+-> OK \(/.test(l)) {
      current.outcome = 'published'
    } else if (/Candidate ".*" failed:/.test(l)) {
      current.outcome = 'error'
    }
  }
  if (current) articles.push(current)

  const gemM = provLine?.match(/gemini=(\d+)\/(\d+)/)
  const groqM = provLine?.match(/groq=(\d+)\/(\d+)/)
  return {
    scanned: Number(doneLine?.match(/scanned=(\d+)/)?.[1] ?? articles.length),
    published: Number(doneLine?.match(/published=(\d+)/)?.[1] ?? articles.filter(a => a.outcome === 'published').length),
    skippedNoLeadImage: Number(doneLine?.match(/skipped_no_lead_image=(\d+)/)?.[1] ?? articles.filter(a => a.outcome === 'skipped_no_lead_image').length),
    skippedQuality: Number(doneLine?.match(/skipped_quality=(\d+)/)?.[1] ?? articles.filter(a => a.outcome === 'skipped_quality').length),
    stopReason: doneLine?.match(/stop_reason=([^,\s]+)/)?.[1] || 'unknown',
    geminiCalls: gemM ? Number(gemM[2]) : 0,
    groqCalls: groqM ? Number(groqM[2]) : 0,
    articles,
  }
}
