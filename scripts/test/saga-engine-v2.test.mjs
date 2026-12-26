import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createHash } from 'node:crypto'

import {
  buildBalancedQueue,
  computeCandidateReadinessScore,
  countLikelyPhotoFiles,
  isSkippedTitle,
} from '../build_wiki_queue.mjs'
import { createEngineCache } from '../wiki/engineCache.mjs'
import {
  OPEN_KNOWLEDGE_SOURCES,
  fetchOpenSourceArticle,
  fetchOpenSourceCandidates,
  parseOpenSourceArticleHtml,
  probeImageDimensionsFromBuffer,
  verifyOpenSourcePhotoDimensions,
} from '../wiki/openSources.mjs'
import { createCountingFetch, verifyFreeTierRoutes } from '../benchmark_engine_v2.mjs'
import {
  appendWikiStories,
  canonicalStoryKey,
  makeWikiStory,
  readWikiCatalog,
  validateWikiStory,
} from '../wiki/catalog.mjs'
import { isApprovedPhotoOrigin, validateStoryContract } from '../lib/storyContract.mjs'
import { runPrebuildCleanAndGuard } from '../prebuild-clean-public.mjs'
import { analyzeRgbaPixels, inspectImageUrlPixels } from '../lib/pixelDiagramDetector.mjs'
import {
  assignFixedCardPhotos,
  collectTwoTierArticlePhotos,
  filterPhotosWithVision,
  preselectCardPhotos,
} from '../wiki/batch-media.mjs'
import { isPreparedPacketFresh, runPreparePool } from '../wiki/preparePool.mjs'
import {
  buildMicroGlossaryDeltaPrompt,
  cacheValidatedGlossaryEntries,
  hydrateGlossaryDeterministic,
} from '../wiki/glossaryHydrator.mjs'
import {
  DEFAULT_CEFR_REVIEW_FALLBACK_MODELS,
  DEFAULT_CEFR_REVIEW_MODEL,
  DEFAULT_GEMINI_FALLBACK_MODELS,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_VISION_FALLBACK_MODELS,
  DEFAULT_VISION_MODEL,
  applyPagePatchRepair,
  buildPagePatchRepairPrompt,
  buildCombinedPagePatchRepairPrompt,
  buildSingleLevelPrompt,
  optimizeThreeStepAltTexts,
  validateDraftReaderContract,
  readerWordBudgetGuidance,
  selectLocalPatchChoices,
  nearLexicalPatchTargets,
  planResidualPageChoices,
  generateLoreCardsV2SinglePass,
  identifySingleLevelPatchTargets,
  resolveAutoSchedulePlan,
  runPublishWikiBatch,
} from '../publish_wiki_batch.mjs'
import { assertFreeTierGuard, createLLMRouter } from '../lib/llmRouter.mjs'

const sha256 = text => createHash('sha256').update(String(text || '')).digest('hex')
const LEVELS = ['A1-A2', 'B1-B2', 'C1-C2']

function makeSamplePages(level, { shortP2 = false } = {}) {
  const texts = {
    'A1-A2': [
      'Warm wind moves over the green hills every morning. Farmers watch the bright blue sky early. They plant young rice in the wet soil. Clean water helps the small green plants grow very fast every spring week on the farm.',
      'Small wooden boats carry fresh fruit down the wide river. Children walk along the stone road to school every day. Their teacher opens the old door at eight. Everyone reads a short story before lunch at noon in the hall.',
      'Dark gray clouds gather above the tall mountain ridge now. Cool rain falls across the dry green fields for two hours. The cold water runs into small round pools. Birds sit quietly under the wide green leaves all day long.',
      'At night, families share warm soup near the bright wood fire. People talk about the good harvest from this warm week. Small insects sing outside the open window. Soon the quiet village sleeps safely under bright stars.',
      'Before dawn, fishermen check their wet wooden nets on shore. The morning air feels cool and clean near the wide bay. Bright stars fade slowly above the quiet water. Two small boats push off into the morning light now.',
    ],
    'B1-B2': [
      'Seasonal winds carry warm moisture across the central valley every spring while local farmers monitor weather reports before heavy storms arrive in April. Careful timing protects young crops from dangerous river floods each year.',
      'River barges transport harvested grain and structural timber toward coastal markets each morning while skilled engineers inspect stone bridges along the main trade route. Steady maintenance keeps regional trade moving smoothly.',
      'Whenever dense clouds gather around the northern mountain ridge, sudden afternoon rainfall cools the dry plains and quickly refills underground stone reservoirs beneath farms. Nearby towns rely on this steady water supply.',
      'During evening meetings, community leaders compare seasonal water measurements and adjust local irrigation rules so downstream villages retain steady reserves throughout dry months. Fair rules prevent local conflict every year.',
      'Before sunrise, coastal crews repair weathered fishing boats along the harbor wall while workers inspect thick ropes and painted hulls under bright work lamps. They track shifting tides carefully across the sheltered bay.',
    ],
    'C1-C2': [
      'Seasonal atmospheric currents transport substantial oceanic moisture across the inland basin each spring. Consequently, agricultural planners calibrate planting schedules weeks before intense monsoon systems arrive across coastal plains.',
      'Commercial barges convey harvested grain and structural timber toward busy coastal distribution hubs daily. Meanwhile, civil engineers routinely inspect masonry stone bridges erected during earlier industrial periods for safety.',
      'Whenever dense cloud formations accumulate along the northern ridge, afternoon rainfall replenishes subterranean aquifers rapidly. Furthermore, cooler coastal air moderates surface evaporation across arid farmland throughout summer.',
      'During evening consultations, regional administrators evaluate detailed hydrological measurements and adjust allocation rules. Therefore, downstream settlements retain reliable water reserves throughout dry seasons without shortage.',
      'Before daybreak, maritime crews refurbish weathered timber vessels along the outer stone breakwater. Observers simultaneously document subtle tidal anomalies across the sheltered estuary prior to scheduled vessel departure.',
    ],
  }
  const caps = ['Morning mist over green valley', 'Wooden river boats at sunrise', 'Mountain rain clouds gathering', 'Evening village water meeting', 'Coastal harbor before dawn']
  return texts[level].map((t, idx) => ({
    text: (shortP2 && level === 'A1-A2' && idx === 1) ? 'Boats carry fruit on the river.' : t,
    caption: caps[idx],
    imageId: `IMG_${idx}`,
    evidenceIds: [`P${(idx % 3) + 1}`],
  }))
}

function makeSamplePhotos(count = 5, originType = 'wikipedia-embedded') {
  return Array.from({ length: count }, (_, i) => {
    const isNasa = originType === 'nasa-public-domain'
    const url = isNasa
      ? `https://eoimages.gsfc.nasa.gov/images/sample_${i}.jpg`
      : `https://upload.wikimedia.org/wikipedia/commons/sample_${i}.jpg`
    const pageUrl = isNasa
      ? `https://science.nasa.gov/earth/sample-${i}`
      : `https://commons.wikimedia.org/wiki/File:Sample_Photo_${i}.jpg`
    return {
      imageId: `IMG_${i}`,
      url,
      fileTitle: isNasa ? `nasa-earth:photo_${i}` : `File:Sample_Photo_${i}.jpg`,
      caption: `Sample landscape photo ${i + 1}`,
      wikiCaption: `Sample landscape photo ${i + 1}`,
      sectionIndex: i === 0 ? 0 : i,
      sectionHeading: i === 0 ? 'Lead' : `Section ${i}`,
      mime: 'image/jpeg',
      width: 960,
      height: 640,
      originType,
      provenance: {
        credit: isNasa ? 'NASA Earth Observatory (Public Domain)' : 'Wikimedia Contributor',
        license: isNasa ? 'Public Domain (US Government)' : 'CC BY-SA 4.0',
        licenseUrl: isNasa ? 'https://creativecommons.org/publicdomain/mark/1.0/' : 'https://creativecommons.org/licenses/by-sa/4.0/',
        imagePageUrl: pageUrl,
        sourceImageUrl: isNasa ? 'https://science.nasa.gov/earth/test-mission' : 'https://en.wikipedia.org/wiki/Sample_Topic',
        sourceRevisionUrl: isNasa ? 'https://science.nasa.gov/earth/test-mission' : 'https://en.wikipedia.org/w/index.php?oldid=9001',
        originType,
      },
    }
  })
}

