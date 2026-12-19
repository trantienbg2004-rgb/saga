import test from 'node:test'
import assert from 'node:assert/strict'
import { buildRoundRobinOrder, deferFailedCandidate } from '../publish_wiki_batch.mjs'
import { filterPhotosWithVision } from '../wiki/batch-media.mjs'

const NOW = Date.parse('2026-12-19T00:00:00Z')
const titles = (items, nowMs) => buildRoundRobinOrder(items, { nowMs }).map(i => i.title)

test('a failed candidate waits, then becomes eligible again', () => {
  const bad = { title: 'Niobium', topic: 'History & Geography', status: 'pending', readinessScore: 75 }
  const good = { title: 'Silk Road', topic: 'History & Geography', status: 'pending', readinessScore: 10 }
  deferFailedCandidate(bad, 'Incomplete Wiki story', NOW)
  assert.equal(bad.status, 'pending')
  assert.equal(bad.lastError, 'Incomplete Wiki story')
  assert.deepEqual(titles([bad, good], NOW), ['Silk Road'])
  assert.ok(titles([bad, good], NOW + 7 * 3600_000).includes('Niobium'))
})

test('repeated failures back off further, up to one week', () => {
  const item = { title: 'Pet' }
  const waits = []
  for (let i = 0; i < 6; i++) waits.push((Date.parse(deferFailedCandidate(item, 'x', NOW).retryAfter) - NOW) / 3600_000)
  assert.deepEqual(waits, [6, 24, 72, 168, 168, 168])
})

const photo = { imageId: 'IMG_0', fileTitle: 'File:A.jpg', url: 'https://upload.wikimedia.org/a.jpg', mime: 'image/jpeg' }
const bytes = async () => new Response(Buffer.from([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/jpeg' } })

test('images are never accepted when the image check fails', async () => {
  const down = Object.assign(new Error('HTTP 503'), { kind: 'unavailable' })
  await assert.rejects(() => filterPhotosWithVision([photo], { fetchImpl: bytes, callVision: async () => { throw down } }), e => e === down)
  await assert.rejects(() => filterPhotosWithVision([photo], { fetchImpl: async () => new Response('', { status: 500 }), callVision: async () => ({ decisions: [] }) }), e => e.kind === 'unavailable')
})
