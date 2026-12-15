const REPO = 'trantienbg2004-rgb/saga'
const WORKFLOW_FILE = 'saga-auto-publish.yml'
const HEALTHCHECK_CRON = '30 1 * * *'
const WATCHDOG_WINDOW_MS = 8 * 60 * 60 * 1000 // Phase 5a: 8h window (old: 24h)

function githubHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'saga-cron-trigger/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
  }
}

async function notifyAlert(env, text, meta = {}) {
  const url = String(env.ALERT_WEBHOOK_URL || '').trim()
  if (!url) {
    console.warn(JSON.stringify({ event: 'alert_skipped_no_webhook', text, ...meta }))
    return
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, content: text, ...meta }),
  })
  if (!res.ok) {
    console.error(JSON.stringify({ event: 'alert_webhook_failed', status: res.status }))
  }
}

async function runHealthcheck(env, cron) {
  const url = `https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW_FILE}/runs?per_page=10`
  const res = await fetch(url, { headers: githubHeaders(env.GH_WORKFLOW_PAT) })
  if (!res.ok) {
    const msg = `SAGA cron healthcheck API error: HTTP ${res.status}`
    await notifyAlert(env, msg, { cron, status: res.status })
    throw new Error(msg)
  }
  const data = await res.json()
  const cutoffMs = Date.now() - WATCHDOG_WINDOW_MS
  const recent = (data.workflow_runs || []).filter(r => Date.parse(r.created_at) >= cutoffMs)
  const successes = recent.filter(r => r.conclusion === 'success').length
  const failures = recent.filter(r => r.conclusion === 'failure').length

  console.log(JSON.stringify({
    event: 'daily_healthcheck',
    cron,
    runsLast8h: recent.length,
    successesLast8h: successes,
    failuresLast8h: failures,
    latestConclusion: recent[0]?.conclusion || null,
  }))

  if (recent.length === 0 || successes === 0) {
    await notifyAlert(
      env,
      `SAGA Auto Wiki Publish alert: ${recent.length} runs and ${successes} successes in last 8h.`,
      { cron, runsLast8h: recent.length, successesLast8h: successes, failuresLast8h: failures }
    )
  }
}

async function dispatchWorkflow(env, cron) {
  const url = `https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW_FILE}/dispatches`
  const res = await fetch(url, {
    method: 'POST',
    headers: { ...githubHeaders(env.GH_WORKFLOW_PAT), 'content-type': 'application/json' },
    body: JSON.stringify({ ref: 'main' }),
  })
  console.log(JSON.stringify({ event: 'workflow_dispatch', cron, status: res.status, ok: res.ok }))
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    await notifyAlert(env, `SAGA workflow_dispatch failed: HTTP ${res.status}`, { cron, status: res.status })
    throw new Error(`GitHub dispatch failed: HTTP ${res.status} ${detail}`.trim())
  }
}

export default {
  async scheduled(event, env, ctx) {
    if (!env.GH_WORKFLOW_PAT) {
      throw new Error('Missing GH_WORKFLOW_PAT secret')
    }
    const task = event.cron === HEALTHCHECK_CRON
      ? runHealthcheck(env, event.cron)
      : dispatchWorkflow(env, event.cron)
    ctx.waitUntil(task)
    await task
  },
}
