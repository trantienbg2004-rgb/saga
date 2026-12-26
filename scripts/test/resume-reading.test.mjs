import test from 'node:test'
import assert from 'node:assert/strict'
import { clearResume, loadResume, trackResume } from '../../src/lib/resumeReading.js'

const memory = () => {
  const map = new Map()
  return { getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: k => map.delete(k), map }
}

test('a half-read story is remembered, kept while skimming first pages, and dropped once finished', () => {
  const s = memory()
  trackResume(s, { id: 'a', title: 'A', page: 0, pageCount: 6 })
  assert.equal(loadResume(s), null)
  trackResume(s, { id: 'a', title: 'A', page: 2, pageCount: 6 })
  trackResume(s, { id: 'b', title: 'B', page: 0, pageCount: 6 })
  assert.deepEqual(loadResume(s), { id: 'a', title: 'A', page: 2 })
  trackResume(s, { id: 'b', title: 'B', page: 5, pageCount: 6 })
  assert.equal(loadResume(s).id, 'a', 'finishing another story keeps the half-read one')
  trackResume(s, { id: 'a', title: 'A', page: 5, pageCount: 6 })
  assert.equal(loadResume(s), null)
})

test('damaged or blocked storage never breaks the reader', () => {
  const s = memory()
  for (const bad of ['{', '1', '{"id":"a"}', '{"id":"a","title":"A","page":"x"}']) {
    s.map.set('saga_resume_reading_v1', bad)
    assert.equal(loadResume(s), null)
  }
  const blocked = { getItem() { throw Error('no') }, setItem() { throw Error('no') }, removeItem() { throw Error('no') } }
  trackResume(blocked, { id: 'a', title: 'A', page: 1, pageCount: 6 })
  clearResume(blocked)
  assert.equal(loadResume(null), null)
})
