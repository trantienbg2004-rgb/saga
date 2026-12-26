import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runPublishWikiBatch } from '../publish_wiki_batch.mjs'
import {
  EDITORIAL_PROFILE_LORE_CARDS_V2,
  EDITORIAL_PROFILE_LORE_CARDS_V3,
  readWikiCatalog,
  rewriteWikiCatalog,
} from '../wiki/catalog.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function cloneStoryWithProfile(template, profile, uniqueIdx = 0) {
  const s = structuredClone(template)
  s.editorialProfile = profile
  s.readerLayoutVersion = profile === EDITORIAL_PROFILE_LORE_CARDS_V3 ? 4 : 3
  if (uniqueIdx > 0) {
    const pid = 900000 + uniqueIdx
    s.sourcePageId = pid
    s.id = `saga-wiki:${pid}`
    s.sourceUrl = `https://en.wikipedia.org/wiki/Prune_Fixture_${pid}`
    s.title = `${s.title} #${uniqueIdx}`
    const retagImg = (p, pIdx) => ({
      ...p,
      image: p.image ? p.image.replace(/(\.[a-z0-9]+)(?=$|\?)/i, `_f${pid}_${pIdx}$1`) : p.image,
      ...(p.imageProvenance ? {
        imageProvenance: {
          ...p.imageProvenance,
          sourceImageUrl: s.sourceUrl,
          ...(p.imageProvenance.evidence ? { evidence: { ...p.imageProvenance.evidence, sourcePageId: pid } } : {}),
        },
      } : {}),
    })
    s.pages = (s.pages || []).map(retagImg)
    for (const lv of Object.values(s.levelVariants || {})) {
      lv.pages = (lv.pages || []).map(retagImg)
    }
  }
  return s
}

test('runPublishWikiBatch with concurrency=2 processes candidates without duplicate IDs or overshooting target', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'saga-conc-test-'))
  try {
    const queuePath = path.join(tmpDir, 'wiki_queue.json')
    const items = ['Alpha', 'Beta', 'Gamma', 'Delta'].map((title, i) => ({
      title,
      topic: 'History & Geography',
      status: 'pending',
      pageId: 50_000 + i,
    }))
    await fs.writeFile(queuePath, JSON.stringify({ items, counts: { pending: 4 } }, null, 2))

    const seenFetches = []
    const result = await runPublishWikiBatch({
      root: tmpDir,
      outputRoot: tmpDir,
      queueFile: queuePath,
      maxArticles: 2,
      maxCandidates: 4,
      concurrency: 2,
      dryRun: true,
      fetchPageImpl: async (title) => {
        seenFetches.push(title)
        await new Promise(r => setTimeout(r, title === 'Alpha' ? 25 : 5))
        const idx = ['Alpha', 'Beta', 'Gamma', 'Delta'].indexOf(title)
        const text = 'Verified historical engineering record describes how stone bridges sustained regional trade routes and seasonal river traffic over many decades.'
        return {
          pageId: 50_000 + idx,
          sourceTitle: title,
          sourceUrl: `https://en.wikipedia.org/wiki/${title}`,
          sourceRevisionId: 800_000 + idx,
          leadText: text,
          sections: [{ index: 0, heading: 'Lead', text }],
          images: Array.from({ length: 4 }, (_, p) => ({
            title: `File:${title}_${p}.jpg`,
            url: `https://upload.wikimedia.org/wikipedia/commons/b/b${idx}/${title}_${p}.jpg`,
            width: 1000,
            height: 700,
            sectionIndex: p === 0 ? 0 : 1,
            sectionHeading: p === 0 ? 'Lead' : 'History',
            caption: `${title} archival photo ${p + 1}`,
          })),
        }
      },
      collectTwoTierArticlePhotosImpl: async (source) => ({
        ok: true,
        photos: source.images.map((img, i) => ({
          imageId: `IMG_${i}`,
          fileTitle: img.title,
          url: img.url,
          width: img.width,
          height: img.height,
          sectionIndex: img.sectionIndex,
          sectionHeading: img.sectionHeading,
          isLeadImage: i === 0,
          wikiCaption: img.caption,
          provenance: {
            source: 'wikimedia-commons',
            imagePageUrl: `https://commons.wikimedia.org/wiki/${img.title}`,
            license: 'CC BY 4.0',
            licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
            author: 'Test Author',
          },
        })),
        leadPhotos: [{ imageId: 'IMG_0' }],
        bodyPhotos: [{ imageId: 'IMG_1' }, { imageId: 'IMG_2' }, { imageId: 'IMG_3' }],
        hasCoverPhoto: true,
        rejected: [],
      }),
    })

    const count = Number(result?.publishedCount ?? result?.validatedCount ?? 0)
    assert.equal(count <= 2, true)
    assert.equal(new Set(seenFetches).size, seenFetches.length)
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})
