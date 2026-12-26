import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildBucketPassRates,
  evaluateCandidatePrecheck,
  isBlockedPrecheckImageName,
  isUsableImageInfo,
  probePendingCandidatesBatch,
  scoreAndOrderTopicBucket,
} from '../wiki/precheckAndScore.mjs'

test('Phase 2: isBlockedPrecheckImageName & isUsableImageInfo filter SVG/maps/logos/small images', () => {
  assert.equal(isBlockedPrecheckImageName('File:Flag_of_Poland.svg'), true)
  assert.equal(isBlockedPrecheckImageName('File:Locator_map_of_Bydgoszcz.png'), true)
  assert.equal(isBlockedPrecheckImageName('File:Wikimedia-logo.png'), true)
  assert.equal(isBlockedPrecheckImageName('File:Athena_Parthenos_Altemps.jpg'), false)

  assert.equal(isUsableImageInfo({ mime: 'image/svg+xml', width: 1000, height: 1000 }), false)
  assert.equal(isUsableImageInfo({ mime: 'image/jpeg', width: 400, height: 300 }), false)
  assert.equal(isUsableImageInfo({ mime: 'image/jpeg', width: 1200, height: 800 }), true)
})

test('Phase 2: probePendingCandidatesBatch populates srcChars/usableImgCount/isDisambigOrStub in <=50 batches', async () => {
  const items = [
    { title: 'Good Article', topic: 'Culture', status: 'pending' },
    { title: 'Short Stub', topic: 'Culture', status: 'pending' },
    { title: 'Tiny Disambig (disambiguation)', topic: 'Culture', status: 'pending' },
  ]
  const urls = []
  const mockFetch = async (url) => {
    urls.push(String(url))
    if (String(url).includes('prop=info|images')) {
      return {
        ok: true,
        json: async () => ({
          query: {
            pages: [
              { title: 'Good Article', length: 18500, categories: [], images: Array.from({ length: 6 }, (_, i) => ({ title: `File:Photo_${i}.jpg` })) },
              { title: 'Short Stub', length: 600, categories: [{ title: 'Category:Stub articles' }], images: [] },
              { title: 'Tiny Disambig (disambiguation)', length: 2200, pageprops: { disambiguation: '' }, images: [] },
            ],
          },
        }),
      }
    }
    return {
      ok: true,
      json: async () => ({
        query: {
          pages: Array.from({ length: 6 }, (_, i) => ({
            title: `File:Photo_${i}.jpg`,
            imageinfo: [{ mime: 'image/jpeg', width: 1024, height: 768 }],
          })),
        },
      }),
    }
  }

  const res = await probePendingCandidatesBatch(items, { fetchImpl: mockFetch, spacingMs: 0 })
  assert.equal(res.probed, 3)
  assert.equal(urls.length, 2)
  assert.ok(urls.every(u => u.includes('maxlag=5')))
  assert.equal(items[0].srcChars, 18500)
  assert.equal(items[0].usableImgCount, 6)
  assert.equal(items[0].status, 'pending')

  assert.equal(evaluateCandidatePrecheck(items[0]).ok, true)
  assert.equal(evaluateCandidatePrecheck(items[1]).ok, false)
  assert.equal(evaluateCandidatePrecheck(items[2]).ok, false)
  assert.equal(evaluateCandidatePrecheck({ title: 'LowImg', srcChars: 9000, usableImgCount: 3 }).ok, true)
  assert.equal(evaluateCandidatePrecheck({ title: 'LowImg', srcChars: 9000, usableImgCount: 3 }, { requireImages: true }).ok, false)
})

test('Phase 2: scoreAndOrderTopicBucket uses Laplace smoothing + 15% exploration slots', () => {
  const bucketRates = buildBucketPassRates([
    { outcome: 'published', srcChars: 12000, usableImgCount: 8 },
    { outcome: 'published', srcChars: 12000, usableImgCount: 8 },
    { outcome: 'skipped_quality', srcChars: 25000, usableImgCount: 5 },
    { outcome: 'skipped_quality', srcChars: 25000, usableImgCount: 5 },
  ])
  assert.equal(bucketRates.sampleSize, 4)

  const candidates = [
    { title: 'LowRate', srcChars: 25000, usableImgCount: 5 },
    { title: 'HighRate', srcChars: 12000, usableImgCount: 8 },
    { title: 'MidA', srcChars: 15000, usableImgCount: 6 },
    { title: 'MidB', srcChars: 15000, usableImgCount: 6 },
    { title: 'MidC', srcChars: 15000, usableImgCount: 6 },
    { title: 'MidD', srcChars: 15000, usableImgCount: 6 },
    { title: 'MidE', srcChars: 15000, usableImgCount: 6 },
  ]
  const ordered = scoreAndOrderTopicBucket(candidates, { bucketRates, explorationRate: 0.15 })
  assert.equal(ordered[0].title, 'HighRate')
  assert.equal(ordered[6].title, 'LowRate') // 7th slot (~15%) reserved for exploration
})

test('between topics of equal quality the one more people look up is written first', () => {
  const row = (title, views) => ({ title, views, srcChars: 15000, usableImgCount: 6 })
  assert.deepEqual(scoreAndOrderTopicBucket([row('Louroux Priory', 1), row('No data'), row('Chess', 5717), row('Coin', 400)]).map(i => i.title), ['Chess', 'Coin', 'Louroux Priory', 'No data'])
})

test('throttled imageinfo is not cached as zero usable photos', async () => {
  const item = { title: 'Example', status: 'pending' }
  const fetchImpl = async url => url.includes('prop=imageinfo')
    ? { status: 429, headers: { get: () => '120' } }
    : { ok: true, json: async () => ({ query: { pages: [{ title: item.title, length: 9000, images: [{ title: 'File:Beach.jpg' }] }] } }) }
  await assert.rejects(probePendingCandidatesBatch([item], { fetchImpl }), { retryAfterMs: 120000 })
  assert.equal(item.usableImgCount, undefined)
})

test('photo counts follow MediaWiki continuation, so later titles in a batch are not counted as empty', async () => {
  const files = Array.from({ length: 6 }, (_, i) => ({ title: `File:Harbour view ${i}.jpg` }))
  const fetchImpl = async url => {
    const u = new URL(url)
    const body = u.searchParams.get('prop') === 'imageinfo'
      ? { query: { pages: u.searchParams.get('titles').split('|').map(title => ({ title, imageinfo: [{ mime: 'image/jpeg', width: 1200, height: 800 }] })) } }
      : u.searchParams.has('imcontinue')
        ? { query: { pages: [{ title: 'Beta', images: files.slice(2) }] } }
        : { continue: { imcontinue: '2|x', continue: '||' }, query: { pages: [{ title: 'Alpha', length: 9000, images: [] }, { title: 'Beta', length: 9000, images: files.slice(0, 2) }] } }
    return { ok: true, status: 200, headers: new Headers(), json: async () => body }
  }
  const items = ['Alpha', 'Beta'].map(title => ({ title, status: 'pending' }))
  await probePendingCandidatesBatch(items, { fetchImpl, spacingMs: 0 })
  assert.deepEqual(items.map(i => i.usableImgCount), [0, 6])
})
