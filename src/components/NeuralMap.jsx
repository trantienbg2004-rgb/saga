import { useEffect, useMemo, useRef, useState } from 'react'
import { isSenseCefrMastered } from '../lib/cefrProfile.js'
import { isSenseDue, isSenseHard } from '../lib/vocabDb.js'

const PAPER_BG = '#F7F6F2'
const INK_PRIMARY = '#141414'
const INK_SECONDARY = '#595751'
const INK_MUTED = '#595751'
const ACCENT = '#7C1D24'
const SYNAPSE = 'rgba(28, 26, 23, 0.16)'
const SYNAPSE_FAINT = 'rgba(28, 26, 23, 0.08)'

// Balanced collision-free normalized coordinates for up to 10 topic ganglia on >= 320px width.
const CONSTELLATION_SLOTS = [
  [0.50, 0.48],
  [0.24, 0.28],
  [0.76, 0.28],
  [0.22, 0.68],
  [0.78, 0.68],
  [0.50, 0.18],
  [0.50, 0.80],
  [0.16, 0.48],
  [0.84, 0.48],
  [0.34, 0.82],
]

const SKELETON_SLOTS = [
  [0.24, 0.34],
  [0.50, 0.24],
  [0.76, 0.36],
  [0.30, 0.70],
  [0.58, 0.64],
  [0.80, 0.72],
]

function shortenLabel(text, max = 14) {
  const clean = String(text || '').trim()
  if (clean.length <= max) return clean
  return `${clean.slice(0, max - 1)}…`
}

function buildGanglia(senses) {
  const byTopic = new Map()
  for (const s of Array.isArray(senses) ? senses : []) {
    if (!s?.word) continue
    const topic = String(s.topic || 'General').trim() || 'General'
    if (!byTopic.has(topic)) byTopic.set(topic, [])
    byTopic.get(topic).push(s)
  }
  const sorted = [...byTopic.entries()]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .slice(0, 10)

  const ganglia = sorted.map(([topic, items], idx) => {
    const masteredCount = items.filter(isSenseCefrMastered).length
    const dueCount = items.filter(s => isSenseDue(s)).length
    const [nx, ny] = CONSTELLATION_SLOTS[idx] || [0.5, 0.5]
    const radius = Math.min(26, Math.max(12, 10 + Math.sqrt(items.length) * 4.2))
    const storyIds = new Set(items.map(s => s.storyId).filter(Boolean))
    return {
      topic,
      senses: items,
      savedCount: items.length,
      masteredCount,
      dueCount,
      masteredRatio: items.length ? masteredCount / items.length : 0,
      nx,
      ny,
      radius,
      storyIds,
    }
  })

  // Connect ganglia sharing stories or nearest constellation neighbors.
  const edges = []
  const seen = new Set()
  const addEdge = (i, j, strong = false) => {
    const key = i < j ? `${i}-${j}` : `${j}-${i}`
    if (i === j || seen.has(key)) return
    seen.add(key)
    edges.push({ a: i, b: j, strong })
  }

  for (let i = 0; i < ganglia.length; i++) {
    for (let j = i + 1; j < ganglia.length; j++) {
      let shared = false
      for (const sid of ganglia[i].storyIds) {
        if (ganglia[j].storyIds.has(sid)) { shared = true; break }
      }
      if (shared) addEdge(i, j, true)
    }
  }
  for (let i = 1; i < ganglia.length; i++) {
    addEdge(0, i, false)
    if (i + 1 < ganglia.length) addEdge(i, i + 1, false)
  }

  return { ganglia, edges }
}

function layoutTopicNeurons(senses, cx, cy, width, height) {
  const maxR = Math.min(width, height) * 0.36
  const list = senses.slice(0, 28)
  return list.map((sense, idx) => {
    const innerCap = Math.min(10, list.length)
    const isOuter = idx >= innerCap
    const ringCount = isOuter ? list.length - innerCap : innerCap
    const ringIdx = isOuter ? idx - innerCap : idx
    const angle = (ringIdx / Math.max(1, ringCount)) * Math.PI * 2 - Math.PI / 2 + (isOuter ? 0.3 : 0)
    const dist = isOuter ? maxR : Math.max(56, maxR * 0.62)
    return {
      sense,
      x: cx + Math.cos(angle) * dist,
      y: cy + Math.sin(angle) * dist,
      r: isSenseCefrMastered(sense) ? 6.5 : 5.5,
      mastered: isSenseCefrMastered(sense),
      due: isSenseDue(sense) || isSenseHard(sense),
    }
  })
}