function makeSampleGlossary() {
  return [
    { surface: 'hydrological', lemma: 'hydrological', type: 'word', pos: 'adj', ipa: '/ˌhaɪdrəˈlɒdʒɪkəl/', vi_context: 'thủy văn', en_def: 'About water on Earth.', cefr: 'C1' },
    { surface: 'subterranean', lemma: 'subterranean', type: 'word', pos: 'adj', ipa: '/ˌsʌbtəˈreɪniən/', vi_context: 'dưới lòng đất', en_def: 'Under the ground.', cefr: 'C1' },
    { surface: 'aquifers', lemma: 'aquifer', type: 'word', pos: 'noun', ipa: '/ˈækwɪfər/', vi_context: 'tầng chứa nước', en_def: 'Rock under the ground that holds water.', cefr: 'C1' },
    { surface: 'calibrate', lemma: 'calibrate', type: 'word', pos: 'verb', ipa: '/ˈkælɪbreɪt/', vi_context: 'hiệu chỉnh', en_def: 'To measure and set a tool or plan carefully.', cefr: 'C1' },
    { surface: 'recalibrate', lemma: 'recalibrate', type: 'word', pos: 'verb', ipa: '/riːˈkælɪbreɪt/', vi_context: 'hiệu chỉnh lại', en_def: 'To change and set again.', cefr: 'C1' },
    { surface: 'estuary', lemma: 'estuary', type: 'word', pos: 'noun', ipa: '/ˈestʃueri/', vi_context: 'cửa sông', en_def: 'Where a river meets the sea.', cefr: 'C1' },
    { surface: 'breakwater', lemma: 'breakwater', type: 'word', pos: 'noun', ipa: '/ˈbreɪkwɔːtər/', vi_context: 'đê chắn sóng', en_def: 'A strong wall in water near land.', cefr: 'C1' },
    { surface: 'refurbish', lemma: 'refurbish', type: 'word', pos: 'verb', ipa: '/ˌriːˈfɜːbɪʃ/', vi_context: 'tân trang', en_def: 'To clean and fix old things.', cefr: 'C1' },
    { surface: 'convective', lemma: 'convective', type: 'word', pos: 'adj', ipa: '/kənˈvektɪv/', vi_context: 'đối lưu', en_def: 'Moving heat up through air.', cefr: 'C2' },
    { surface: 'anomalies', lemma: 'anomaly', type: 'word', pos: 'noun', ipa: '/əˈnɒməli/', vi_context: 'sự bất thường', en_def: 'Something not usual or normal.', cefr: 'C1' },
    { surface: 'monsoon', lemma: 'monsoon', type: 'word', pos: 'noun', ipa: '/mɒnˈsuːn/', vi_context: 'gió mùa', en_def: 'A strong season rain wind.', cefr: 'C1' },
    { surface: 'coastal', lemma: 'coastal', type: 'word', pos: 'adj', ipa: '/ˈkəʊstəl/', vi_context: 'ven biển', en_def: 'Near the sea.', cefr: 'B2' },
    { surface: 'reservoirs', lemma: 'reservoir', type: 'word', pos: 'noun', ipa: '/ˈrezəvwɑːr/', vi_context: 'hồ chứa', en_def: 'A large lake made to hold water.', cefr: 'C1' },
    { surface: 'irrigation', lemma: 'irrigation', type: 'word', pos: 'noun', ipa: '/ˌɪrɪˈɡeɪʃən/', vi_context: 'tưới tiêu', en_def: 'Bringing water to dry farm land.', cefr: 'C1' },
    { surface: 'evaporation', lemma: 'evaporation', type: 'word', pos: 'noun', ipa: '/ɪˌvæpəˈreɪʃən/', vi_context: 'sự bay hơi', en_def: 'Water turning into air gas.', cefr: 'C1' },
    { surface: 'daybreak', lemma: 'daybreak', type: 'word', pos: 'noun', ipa: '/ˈdeɪbreɪk/', vi_context: 'bình minh', en_def: 'First light in the morning.', cefr: 'C1' },
    { surface: 'oceanic', lemma: 'oceanic', type: 'word', pos: 'adj', ipa: '/ˌəʊʃiˈænɪk/', vi_context: 'thuộc đại dương', en_def: 'About the big sea.', cefr: 'C1' },
    { surface: 'planners', lemma: 'planner', type: 'word', pos: 'noun', ipa: '/ˈplænər/', vi_context: 'người lập kế hoạch', en_def: 'A person who makes plans.', cefr: 'C1' },
    { surface: 'inland', lemma: 'inland', type: 'word', pos: 'adv', ipa: '/ˈɪnlənd/', vi_context: 'nội địa', en_def: 'Away from the sea.', cefr: 'C1' },
    { surface: 'atmospheric', lemma: 'atmospheric', type: 'word', pos: 'adj', ipa: '/ˌætməsˈferɪk/', vi_context: 'khí quyển', en_def: 'About the air around Earth.', cefr: 'C1' },
    { surface: 'allocation', lemma: 'allocation', type: 'word', pos: 'noun', ipa: '/ˌæləˈkeɪʃən/', vi_context: 'sự phân bổ', en_def: 'Sharing an amount of something.', cefr: 'C1' },
    { surface: 'masonry', lemma: 'masonry', type: 'word', pos: 'noun', ipa: '/ˈmeɪsənri/', vi_context: 'công trình đá', en_def: 'Stone work built by hand.', cefr: 'C1' },
    { surface: 'replenishes', lemma: 'replenish', type: 'word', pos: 'verb', ipa: '/rɪˈplenɪʃ/', vi_context: 'bổ sung lại', en_def: 'To fill something up again.', cefr: 'C1' },
    { surface: 'arid', lemma: 'arid', type: 'word', pos: 'adj', ipa: '/ˈærɪd/', vi_context: 'khô cằn', en_def: 'Very dry with little rain.', cefr: 'C1' },
    { surface: 'maritime', lemma: 'maritime', type: 'word', pos: 'adj', ipa: '/ˈmærɪtaɪm/', vi_context: 'hàng hải', en_def: 'About ships and the sea.', cefr: 'C1' },
    { surface: 'barges', lemma: 'barge', type: 'word', pos: 'noun', ipa: '/bɑːrdʒ/', vi_context: 'sà lan', en_def: 'A long flat boat that carries heavy goods on rivers.', cefr: 'C1' },
    { surface: 'structural', lemma: 'structural', type: 'word', pos: 'adj', ipa: '/ˈstrʌktʃərəl/', vi_context: 'thuộc kết cấu', en_def: 'About the main strong frame of a building.', cefr: 'C1' },
    { surface: 'timber', lemma: 'timber', type: 'word', pos: 'noun', ipa: '/ˈtɪmbər/', vi_context: 'gỗ xây dựng', en_def: 'Large cut wood used for building things.', cefr: 'C1' },
    { surface: 'hubs', lemma: 'hub', type: 'word', pos: 'noun', ipa: '/hʌb/', vi_context: 'trung tâm', en_def: 'A busy center where roads or trade meet.', cefr: 'C1' },
    { surface: 'routinely', lemma: 'routinely', type: 'word', pos: 'adv', ipa: '/ruːˈtiːnli/', vi_context: 'thường xuyên', en_def: 'Done again and again as a normal habit.', cefr: 'C1' },
    { surface: 'consultations', lemma: 'consultation', type: 'word', pos: 'noun', ipa: '/ˌkɒnsəlˈteɪʃən/', vi_context: 'cuộc tham vấn', en_def: 'A meeting to talk and share advice.', cefr: 'C1' },
    { surface: 'administrators', lemma: 'administrator', type: 'word', pos: 'noun', ipa: '/ədˈmɪnɪstreɪtər/', vi_context: 'quản trị viên', en_def: 'A person who runs an office or group.', cefr: 'C1' },
    { surface: 'downstream', lemma: 'downstream', type: 'word', pos: 'adv', ipa: '/ˌdaʊnˈstriːm/', vi_context: 'hạ lưu', en_def: 'Further down a river in the way water moves.', cefr: 'C1' },
    { surface: 'hulls', lemma: 'hull', type: 'word', pos: 'noun', ipa: '/hʌl/', vi_context: 'thân tàu', en_def: 'The main outside body of a boat or ship.', cefr: 'C1' },
    { surface: 'refills', lemma: 'refill', type: 'word', pos: 'verb', ipa: '/ˌriːˈfɪl/', vi_context: 'làm đầy lại', en_def: 'To fill something with water or goods again.', cefr: 'C1' },
  ]
}

test('1. Image-first queue estimation and readiness scoring prioritizes photo-rich candidates', () => {
  const est = countLikelyPhotoFiles([
    { title: 'File:Amazon_basin_logo.svg' },
    { title: 'File:Blank_map_South_America.png' },
    { title: 'File:Amazon_River_sunset.jpg' },
    { title: 'File:Manaus_aerial_view.jpg' },
    { title: 'File:Rainforest_canopy.webp' },
  ])
  assert.equal(est, 3)

  const low = computeCandidateReadinessScore({ embeddedPhotoEstimate: 1, hasLeadImage: false, pageLength: 8000, rankBoost: 10 })
  const high = computeCandidateReadinessScore({ embeddedPhotoEstimate: 7, hasLeadImage: true, pageLength: 28000, rankBoost: 30 })
  assert.ok(high > low)

  const q = buildBalancedQueue({
    incomingCandidates: [
      { title: 'Low Photo Topic', pageId: 11, topic: 'Environment', priority: 1, hasLeadImage: false, embeddedPhotoEstimate: 1, readinessScore: 15 },
      { title: 'High Photo Topic', pageId: 12, topic: 'Environment', priority: 1, hasLeadImage: true, embeddedPhotoEstimate: 8, readinessScore: 85 },
    ],
    targetPerTopic: 10,
  })
  const envPending = q.items.filter(i => i.topic === 'Environment')
  assert.equal(envPending[0].title, 'High Photo Topic')
  assert.equal(envPending[0].embeddedPhotoEstimate, 8)
  assert.equal(envPending[0].readinessScore, 85)
})

test('2. Open-knowledge source adapters reject prose-only mentions, mixed credits, and unverified auto-publish', async () => {
  const nasaCfg = OPEN_KNOWLEDGE_SOURCES.find(s => s.id === 'nasa-earth')
  const validHtml = `<html><head><meta name="author" content="NASA Earth Observatory" /></head><body><main><h1>Glacier Retreat in Patagonia</h1>
    <figure><img src="https://eoimages.gsfc.nasa.gov/images/imagerecords/150000/patagonia.jpg" alt="Patagonia icefield" /><figcaption>NASA Earth Observatory image of Southern Patagonian Ice Field.</figcaption></figure>
    <figure><img src="https://eoimages.gsfc.nasa.gov/images/imagerecords/150000/mixed_esa.jpg" alt="Mixed ESA view" /><figcaption>Satellite view by NASA/ESA Copernicus Sentinel.</figcaption></figure>
    <figure><img src="https://eoimages.gsfc.nasa.gov/images/imagerecords/150000/mixed_partner.jpg" alt="Mixed partner" /><figcaption>Image by NASA and Acme Satellite Corp.</figcaption></figure>
    <p>${'Satellite observations reveal long-term changes across mountain glaciers in southern Patagonia over the past four decades of field measurement. '.repeat(5)}</p>
    <p>${'Researchers track ice thickness and meltwater lakes using optical instruments and radar altimetry aboard multiple Earth observation spacecraft. '.repeat(5)}</p>
    <p>${'Regional weather patterns continue to influence snow accumulation along high-elevation ridges throughout the southern hemisphere winter season. '.repeat(5)}</p>
  </main></body></html>`
  const parsed = parseOpenSourceArticleHtml(validHtml, {
    sourceConfig: nasaCfg,
    url: 'https://science.nasa.gov/earth/earth-observatory/patagonia-glacier',
  })
  assert.equal(parsed.sourceOrigin, 'nasa-earth')
  assert.equal(parsed.pageId, null)
  assert.equal(parsed.sourceRevisionId, null)
  assert.match(parsed.sourceContentHash, /^[a-f0-9]{64}$/)
  assert.match(parsed.textRightsEvidence, /NASA Earth Observatory/)
  // Only the pure NASA-credited figure passes; both mixed-credit figures are rejected per-image
  assert.equal(parsed.preverifiedPhotos.length, 1)
  assert.equal(parsed.preverifiedPhotos[0].originType, 'nasa-public-domain')
  assert.match(parsed.preverifiedPhotos[0].provenance.originalCredit, /NASA Earth Observatory/)
  assert.match(parsed.preverifiedPhotos[0].provenance.imageRightsEvidence, /NASA Earth Observatory/)
  // Never fabricate assumed 960x640 dimensions before real binary probe
  assert.equal(parsed.preverifiedPhotos[0].width, null)
  assert.equal(parsed.preverifiedPhotos[0].height, null)
  assert.equal(parsed.preverifiedPhotos[0].dimensionsVerified, false)

  // False-positive guard: third-party prose that merely MENTIONS NASA/USGS/NOAA without agency authorship metadata MUST fail closed
  const proseMentionOnlyHtml = validHtml
    .replace('<meta name="author" content="NASA Earth Observatory" />', '<meta name="author" content="Jane Doe" />')
    .replace('Satellite observations', 'According to NASA and USGS scientists, satellite observations')
  assert.throws(() => parseOpenSourceArticleHtml(proseMentionOnlyHtml, {
    sourceConfig: nasaCfg,
    url: 'https://science.nasa.gov/earth/earth-observatory/patagonia-glacier',
  }), /missing explicit first-party/)

  // Third-party text rights notice MUST fail closed
  const thirdPartyHtml = validHtml.replace('</main>', '<div class="credits">Text credit: Reuters / Getty Images</div></main>')
  assert.throws(() => parseOpenSourceArticleHtml(thirdPartyHtml, {
    sourceConfig: nasaCfg,
    url: 'https://science.nasa.gov/earth/earth-observatory/patagonia-glacier',
  }), /third-party rights notice/)

  // Unverified adapters stay paused from auto-publish while preserving adapter architecture
  assert.deepEqual(await fetchOpenSourceCandidates({ verifiedOnly: true }), [])
  await assert.rejects(
    () => fetchOpenSourceArticle({ sourceOrigin: 'nasa-earth', sourceUrl: 'https://science.nasa.gov/earth/test' }),
    /paused pending full end-to-end rights verification/
  )

  // Real binary PNG IHDR header probe (1200x800 valid vs 320x200 too small)
  const makePng = (w, h) => {
    const b = Buffer.alloc(24)
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]).copy(b, 0)
    b.writeUInt32BE(13, 8)
    b.write('IHDR', 12, 'ascii')
    b.writeUInt32BE(w, 16)
    b.writeUInt32BE(h, 20)
    return b
  }
  assert.deepEqual(probeImageDimensionsFromBuffer(makePng(1200, 800)), { width: 1200, height: 800, mime: 'image/png' })
  assert.equal(probeImageDimensionsFromBuffer(Buffer.from('not-an-image')), null)

  const probedOk = await verifyOpenSourcePhotoDimensions(parsed.preverifiedPhotos, {
    fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => makePng(1200, 800) }),
  })
  assert.equal(probedOk.length, 1)
  assert.equal(probedOk[0].width, 1200)
  assert.equal(probedOk[0].height, 800)
  assert.equal(probedOk[0].dimensionsVerified, true)

  const probedSmall = await verifyOpenSourcePhotoDimensions(parsed.preverifiedPhotos, {
    fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => makePng(320, 200) }),
  })
  assert.equal(probedSmall.length, 0)
})

