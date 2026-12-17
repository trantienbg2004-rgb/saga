import fs from 'node:fs/promises'
import path from 'node:path'
import {
  CEFR_ABSOLUTE_THRESHOLDS,
  getEffectiveCEFRWordlist,
  profileTextCEFR,
} from './cefrProfiler.mjs'

export const DEFAULT_ARTICLE_CHECKPOINT_TTL_MS = 48 * 3600_000

export const V2_MAX_AI_CALLS_PER_ARTICLE = 12 // Phase 3d: 49/53 published <= 10-12 calls; caps Vision+Text+Repair+Glossary
export const MAX_UNIFIED_REPAIR_ROUNDS = 3 // Phase 6 tuning (old: 2): allow 3rd patch for 1-3 near-miss errors within 12-call cap
export const FAIL_FAST_MAX_ERRORS_AFTER_ROUND1 = 5 // Phase 3d: >5 unresolved errors after round 1 rarely converges

const FALLBACK_B2_C1_UPGRADES = [
  'emerge', 'distinct', 'establish', 'evidence', 'significant',
  'transform', 'principle', 'structure', 'preserve', 'influence',
  'complex', 'adapt', 'analyze', 'framework', 'perspective',
]

export function extractRequiredGlossaryHints(passages = '', sourceTitle = '', limit = 12) {
  const prof = profileTextCEFR(String(passages || ''), { targetLevel: 'C1-C2', sourceTitle })
  return [...new Set(prof.overLevelWords || [])].slice(0, limit)
}

export function suggestB2PlusUpgrades({ existingText = '', passages = '', limit = 10 } = {}) {
  const used = new Set(String(existingText || '').toLowerCase().match(/[a-z]+/g) || [])
  const dict = getEffectiveCEFRWordlist()
  const out = []

  // Prefer B2/C1 words grounded in the source passages first
  const srcTokens = [...new Set(String(passages || '').toLowerCase().match(/[a-z]{5,}/g) || [])]
  for (const w of srcTokens) {
    const band = dict[w]
    if ((band === 'B2' || band === 'C1') && !used.has(w)) {
      out.push(w)
      if (out.length >= limit) return out
    }
  }
  for (const w of FALLBACK_B2_C1_UPGRADES) {
    if (!used.has(w) && !out.includes(w)) {
      out.push(w)
      if (out.length >= limit) break
    }
  }
  return out
}

export function buildRepairGuidanceAppendix({ errors = [], variants = {}, absGate = null, passages = '', missingGlossary = [] } = {}) {
  const parts = []
  const errStr = (errors || []).join(' | ')
  const mC = absGate?.metrics?.['C1-C2']
  const mB = absGate?.metrics?.['B1-B2']
  const tC = CEFR_ABSOLUTE_THRESHOLDS['C1-C2']
  const tB = CEFR_ABSOLUTE_THRESHOLDS['B1-B2']

  if (/b2PlusTypesPct|Difficulty/i.test(errStr)) {
    if (mC) {
      parts.push(`C1-C2 metrics: b2PlusTypesPct=${mC.b2PlusTypesPct}% (target >=${tC.minB2PlusTypesPct}%), difficulty=${mC.difficulty} (target >=${tC.minDifficulty}).`)
    }
    if (mB) {
      parts.push(`B1-B2 metrics: difficulty=${mB.difficulty} (target ${tB.minDifficulty}..${tB.maxDifficulty}).`)
    }
    if (/b2PlusTypesPct|C1-C2 Difficulty/i.test(errStr)) {
      const cText = (variants?.['C1-C2']?.pages || []).map(p => p?.text || '').join(' ')
      const hints = suggestB2PlusUpgrades({ existingText: cText, passages, limit: 10 })
      if (hints.length) parts.push(`Suggested B2/C1 words to weave naturally into C1-C2: [${hints.join(', ')}].`)
    }
  }

  if (Array.isArray(missingGlossary) && missingGlossary.length) {
    parts.push(`Also define missing Tier 1 glossary lemmas using simple A1-B1 words: [${missingGlossary.slice(0, 12).join(', ')}].`)
  }
  return parts.join('\n')
}

export function shouldFailFastAfterRound1({ repairRound = 0, remainingErrors = [] } = {}) {
  return repairRound >= 1 && Array.isArray(remainingErrors) && remainingErrors.length > FAIL_FAST_MAX_ERRORS_AFTER_ROUND1
}

export function isEmptyBlueprintInfraFailure({ outline = [], model = '' } = {}) {
  const len = Array.isArray(outline) ? outline.length : 0
  return len === 0 || (len > 0 && /^groq:/i.test(String(model || '')) && len < 4)
}

export function isArticleCheckpointEnabled() {
  return process.env.SAGA_ARTICLE_CHECKPOINT !== '0'
}

export function resolveArticleCheckpointFile(checkpointDir, pageId) {
  if (!checkpointDir) return null
  const raw = String(pageId ?? '').trim()
  if (!raw || !/^[A-Za-z0-9_-]{1,64}$/.test(raw)) return null
  return path.join(checkpointDir, `${raw}.json`)
}

export async function deleteArticleCheckpoint(checkpointDir, pageId) {
  const file = resolveArticleCheckpointFile(checkpointDir, pageId)
  if (!file) return false
  try {
    await fs.unlink(file)
    return true
  } catch (err) {
    if (err?.code === 'ENOENT') return false
    throw err
  }
}

export async function readArticleCheckpoint(checkpointDir, pageId, {
  nowMs = Date.now(),
  ttlMs = DEFAULT_ARTICLE_CHECKPOINT_TTL_MS,
  sourceVersionToken = undefined,
  photoSig = undefined,
} = {}) {
  if (!isArticleCheckpointEnabled()) return null
  const file = resolveArticleCheckpointFile(checkpointDir, pageId)
  if (!file) return null
  let parsed
  try {
    parsed = JSON.parse(await fs.readFile(file, 'utf8'))
  } catch {
    return null
  }
  const ts = Date.parse(parsed?.updatedAt || parsed?.createdAt || '')
  if (!Number.isFinite(ts) || (nowMs - ts) > ttlMs) {
    await deleteArticleCheckpoint(checkpointDir, pageId).catch(() => {})
    return null
  }
  if (sourceVersionToken !== undefined && parsed?.sourceVersionToken !== sourceVersionToken) {
    await deleteArticleCheckpoint(checkpointDir, pageId).catch(() => {})
    return null
  }
  if (photoSig !== undefined && parsed?.photoSig !== photoSig) {
    await deleteArticleCheckpoint(checkpointDir, pageId).catch(() => {})
    return null
  }
  return parsed
}

export async function writeArticleCheckpoint(checkpointDir, pageId, payload = {}) {
  if (!isArticleCheckpointEnabled()) return null
  const file = resolveArticleCheckpointFile(checkpointDir, pageId)
  if (!file) return null
  const nowIso = new Date().toISOString()
  const record = {
    version: 1,
    pageId,
    createdAt: payload?.createdAt || nowIso,
    updatedAt: nowIso,
    ...payload,
  }
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  await fs.writeFile(tmp, JSON.stringify(record) + '\n', 'utf8')
  await fs.rename(tmp, file)
  return record
}