export default function NeuralMap({ senses = [], onReviewWord, onOpenStory }) {
  const canvasRef = useRef(null)
  const wrapRef = useRef(null)
  const [size, setSize] = useState({ width: 340, height: 260 })
  const [activeTopic, setActiveTopic] = useState(null)
  const [selectedSense, setSelectedSense] = useState(null)

  const { ganglia, edges } = useMemo(() => buildGanglia(senses), [senses])
  const lowData = senses.length < 6
  const activeGanglion = useMemo(
    () => (activeTopic ? ganglia.find(g => g.topic === activeTopic) || null : null),
    [activeTopic, ganglia]
  )

  const cameraRef = useRef({ blend: 0, targetBlend: 0, focusX: 0.5, focusY: 0.5 })
  const hitTargetsRef = useRef({ ganglia: [], neurons: [] })

  useEffect(() => {
    if (activeTopic && !activeGanglion) {
      setActiveTopic(null)
      setSelectedSense(null)
    }
  }, [activeTopic, activeGanglion])

  useEffect(() => {
    cameraRef.current.targetBlend = activeGanglion ? 1 : 0
    if (activeGanglion) {
      cameraRef.current.focusX = activeGanglion.nx
      cameraRef.current.focusY = activeGanglion.ny
    }
  }, [activeGanglion])

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return undefined
    const update = () => {
      const w = Math.max(260, Math.round(el.clientWidth))
      const h = Math.round(Math.min(310, Math.max(236, w * 0.68)))
      setSize(prev => (prev.width === w && prev.height === h ? prev : { width: w, height: h }))
    }
    update()
    if (typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return undefined
    const ctx = canvas.getContext('2d')
    if (!ctx) return undefined

    const dpr = Math.min(window.devicePixelRatio || 1, 2.5)
    canvas.width = Math.round(size.width * dpr)
    canvas.height = Math.round(size.height * dpr)

    const reducedMotion = typeof window !== 'undefined'
      && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches

    let rafId = 0
    let running = true

    const draw = now => {
      if (!running) return
      const cam = cameraRef.current
      if (reducedMotion) {
        cam.blend = cam.targetBlend
      } else {
        cam.blend += (cam.targetBlend - cam.blend) * 0.14
        if (Math.abs(cam.targetBlend - cam.blend) < 0.004) cam.blend = cam.targetBlend
      }

      const w = size.width
      const h = size.height
      const pulse = reducedMotion ? 0.5 : (Math.sin(now / 700) + 1) * 0.5

      ctx.save()
      ctx.scale(dpr, dpr)
      ctx.fillStyle = PAPER_BG
      ctx.fillRect(0, 0, w, h)

      // Subtle print-editorial registration grid dots
      ctx.fillStyle = 'rgba(28, 26, 23, 0.045)'
      for (let gx = 20; gx < w; gx += 28) {
        for (let gy = 20; gy < h; gy += 28) {
          ctx.fillRect(gx, gy, 1, 1)
        }
      }

      const tier1Alpha = Math.max(0, 1 - cam.blend * 1.35)
      const tier2Alpha = Math.max(0, (cam.blend - 0.25) / 0.75)

      if (!ganglia.length) {
        // Quiet low-data constellation skeleton
        ctx.strokeStyle = SYNAPSE_FAINT
        ctx.lineWidth = 1
        for (let i = 0; i < SKELETON_SLOTS.length; i++) {
          const [ax, ay] = SKELETON_SLOTS[i]
          const [bx, by] = SKELETON_SLOTS[(i + 1) % SKELETON_SLOTS.length]
          ctx.beginPath()
          ctx.moveTo(ax * w, ay * h)
          ctx.quadraticCurveTo(((ax + bx) / 2) * w, ((ay + by) / 2 - 0.05) * h, bx * w, by * h)
          ctx.stroke()
        }
        for (const [nx, ny] of SKELETON_SLOTS) {
          ctx.beginPath()
          ctx.arc(nx * w, ny * h, 5, 0, Math.PI * 2)
          ctx.fillStyle = PAPER_BG
          ctx.fill()
          ctx.strokeStyle = 'rgba(138, 131, 119, 0.35)'
          ctx.lineWidth = 1.2
          ctx.stroke()
        }
        hitTargetsRef.current = { ganglia: [], neurons: [] }
      } else {
        // Tier 1 — Overview (Topic Ganglia)
        if (tier1Alpha > 0.01) {
          ctx.save()
          ctx.globalAlpha = tier1Alpha
          const zoom = 1 + cam.blend * 0.85
          const fx = cam.focusX * w
          const fy = cam.focusY * h
          ctx.translate(w / 2, h / 2)
          ctx.scale(zoom, zoom)
          ctx.translate(-w / 2 - (fx - w / 2) * cam.blend, -h / 2 - (fy - h / 2) * cam.blend)

          // Curved neural synapses
          for (const edge of edges) {
            const ga = ganglia[edge.a]
            const gb = ganglia[edge.b]
            const ax = ga.nx * w
            const ay = ga.ny * h
            const bx = gb.nx * w
            const by = gb.ny * h
            const mx = (ax + bx) / 2 + (by - ay) * 0.08
            const my = (ay + by) / 2 - (bx - ax) * 0.08
            ctx.beginPath()
            ctx.moveTo(ax, ay)
            ctx.quadraticCurveTo(mx, my, bx, by)
            ctx.strokeStyle = edge.strong ? 'rgba(166, 95, 80, 0.28)' : SYNAPSE
            ctx.lineWidth = edge.strong ? 1.35 : 0.95
            ctx.stroke()
          }

          const hits = []
          for (const g of ganglia) {
            const x = g.nx * w
            const y = g.ny * h
            hits.push({ topic: g.topic, x, y, r: Math.max(26, g.radius + 10) })

            if (g.dueCount > 0) {
              ctx.beginPath()
              ctx.arc(x, y, g.radius + 4 + pulse * 4, 0, Math.PI * 2)
              ctx.strokeStyle = `rgba(166, 95, 80, ${0.14 + pulse * 0.18})`
              ctx.lineWidth = 1.2
              ctx.stroke()
            }

            // Outer translucent halo scaled by masteredRatio
            if (g.masteredRatio > 0) {
              ctx.beginPath()
              ctx.arc(x, y, g.radius + 3, 0, Math.PI * 2)
              ctx.fillStyle = `rgba(166, 95, 80, ${0.08 + g.masteredRatio * 0.16})`
              ctx.fill()
            }

            // Ganglion body
            ctx.beginPath()
            ctx.arc(x, y, g.radius, 0, Math.PI * 2)
            ctx.fillStyle = PAPER_BG
            ctx.fill()
            ctx.strokeStyle = g.masteredRatio >= 0.5 ? ACCENT : INK_MUTED
            ctx.lineWidth = 1.4
            ctx.stroke()

            // Inner terracotta core
            const coreR = Math.max(3.5, g.radius * (0.28 + g.masteredRatio * 0.55))
            ctx.beginPath()
            ctx.arc(x, y, coreR, 0, Math.PI * 2)
            ctx.fillStyle = g.masteredCount > 0 ? ACCENT : 'rgba(138, 131, 119, 0.45)'
            ctx.fill()

            // Topic label
            ctx.font = '600 11px "Libre Franklin", system-ui, sans-serif'
            ctx.fillStyle = INK_PRIMARY
            ctx.textAlign = 'center'
            ctx.textBaseline = 'top'
            ctx.fillText(shortenLabel(g.topic, 14), x, y + g.radius + 5)

            ctx.font = '500 10px "Libre Franklin", system-ui, sans-serif'
            ctx.fillStyle = INK_MUTED
            ctx.fillText(`${g.savedCount}`, x, y + g.radius + 18)
          }
          hitTargetsRef.current.ganglia = hits
          ctx.restore()
        }

        // Tier 2 — Zoomed Topic Cluster
        if (activeGanglion && tier2Alpha > 0.01) {
          ctx.save()
          ctx.globalAlpha = tier2Alpha
          const cx = w / 2
          const cy = h / 2
          const neurons = layoutTopicNeurons(activeGanglion.senses, cx, cy, w, h)

          // Spokes from hub to word neurons
          for (const n of neurons) {
            ctx.beginPath()
            ctx.moveTo(cx, cy)
            ctx.lineTo(n.x, n.y)
            ctx.strokeStyle = n.mastered ? 'rgba(166, 95, 80, 0.28)' : SYNAPSE
            ctx.lineWidth = 1
            ctx.stroke()
          }

          // Central topic hub
          ctx.beginPath()
          ctx.arc(cx, cy, 20, 0, Math.PI * 2)
          ctx.fillStyle = PAPER_BG
          ctx.fill()
          ctx.strokeStyle = ACCENT
          ctx.lineWidth = 1.5
          ctx.stroke()

          ctx.font = '600 11px "Libre Franklin", system-ui, sans-serif'
          ctx.fillStyle = INK_PRIMARY
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          ctx.fillText(shortenLabel(activeGanglion.topic, 10), cx, cy)

          const neuronHits = []
          for (const n of neurons) {
            const isSel = selectedSense && selectedSense.id === n.sense.id
            neuronHits.push({ sense: n.sense, x: n.x, y: n.y, r: 22 })

            if (n.due) {
              ctx.beginPath()
              ctx.arc(n.x, n.y, n.r + 3 + pulse * 3, 0, Math.PI * 2)
              ctx.strokeStyle = `rgba(166, 95, 80, ${0.18 + pulse * 0.22})`
              ctx.lineWidth = 1.2
              ctx.stroke()
            }

            ctx.beginPath()
            ctx.arc(n.x, n.y, isSel ? n.r + 2 : n.r, 0, Math.PI * 2)
            if (n.mastered) {
              ctx.fillStyle = ACCENT
              ctx.fill()
              ctx.strokeStyle = INK_PRIMARY
              ctx.lineWidth = isSel ? 1.8 : 0.9
              ctx.stroke()
            } else {
              ctx.fillStyle = PAPER_BG
              ctx.fill()
              ctx.strokeStyle = isSel ? ACCENT : INK_SECONDARY
              ctx.lineWidth = isSel ? 2 : 1.4
              ctx.stroke()
            }

            ctx.font = `${isSel ? '700' : '500'} 10.5px "Libre Franklin", system-ui, sans-serif`
            ctx.fillStyle = isSel ? ACCENT : INK_PRIMARY
            ctx.textAlign = 'center'
            ctx.textBaseline = 'top'
            ctx.fillText(shortenLabel(n.sense.displayWord || n.sense.word, 12), n.x, n.y + n.r + 4)
          }
          hitTargetsRef.current.neurons = neuronHits
          ctx.restore()
        } else {
          hitTargetsRef.current.neurons = []
        }
      }

      ctx.restore()

      const hasPulse = !reducedMotion && (
        ganglia.some(g => g.dueCount > 0) || Math.abs(cam.targetBlend - cam.blend) > 0.004
      )
      if (hasPulse) {
        rafId = requestAnimationFrame(draw)
      }
    }

    rafId = requestAnimationFrame(draw)
    return () => {
      running = false
      cancelAnimationFrame(rafId)
    }
  }, [size, ganglia, edges, activeGanglion, selectedSense])

  const handleCanvasClick = event => {
    const canvas = canvasRef.current
    if (!canvas) return
    const rect = canvas.getBoundingClientRect()
    const x = event.clientX - rect.left
    const y = event.clientY - rect.top

    if (activeGanglion) {
      let best = null
      let bestDist = Infinity
      for (const hit of hitTargetsRef.current.neurons) {
        const d = Math.hypot(x - hit.x, y - hit.y)
        if (d <= hit.r && d < bestDist) {
          best = hit
          bestDist = d
        }
      }
      if (best) {
        setSelectedSense(best.sense)
      } else {
        setSelectedSense(null)
      }
      return
    }

    let best = null
    let bestDist = Infinity
    for (const hit of hitTargetsRef.current.ganglia) {
      const d = Math.hypot(x - hit.x, y - hit.y)
      if (d <= hit.r && d < bestDist) {
        best = hit
        bestDist = d
      }
    }
    if (best) {
      setActiveTopic(best.topic)
      setSelectedSense(null)
    }
  }

  const selectedStatus = selectedSense
    ? isSenseCefrMastered(selectedSense)
      ? 'Mastered'
      : isSenseDue(selectedSense)
        ? 'Due for review'
        : 'Learning'
    : ''

  return (
    <div className="neural-atlas">
      <div className="neural-atlas-bar">
        {activeGanglion ? (
          <button
            type="button"
            className="neural-back-btn"
            onClick={() => { setActiveTopic(null); setSelectedSense(null) }}
          >
            ← All topics
          </button>
        ) : (
          <span className="neural-atlas-hint">
            {ganglia.length ? 'Tap a topic cluster to zoom in' : 'Constellation awaits your first saved words'}
          </span>
        )}
        <span className="neural-atlas-legend" aria-hidden="true">
          <span className="neural-dot neural-dot--mastered" /> Mastered
          <span className="neural-dot neural-dot--learning" /> Learning
        </span>
      </div>

      <div ref={wrapRef} className="neural-canvas-frame">
        <canvas
          ref={canvasRef}
          className="neural-canvas"
          style={{ width: `${size.width}px`, height: `${size.height}px` }}
          onClick={handleCanvasClick}
          role="img"
          aria-label={
            activeGanglion
              ? `Neural vocabulary cluster for ${activeGanglion.topic} with ${activeGanglion.savedCount} saved words`
              : `Neural vocabulary atlas across ${ganglia.length} topics`
          }
        />
      </div>

      {lowData && (
        <p className="neural-low-note">
          {senses.length === 0
            ? 'Save words while reading to illuminate topic clusters and track mastery.'
            : `${senses.length} ${senses.length === 1 ? 'word' : 'words'} mapped so far — save a few more across stories to grow your constellation.`}
        </p>
      )}

      {!activeGanglion && ganglia.length > 0 && (
        <div className="neural-topic-chips" role="group" aria-label="Zoom into topic cluster">
          {ganglia.map(g => (
            <button
              key={g.topic}
              type="button"
              className="vocab-chip"
              onClick={() => { setActiveTopic(g.topic); setSelectedSense(null) }}
            >
              {g.topic} ({g.savedCount})
            </button>
          ))}
        </div>
      )}

      {selectedSense && (
        <div className="neural-inspect-card" role="region" aria-label={`Word details for ${selectedSense.word}`}>
          <div className="neural-inspect-head">
            <div className="neural-inspect-title-row">
              <strong className="neural-inspect-word">{selectedSense.displayWord || selectedSense.word}</strong>
              {selectedSense.ipa && <span className="neural-inspect-ipa">{selectedSense.ipa}</span>}
              {selectedSense.cefr && <span className="dict-sense-cefr">{selectedSense.cefr}</span>}
            </div>
            <span className="neural-inspect-status">{selectedStatus}</span>
          </div>
          {selectedSense.definition && <p className="neural-inspect-def">{selectedSense.definition}</p>}
          <div className="neural-inspect-actions">
            {onReviewWord && (
              <button
                type="button"
                className="profile-action-btn"
                onClick={() => onReviewWord(selectedSense)}
              >
                Review now →
              </button>
            )}
            {(selectedSense.storyId || selectedSense.articleTitle) && onOpenStory && (
              <button
                type="button"
                className="profile-archive-unread"
                onClick={() => onOpenStory(selectedSense.storyId, selectedSense.articleTitle)}
              >
                Open story
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