test('3. Catalog accepts genuine open-source provenance and rejects spoofed Wikipedia IDs', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-open-cat-'))
  try {
    const photos = makeSamplePhotos(5, 'nasa-public-domain')
    const sourceUrl = 'https://science.nasa.gov/earth/test-mission'
    const sourceContentHash = sha256('NASA test article body')
    const source = {
      pageId: null,
      sourceOrigin: 'nasa-earth',
      sourceId: 'abc123def4567890',
      sourceContentHash,
      sourceVersion: `sha256:${sourceContentHash.slice(0, 12)}`,
      sourceTitle: 'Patagonia Icefield Mission',
      sourceUrl,
      sourceName: 'NASA Earth Observatory',
      publisher: 'NASA Earth Observatory',
      sourceRevisionId: null,
      sourceRevisionUrl: sourceUrl,
      sourceRetrievedAt: '2026-12-13T00:00:00.000Z',
      textLicense: 'Public Domain (US Government)',
      textLicenseUrl: 'https://creativecommons.org/publicdomain/mark/1.0/',
      attribution: 'Adapted from NASA Earth Observatory, US Government Public Domain work.',
    }
    const evidence = [1, 2, 3].map(i => ({ id: `P${i}`, hash: sha256(`Evidence ${i}`), excerpt: `Evidence ${i} excerpt` }))
    const draft = {
      readerLayoutVersion: 4,
      cardFloorVersion: 2,
      editorialProfile: 'lore-cards-v3',
      variants: Object.fromEntries(LEVELS.map(lvl => [lvl, {
        headline: `${lvl} Patagonia Ice Survey`,
        pages: makeSamplePages(lvl).map((p, idx) => ({
          ...p,
          image: photos[idx].url,
          imageWidth: 960,
          imageHeight: 640,
          imageProvenance: {
            ...photos[idx].provenance,
            evidence: {
              sourceId: source.sourceId,
              sourceContentHash: source.sourceContentHash,
              fileTitle: photos[idx].fileTitle,
              pageIndex: idx,
            },
          },
        })),
      }])),
    }
    const story = makeWikiStory({ source, topic: 'Environment', draft, photos, evidence })
    assert.equal(story.id, 'saga-open:nasa-earth:abc123def4567890')
    assert.equal(story.sourcePageId, null)
    assert.equal(validateWikiStory(story).accepted, true)
    assert.equal(validateStoryContract(story, { requirePhotoDimensions: true }).ok, true)
    assert.equal(isApprovedPhotoOrigin(photos[0].url, photos[0].provenance), true)

    // Spoofing Wikipedia pageId/revisionId on an open-source story MUST fail closed
    const spoofed = structuredClone(story)
    spoofed.sourcePageId = 999999
    spoofed.sourceRevisionUrl = 'https://en.wikipedia.org/w/index.php?oldid=12345'
    const spoofGate = validateWikiStory(spoofed)
    assert.equal(spoofGate.accepted, false)
    assert.ok(spoofGate.errors.includes('spoofed-wikipedia-identity'))

    await appendWikiStories(tmpDir, [story])
    const cat = await readWikiCatalog(tmpDir)
    assert.equal(cat.stories.length, 1)
    assert.equal(canonicalStoryKey(cat.stories[0]), 'open:nasa-earth:abc123def4567890')
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('4. EngineCache TTL/persistence, pixel text-scan detector, and Vision buffer reuse + cache', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-cache-'))
  try {
    let now = 1_000_000
    const cache = createEngineCache({ cacheDir: tmpDir, ttlMs: 5000, nowFn: () => now })
    cache.set('glossary', 'estuary', { lemma: 'estuary', en: 'Where a river meets the sea.', vi: 'cửa sông' })
    cache.flush()

    const reloaded = createEngineCache({ cacheDir: tmpDir, ttlMs: 5000, nowFn: () => now })
    assert.equal(reloaded.get('glossary', 'estuary').vi, 'cửa sông')
    now += 6000
    assert.equal(reloaded.get('glossary', 'estuary'), null)

    // Synthetic bright-paper + dark-ink striped scan image -> detected as text document scan
    const w = 64, h = 64
    const rgba = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4
        const ink = (y >= 8 && y < 56 && x >= 8 && x < 56 && y % 3 === 0 && x % 2 === 0)
        const v = ink ? 30 : 235
        rgba[i] = v; rgba[i + 1] = v - 5; rgba[i + 2] = v - 12; rgba[i + 3] = 255
      }
    }
    const pxRes = analyzeRgbaPixels(rgba, w, h)
    assert.equal(pxRes.ok, false)
    assert.match(pxRes.reason, /^pixel:text-document-scan/)

    // Buffer reuse: inspectImageUrlPixels populates bufferCache so filterPhotosWithVision makes 0 duplicate HTTP fetches
    let httpFetches = 0
    const mockPng = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
    const mockFetch = async () => {
      httpFetches++
      return {
        ok: true,
        status: 200,
        headers: new Map([['content-type', 'image/jpeg']]),
        arrayBuffer: async () => mockPng,
      }
    }
    const bufferCache = new Map()
    const photos = makeSamplePhotos(2)
    await inspectImageUrlPixels(photos[0].url, { fetchImpl: mockFetch, bufferCache })
    await inspectImageUrlPixels(photos[1].url, { fetchImpl: mockFetch, bufferCache })
    assert.equal(httpFetches, 2)

    let visionCalls = 0
    const vCache = createEngineCache({ cacheDir: path.join(tmpDir, 'v') })
    const v1 = await filterPhotosWithVision(photos, {
      source: { sourceTitle: 'Sample River' },
      topic: 'Environment',
      fetchImpl: mockFetch,
      bufferCache,
      cache: vCache,
      callVision: async () => {
        visionCalls++
        return {
          decisions: photos.map(p => ({ imageId: p.imageId, keep: true, score: 5, rejectType: 'none', reason: 'clean' })),
        }
      },
    })
    assert.equal(httpFetches, 2, 'Zero duplicate downloads when bufferCache is warm')
    assert.equal(visionCalls, 1)
    assert.equal(v1.photos.length, 2)

    // Repeat with warm vision cache -> 0 Vision calls and 0 downloads
    const v2 = await filterPhotosWithVision(photos, {
      source: { sourceTitle: 'Sample River' },
      topic: 'Environment',
      fetchImpl: mockFetch,
      cache: vCache,
      callVision: async () => {
        visionCalls++
        return { decisions: [] }
      },
    })
    assert.equal(visionCalls, 1)
    assert.equal(v2.photos.length, 2)
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('5. collectTwoTierArticlePhotos stops early without calling Commons/Openverse when Tier 1 suffices', async () => {
  let commonsQueries = 0
  const photos = makeSamplePhotos(7)
  const source = {
    sourceTitle: 'Sample River',
    sourceUrl: 'https://en.wikipedia.org/wiki/Sample_River',
    sourceRevisionUrl: 'https://en.wikipedia.org/w/index.php?oldid=9001',
    sections: photos.map((p, i) => ({
      sectionIndex: i,
      heading: i === 0 ? 'Lead' : `Section ${i}`,
      paragraphs: ['Sample paragraph with enough words to represent a valid section.'],
      embeddedImages: [{ fileTitle: p.fileTitle, caption: p.caption, wikiCaption: p.wikiCaption, alt: p.caption, position: i }],
    })),
    figures: [],
  }
  const fetchImpl = async url => {
    const u = String(url)
    if (u.includes('list=search') || u.includes('api.openverse.org')) commonsQueries++
    return {
      ok: true,
      status: 200,
      json: async () => ({
        query: {
          pages: photos.map(p => ({
            title: p.fileTitle,
            imageinfo: [{
              mime: 'image/jpeg',
              width: 960,
              height: 640,
              thumburl: p.url,
              descriptionurl: p.provenance.imagePageUrl,
              extmetadata: {
                LicenseShortName: { value: 'CC BY-SA 4.0' },
                LicenseUrl: { value: 'https://creativecommons.org/licenses/by-sa/4.0/' },
                Artist: { value: 'Wikimedia Author' },
                ImageDescription: { value: 'Sample river landscape' },
              },
            }],
          })),
        },
      }),
    }
  }
  const res = await collectTwoTierArticlePhotos(source, { fetchImpl, spacingMs: 0, minPhotos: 5, targetPhotos: 7, stopBuffer: 2 })
  assert.equal(res.tier1Count, 7)
  assert.equal(res.tier2Count, 0)
  assert.equal(res.tier3Count, 0)
  assert.equal(commonsQueries, 0)
})

test('6. Decoupled preparePool populates ready pool with 0 AI calls and filters low-photo items', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-prep-'))
  try {
    const queueFile = path.join(tmpDir, 'queue.json')
    const poolFile = path.join(tmpDir, 'prepared_pool.json')
    await fs.writeFile(queueFile, JSON.stringify({
      version: 1,
      items: [
        { title: 'Low Photo Article', pageId: 101, topic: 'History & Geography', status: 'pending', readinessScore: 10 },
        { title: 'Rich Photo Article', pageId: 102, topic: 'Environment', status: 'pending', readinessScore: 90 },
      ],
    }))
    const photos = makeSamplePhotos(8)
    const fetchPageImpl = async title => {
      const isRich = title === 'Rich Photo Article'
      const usePhotos = isRich ? photos : photos.slice(0, 5)
      return {
        pageId: isRich ? 102 : 101,
        sourceTitle: title,
        sourceUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`,
        sourceRevisionId: 5001,
        sourceRevisionUrl: 'https://en.wikipedia.org/w/index.php?oldid=5001',
        sourceRetrievedAt: '2026-12-13T00:00:00.000Z',
        textLicense: 'CC BY-SA 4.0',
        textLicenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
        sections: [
          {
            sectionIndex: 0,
            heading: 'Lead',
            paragraphs: [
              'Warm atmospheric currents move moisture across the wide river basin during early spring while researchers inspect coastal monitoring stations along the bay. '.repeat(5),
              'Regional engineers record seasonal water levels across dozens of reservoirs and maintain historic stone canals built along the valley floor. '.repeat(5),
              'Community planners review weekly measurements from mountain stations and prepare seasonal irrigation schedules before dry weather arrives. '.repeat(5),
            ],
            embeddedImages: usePhotos.map((p, i) => ({ fileTitle: p.fileTitle, caption: p.caption, wikiCaption: p.wikiCaption, alt: p.caption, position: i })),
          },
        ],
        figures: [],
        paragraphs: [],
        wordCount: 300,
      }
    }
    const fetchImpl = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        query: {
          pages: photos.map(p => ({
            title: p.fileTitle,
            imageinfo: [{
              mime: 'image/jpeg',
              width: 960,
              height: 640,
              thumburl: p.url,
              descriptionurl: p.provenance.imagePageUrl,
              extmetadata: {
                LicenseShortName: { value: 'CC BY-SA 4.0' },
                LicenseUrl: { value: 'https://creativecommons.org/licenses/by-sa/4.0/' },
                Artist: { value: 'Wikimedia Author' },
                ImageDescription: { value: 'Sample photo' },
              },
            }],
          })),
        },
      }),
    })

    const res = await runPreparePool({
      root: tmpDir,
      queueFile,
      poolFile,
      targetReady: 5,
      maxScan: 10,
      fetchImpl,
      fetchPageImpl,
      cache: createEngineCache({ cacheDir: path.join(tmpDir, 'cache') }),
      skipPixel: true,
    })
    assert.equal(res.ready, 1)
    assert.equal(res.skippedNoImage, 1)
    assert.equal(isPreparedPacketFresh({ evidenceRules: 'story-1', preparedAt: new Date().toISOString() }), true)
    assert.equal(isPreparedPacketFresh({ evidenceRules: 'story-1', preparedAt: new Date(Date.now() - 10 * 86400_000).toISOString() }), false)
    assert.equal(isPreparedPacketFresh({ preparedAt: new Date().toISOString() }), false)
    const updatedQ = JSON.parse(await fs.readFile(queueFile, 'utf8'))
    assert.equal(updatedQ.items.find(i => i.pageId === 101).status, 'skipped_no_lead_image')
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('7. Deterministic Glossary Hydrator enforces contextual sense matching for cache and dictionary', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-hyd-'))
  try {
    const cache = createEngineCache({ cacheDir: tmpDir })
    const variants = Object.fromEntries(LEVELS.map(lvl => [lvl, { headline: `${lvl} River Story`, pages: makeSamplePages(lvl) }]))

    cacheValidatedGlossaryEntries({
      aquifer: { lemma: 'aquifer', ipa: '/ˈækwɪfər/', pos: 'noun', cefr: 'C1', en: 'Rock under the ground that holds water.', vi: 'tầng chứa nước' },
      // Wrong-domain cached sense for a word appearing in our river story ("estuary"): must NOT be reused!
      estuary: { lemma: 'estuary', ipa: '/ˈestʃueri/', pos: 'noun', cefr: 'C1', en: 'A musical drum played in a concert.', vi: 'trống nhạc' },
    }, { sourceTitle: 'River Hydrology', variants, cache })
    // Overwrite estuary contextTerms to simulate cache from a completely unrelated music article
    cache.set('glossary', 'estuary', {
      lemma: 'estuary',
      ipa: '/ˈestʃueri/',
      pos: 'noun',
      cefr: 'C1',
      en: 'A musical drum played in a concert.',
      vi: 'trống nhạc',
      monosemous: false,
      contextTerms: ['music', 'concert', 'drum', 'orchestra'],
    })

    const res = await hydrateGlossaryDeterministic({
      variants,
      sourceTitle: 'River Hydrology',
      existingGlossary: {},
      cache,
    })
    assert.ok(res.hydratedFromCache >= 1)
    assert.ok(res.glossary.aquifer, 'Matching hydrology sense should hydrate from cache')
    assert.notEqual(res.glossary.estuary?.en, 'A musical drum played in a concert.', 'Off-context cached sense must be rejected')
    const micro = buildMicroGlossaryDeltaPrompt({
      sourceTitle: 'River Hydrology',
      variants,
      missingLemmas: ['hydrological', 'estuary'],
      nonA1B1Definitions: [],
    })
    assert.ok(micro.length < 700, `Micro-delta glossary prompt must stay compact (${micro.length} chars)`)
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('8. Single-Pass Editorial + Surgical Page-Patch repair cuts AI calls from 5+ down to 1-2', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-sp-'))
  try {
    const cache = createEngineCache({ cacheDir: tmpDir })
    for (const g of makeSampleGlossary()) {
      cache.set('glossary', g.lemma, { lemma: g.lemma, ipa: g.ipa, pos: g.pos, cefr: g.cefr, en: g.en_def, vi: g.vi_context, monosemous: true })
    }
    const photos = makeSamplePhotos(6)
    const pre = preselectCardPhotos(photos, { minCards: 5, maxCards: 6 })
    assert.equal(pre.length, 6)

    const source = {
      pageId: 777,
      sourceTitle: 'Valley Water Cycle',
      sourceUrl: 'https://en.wikipedia.org/wiki/Valley_Water_Cycle',
      sourceRevisionId: 888,
      sourceRevisionUrl: 'https://en.wikipedia.org/w/index.php?oldid=888',
    }
    const evidence = [
      { id: 'P1', sectionIndex: 0, heading: 'Lead', text: 'Seasonal winds carry warm moisture across the central valley every spring.' },
      { id: 'P2', sectionIndex: 1, heading: 'Transport', text: 'River barges carry grain and timber toward coastal markets each morning.' },
      { id: 'P3', sectionIndex: 2, heading: 'Hydrology', text: 'Afternoon mountain rainfall refills underground stone reservoirs.' },
    ]

    const rolesSeen = []
    const res = await generateLoreCardsV2SinglePass({
      source,
      topic: 'Environment',
      evidence,
      verifiedPhotos: photos.slice(0, 5),
      minCards: 5,
      cache,
      invokeGemini: async (prompt, { role }) => {
        rolesSeen.push(role)
        if (role === 'single_pass') {
          return {
            model: 'gemini:gemini-3.5-flash-lite',
            draft: {
              factSheet: {
                mainSubject: 'Valley Water Cycle',
                coreFacts: evidence.map((e, i) => ({ id: `F${i + 1}`, fact: e.text, evidenceIds: [e.id] })),
              },
              variants: {
                'A1-A2': { headline: 'How Rain Feeds Quiet Green Valleys', pages: makeSamplePages('A1-A2', { shortP2: true }) },
                'B1-B2': { headline: 'Why Mountain Rain Keeps River Farms Alive', pages: makeSamplePages('B1-B2') },
                'C1-C2': { headline: 'How Seasonal Rain Refills Valley Reserves', pages: makeSamplePages('C1-C2') },
              },
              glossary: makeSampleGlossary().slice(0, 5),
            },
          }
        }
        if (role === 'page_patch') {
          assert.ok(!prompt.includes('pageIndex=0'), 'Surgical page patch must NOT include passing page 0')
          assert.ok(prompt.includes('pageIndex=1'), 'Surgical page patch must target failing page 1 only')
          const fixedP2 = makeSamplePages('A1-A2')[1]
          return {
            model: 'gemini:gemini-3.5-flash-lite',
            draft: { pages: [{ pageIndex: 1, text: fixedP2.text, caption: fixedP2.caption, evidenceIds: fixedP2.evidenceIds }] },
          }
        }
        throw Error(`Unexpected role ${role}: ${String(prompt || '').split('Targets:')[1] || ''}`)
      },
    })
    assert.equal(res.ok, true)
    // The mock refuses the optional sense check, which must not lose the finished article.
    assert.deepEqual(rolesSeen, ['single_pass', 'page_patch', 'glossary'])
    assert.equal(res.geminiCalls, 2)

    const patched = applyPagePatchRepair({ headline: 'Old', pages: makeSamplePages('A1-A2', { shortP2: true }) }, {
      pages: [{ pageIndex: 1, text: makeSamplePages('A1-A2')[1].text, evidenceIds: ['P2'] }],
    }, photos.slice(0, 5))
    assert.equal(patched.pages[1].text, makeSamplePages('A1-A2')[1].text)
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('9. llmRouter tracks input/output/total tokens by role and reports hasHighOutputRoute()', async () => {
  const router = createLLMRouter({
    env: { GEMINI_API_KEY: 'test-gem-key-123456', GROQ_API_KEY: 'test-groq-key-123456' },
    geminiModels: ['gemini-3.5-flash-lite'],
    groqModels: ['openai/gpt-oss-120b'],
    waitImpl: async () => {},
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: new Map(),
      text: async () => JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ ok: true }) } }],
        usage: { prompt_tokens: 1200, completion_tokens: 800, total_tokens: 2000 },
      }),
    }),
    callGeminiImpl: async () => ({
      draft: { ok: true },
      usage: { promptTokenCount: 1200, candidatesTokenCount: 800, totalTokenCount: 2000 },
    }),
  })
  assert.equal(router.hasHighOutputRoute(), true)
  await router.invoke('Hello world', { role: 'single_pass' })
  const t = router.getTokenStats()
  assert.equal(t.inputTokens, 1200)
  assert.equal(t.outputTokens, 800)
  assert.equal(t.totalTokens, 2000)
  assert.equal(t.byRole.single_pass.calls, 1)
  assert.equal(t.byRole.single_pass.totalTokens, 2000)
})

test('10. Adaptive autopilot schedule and maxZeroSuccessStreak safety stop work cleanly', async () => {
  const adaptivePlan = resolveAutoSchedulePlan({ catalogTotal: 2500, eventName: 'schedule', adaptive: true })
  assert.equal(adaptivePlan.shouldRun, true)
  assert.equal(adaptivePlan.phase, 'ADAPTIVE')
  assert.ok(adaptivePlan.maxArticles >= 50)

  const legacyPlan = resolveAutoSchedulePlan({ catalogTotal: 2500, eventName: 'schedule', adaptive: false, now: new Date('2026-12-13T13:00:00Z') })
  assert.equal(legacyPlan.shouldRun, false)

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-streak-'))
  try {
    const queueFile = path.join(tmpDir, 'queue.json')
    await fs.writeFile(queueFile, JSON.stringify({
      version: 1,
      items: Array.from({ length: 10 }, (_, i) => ({ title: `Broken ${i}`, pageId: 900 + i, topic: 'Environment', status: 'pending' })),
    }))
    const res = await runPublishWikiBatch({
      root: tmpDir,
      queueFile,
      dryRun: true,
      maxArticles: 10,
      maxCandidates: 10,
      maxZeroSuccessStreak: 2,
      fetchPageImpl: async () => { throw Error('Simulated upstream parse error') },
    })
    assert.equal(res.scannedCount, 2)
    assert.equal(res.stopReason, 'safety_streak_limit')
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('11. Staging benchmark countingFetch preserves isLiveFetch and verifyFreeTierRoutes blocks paid models', async () => {
  const cf = createCountingFetch(async url => ({ ok: !String(url).includes('fail'), status: String(url).includes('fail') ? 500 : 200 }))
  assert.equal(cf.isLiveFetch, true)
  await cf('https://en.wikipedia.org/w/api.php?action=parse')
  await cf('https://upload.wikimedia.org/wikipedia/commons/a.jpg')
  await cf('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent')
  await cf('https://api.groq.com/openai/v1/chat/completions?fail=1')
  const st = cf.getStats()
  assert.equal(st.totalHttpRequests, 4)
  assert.equal(st.httpErrors, 1)
  assert.equal(st.byCategory.wikipedia, 1)
  assert.equal(st.byCategory.imageDownload, 1)
  assert.equal(st.byCategory.gemini, 1)
  assert.equal(st.byCategory.groq, 1)

  const paidCheck = verifyFreeTierRoutes({ GEMINI_API_KEY: 'dummy', GEMINI_MODEL: 'gemini-2.5-pro' })
  assert.equal(paidCheck.freeTierRoutesOnly, false)
  assert.equal(paidCheck.ownerFreeTierConfirmed, false)
  const freeCheck = verifyFreeTierRoutes({ GEMINI_API_KEY: 'dummy', GEMINI_MODEL: 'gemini-3.5-flash-lite', SAGA_FREE_TIER_CONFIRMED: '1' })
  assert.equal(freeCheck.freeTierRoutesOnly, true)
  assert.equal(freeCheck.ownerFreeTierConfirmed, true)
  const pooled = verifyFreeTierRoutes({ GEMINI_API_KEY: 'first', GEMINI_API_KEYS: 'first,second;third' })
  assert.equal(pooled.geminiKeyCount, 3)
})

test('12. Zero-cost assertFreeTierGuard fails closed on unconfirmed keys or paid models, and llmRouter separates measured vs estimated tokens', async () => {
  assert.throws(
    () => assertFreeTierGuard({ env: {}, models: ['gemini-3.5-flash-lite'], requireConfirmation: true }),
    err => err.code === 'FREE_TIER_NOT_CONFIRMED'
  )
  assert.throws(
    () => assertFreeTierGuard({ env: { SAGA_FREE_TIER_CONFIRMED: '1' }, models: ['gemini-2.5-pro'], requireConfirmation: true }),
    err => err.code === 'PAID_MODEL_BLOCKED'
  )
  assertFreeTierGuard({ env: { SAGA_FREE_TIER_CONFIRMED: '1' }, models: ['gemini-4-hydrogen', 'gemini-helium'] })
  assert.throws(
    () => assertFreeTierGuard({ env: { SAGA_FREE_TIER_CONFIRMED: '1' }, models: ['gemini-4-carbon'] }),
    /non-free-tier/
  )
  const okGuard = assertFreeTierGuard({
    env: { SAGA_FREE_TIER_CONFIRMED: '1' },
    models: [
      DEFAULT_GEMINI_MODEL,
      ...DEFAULT_GEMINI_FALLBACK_MODELS,
      DEFAULT_CEFR_REVIEW_MODEL,
      ...DEFAULT_CEFR_REVIEW_FALLBACK_MODELS,
      DEFAULT_VISION_MODEL,
      ...DEFAULT_VISION_FALLBACK_MODELS,
      'openai/gpt-oss-120b',
    ],
    requireConfirmation: true,
  })
  assert.equal(okGuard.ok, true)
  assert.equal(okGuard.confirmed, true)

  let callNum = 0
  const router = createLLMRouter({
    geminiApiKeys: ['fake-key-1'],
    geminiModels: ['gemini-3.5-flash-lite'],
    callGeminiImpl: async () => {
      callNum++
      if (callNum === 1) {
        return { draft: { ok: true }, rawText: '{"ok":true}', usage: { promptTokenCount: 120, candidatesTokenCount: 30, totalTokenCount: 150 } }
      }
      return { draft: { ok: true }, rawText: '{"ok":true}' } // no usageMetadata -> estimated
    },
    waitImpl: async () => {},
  })
  await router.invoke('Prompt one', { role: 'single_pass' })
  await router.invoke('Prompt two', { role: 'repair' })
  const tok = router.getTokenStats()
  assert.equal(tok.measuredCalls, 1)
  assert.equal(tok.measuredTokens, 150)
  assert.equal(tok.estimatedCalls, 1)
  assert.ok(tok.estimatedTokens > 0)

  // Verify 3+ page-scoped char-length errors route to surgical page_patch with explicit sweet-spot deltas
  const samplePages = Array.from({ length: 5 }, (_, i) => ({ text: 'a'.repeat(i < 3 ? 195 : 222), caption: 'View', evidenceIds: ['P1'] }))
  const pageOnlyErrors = [
    'B1-B2 page 1: body is 195 characters; must be 205-245 characters',
    'B1-B2 page 2: body is 195 characters; must be 205-245 characters',
    'B1-B2 page 3: body is 195 characters; must be 205-245 characters',
  ]
  const targets = identifySingleLevelPatchTargets('B1-B2', { pages: samplePages }, pageOnlyErrors)
  assert.equal(targets.usePatch, true)
  assert.deepEqual(targets.failingPageIndexes, [0, 1, 2])
  const patchPrompt = buildPagePatchRepairPrompt(
    { sourceTitle: 'Moat' },
    [{ id: 'P1', heading: 'Lead', text: 'A moat is a deep broad ditch filled with water.' }],
    samplePages.map((_, i) => ({ pageIndex: i, wikiCaption: `Moat ${i}` })),
    'B1-B2',
    { headline: 'How Moats Guarded Stone Castles', pages: samplePages },
    targets,
    pageOnlyErrors
  )
  assert.match(patchPrompt, /currentLen=195/)
  assert.match(patchPrompt, /sweetSpot=225-265/)
  assert.match(patchPrompt, /ADD \+30 to \+70 chars/)
})


test('13. Combined page repairs send evidence once and cannot modify passing fields', () => {
  const source = { sourceTitle: 'River Valley' }
  const evidence = [{ id: 'P1', heading: 'Lead', text: 'River valley evidence marker supports the text.' }]
  const variants = Object.fromEntries(LEVELS.map(level => [level, { headline: level, pages: makeSamplePages(level) }]))
  const targets = { 'A1-A2': { fixHeadline: false, failingPageIndexes: [1] }, 'B1-B2': { fixHeadline: true, failingPageIndexes: [3] } }
  const prompt = buildCombinedPagePatchRepairPrompt(source, evidence, [], variants, targets, {
    'A1-A2': ['A1-A2 page 2: body too short'],
    'B1-B2': ['B1-B2 page 4: body too short']
  })
  assert.equal(prompt.split('River valley evidence marker').length - 1, 1)
  assert.match(prompt, /"pageIndex":1/)
  assert.match(prompt, /"pageIndex":3/)
  assert.doesNotMatch(prompt, /"pageIndex":0/)
  const old = { headline: 'Keep The Passing Headline', pages: [{text:'keep this'}, {text:'old', paragraphs:['old']}] }
  const patched = applyPagePatchRepair(old, {headline:'Unrequested', pages:[{pageIndex:0,text:'bad'}, {pageIndex:1,text:'new'}]}, [], targets['A1-A2'])
  assert.equal(patched.headline, old.headline)
  assert.equal(patched.pages[0].text, 'keep this')
  assert.equal(patched.pages[1].text, 'new')
  assert.equal(patched.pages[1].paragraphs, undefined)
})

test('14. Multi-level generation does not waste calls on a capped Groq route', async () => {
  let geminiCalls = 0
  let groqCalls = 0
  const router = createLLMRouter({
    env: { GEMINI_API_KEY:'fake-gem-key', GROQ_API_KEY:'fake-groq-key' },
    geminiModels:['gemini-3.5-flash-lite'],
    groqModels:['openai/gpt-oss-120b'],
    callGeminiImpl: async (_prompt,opts) => {
      geminiCalls++
      assert.equal(opts.maxOutputTokens,12288)
      return {draft:{ok:true},usage:{promptTokenCount:10,candidatesTokenCount:10,totalTokenCount:20}}
    },
    fetchImpl:async()=>{groqCalls++;throw Error('Unexpected Groq request')},
    waitImpl:async()=>{},
  })
  await router.invoke('small test',{role:'single_pass',maxOutputTokens:12288})
  await router.invoke('small test',{role:'multi_level_patch',maxOutputTokens:12288})
  assert.equal(geminiCalls,2)
  assert.equal(groqCalls,0)
})


test('15. Reader preflight catches final UI word floors and caption limits before glossary requests', () => {
  const variants=Object.fromEntries(LEVELS.map(level=>[level,{headline:'Why River Water Shapes Green Valleys',pages:makeSamplePages(level)}]))
  assert.equal(validateDraftReaderContract({variants}).ok,true)
  variants['B1-B2'].pages[4].text=Array(26).fill('abcdefgh').join(' ').slice(0,233)+'.'
  variants['C1-C2'].pages[4].caption='a'
  const check=validateDraftReaderContract({variants})
  assert.equal(check.ok,false)
  assert.ok(check.errors.some(e=>e.startsWith('B1-B2 page 5: Reader contract words(')))
  assert.ok(check.errors.some(e=>e.startsWith('C1-C2 page 5: Reader contract caption-chars(')))
  assert.match(readerWordBudgetGuidance(),/A1-A2 30-58 words/)
  assert.match(readerWordBudgetGuidance(),/B1-B2 28-54 words/)
  assert.match(readerWordBudgetGuidance(),/C1-C2 24-50 words/)
})


test('16. Local choice search combines valid alternatives without touching passing fields', () => {
  const variants=Object.fromEntries(LEVELS.map(level=>[level,{headline:'Keep My Passing Title',pages:[{text:'old one',imageId:'IMG_5'},{text:'old two',imageId:'IMG_2'}]}]))
  const patches={'A1-A2':{headline:'Unwanted',pages:[{pageIndex:0,text:'bad rewrite',alternatives:[{text:'right one'}]},{pageIndex:1,text:'bad rewrite',alternatives:[{text:'right two'}]}]}}
  const targets={'A1-A2':{fixHeadline:false,failingPageIndexes:[0,1]}}
  const selected=selectLocalPatchChoices(variants,patches,targets,[{imageId:'IMG_5'},{imageId:'IMG_2'}],v=>[v['A1-A2'].pages.filter((p,i)=>p.text!==['right one','right two'][i]).length])
  assert.deepEqual(selected.variants['A1-A2'].pages.map(p=>p.text),['right one','right two'])
  assert.equal(selected.variants['A1-A2'].headline,variants['A1-A2'].headline)
  assert.equal(selected.variants['A1-A2'].pages[0].imageId,'IMG_5')
  assert.deepEqual(selected.variants['B1-B2'],variants['B1-B2'])
  assert.ok(selected.evaluations<=72)
})

test('17. Photo preselection keeps original binding after reordering', () => {
  const photos=makeSamplePhotos(6)
  for(const [idx,photo] of photos.entries()){photo.sectionIndex=idx+1;photo.isLeadImage=false}
  photos[2].sectionIndex=0
  const selected=preselectCardPhotos(photos,{minCards:5,maxCards:5})
  assert.equal(selected[0].url,photos[2].url)
  assert.equal(selected[0].imageId,photos[2].imageId)
  for(const photo of selected)assert.equal(photo.url,photos.find(p=>p.imageId===photo.imageId).url)
})

test('18. Narrow C-level lexical near miss targets only two pages', () => {
  const v={headline:'Keep This Title',pages:makeSamplePages('C1-C2')}
  const targets=nearLexicalPatchTargets('C1-C2',v,['C1-C2 b2PlusTypesPct 34.2% < min 35%'],{metrics:{'C1-C2':{b2PlusTypesPct:34.2}}},'River Valley')
  assert.equal(targets.usePatch,true)
  assert.equal(targets.failingPageIndexes.length,2)
  assert.equal(targets.fixHeadline,false)
})


test('19. Final residual repair can choose either extreme of a parity mismatch and refuses broad errors', () => {
  const variants=Object.fromEntries(LEVELS.map(level=>[level,{headline:'Keep This Title',pages:makeSamplePages(level)}]))
  const plan=planResidualPageChoices(variants,[
    'Cross-level length parity gap on page 4: 22 chars (228/230/208); must be <= 20 chars',
    'B1-B2 page 3: caption too long (11 words, 54 chars; aim 5-8 words, max 64 chars)'
  ],null,'River Valley')
  assert.ok(plan)
  assert.deepEqual(plan.targetsByLevel['A1-A2'].failingPageIndexes,[3])
  assert.deepEqual(plan.targetsByLevel['C1-C2'].failingPageIndexes,[3])
  assert.deepEqual(plan.targetsByLevel['B1-B2'].failingPageIndexes,[3,2])
  assert.equal(planResidualPageChoices(variants,['B1-B2 c1PlusTypesPct 27.5% > max 8%'],null),null)
  assert.equal(planResidualPageChoices(variants,['B1-B2: selected core facts lack page citations: F1'],null),null)
})

test('20. 3-step optimizeThreeStepAltTexts, CEFR source-word guidance, and queue noise filter', () => {
  assert.equal(isSkippedTitle('.xxx'), true)
  assert.equal(isSkippedTitle('2026 United States Senate elections'), true)
  assert.equal(isSkippedTitle('XXX (film series)'), true)
  assert.equal(isSkippedTitle('Roman Empire'), false)

  const evidence = [
    { id: 'P1', sectionIndex: 0, heading: 'Lead', text: 'Atmospheric currents transport oceanic moisture across the valley basin each spring.' },
    { id: 'P2', sectionIndex: 1, heading: 'Rivers', text: 'River barges transport timber toward coastal markets each morning.' },
    { id: 'P3', sectionIndex: 2, heading: 'Farms', text: 'Mountain rain refills underground reservoirs during dry months.' },
  ]
  const photos = makeSamplePhotos(5)
  const blueprint = {
    factSheet: { mainSubject: 'River Hydrology', coreFacts: [{ id: 'F1', fact: 'Rain refills reservoirs.', evidenceIds: ['P3'], hasUncertainty: false }, { id: 'F2', fact: 'Boats carry timber.', evidenceIds: ['P2'], hasUncertainty: false }] },
    sharedCoreFactIds: ['F1', 'F2'],
    levelPlans: Object.fromEntries(LEVELS.map(l => [l, { readerObjective: l, selectedFactIds: ['F1', 'F2'], depthNotes: l }])),
  }
  const outline = photos.map((p, idx) => ({ pageIndex: idx, imageId: p.imageId, focus: `Slice ${idx + 1}`, factIds: ['F1'], wikiCaption: p.wikiCaption }))

  const aPrompt = buildSingleLevelPrompt({ sourceTitle: 'River Hydrology' }, 'Environment', evidence, blueprint, outline, 'A1-A2')
  assert.match(aPrompt, /VOCABULARY GUARD \(A1-A2\)/)
  assert.match(aPrompt, /aiming at 245 characters/)

  const variants = Object.fromEntries(LEVELS.map(l => [l, { headline: `How River Water Sustains ${l}`, pages: makeSamplePages(l) }]))
  const goodA2 = variants['A1-A2'].pages[1].text
  assert.ok(goodA2.length >= 205 && goodA2.length <= 245)
  // Break primary A1-A2 page 2 (190 chars) and supply valid altText (220 chars) -> 0-AI optimizer rescues & strips altText
  variants['A1-A2'].pages[1].text = goodA2.slice(0, 185) + '.'
  variants['A1-A2'].pages[1].altText = goodA2

  const opt = optimizeThreeStepAltTexts({ variants, source: { sourceTitle: 'River Hydrology' }, evidence, verifiedPhotos: photos, blueprint, lockedOutline: outline })
  assert.equal(opt['A1-A2'].pages[1].text, goodA2)
  assert.equal(opt['A1-A2'].pages[1].altText, undefined)
})

test('21. chooseConciseCaption/assignFixedCardPhotos never exceed 64 chars & planResidualPageChoices handles dry/length/lexical near-misses', () => {
  const photos = makeSamplePhotos(5)
  photos[0].fileTitle = 'File:Marble_statue_of_Athena_Varvakeion_National_Archaeological_Museum_Athens.jpg'
  photos[0].wikiCaption = 'Marble votive statue of Athena Parthenos found near the Varvakeion school in Athens dating to the first half of the third century CE'
  const variants = Object.fromEntries(LEVELS.map(l => [l, {
    headline: `Why Marble Craft Shaped ${l}`,
    pages: makeSamplePages(l).map((p, idx) => ({ ...p, imageId: photos[idx].imageId, caption: idx === 0 ? 'Sacred marble figure carving' : p.caption })),
  }]))
  const assigned = assignFixedCardPhotos(variants, {
    source: { sourceTitle: 'Athena', sourceUrl: 'https://en.wikipedia.org/wiki/Athena', pageId: 101, sourceRevisionId: 999 },
    articlePhotos: photos,
    outline: photos.map((p, idx) => ({ pageIndex: idx, imageId: p.imageId })),
  })
  assert.equal(assigned.ok, true)
  for (const level of LEVELS) {
    for (const p of assigned.levelVariants[level].pages) {
      assert.ok(p.caption.length > 0 && p.caption.length <= 64, `${level} caption overflow (${p.caption.length}): ${p.caption}`)
    }
  }

  const absMetrics = {
    metrics: {
      'A1-A2': { a1a2TypesPct: 73.5, maxSentenceLength: 23 },
      'B1-B2': { a1ToB2TypesPct: 86.2, maxSentenceLength: 27 },
      'C1-C2': { b2PlusTypesPct: 31.8 },
    },
  }
  const residual = planResidualPageChoices(variants, [
    'A1-A2 page 1: dry encyclopedia opening detected ("X is a..."); rewrite with a vivid magazine hook',
    'A1-A2 maxSentenceLength 23 > max 22',
    'A1-A2 a1a2TypesPct 73.5% < min 75%',
    'B1-B2 maxSentenceLength 27 > max 25',
  ], absMetrics, 'River Valley')
  assert.ok(residual)
  assert.ok(residual.targetsByLevel['A1-A2'].failingPageIndexes.includes(0))
  assert.ok(residual.targetsByLevel['B1-B2'].failingPageIndexes.length >= 1)

  const gapPlan = planResidualPageChoices(variants, ['Difficulty gap B-A = 0.2 < min 0.22'], absMetrics, 'River Valley')
  assert.ok(gapPlan)
  assert.equal(gapPlan.targetsByLevel['A1-A2'].failingPageIndexes.length, 2)
  assert.equal(gapPlan.targetsByLevel['B1-B2'].failingPageIndexes.length, 1)

  const diffPlan = planResidualPageChoices(variants, [
    'C1-C2 Difficulty 4.48 < min 4.6',
    'Cross-level length parity gap on page 1: 30 chars (207/208/237)',
    'Cross-level length parity gap on page 3: 35 chars (228/209/244)',
  ], { metrics: { 'C1-C2': { difficulty: 4.48 } } }, 'River Valley')
  assert.ok(diffPlan)
  assert.ok(diffPlan.targetsByLevel['C1-C2'].failingPageIndexes.includes(0))
  assert.ok(diffPlan.targetsByLevel['C1-C2'].failingPageIndexes.includes(2))

  const glossPrompt = buildMicroGlossaryDeltaPrompt({ sourceTitle: 'Athena', variants, missingLemmas: ['a-ta-na', 'plato'] })
  assert.match(glossPrompt, /EVERY target verbatim/)
  assert.match(glossPrompt, /a-ta-na/)

  const comb = buildCombinedPagePatchRepairPrompt(
    { sourceTitle: 'River Valley' },
    [
      { id: 'P1', heading: 'Lead', text: 'Cited passage marker alpha.' },
      { id: 'P2', heading: 'Unused', text: 'Uncited passage marker beta should not bloat repair prompt.' },
    ],
    [],
    variants,
    { 'A1-A2': { fixHeadline: false, failingPageIndexes: [0] } },
    { 'A1-A2': ['A1-A2 avgSentenceLength 13.9 > max 13.5'] }
  )
  assert.match(comb, /sentenceWordCounts/)
  assert.match(comb, /deltaChars/)
  assert.match(comb, /Cited passage marker alpha/)
  assert.doesNotMatch(comb, /Uncited passage marker beta/)

  const dictPlan = planResidualPageChoices(variants, ['A1-A2 page 2: dictionary preflight rejects [foo]; replace nonessential words.'], absMetrics, 'River Valley')
  assert.ok(dictPlan)
  assert.deepEqual(dictPlan.targetsByLevel['A1-A2'].failingPageIndexes, [1])
})

test('22. prebuild-clean-public respects SAGA_KEEP_UNCOMMITTED_PUBLIC=1 in CI without wiping new shards', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-prebuild-keep-'))
  try {
    await fs.mkdir(path.join(tmpDir, '.git'), { recursive: true })
    await fs.mkdir(path.join(tmpDir, 'public', 'dict'), { recursive: true })
    await fs.mkdir(path.join(tmpDir, 'public', 'wiki-reader'), { recursive: true })
    await fs.writeFile(path.join(tmpDir, 'public', 'dict', 'learner-lexicon.json'), JSON.stringify({ pad: 'x'.repeat(1200) }))
    await fs.writeFile(path.join(tmpDir, 'public', 'wiki-reader', 'manifest.json'), JSON.stringify({ ready: true, total: 1, chunks: 1 }))
    await fs.writeFile(path.join(tmpDir, 'public', 'wiki-reader', '0000.json'), JSON.stringify([{ id: 'saga-wiki:1', editorialProfile: 'lore-cards-v3' }]))
    const gitCalls = []
    const res = runPrebuildCleanAndGuard({
      root: tmpDir,
      env: { CI: 'true', SAGA_KEEP_UNCOMMITTED_PUBLIC: '1' },
      execSyncImpl: cmd => { gitCalls.push(cmd) },
    })
    assert.equal(res.ok, true)
    assert.equal(res.didGitClean, false)
    assert.deepEqual(gitCalls, [])
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('patch search keeps budget for the last advanced card', () => {
  const pages = Array.from({length: 8}, (_,pageIndex)=>({pageIndex,text:'old'}))
  const variants = Object.fromEntries(LEVELS.map(l=>[l,{pages}]))
  const patches = Object.fromEntries(LEVELS.map(l=>[l,{pages:pages.map(p=>({...p,text:'fixed',alternatives:[{text:'other'}]}))}]))
  const targets = Object.fromEntries(LEVELS.map(l=>[l,{failingPageIndexes:pages.map(p=>p.pageIndex)}]))
  const result = selectLocalPatchChoices(variants,patches,targets,[],v=>[LEVELS.flatMap(l=>v[l].pages).filter(p=>p.text!=='fixed').length])
  assert.equal(result.rank[0],0)
  assert.ok(result.evaluations<=72)
})

test('Writer packs complete source sentences and prioritizes photographed sections',async()=>{
  const {pairedPassages}=await import('../publish_wiki_batch.mjs')
  const intro='The city has a river. '
  const evidence=[{id:'P1',text:intro+'Word '.repeat(140)+'ends here.'},{id:'P2',text:'A bridge spans it.',sectionIndex:3}]
  const selected=pairedPassages([...evidence,evidence[0]],[{sectionIndex:3}])
  assert.deepEqual(selected.map(p=>p.id),['P1','P2'])
  assert.equal(selected[0].text,intro.trim())
  const longSection=Array.from({length:18},(_,i)=>({sectionIndex:2,id:'P'+i,text:'Town number '+i+' has a park.'}))
  longSection.push({sectionIndex:2,id:'P18',text:'Workers built a suspension bridge over the river.'})
  assert.ok(pairedPassages(longSection,[{sectionIndex:2,caption:'Suspension bridge'}]).some(r=>r.id==='P18'))
  assert.notEqual(selected[0].text,evidence[0].text)
})

test('Paired generation checks the pool before spending, rejects unsupported evidence and reused photos', async () => {
  const { generatePairedCards } = await import('../publish_wiki_batch.mjs')
  const source = { sourceTitle: 'Rain' }
  const evidence = Array.from({length:5}, (_,i)=>({id:'P'+i,text:'Passage '+i+' tells how rain fell on hill number '+i}))
  const verifiedPhotos = makeSamplePhotos()
  const levels = ['A1-A2','B1-B2','C1-C2']
  const headlines = Object.fromEntries(levels.map(l=>[l,makeSamplePages(l)[0].text.slice(0,35)]))
  const cards = evidence.map((e,i)=>({hasUncertainty:false,caption:'Mountain stream',
    ...Object.fromEntries(levels.map(l=>[l,l==='C1-C2'?makeSamplePages(l)[i].text.split(/(?<=[.!?]) /):makeSamplePages(l)[i].text]))}))
  const words=makeSamplePages('B1-B2')
  const plan={feasible:true,question:'Why does the rain matter here?',answer:'It fills the river that the town needs.',
    steps:evidence.map((e,i)=>({imageId:'IMG_'+i,evidenceId:e.id,quote:e.text,link:'cause',point:'Rain fell on hill '+i,follows:'because it rained'}))}
  const verdict={question:'Why does the rain matter here?',answerQuote:words.at(-1).text.split(/(?<=[.!?]) /)[0],emptySentences:[],
    cards:cards.map((_,i)=>({page:i+1,kind:'cause',detailQuote:words[i].text.split(' ')[0],servesQuestion:true}))}
  // The writer returns the last page apart from the steps.
  const written=()=>{const d=structuredClone({...plan,cards}),{imageId,evidenceId,follows,photoSearch=''}=d.steps.pop();return {...d,closing:{imageId,evidenceIds:[evidenceId],follows,photoSearch},closingCard:d.cards.pop(),headlines,glossary:[]}}
  let calls = 0
  const invokeGemini = async (prompt, {role,schema}) => {
    if(role==='substance')return {model:'judge',draft:verdict}
    calls++
    assert.match(prompt,/FIRST PLAN THE ARGUMENT/)
    const step = schema.properties.steps.items.properties
    assert.deepEqual(step.evidenceId.enum, evidence.map(e=>e.id))
    assert.deepEqual(step.imageId.enum, verifiedPhotos.map(p=>p.imageId))
    assert.equal(schema.properties.cards.items.properties.imageId, undefined)
    return {model:'writer',draft:written()}
  }
  const run = (opts={}) => generatePairedCards({source,evidence,verifiedPhotos,invokeGemini,minCards:5,...opts})
  assert.equal((await run({verifiedPhotos:verifiedPhotos.slice(1)})).ok,false)
  assert.equal((await run({evidence:evidence.slice(0,2)})).ok,false)
  assert.equal(calls,0)
  plan.steps[2].imageId='IMG_0'
  assert.match((await run()).quality.errors[0], /Plan: step 3: unknown or repeated photo/)
  plan.steps[2].imageId='IMG_2'
  plan.steps[3].quote='a passage that nobody ever wrote'
  assert.match((await run()).quality.errors[0], /Plan: step 4: the quote is not in passage/)
  plan.steps[3].quote=evidence[3].text
  plan.feasible=false
  assert.match((await run()).quality.errors[0], /no story/)
  plan.feasible=true
  // A faulty plan is corrected once; a topic without a story is not asked again.
  assert.equal(calls,5)
  calls=0
  verdict.answerQuote=''
  assert.match((await run()).quality.errors[0], /Substance: the last page does not answer/)
  assert.equal(calls,2,'a loose draft is rewritten once before it is given up')
  verdict.answerQuote=words.at(-1).text.split(/(?<=[.!?]) /)[0]
  verdict.wrongPhotos=[2,3]
  calls=0
  assert.match((await run()).quality.errors[0], /Substance: the photos of pages 2, 3 are missing or show another subject/)
  assert.equal(calls,2,'no spare photo: one rewrite, then the topic is dropped')
  const spare={...verifiedPhotos[0],imageId:'IMG_9',url:'https://upload.wikimedia.org/spare.jpg',provenance:{...verifiedPhotos[0].provenance,imagePageUrl:'https://commons.wikimedia.org/wiki/File:Spare.jpg'}}
  const asked=[]
  await run({verifiedPhotos:[...verifiedPhotos,spare],invokeGemini:async(prompt,opts)=>{
    if(opts.role==='single_pass'){asked.push('write');return {model:'writer',draft:written()}}
    if(opts.schema.properties.card_2){asked.push('swap');return {model:'judge',draft:{card_2:{imageId:'IMG_9',caption:'A better mountain view'}}}}
    if(opts.role==='substance'){asked.push(prompt.includes('Spare')||asked.includes('swap')?'again':'judge');return {model:'judge',draft:{...verdict,wrongPhotos:asked.includes('swap')?[]:[2]}}}
    throw Object.assign(Error('quota exhausted'),{kind:'quota_exhausted'})
  }}).catch(e=>assert.match(e.message,/quota/))
  assert.deepEqual(asked,['write','judge','swap'],'a wrong photo is changed without another draft or verdict')
  // A writer that returns the middle level is asked for the other two once the article is accepted, and not before.
  const roles=[],middle=()=>{const d=written(),only=c=>({caption:c.caption,hasUncertainty:false,'B1-B2':[c['B1-B2']].flat()});return {...d,headlines:{'B1-B2':[headlines['B1-B2']]},cards:d.cards.map(only),closingCard:only(d.closingCard)}}
  delete verdict.wrongPhotos
  await run({invokeGemini:async(prompt,opts)=>{
    roles.push(opts.role)
    if(opts.role==='substance')return {model:'judge',draft:verdict}
    if(opts.role==='single_pass'&&opts.schema.properties.steps)return {model:'writer',draft:middle()}
    if(opts.role==='single_pass'){
      assert.match(prompt,/SAME STORY/);assert.match(prompt,/Passage 4 tells/)
      return {model:'teller',draft:{headlines,cards:cards.map(c=>({'A1-A2':[c['A1-A2']].flat(),'C1-C2':[c['C1-C2']].flat()}))}}
    }
    throw Object.assign(Error('quota exhausted'),{kind:'quota_exhausted'})
  }}).then(r=>assert.ok(r.modelsUsed.includes('teller')),e=>assert.match(e.message,/quota/))
  assert.deepEqual(roles.slice(0,3),['single_pass','substance','single_pass'])
  // A step without a photo is written anyway; its photo is searched, checked and joins the caller's list.
  const own=[...verifiedPhotos],searched=[]
  plan.steps.forEach(s=>{s.photoSearch='rain on hill'})
  plan.steps[1].imageId='none'
  delete verdict.wrongPhotos
  const {imageId:_id,...bare}=spare
  await run({verifiedPhotos:own,findPhotos:async cards=>{searched.push(...cards);return [{...bare,forPage:1}]},invokeGemini:async(prompt,opts)=>{
    if(opts.role==='single_pass'){assert.ok(opts.schema.properties.steps.items.properties.imageId.enum.includes('none'));return {model:'writer',draft:written()}}
    if(opts.schema.properties.card_2)return {model:'judge',draft:{card_2:{imageId:'IMG_100',caption:'A better mountain view'}}}
    if(opts.role==='substance')return {model:'judge',draft:verdict}
    throw Object.assign(Error('quota exhausted'),{kind:'quota_exhausted'})
  }}).catch(e=>assert.match(e.message,/quota/))
  assert.deepEqual(searched.map(c=>[c.page,c.query]),[[1,'rain on hill']])
  assert.equal(own.at(-1).imageId,'IMG_100')
  plan.steps[1].imageId='IMG_1'
  cards[1]['A1-A2']='Too short.'
  const cacheDir=await fs.mkdtemp(path.join(os.tmpdir(),'saga-resume-'))
  try {
    const roles=[]
    const interrupted=async (prompt,opts)=>{
      roles.push(opts.role)
      if(['single_pass','substance'].includes(opts.role))return invokeGemini(prompt,opts)
      throw Object.assign(Error('quota exhausted'),{kind:'quota_exhausted'})
    }
    for(let i=0;i<2;i++){
      await assert.rejects(run({cache:createEngineCache({cacheDir}),editorialCacheKey:'same-inputs',invokeGemini:interrupted}),/free quota/)
      assert.equal(createEngineCache({cacheDir}).get('editorial','same-inputs').pendingPaired.model,'writer')
    }
    assert.equal(roles.filter(r=>r==='single_pass').length,1)
    assert.equal(roles.filter(r=>r==='substance').length,1)
    assert.equal(roles.length,4)
    const resume=async(prompt,opts)=>{
      if(opts.role==='multi_level_patch')return {model:'copy-editor',draft:{variants:{}}}
      throw Error('unexpected additional request')
    }
    const options={cache:createEngineCache({cacheDir}),editorialCacheKey:'same-inputs'}
    const first=await run({...options,invokeGemini:resume})
    assert.ok(first.modelsUsed.includes('copy-editor'))
    // Reload the flushed checkpoint before the terminal cache cleanup is persisted.
    const checkpoint=createEngineCache({cacheDir}).get('editorial','same-inputs')
    assert.ok(Object.keys(checkpoint.pendingPaired.edits).length)
    const replay=await run({...options,cache:createEngineCache({cacheDir}),invokeGemini:async()=>assert.fail('repeated an identical edit')})
    assert.equal(replay.geminiCalls,0)
    assert.deepEqual(replay.quality.errors,first.quality.errors)
    assert.deepEqual(replay.modelsUsed,first.modelsUsed)
  } finally {
    await fs.rm(cacheDir,{recursive:true,force:true})
  }
})

test('A card photo search waits for a busy Commons, drops words without hits and keeps the rights rules', async () => {
  const { searchCardPhotos } = await import('../wiki/batch-media.mjs')
  const asked=[],waits=[]
  const page=(title,license,url)=>({title,imageinfo:[{mime:'image/jpeg',width:1200,height:800,thumburl:'https://upload.wikimedia.org/'+encodeURIComponent(title)+'.jpg',descriptionurl:'https://commons.wikimedia.org/wiki/'+encodeURIComponent(title).replace('%3A',':'),extmetadata:{LicenseShortName:{value:license},LicenseUrl:{value:url},Artist:{value:'Ann Lee'},ImageDescription:{value:'A coin'}}}]})
  const fetchImpl=async url=>{
    const q=new URL(url).searchParams,search=q.get('srsearch')
    if(!search)return Response.json({query:{pages:q.get('titles').split('|').map(t=>t.includes('Free')?page(t,'CC BY 4.0','https://creativecommons.org/licenses/by/4.0/'):page(t,'All rights reserved','https://example.org'))}})
    asked.push(search)
    if(asked.length===1)return Response.json({error:{code:'cirrussearch-too-busy-error'}})
    return Response.json({query:{search:search.startsWith('Lydian coin lion')?[]:[{title:'File:Free coin.jpg'},{title:'File:Closed coin.jpg'},{title:'File:Free map.svg'}]}})
  }
  const photos=await searchCardPhotos({sourceUrl:'https://en.wikipedia.org/wiki/Coin'},[{page:4,query:'Lydian coin lion',text:'Kings stamped coins.'}],{fetchImpl,spacingMs:0,waitImpl:async ms=>waits.push(ms)})
  assert.deepEqual(asked,['Lydian coin lion filetype:bitmap','Lydian coin lion filetype:bitmap','Lydian coin filetype:bitmap'])
  assert.deepEqual(waits,[4000])
  assert.deepEqual(photos.map(p=>[p.fileTitle,p.forPage]),[['File:Free coin.jpg',4]])
})

test('Yield is undefined without accepted articles or complete HTTP token coverage', async () => {
  const {measuredYield}=await import('../benchmark_engine_v2.mjs')
  assert.deepEqual(measuredYield(8,6,27000,2),{unmeasuredRequests:2,tokensPerPublished:null})
  assert.equal(measuredYield(8,8,27000,0).tokensPerPublished,null)
  assert.equal(measuredYield(8,8,27000,2).tokensPerPublished,13500)
})

test('HTTP usage includes failed JSON generation without persisting generated text', async () => {
  const counted=createCountingFetch(async()=>Response.json({usageMetadata:{totalTokenCount:123,promptTokenCount:61,thoughtsTokenCount:12},candidates:[{text:'private'}]}))
  const response=await counted('https://generativelanguage.googleapis.com/v1beta/models/test:generateContent',{},'single_pass')
  assert.equal((await response.json()).candidates[0].text,'private')
  assert.deepEqual(counted.getStats().aiResponses,[{provider:'gemini',role:'single_pass',status:200,limits:{},tokens:123,input:61,thinking:12}])
})

test('AI transport telemetry keeps numeric rate headers only and leaves unavailable limits unknown', async () => {
  const counted = createCountingFetch(async () => ({ ok:false, status:429, headers:new Headers({
    'x-ratelimit-remaining-requests':'0', 'x-ratelimit-limit-tokens':'6000',
    'x-ratelimit-limit-requests':'unknown', 'authorization':'private'
  }) }))
  await counted('https://api.groq.com/openai/v1/chat/completions')
  assert.deepEqual(counted.getStats().aiResponses,[{provider:'groq',status:429,limits:{'remaining-requests':0,'limit-tokens':6000}}])
})

test('A paired copy edit cannot exchange the photo caption or cite an unrelated passage', async () => {
  const { applyPagePatchRepair } = await import('../publish_wiki_batch.mjs')
  const page = { text:'Original.', caption:'Harbour', evidenceIds:['P1'], imageId:'IMG_2' }
  const update = ids => applyPagePatchRepair({pages:[page]}, {pages:[{pageIndex:0,text:'Revised.',caption:'Elsewhere',evidenceIds:ids}]}, [{imageId:'IMG_2',lockedEvidence:['P1']}]).pages[0]
  assert.deepEqual(update(['P2']),page)
  assert.deepEqual(update(['P1']),{...page,text:'Revised.'})
})

test('A wrong plural IPA is repaired on the lemma rather than rewriting the science', async () => {
  const { glossaryRepairTargets } = await import('../publish_wiki_batch.mjs')
  const story = {glossary:{gymnosperm:{lemma:'gymnosperm',ipa:'/ˈdʒɪmnəʊspɜːmz/',en:'A plant with uncovered seeds.'}}}
  assert.deepEqual(glossaryRepairTargets({ok:false,missingMalformedIpaWords:['gymnosperms'],missingWords:['rare']},story),['gymnosperm'])
  assert.deepEqual(glossaryRepairTargets({ok:true,missingWords:['rare']},story),[])
})

test('Photo briefs prefer distinct suggested evidence in the same section and do not invent links', async () => {
  const { pairedPhotoBriefs } = await import('../publish_wiki_batch.mjs')
  const rows = [{id:'P1',sectionIndex:1,text:'The wheel rotates.'},{id:'P2',sectionIndex:1,text:'The river rises.'}]
  const pics = [{sectionIndex:1,caption:'Wheel'},{sectionIndex:1,caption:'Wheel and river'},{caption:'Bird'}]
  const flexible=[{caption:'Wheel and river'},{caption:'Wheel'},{caption:'Bird with eggs'}]
  assert.deepEqual(pairedPhotoBriefs(flexible,[...rows,{id:'P3',text:'Stone with sand.'}]).map(p=>p.suggested[0]),['P2','P1',undefined])
  assert.deepEqual(pairedPhotoBriefs(pics, rows).map(p => p.suggested[0]), ['P1','P2',undefined])
})

test('Interrupted staging retains unknown requests and only numeric usage fields', async () => {
  const snapshots=[]
  const counted=createCountingFetch(async()=>Response.json({usage:{total_tokens:54,prompt_tokens:'private'}}),s=>snapshots.push(s))
  await counted('https://api.groq.com/openai/v1/chat/completions?key=private',{},'review_patch')
  assert.equal(snapshots[0].byCategory.groq,1)
  assert.equal(snapshots[0].aiResponses.length,0)
  assert.equal(snapshots[1].aiResponses[0].tokens,54)
  assert.ok(!JSON.stringify(snapshots).includes('private'))
})

test('Paired edits bound a short page to one sentence without exposing photo, citations or other slots', async () => {
  const {pairedCopyEdit}=await import('../publish_wiki_batch.mjs')
  const prefix='The first two boats arrived at the port on Monday. More people came to the port that afternoon. The third boat had to wait until the next morning. '
  const original=prefix+'There was no more space for another boat.'
  const v=Object.fromEntries(['A1-A2','B1-B2','C1-C2'].map(l=>[l,{pages:[{text:original}]}]))
  const target={'A1-A2':{failingPageIndexes:[0]}}
  const build=msg=>pairedCopyEdit(v,[{focus:'Boats',lockedEvidence:['P1']}],target,{'A1-A2':[msg]},[{id:'P1',text:'Ships.'}])
  const edit=build('A1-A2 page 1: body is 199 characters')
  assert.deepEqual(edit.schema.required,['A_p1'])
  assert.match(edit.prompt,/unchangedContext":/)
  const ending='There was not enough room at the port for the last boat to stop.'
  assert.deepEqual(edit.unpack({A_p1:ending,B_p1:'Ignore me.'}),{'A1-A2':{pages:[{pageIndex:0,text:prefix+ending}]}})
  for(const replacement of [ending.replace('not ',''),ending.replace('last boat','last 2 boats')])
    assert.equal(edit.unpack({A_p1:replacement})['A1-A2'].pages.length,0)
  const task=JSON.parse(edit.prompt.split('\n')[4])[0][1]
  assert.equal(task.aimChars+prefix.length,Math.min(original.length+32,224))
  assert.equal(edit.unpack({A_p1:original})['A1-A2'].pages.length,0)
  assert.doesNotMatch(build('A1-A2 page 1: simplify difficult terms').prompt,/unchangedContext":/)
})

test('Vision refill excludes rejected originals, duplicate file pages and incomplete attribution',async()=>{
  const {freshPhotoPool}=await import('../wiki/batch-media.mjs')
  const [a,b,c,d,e]=makeSamplePhotos()
  const tried=new Set([a.url,b.provenance.imagePageUrl])
  const thumb={...b,url:'https://example.org/new-thumbnail'}
  const sameFile={...d,provenance:{...d.provenance,imagePageUrl:c.provenance.imagePageUrl}}
  const anonymous={...e,provenance:{...e.provenance,credit:'Wikimedia Commons contributor (Public Domain)'}}
  const pool=freshPhotoPool([a,thumb,c,sameFile,anonymous],tried)
  assert.deepEqual(pool.map(p=>[p.url,p.imageId]),[[c.url,'IMG_0']])
  assert.equal(tried.size,2)
  const packet=[a,b,c,d,e].map(p=>({...p,provenance:{...p.provenance,sourceImageUrl:'https://en.wikipedia.org/wiki/Rain'}}))
  assert.deepEqual(freshPhotoPool(packet).map(p=>p.url),packet.map(p=>p.url))
})

test('Reviewed meanings have a separate cache namespace from draft guesses',()=>{
  const saved=new Map()
  const cache={set:(_ns,k,v)=>saved.set(k,v)}
  const item={lemma:'chamber',en:'A room in a house.',vi:'phòng'}
  cacheValidatedGlossaryEntries({chamber:item},{cache})
  assert.equal(saved.has('reviewed-v1:chamber'),false)
  cacheValidatedGlossaryEntries({chamber:{...item,en:'A group that makes laws.'}},{cache,reviewed:true})
  assert.equal(saved.get('reviewed-v1:chamber').en,'A group that makes laws.')
  assert.equal(saved.get('chamber').en,item.en)
})

test('Beginner repair identifies B-level vocabulary without rewriting an easy page',async()=>{
 const {beginnerRepairHints}=await import('../publish_wiki_batch.mjs')
 const m={typeCount:100,a1a2TypesPct:74,pageB1Details:[{page:1,words:['local']},{page:2,words:['wire','transfer','supply']}]}
 const hints=beginnerRepairHints(m)
 assert.equal(hints.length,1)
 assert.match(hints[0],/page 2: .*wire, transfer, supply/)
 assert.deepEqual(beginnerRepairHints({...m,a1a2TypesPct:75}),[])
 assert.equal(m.pageB1Details[0].page,1)
})

test('Repair a long outlier rather than padding a balanced beginner page',async()=>{
 const {parityEditIndex}=await import('../publish_wiki_batch.mjs')
 assert.equal(parityEditIndex([216,280,249]),1)
 assert.equal(parityEditIndex([214,229,284]),2)
 assert.equal(parityEditIndex([130,220,310]),undefined)
 const variants=Object.fromEntries(LEVELS.map(level=>[level,{pages:makeSamplePages(level)}]))
 const plan=planResidualPageChoices(variants,['Cross-level length parity gap on page 4: 64 chars (216/280/249); must be <= 60 chars'],null)
 assert.deepEqual(plan.targetsByLevel,{'B1-B2':{usePatch:true,fixHeadline:false,failingPageIndexes:[3]}})
 assert.equal(planResidualPageChoices(variants,['Cross-level length parity gap on page 4: 180 chars (130/220/310)'],null),null)
})

test('AI transport failures retain only safe routing fields, never count as zero-token success', async () => {
  const counted = createCountingFetch(async () => { throw new Error('private') })
  await assert.rejects(counted('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent?key=private', {}, 'single_pass'))
  assert.deepEqual(counted.getStats().aiResponses, [
    { provider: 'gemini', status: null, limits: {}, role: 'single_pass', model: 'gemini-3.6-flash' },
  ])
})

test('C repair targets linked sentences and suggests only vocabulary from the cited passage',async()=>{
 const {pairedCopyEdit}=await import('../publish_wiki_batch.mjs')
 const variants=Object.fromEntries(['A1-A2','B1-B2','C1-C2'].map(l=>[l,{pages:[{text:'The town grew. It grew fast.'}]}]))
 const edit=pairedCopyEdit(variants,[{lockedEvidence:['P1']}],{'C1-C2':{failingPageIndexes:[0]}},
  {'C1-C2':['C1-C2 Difficulty 4.35 < min 4.57']},[
   {id:'P1',text:'They study the environment in Rome. The environment is changing.'},
   {id:'P2',text:'They consider the consequences of the economic crisis.'},
  ])
 const [[key,task]]=JSON.parse(edit.prompt.split('\n')[4])
 assert.equal(key,'C_p1')
 assert.equal(task.aimWords,34)
 assert.deepEqual(task.optionalSourceWords,['environment'])
 assert.doesNotMatch(edit.prompt,/economic crisis/)
})

test('Do not reuse a full example sentence as two distinct definitions in paired content', async()=>{
 const {hydrateGlossaryDeterministic}=await import('../wiki/glossaryHydrator.mjs')
 const en='This smart skill helps animals hide from hungry ocean hunters.'
 const existingGlossary={predator:{lemma:'predator',en},mimesis:{lemma:'mimesis',en}}
 const result=await hydrateGlossaryDeterministic({variants:{},existingGlossary,reviewed:true})
 assert.deepEqual(result.glossary,{})
 assert.equal(existingGlossary.predator.en,en)
})

test('Extra writer sentences are cut from the end to fit the card, never mid-sentence', async () => {
  const { fitSentences } = await import('../publish_wiki_batch.mjs')
  const list = Array.from({length:7},()=>'The small red boat went down the wide old river.')
  const text = fitSentences(list,'A1-A2')
  assert.ok(text.length>=200&&text.length<=285)
  assert.ok(text.endsWith('river.'))
  assert.equal(fitSentences(['Too short.'],'C1-C2'),'Too short.')
})
