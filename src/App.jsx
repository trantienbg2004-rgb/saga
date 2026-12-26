import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, m } from 'motion/react'
import { EASE_OUT_EXPO, MOTION_DURATIONS } from './lib/motionTokens.js'
import './App.css'
import './styles/soft-tabs.css'
import './styles/reader-responsive.css'
import { initializeSeenHistory, persistReadMarker, readLegacyHistory, replaceSeenHistory } from './lib/seenHistory.js'
import { clearResume, loadResume, trackResume } from './lib/resumeReading.js'
import { safeLocalStorage } from './lib/safeStorage.js'
import { buildFeedQueue, fetchArchiveShard, storyId } from './lib/feedQueue.js'
import { balancePhotoCoverPage, computeBoundedMicroFit, groupTokenClusters, mapSemanticPageIndex, planAnchoredWikiPages, planEditorialWikiPages, planReadingPages, rebalanceTextPages, splitParagraphs } from './lib/readerPagination.js'
import { shortNewsPages } from './lib/shortNewsPages.js'
import { sanitizeReadingArticle } from './lib/articleCleanup.js'
import { refreshCatalog, refillCatalog, newestEntries, hasUnfetchedShards, REFRESH_INTERVAL_MS } from './lib/continuousReader.js'
import { QUEUE_TARGET, queuedUnread, lowOnStories, refreshDue } from './lib/loreStockPolicy.js'
import { createEdgeNavigation } from './lib/edgeNavigation.js'
import { photoCaption, photoLabel, photoSourceLink } from './lib/photoPresentation.js'
import { evictPhoto, resolvePhoto, photoResult } from './lib/photoLoad.js'
import { buildPreloadQueue, collectPreloadPlan, isDataSaverEnabled, startSequentialPreload } from './lib/imagePreload.js'
import { createPaginationCache, makePaginationCacheKey } from './lib/paginationCache.js'
import { prefetchFullArticle } from './services/fullArticleService.js'
import { displayHeadline, readerSection, shortCategoryLabel } from './lib/editorial.js'
import { computeAdaptiveReaderChrome, computeAdaptiveReaderLayout, computeSharedPagePhotoMaxH } from './lib/v3ContentUiContract.js'

function getAppHeight() {
  if (typeof window === 'undefined') return 0
  return Math.round(window.visualViewport?.height || window.innerHeight || 0)
}
import { loadRecommendationProfile, rememberReading, rankRecommendations } from './lib/recommendationEngine.js'
import { handleReaderArrowKey, handleReaderDialogKey } from './lib/readerKeyboard.js'
import {NEWS_LEVELS, NEWS_LEVEL_KEY, isNewsLevel, loadNewsLevel, applyNewsLevel} from './lib/newsLevels.js'
import { selectContextualMeaning } from './lib/contextualDictionary.js'
import { tokenizeWithGlossary } from './utils/dictionaryTokenizer.js'
import { buildSavedTokenSet, isTokenSaved } from './lib/savedWordsMatch.js'
import { buildCambridgeUrl, dictionaryForms, loadLemmaMap, loadPhraseMap, lookupDictionaryTerm, resolveStaticPhrase, resolveTier1Glossary } from './services/dictionaryService.js'
import {
  createDictionaryCache,
  formatDefinition,
  mergeDictionarySenses,
  resolveTier1Contextual,
  sanitizeIpaForHeadword,
} from './lib/dictionary.js'
import { createArticleReaderController, splitPageIntoSentences } from './lib/readerAudio.js'
import FullArticleModal from './components/FullArticleModal.jsx'
import { stripCitationMarkers } from './lib/pageContract.js'
import {
  normalizeWordKey,
  normalizeSenseDef,
  migrateSavedWords,
  toggleSavedSense,
  removeSavedSense,
  groupSavedWords,
  countWordStates,
  splitHighlightedContext,
  buildReviewSenseKeys,
  shuffleDeckKeys,
  resolveFlashcardImage,
} from './lib/vocabStudy.js'
import {
  DEFAULT_PREFERENCES,
  DEFAULT_READING_PROGRESS,
  DEFAULT_READING_TELEMETRY,
  buildActivityHeatmap,
  createVocabStore,
  filterAndGroupSenses,
  getSavedTopics,
  isSenseDue,
  todayDateKey,
} from './lib/vocabDb.js'
import {
  countStoryWords,
  isSenseCefrMastered,
  recordTelemetrySession,
  resolveWordCefr,
} from './lib/cefrProfile.js'
import { buildDueReviewQueue, previewReviewIntervals, rateSense } from './lib/srs.js'
import { buildClozeCard } from './lib/cloze.js'
import {
  clearOwnerTransition,
  flushOutboxToCloud,
  getActiveOwner,
  getCurrentAuthUser,
  getLastCloudUid,
  getOwnerTransition,
  hasCloudDirty,
  hasLegacyCloudMarkers,
  isCloudConfigured,
  markCloudDirty,
  pushMetaToCloud,
  readDeletedSenseMap,
  recordDeletedSense,
  replaceDeletedSenseMap,
  setActiveOwner,
  setLastCloudUid,
  setOwnerTransition,
  signInWithGoogle,
  signOutGoogle,
  subscribeAuthState,
  subscribeUserCloud,
  syncLocalAndCloud,
} from './services/cloudSync.js'
import { createCloudSessionCoordinator } from './lib/cloudSessionCoordinator.js'
import {
  buildCombinedReadMap,
  senseSyncSignature,
} from './lib/cloudSyncMerge.js'
import {
  IOS_SHEET_EASING,
  SILK_EASING,
  SPRING_EASING,
  SHEET_OPEN_MS,
  SHEET_CLOSE_MS,
  PAGE_LEAVE_MS,
  SWIPE_SETTLE_MS,
  SNAPPY_MS,
  LIGHTBOX_CLOSE_MS,
  WORDS_REMOVE_MS,
  applyRubberBand,
  applySheetUpwardRubberBand,
  lockGestureAxis,
  shouldCompleteSwipe,
  shouldDismissSheet,
  sheetBackdropOpacity,
  prefersReducedMotion,
} from './lib/gesturePhysics.js'


const LEVEL_SEGMENTS = NEWS_LEVELS.map(level => {
  if (level === 'A1-A2') return { level, code: 'A', ariaLabel: 'Level A (A1-A2 Beginner)' }
  if (level === 'B1-B2') return { level, code: 'B', ariaLabel: 'Level B (B1-B2 Intermediate)' }
  return { level, code: 'C', ariaLabel: 'Level C (C1-C2 Advanced)' }
})

function LevelSegmentedControl({ readingLevel, onChange }) {
  const activeLevelIndex = Math.max(0, LEVEL_SEGMENTS.findIndex(seg => seg.level === readingLevel))

  const onLevelKeyDown = event => {
    event.stopPropagation()
    const delta = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
    if (!delta || event.altKey || event.ctrlKey || event.metaKey) return
    event.preventDefault()
    const next = (activeLevelIndex + delta + LEVEL_SEGMENTS.length) % LEVEL_SEGMENTS.length
    event.currentTarget.querySelectorAll('[role="radio"]')[next].focus()
    onChange(LEVEL_SEGMENTS[next].level)
  }

  return (
    <div className="saga-news-level saga-level-group">
      <span className="level-label" aria-hidden="true">LEVEL</span>
      <div
        className="saga-level-segmented"
        role="radiogroup"
        aria-label="Reading level"
        style={{ '--level-index': activeLevelIndex }}
        onKeyDown={onLevelKeyDown}
      >
        {LEVEL_SEGMENTS.map((seg) => {
          const active = readingLevel === seg.level
          return (
            <button
              key={seg.level}
              type="button"
              role="radio"
              aria-checked={active}
              aria-label={seg.ariaLabel}
              title={seg.level}
              tabIndex={active ? 0 : -1}
              className={'saga-level-seg' + (active ? ' is-active' : '')}
              onClick={() => onChange(seg.level)}
            >
              {seg.code}
              {active && (
                <m.span
                  layoutId="saga-level-underline"
                  className="saga-level-slider is-measured"
                  transition={{ duration: MOTION_DURATIONS.levelUnderline, ease: EASE_OUT_EXPO }}
                  aria-hidden="true"
                />
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}

// Keep the complete adaptation for attribution while Read shows short pages.
const isFixedCardStory = item => item?.readerLayoutVersion === 4 || item?.editorialProfile === 'lore-cards-v2' || item?.editorialProfile === 'lore-cards-v3'

const paginateStory = original => {
  const item = sanitizeReadingArticle(original)
  return { ...item, pages: item.contentType === 'news' ? shortNewsPages(item.pages) : item.pages, _sourcePages: item.pages }
}

// Photo frames use their true intrinsic aspect ratio. Fit within both the
// reader width and the viewport's responsive photo height, without cropping.
function photoFrameSize(mediaWidth,maxHeight,ratio) {
  const imageWidth=Math.max(1,Math.min(mediaWidth*.94-10,420,maxHeight*ratio))
  return {imageWidth,frameWidth:Math.min(mediaWidth,imageWidth+10)}
}
function fitPhoto(img) {
  if (!img) return
  const frame = img.closest('.lore-photo-figure')
  if (frame) frame.style.width = ''
  img.style.width = ''
  img.style.height = ''
  const wrap = img.closest('.lore-photo-tight-wrap')
  if (!frame || !wrap) return
  wrap.style.width = ''
  wrap.style.height = ''
  wrap.style.maxHeight = ''
  // Explicit pixel sizing defeats the iOS 15 Safari flexbox fit-content portrait explosion bug.
  const natW = img.naturalWidth
  const natH = img.naturalHeight
  const media = img.closest('.article-media')
  if (natW > 0 && natH > 0 && media && media.closest('[data-editorial-layout="lore-cards-v2"]')) {
    const shell = media.closest('.app-shell')
    const mode = shell?.getAttribute('data-reader-mode') || 'portrait'
    const maxW = media.clientWidth
    const cssMaxH = parseFloat(getComputedStyle(media).getPropertyValue('--saga-page-photo-max-h'))
      || parseFloat(getComputedStyle(shell || media).getPropertyValue('--saga-adaptive-photo-max-h'))
      || parseFloat(getComputedStyle(media).getPropertyValue('--saga-photo-max-h'))
      || 0
    const caption = media.querySelector('.lore-photo-caption')
    const captionSpace = caption ? caption.offsetHeight + 6 : 24
    const maxH = (mode === 'desktop' || mode === 'compact-landscape')
      ? Math.min(cssMaxH > 40 ? cssMaxH : Infinity, Math.max(0, media.clientHeight - captionSpace))
      : (cssMaxH > 40 ? cssMaxH : Math.max(0, media.clientHeight - captionSpace))
    if (maxW > 40 && maxH > 40) {
      const scale = Math.min(maxW / natW, maxH / natH)
      img.style.width = `${Math.round(natW * scale)}px`
      img.style.height = `${Math.round(natH * scale)}px`
    }
  }
}

const PAGE_PHOTO_BUDGET_CACHE = new Map()

function measurePagePhotoMaxH(surface, item, pageNumber, levelKey, layoutState, fontVersion = 0) {
  const { layout, availHeight, mode } = layoutState || {}
  if (!surface || !item || !layout || mode !== 'portrait') return null
  const media = surface.querySelector('.article-media:not(.article-media-empty)')
  const h1 = surface.querySelector('h1')
  const textEl = surface.querySelector('.article-text')
  if (!media || !h1 || !textEl) return null

  const h1W = Math.round(h1.clientWidth || surface.clientWidth || 0)
  const textW = Math.round(textEl.clientWidth || surface.clientWidth || 0)
  const surfaceH = Math.min(availHeight, Math.round(surface.clientHeight || availHeight))
  if (!(h1W > 40 && textW > 40 && surfaceH > 120)) return null

  const capEl = media.querySelector('.lore-photo-caption')
  const pg = item.pages?.[pageNumber] || item.pages?.[0]
  const contentSig = `${String(pg?.text || '').length}:${String(pg?.caption || '').length}`
  const key = `${storyId(item)}|${levelKey || 'default'}|p${pageNumber}|${contentSig}|hw${h1W}|tw${textW}|sh${surfaceH}|t${layout.titleSize}/${layout.titleLineHeight}|c${layout.captionSize}/${layout.captionLineHeight}|b${layout.bodySize}/${layout.bodyLineHeight}|f${fontVersion}|cap${capEl ? 1 : 0}`
  const cached = PAGE_PHOTO_BUDGET_CACHE.get(key)
  if (cached) return cached

  // Measure the active level's live rendered non-image elements (real fonts, word-tokens, paragraphs).
  const h1H = h1.getBoundingClientRect().height
  const deckEl = surface.querySelector('.lore-deck')
  const deckH = deckEl ? deckEl.getBoundingClientRect().height : 0
  const textH = textEl.getBoundingClientRect().height
  const capH = capEl
    ? capEl.getBoundingClientRect().height
    : Math.ceil(1.35 * (layout.captionSize || 13) * (layout.captionLineHeight || 1.3))
  const nonImgH = h1H + deckH + capH + textH
  if (!(nonImgH > 0)) return null

  const px = v => parseFloat(v) || 0
  const surfaceCs = getComputedStyle(surface)
  const headEl = surface.querySelector('.post-head')
  const headCs = headEl ? getComputedStyle(headEl) : null
  const cardEl = surface.querySelector('.reading-card')
  const cardCs = cardEl ? getComputedStyle(cardEl) : null
  const mediaCs = getComputedStyle(media)
  const extraChromeH =
    Math.max(0, px(surfaceCs.paddingTop) + px(surfaceCs.paddingBottom) - (layout.padTop || 0))
    + (headCs ? px(headCs.paddingTop) + px(headCs.paddingBottom) + Math.max(0, px(headCs.marginBottom) - (layout.titleGap || 0)) : 0)
    + (cardCs ? px(cardCs.paddingTop) + px(cardCs.paddingBottom) + px(cardCs.marginTop) + px(cardCs.marginBottom) : 0)
    + Math.max(0, px(mediaCs.marginBottom) - (layout.mediaGap || 0))

  const photoMaxH = computeSharedPagePhotoMaxH({
    availHeight: surfaceH,
    maxNonImageHeight: nonImgH + extraChromeH + 4,
    layout,
  })
  const mediaMaxH = Math.round(photoMaxH + Math.ceil(capH) + (layout.captionGap || 6) + 8)
  const result = { photoMaxH, mediaMaxH }
  if (PAGE_PHOTO_BUDGET_CACHE.size > 320) PAGE_PHOTO_BUDGET_CACHE.clear()
  PAGE_PHOTO_BUDGET_CACHE.set(key, result)
  return result
}

// V20: NEVER mount an <img> until pixels have loaded. A broken thumbnail
// cannot leave a native broken-image icon or steal reading space.
// DAILY LORE READ V5: original-photo fit + accessible full-screen preview.
function ArticlePhoto({ image, label: shortLabel, fullCaption, onBroken, onReady = () => {}, priority = 'high', background = false, photoVersion = 0 }) {
  const [asset, setAsset] = useState(() => {
    const known = photoResult(image)
    return known?.url ? known : null
  })
  const [zoomed, setZoomed] = useState(false)
  const [lightboxClosing, setLightboxClosing] = useState(false)
  const lightboxTimerRef = useRef(null)
  const retryTimerRef = useRef(null)
  const retryCountRef = useRef(0)
  const failedUrlsRef = useRef([])
  const mountedRef = useRef(true)
  const figureRef = useRef(null)
  const imgRef = useRef(null)
  const label = photoCaption({ image, caption: fullCaption }) || shortLabel
  const photoTrigger = useRef(null)
  const openLightbox = event => {
    photoTrigger.current = event.currentTarget
    clearTimeout(lightboxTimerRef.current)
    lightboxTimerRef.current = null
    setLightboxClosing(false)
    setZoomed(true)
  }
  const closeLightbox = () => {
    if (!zoomed) return
    if (prefersReducedMotion()) {
      clearTimeout(lightboxTimerRef.current)
      lightboxTimerRef.current = null
      setLightboxClosing(false)
      setZoomed(false)
      return
    }
    if (lightboxClosing) return
    setLightboxClosing(true)
    clearTimeout(lightboxTimerRef.current)
    lightboxTimerRef.current = setTimeout(() => {
      lightboxTimerRef.current = null
      setLightboxClosing(false)
      setZoomed(false)
    }, LIGHTBOX_CLOSE_MS)
  }
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      clearTimeout(lightboxTimerRef.current)
      clearTimeout(retryTimerRef.current)
    }
  }, [])
  useEffect(() => {
    retryCountRef.current = 0
    failedUrlsRef.current = []
    clearTimeout(retryTimerRef.current)
    retryTimerRef.current = null
  }, [image])
  useEffect(() => {
    let active = true
    const known = photoResult(image)
    if (known?.url) {
      setAsset(known)
      return () => { active = false }
    }
    if (!image) {
      setAsset(null)
      return () => { active = false }
    }
    if (background) {
      // Hidden adjacent (-1/+1) cards wait for the prioritized sequential preload
      // queue instead of firing competing parallel Wikimedia fetches or marking
      // images broken; promoting a card to active (background=false) loads
      // immediately at high priority if not yet ready.
      setAsset(null)
      return () => { active = false }
    }
    setAsset(null)
    const runAttempt = (attempt, skipUrls = []) => {
      if (attempt > 0) evictPhoto(image)
      resolvePhoto(image, {
        fetchPriority: priority,
        decode: true,
        cacheFailure: attempt > 0,
        skipUrls,
      }).then(result => {
        if (!active) return
        if (result?.url) {
          setAsset(result)
          onReady()
          return
        }
        if (attempt < 1) {
          retryCountRef.current = attempt + 1
          clearTimeout(retryTimerRef.current)
          retryTimerRef.current = setTimeout(() => {
            retryTimerRef.current = null
            if (!active) return
            runAttempt(attempt + 1, failedUrlsRef.current)
          }, 1500)
        } else {
          setAsset(result || { failed: true })
          onBroken?.(image)
        }
      })
    }
    // If a stale failed cache entry exists on a fresh foreground mount, evict
    // it so the initial attempt runs cleanly before giving up.
    if (known?.failed) evictPhoto(image)
    runAttempt(retryCountRef.current, failedUrlsRef.current)
    return () => {
      active = false
      clearTimeout(retryTimerRef.current)
      retryTimerRef.current = null
    }
  }, [image, background, photoVersion])
  useEffect(() => {
    if (!asset?.url) return undefined
    let frame = 0
    let lastW = 0
    let lastH = 0
    const sync = () => fitPhoto(imgRef.current, asset)
    sync()
    const figure = figureRef.current
    const observeTarget = figure?.closest?.('.article-media') || figure
    if (!observeTarget || typeof ResizeObserver === 'undefined') return undefined
    lastW = observeTarget.clientWidth
    lastH = observeTarget.clientHeight
    const scheduleSync = () => {
      const nextW = observeTarget.clientWidth
      const nextH = observeTarget.clientHeight
      if (nextW === lastW && nextH === lastH) return
      lastW = nextW
      lastH = nextH
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(sync)
    }
    const ro = new ResizeObserver(scheduleSync)
    ro.observe(observeTarget)
    return () => {
      cancelAnimationFrame(frame)
      ro.disconnect()
    }
  }, [asset?.url, asset?.width, asset?.height])
  useEffect(() => {
    if (!zoomed) return
    const trigger = photoTrigger.current
    return () => trigger?.focus({ preventScroll: true })
  }, [zoomed])
  const handleImgError = () => {
    if (background || !image) return
    const badUrl = asset?.url || ''
    if (badUrl && !failedUrlsRef.current.includes(badUrl)) {
      failedUrlsRef.current = [...failedUrlsRef.current, badUrl]
    }
    evictPhoto(image)
    if (retryCountRef.current < 1) {
      retryCountRef.current += 1
      setAsset(null)
      clearTimeout(retryTimerRef.current)
      retryTimerRef.current = setTimeout(() => {
        retryTimerRef.current = null
        if (!mountedRef.current) return
        resolvePhoto(image, {
          fetchPriority: 'high',
          decode: true,
          cacheFailure: true,
          skipUrls: failedUrlsRef.current,
        }).then(result => {
          if (!mountedRef.current) return
          if (result?.url) {
            setAsset(result)
            onReady()
          } else {
            setAsset({ failed: true })
            onBroken?.(image)
          }
        })
      }, 1500)
    } else {
      setAsset({ failed: true })
      onBroken?.(image)
    }
  }
  if (!image) return null
  if (!asset) return <figure className="photo-figure lore-photo-figure hero-media hero-media-loading" aria-hidden="true"><div className="hero-photo-skeleton" /></figure>
  if (!asset.url) return null
  const heroWidth = asset.width || 1600
  const heroHeight = asset.height || 900
  return <><figure ref={figureRef} className="photo-figure lore-photo-figure hero-media">
    <div className="lore-photo-tight-wrap">
      <img ref={imgRef} className="hero-photo" src={asset.url} alt={label} decoding="async" loading="eager" fetchPriority={priority}
        width={heroWidth} height={heroHeight} role="button" tabIndex={0}
        aria-label={`Enlarge image: ${label || 'article photo'}`}
        onClick={openLightbox}
        onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openLightbox(event) } }}
        onLoad={event => { fitPhoto(event.currentTarget); onReady() }}
        onError={handleImgError} />
      <button type="button" className="lore-photo-zoom-trigger" aria-label="Enlarge photo" title="Read full image caption" onClick={openLightbox}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8 3H5a2 2 0 0 0-2 2v3"/>
          <path d="M21 8V5a2 2 0 0 0-2-2h-3"/>
          <path d="M3 16v3a2 2 0 0 0 2 2h3"/>
          <path d="M16 21h3a2 2 0 0 0 2-2v-3"/>
        </svg>
      </button>
    </div>
    {zoomed && createPortal(<div className={'lore-lightbox' + (lightboxClosing ? ' is-closing' : '')} role="dialog" aria-modal="true" aria-label="Enlarged article photograph" onKeyDown={event => handleReaderDialogKey(event, closeLightbox)} onClick={event => { event.stopPropagation(); closeLightbox() }}>
      <button type="button" autoFocus className="lore-lightbox-close" aria-label="Close enlarged photograph" onClick={event => { event.stopPropagation(); closeLightbox() }}>×</button>
      <img src={asset.url} alt={label} decoding="async" loading="eager" width={heroWidth} height={heroHeight} onClick={event => event.stopPropagation()} />
      {fullCaption && <p className="lore-lightbox-caption" onClick={event => event.stopPropagation()}>{fullCaption}</p>}
    </div>, document.body)}
  </figure>{label && label !== 'Article photograph' && <p className="lore-photo-caption">{label}</p>}</>
}

// DAILY LORE READ V5: a teaser is useful only when it adds context.
function editorialDeck(article) {
  const deck = String(article?.subtitle || '').trim()
  if (!deck) return ''
  const original = String((article?._sourcePages || article?.pages || [])[0]?.text || '').trim()
  const normalized = value => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  if (original && normalized(original).startsWith(normalized(deck).slice(0, 65))) return ''
  return deck
}

function safeStoryUrl(url) {
  try {
    const parsed = new URL(url)
    return ['https:','http:'].includes(parsed.protocol) ? parsed.href : ''
  } catch { return '' }
}

// Measure every story against the actual viewport. News keeps its edited
// four-to-six-page structure while short photo covers can borrow text below.
function layoutPages(item, reader, badImages = new Set()) {
  // v4 lore-cards-v2: 1 JSON card = 1 screen page, zero dynamic reflow or font shrinking.
  if (isFixedCardStory(item)) {
    const sourcePages = item._sourcePages || item.pages || []
    return sourcePages.map(p => (badImages.has(p.image) ? { ...p, image: '', caption: '' } : { ...p }))
  }
  // Editorial pages are source units, not guaranteed screen-sized. Measure
  // every level against the actual phone viewport and the anchored pager.
  const bounds = reader.getBoundingClientRect()
  if (bounds.width < 100 || bounds.height < 220) return item.pages
  const fixture = reader.cloneNode(true)
  fixture.setAttribute('aria-hidden', 'true')
  fixture.classList.add('layout-measure-fixture')
  fixture.dataset.readingLevel = item.readingLevel || ''
  fixture.dataset.readingScale = ''
  fixture.dataset.editorialLayout = item?.contentType === 'wiki' && item?.readerLayoutVersion === 3 ? 'shared' : ''
  Object.assign(fixture.style, {
    position:'fixed', left:'-20000px', top:'0', width:`${bounds.width}px`,
    height:`${bounds.height}px`, minHeight:'0', visibility:'hidden',
    pointerEvents:'none', zIndex:'-1', transform:'none',
  })
  const surface = fixture.querySelector('.page-surface')
  const heading = fixture.querySelector('.article-heading')
  const media = fixture.querySelector('.article-media')
  const paragraph = fixture.querySelector('.article-text')
  const card = fixture.querySelector('.reading-card')
  const pager = fixture.querySelector('.page-control')
  const figure = document.createElement('figure')
  figure.className = 'photo-figure lore-photo-figure hero-media'
  const photo = document.createElement('img')
  photo.className = 'hero-photo'
  const measuredCaption = document.createElement('p')
  measuredCaption.className = 'lore-photo-caption'
  figure.append(photo)
  media?.replaceChildren(figure, measuredCaption)
  const footer = fixture.querySelector('.source-footer')
  if (footer) footer.style.display = 'none'
  if (!heading || !media || !paragraph || !card || !pager) return item.pages
  const h1 = heading.querySelector('h1')
  const titleText = displayHeadline(item)
  if (h1) {
    h1.textContent = titleText
    h1.classList.toggle('lore-headline-long', titleText.length > 45)
  }
  const deckText = editorialDeck(item)
  let deckEl = heading.querySelector('.deck')
  if (deckText) {
    if (!deckEl) {
      deckEl = document.createElement('p')
      deckEl.className = 'deck lore-deck'
      heading.appendChild(deckEl)
    }
    deckEl.textContent = deckText
  }
  reader.parentElement.appendChild(fixture)
  try {
    const sourcePages = item?.contentType === 'news' ? item.pages : (item._sourcePages || item.pages)
    const cleanSources = sourcePages.map(p =>
      badImages.has(p.image) ? {...p,image:'',caption:''} : p)
    const coverHasNoImage = item?.contentType === 'wiki'
      ? !cleanSources.some(p => p.image)
      : !cleanSources[0]?.image
    const measureMemo = new Map()
    const applySurfaceMicroFit = (el, microFit) => {
      if (!el) return
      if (microFit?.bodyPx) el.style.setProperty('--saga-fit-body-size', `${microFit.bodyPx}px`)
      else el.style.removeProperty('--saga-fit-body-size')
      if (microFit?.lineHeight) el.style.setProperty('--saga-fit-line-height', String(microFit.lineHeight))
      else el.style.removeProperty('--saga-fit-line-height')
      if (microFit?.photoMaxPx) el.style.setProperty('--saga-fit-photo-max-h', `${microFit.photoMaxPx}px`)
      else el.style.removeProperty('--saga-fit-photo-max-h')
    }
    const measure = ({text, cover:isCover, image, density = '', microFit = null}) => {
      const fitKey = microFit ? `${microFit.bodyPx || ''}/${microFit.lineHeight || ''}/${microFit.photoMaxPx || ''}` : ''
      const memoKey = `${isCover ? 1 : 0}|${image?.image || ''}|${density}|${fitKey}|${text}`
      const cached = measureMemo.get(memoKey)
      if (cached) return cached

      heading.classList.add('post-head')
      heading.classList.toggle('post-head--no-image', !image)
      heading.classList.toggle('post-head--cover-no-image', coverHasNoImage)
      heading.classList.toggle('post-head--continued', !isCover)
      heading.classList.toggle('article-heading-continued', !isCover)
      if (deckEl) deckEl.style.display = isCover && deckText ? '' : 'none'
      card.classList.toggle('reading-card-no-photo', !image)
      card.classList.toggle('reading-card-with-photo', !!image)
      media.classList.toggle('article-media-empty', !image)
      surface?.classList.remove('page-density-dense', 'page-density-dense-tight', 'saga-page--dense')
      surface?.classList.toggle('page-density-compact', density === 'compact')
      surface?.classList.toggle('saga-page--text-only', !image)
      applySurfaceMicroFit(surface, microFit)
      media.style.display = image ? 'flex' : 'none'
      measuredCaption.textContent = image ? photoLabel(image) : ''
      measuredCaption.style.display = measuredCaption.textContent && measuredCaption.textContent !== 'Article photograph' ? '' : 'none'
      if (image) {
        const asset = photoResult(image.image)
        figure.style.width = ''
        figure.style.height = ''
        photo.width = asset?.width || 1600
        photo.height = asset?.height || 900
        if (fixture.dataset.editorialLayout === 'lore-cards-v2') {
          // Fixed CSS slot (--saga-photo-slot-h) owns the media box height across every page.
          photo.style.width = ''
          photo.style.height = ''
        } else {
          const figMaxStr = getComputedStyle(figure).maxHeight || ''
          const computedMax = figMaxStr.endsWith('px') ? parseFloat(figMaxStr) : NaN
          const maxHeight = Number.isFinite(computedMax) && computedMax > 0
            ? computedMax
            : Math.min(235, Math.max(120, getAppHeight() * 0.24))
          const ratio = asset?.width && asset?.height ? asset.width / asset.height : 4 / 3
          const measuredHeight = Math.min(maxHeight, media.clientWidth / ratio)
          const measuredWidth = Math.min(media.clientWidth, measuredHeight * ratio)
          figure.style.width = `${Math.round(measuredWidth)}px`
          figure.style.height = `${Math.round(measuredHeight)}px`
          photo.style.width = `${Math.round(measuredWidth)}px`
          photo.style.height = `${Math.round(measuredHeight)}px`
        }
      } else {
        figure.style.width = ''
        figure.style.height = ''
        photo.style.width = ''
        photo.style.height = ''
      }
      const fragment = document.createDocumentFragment()
      const paraList = splitParagraphs(String(text || ''))
      const blocks = paraList.length ? paraList : [String(text || '')]
      for (const blockText of blocks) {
        const pEl = document.createElement('p')
        pEl.className = 'article-paragraph'
        const rawTokens = tokenizeWithGlossary(blockText, item.glossary, [], null)
        const clustered = groupTokenClusters(rawTokens)
        for (const piece of clustered) {
          if (piece.kind === 'text') {
            pEl.appendChild(document.createTextNode(piece.text))
          } else if (piece.kind === 'cluster') {
            const cluster = document.createElement('span')
            cluster.className = 'saga-word-cluster'
            if (piece.leading) cluster.appendChild(document.createTextNode(piece.leading))
            const btn = document.createElement('button')
            btn.type = 'button'
            btn.className = 'word-token' + (piece.token.kind === 'phrase' ? ' phrase-token' : '')
            btn.textContent = piece.token.text
            cluster.appendChild(btn)
            if (piece.clinging) cluster.appendChild(document.createTextNode(piece.clinging))
            pEl.appendChild(cluster)
          } else {
            const btn = document.createElement('button')
            btn.type = 'button'
            btn.className = 'word-token' + (piece.token.kind === 'phrase' ? ' phrase-token' : '')
            btn.textContent = piece.token.text
            pEl.appendChild(btn)
          }
        }
        fragment.appendChild(pEl)
      }
      paragraph.replaceChildren(fragment)
      // Read V8: the pager has a fixed bottom position. Measure the text
      // against its TOP edge, not the pager's bottom (which no longer moves).
      // Reject overflow instead of silently hiding words behind navigation.
      const cardBounds = card.getBoundingClientRect()
      const surfaceBounds = surface ? surface.getBoundingClientRect() : cardBounds
      const textBounds = paragraph.getBoundingClientRect()
      const mediaBounds = media.getBoundingClientRect()
      const pagerBounds = pager.getBoundingClientRect()
      const viewportBottom = fixture.getBoundingClientRect().bottom
      const safeBottom = Math.min(pagerBounds.top, fixture.getBoundingClientRect().bottom) - 12
      const availableHeight = Math.max(1, safeBottom - cardBounds.top)
      const contentBottom = Math.max(textBounds.bottom, image ? mediaBounds.bottom : 0)
      const bottomWhitespacePx = Math.max(0, safeBottom - contentBottom)
      // Measure the same top-aligned flow seen by the user, including the heading
      // and image. The denominator is independent of how much text was assigned.
      const unusedVerticalPx = bottomWhitespacePx
      const overflowPx = Math.max(0, contentBottom - safeBottom)
      const surfaceFits = !surface || surface.scrollHeight <= surface.clientHeight + 1
      // The flex pager ends exactly at the reader's bottom; allow subpixel
      // rounding while keeping the entire paragraph block above the pager.
      const fitsPage = textBounds.height > 0 && textBounds.bottom <= safeBottom
        && surfaceFits
        && (fixture.dataset.editorialLayout !== 'shared' || cardBounds.bottom <= pagerBounds.top)
        && (!image || mediaBounds.bottom <= safeBottom)
        && pagerBounds.bottom <= viewportBottom + 1
      const measured = {
        fits: fitsPage,
        usedHeight: textBounds.height,
        availableHeight: Math.max(1, safeBottom - surfaceBounds.top),
        cardAvailableHeight: availableHeight,
        bottomWhitespacePx,
        unusedVerticalPx,
        overflowPx,
      }
      measureMemo.set(memoKey, measured)
      return measured
    }
    const fits = candidate => measure(candidate).fits
    fits.measure = measure
    const fitPage = candidate => {
      const baseline = measure({...candidate, microFit: null})
      if (baseline.fits) return {fits: true, microFit: null, dense: false}
      const bodyStyle = getComputedStyle(paragraph)
      const baseBodyPx = parseFloat(bodyStyle.fontSize) || 16
      const computedLhPx = parseFloat(bodyStyle.lineHeight)
      const baseLineHeight = Number.isFinite(computedLhPx) && baseBodyPx > 0
        ? computedLhPx / baseBodyPx
        : 1.5
      let basePhotoMaxPx = 0
      if (candidate.image) {
        const figMaxStr = getComputedStyle(figure).maxHeight || ''
        const parsedMax = figMaxStr.endsWith('px') ? parseFloat(figMaxStr) : NaN
        basePhotoMaxPx = Number.isFinite(parsedMax) && parsedMax > 0
          ? parsedMax
          : Math.min(235, Math.max(120, getAppHeight() * 0.24))
      }
      const result = computeBoundedMicroFit({
        baseBodyPx,
        baseLineHeight,
        basePhotoMaxPx,
        viewportHeight: getAppHeight() || bounds.height,
        hasPhoto: Boolean(candidate.image),
        alreadyOverflowing: true,
        // Lock body font-size and line-height across all pages; only photoMaxPx may adjust.
        testFit: nextFit => (!nextFit || (!nextFit.bodyPx && !nextFit.lineHeight)) && measure({...candidate, microFit: nextFit}).fits,
      })
      applySurfaceMicroFit(surface, null)
      return result
    }
    const applyBoundedMicroFit = pages => pages.map((pageObj, i) => {
      const baseDensity = pageObj.density === 'compact' ? 'compact' : ''
      const probe = {text: pageObj.text, cover: i === 0, image: pageObj.image ? pageObj : null, density: baseDensity}
      if (measure(probe).fits) {
        const {microFit: _dropFit, ...rest} = pageObj
        return baseDensity ? {...rest, density: baseDensity} : {...rest, density: ''}
      }
      const fitted = fitPage(probe)
      if (fitted.fits && fitted.microFit) {
        return {...pageObj, density: baseDensity, microFit: fitted.microFit}
      }
      const {microFit: _dropFit, ...rest} = pageObj
      return {...rest, density: 'dense saga-page--dense'}
    })
    // Failed/corrupt thumbnails may not reserve visual space. Reflow their
    // article text immediately, without altering the original source pages.
    // Pack wiki articles adaptively to the current viewport while keeping
    // images anchored to their semantic sections.
    const plan = () => item?.contentType === 'news'
      ? balancePhotoCoverPage(cleanSources, fits)
      : item?.contentType === 'wiki'
        ? planAnchoredWikiPages({...item,_sourcePages:cleanSources}, fits, {balanced: true, paragraphAware: true, adaptiveComfort: true, measure})
        : planReadingPages({...item,_sourcePages:cleanSources}, fits)
    let next = plan()
    if (!next.length) return item.pages
    return applyBoundedMicroFit(rebalanceTextPages(next, fits))
  } catch (error) {
    console.warn('Screen pagination deferred:', error?.message || error)
    return item.pages
  } finally {fixture.remove()}
}

const dictionary = {
  coincidence: 'Two events happening together by chance.', rotates: 'Turns around a central point or axis.',
  gravity: 'The force that attracts objects towards each other.', gradually: 'Slowly, over a period of time.',
  synchronized: 'Happening or moving at the same time or speed.', remarkable: 'Unusual or surprising in a way that deserves attention.',
  misleading: 'Giving someone the wrong idea or impression.', celestial: 'Related to the sky or outer space.',
  neighbour: 'Someone or something that is nearby.', secrets: 'Things that are not yet known or understood.',
  exploring: 'Trying to discover more about something.', memories: 'Things you remember from the past.',
  emotions: 'Feelings such as happiness, fear, or sadness.', recall: 'To remember something.',
  surroundings: 'The things and conditions around a person or place.', fungi: 'Living organisms such as mushrooms and moulds.',
  nutrients: 'Substances that living things need to grow and stay healthy.', underground: 'Below the surface of the ground.',
  ecosystems: 'Communities of living things interacting with their environment.',
}

// Offline definitions for common words in the included stories.
// They remain available when a network dictionary cannot be reached.
const offlineDictionary = {
  ...dictionary,
  noticed: 'Saw, observed, or became aware of something.',
  notice: 'To see or become aware of something.',
  earth: 'The planet on which we live.',
  moon: 'The natural object that moves around Earth and is visible in the sky.',
  seems: 'Appears to be true or to have a particular quality.',
  face: 'The visible front or surface of something.',
  night: 'The part of each day when it is dark.',
  travels: 'Moves from one place to another.',
  rate: 'The speed at which something happens.',
  axis: 'An imaginary line around which something turns.',
  rotates: 'Turns around a central point or axis.',
  coincidence: 'Two events happening together by chance.',
  synchronized: 'Happening or moving at the same time or speed.',
  remarkable: 'Unusual or surprising in a way that deserves attention.',
  gravity: 'The force that attracts objects towards each other.',
  gradually: 'Slowly, over a period of time.',
  billions: 'Groups of one thousand million.',
  slowed: 'Made something move or happen less quickly.',
  pattern: 'A regular or repeated way in which something happens.',
  misleading: 'Giving someone the wrong idea or impression.',
  phrase: 'A group of words that has a particular meaning.',
  receives: 'Gets something that is given, sent, or provided.',
  sunlight: 'Light that comes from the Sun.',
  discoveries: 'Things found or learned for the first time.',
  scientists: 'People who study the natural world through research.',
  missions: 'Important tasks or journeys carried out for a purpose.',
  surface: 'The outside or top layer of something.',
  dreams: 'Images, thoughts, and feelings experienced during sleep.',
  dream: 'A series of images or experiences in the mind during sleep.',
  sleep: 'A natural state of rest in which you are not conscious.',
  surprisingly: 'In a way that is unexpected.',
  disappear: 'To stop being visible or present.',
  memories: 'Things you remember from the past.',
  emotions: 'Feelings such as happiness, fear, or sadness.',
  experiences: 'Events that happen to someone and affect them.',
  recall: 'To remember something.',
  notebook: 'A book of blank pages used for writing notes.',
  forest: 'A large area of land covered mainly with trees.',
  trees: 'Tall plants with a wooden trunk and branches.',
  roots: 'Parts of a plant that grow underground and absorb water.',
  fungi: 'Organisms such as mushrooms and moulds.',
  nutrients: 'Substances that living things need to grow and stay healthy.',
  chemical: 'Related to substances and the way they react.',
  signals: 'Actions or signs used to communicate information.',
  underground: 'Below the surface of the ground.',
  resources: 'Useful materials or supplies.',
  networks: 'Systems of connected people or things.',
  ecosystems: 'Communities of living things interacting with their environment.',
  surroundings: 'The things and conditions around a person or place.',
}

const wordCandidates = word => {
  const candidates = [word]
  if (word.endsWith('ied') && word.length > 4) candidates.push(word.slice(0, -3) + 'y')
  if (word.endsWith('ed') && word.length > 3) candidates.push(word.slice(0, -1), word.slice(0, -2))
  if (word.endsWith('ies') && word.length > 4) candidates.push(word.slice(0, -3) + 'y')
  if (word.endsWith('ing') && word.length > 5) candidates.push(word.slice(0, -3), word.slice(0, -3) + 'e')
  if (word.endsWith('s') && word.length > 3) candidates.push(word.slice(0, -1))
  return [...new Set(candidates)]
}

const offlineMeaning = word => {
  for (const candidate of wordCandidates(word)) {
    if (offlineDictionary[candidate]) return offlineDictionary[candidate]
  }
  return ''
}

const initialWords = () => {
  try {
    const saved = JSON.parse(safeLocalStorage()?.getItem('dailyLoreWords') || '[]')
    return migrateSavedWords(saved, offlineMeaning)
  } catch { return [] }
}

function HighlightedContext({ sentence, word }) {
  const segments = splitHighlightedContext(sentence, word)
  return segments.map((seg, idx) =>
    seg.match
      ? <mark key={idx} className="saga-context-highlight">{seg.text}</mark>
      : <Fragment key={idx}>{seg.text}</Fragment>
  )
}

function Icon({ name, size = 24 }) {
  const paths = {
    book: <><path d="M12 6.5C9.5 4.6 6.5 4.2 3 5v14c3.5-.8 6.5-.4 9 1.5 2.5-1.9 5.5-2.3 9-1.5V5c-3.5-.8-6.5-.4-9 1.5Z"/><path d="M12 6.5v14"/></>,
    bookmark: <path d="M6 3.5h12v17l-6-4-6 4v-17Z"/>,
    layers: <><rect x="4" y="5" width="16" height="14" rx="2"/><path d="M8 9h8M8 13h5"/></>,
    left: <path d="m14 5-7 7 7 7"/>, right: <path d="m10 5 7 7-7 7"/>,
    close: <path d="M5 5l14 14M19 5 5 19"/>, check: <path d="m5 12 4 4L19 6"/>,
    volume: <><path d="M4 9v6h4l5 4V5L8 9H4Z"/><path d="M17 9a5 5 0 0 1 0 6"/></>,
    shuffle: <><path d="M16 3h5v5"/><path d="M4 20 21 3"/><path d="M21 16v5h-5"/><path d="M15 15l6 6"/><path d="M4 4l5 5"/></>,
    search: <><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></>,
    user: <><circle cx="12" cy="8.5" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/></>,
    up: <path d="m5 14 7-7 7 7"/>, down: <path d="m5 10 7 7 7-7"/>,
  }
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>
}

const dictLookupCache = createDictionaryCache({ storage: null })

function maskEmail(email) {
  const raw = String(email || '').trim()
  const at = raw.indexOf('@')
  return at > 0 ? `${raw.slice(0, 1)}***${raw.slice(at)}` : raw
}

function App() {
  const [tab, setTab] = useState('read')
  const [storyIndex, setStoryIndex] = useState(0)
  const [readingLevel, setReadingLevel] = useState(() => loadNewsLevel(safeLocalStorage()))
  const [indicatorLevel, setIndicatorLevel] = useState(readingLevel)
  const [levelPhase, setLevelPhase] = useState('idle')
  const levelTargetRef = useRef(readingLevel)
  const levelTimerRef = useRef(null)
  const levelRafRef = useRef(0)
  const levelRaf2Ref = useRef(0)
  const readingLevelRef = useRef(readingLevel)
  readingLevelRef.current = readingLevel
  const [stories, setStories] = useState([])
  const [feedCursor, setFeedCursor] = useState(0)
  const [feedDone, setFeedDone] = useState(false)
  const [feedLoading, setFeedLoading] = useState(true)
  const [feedRetrying, setFeedRetrying] = useState(false)
  const [waitingForNext, setWaitingForNext] = useState(false)
  const edgeActionsRef = useRef(null)
  const edgeControllerRef = useRef(null)
  if (!edgeControllerRef.current) {
    edgeControllerRef.current = createEdgeNavigation({
      advance: direction => edgeActionsRef.current?.advance(direction),
      requestMore: () => edgeActionsRef.current?.requestMore(),
      onWaitingChange: value => setWaitingForNext(value),
    })
  }
  const feedBusy = useRef(false)
  const seenRef = useRef(readLegacyHistory())
  const loadedRef = useRef(new Set())
  const seenAtRef = useRef(new Map())
  const historyDbRef = useRef(null)
  const historyReadyRef = useRef(false)
  const [page, setPage] = useState(0)
  const [pageMotion, setPageMotion] = useState(null)
  const [resume, setResume] = useState(() => loadResume(safeLocalStorage()))
  const [articlePlaying, setArticlePlaying] = useState(false)
  const [activeSentenceIndex, setActiveSentenceIndex] = useState(null)
  const articleReaderRef = useRef(null)
  if (!articleReaderRef.current) {
    articleReaderRef.current = createArticleReaderController({
      onStateChange: ({ playing }) => setArticlePlaying(playing),
      onSentenceChange: nextIdx => setActiveSentenceIndex(nextIdx),
      onAdvancePage: nextIdx => {
        setPageMotion(1)
        setPage(nextIdx)
      },
    })
  }
  const [levelSettleKey, setLevelSettleKey] = useState(0)
  const [tabSwitchedToRead, setTabSwitchedToRead] = useState(false)
  const [initialStoryReveal, setInitialStoryReveal] = useState(false)
  const hasRevealedStoryRef = useRef(false)
  useEffect(() => {
    if (pageMotion === null) return
    // Image measurements can rerender a page during its entrance animation.
    // Always clear the motion class so later pages cannot remain shifted.
    const timer = setTimeout(() => setPageMotion(null), SWIPE_SETTLE_MS + 20)
    return () => clearTimeout(timer)
  }, [page, pageMotion, storyIndex])
  useEffect(() => {
    if (!stories.length || hasRevealedStoryRef.current) return
    hasRevealedStoryRef.current = true
    setInitialStoryReveal(true)
    const timer = setTimeout(() => setInitialStoryReveal(false), SWIPE_SETTLE_MS + 40)
    return () => clearTimeout(timer)
  }, [stories.length])
  useEffect(() => {
    if (!tabSwitchedToRead) return
    const timer = setTimeout(() => setTabSwitchedToRead(false), prefersReducedMotion() ? 20 : SNAPPY_MS + 40)
    return () => clearTimeout(timer)
  }, [tabSwitchedToRead])
  const [brokenImages, setBrokenImages] = useState(() => new Set())
  const [photoVersion, setPhotoVersion] = useState(0)
  const [fontVersion, setFontVersion] = useState(0)
  useEffect(() => {
    const fonts = typeof document !== 'undefined' ? document.fonts : null
    if (!fonts) return undefined
    let active = true
    const bump = () => { if (active) setFontVersion(v => v + 1) }
    fonts.ready?.then(bump).catch(() => {})
    fonts.addEventListener?.('loadingdone', bump)
    return () => {
      active = false
      fonts.removeEventListener?.('loadingdone', bump)
    }
  }, [])
  const newestDialog = useRef(null)
  const [newest, setNewest] = useState([])
  const [openingNewest, setOpeningNewest] = useState(false)
  const [newestError, setNewestError] = useState(false)
  const [showCredits, setShowCredits] = useState(false)
  const creditsTrigger = useRef(null)
  useEffect(() => {
    if (!showCredits) return
    const trigger = creditsTrigger.current
    return () => trigger?.focus({ preventScroll: true })
  }, [showCredits])
  const [fullArticleStory, setFullArticleStory] = useState(null)
  const fullArticleOpen = Boolean(fullArticleStory)
  const markBrokenImage = image => {
    if (!image) return
    setBrokenImages(previous => {
      if (previous.has(image)) return previous
      const next = new Set(previous)
      next.add(image)
      return next
    })
  }
  useEffect(() => {
    setBrokenImages(previous => (previous.size ? new Set() : previous))
  }, [storyIndex, readingLevel])
  const [selected, setSelected] = useState('')
  const selectedRef = useRef(false)
  selectedRef.current = Boolean(selected)
  const appShellRef = useRef(null)
  const adaptiveLayoutRef = useRef(null)
  const [appHeight, setAppHeight] = useState(() => getAppHeight())
  const debugLayoutEnabled = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debugLayout') === '1'
  const resolveReaderMode = () => {
    if (typeof window === 'undefined') return 'portrait'
    const w = window.innerWidth || 0
    const h = getAppHeight() || window.innerHeight || 0
    if (h <= 320) return 'scroll-fallback'
    if (w >= 600 && h <= 520) return 'compact-landscape'
    if (w >= 960 && h >= 521) return 'desktop'
    return 'portrait'
  }
  const [readerMode, setReaderMode] = useState(() => resolveReaderMode())
  const [debugLayoutInfo, setDebugLayoutInfo] = useState(null)
  const [selectedSurface, setSelectedSurface] = useState('')
  const [selectedGlossaryEntry, setSelectedGlossaryEntry] = useState(null)
  const [selectedSentenceOverride, setSelectedSentenceOverride] = useState('')
  const [selectedPhraseContext, setSelectedPhraseContext] = useState(null)
  const [sheetClosing, setSheetClosing] = useState(false)
  const [justSavedWord, setJustSavedWord] = useState('')
  const justSavedTimerRef = useRef(null)
  const sheetOverlayRef = useRef(null)
  const sheetRef = useRef(null)
  const sheetScrollRef = useRef(null)
  const sheetDragRef = useRef(null)
  const sheetCloseTimerRef = useRef(null)
  const [staticPhrases, setStaticPhrases] = useState(null)
  const [lemmaMap, setLemmaMap] = useState(null)
  const [lookup, setLookup] = useState({ status: 'idle', options: [] })
  const [retryCount, setRetryCount] = useState(0)
  const [words, setWords] = useState(initialWords)
  const vocabStoreRef = useRef(null)
  const vocabReadyRef = useRef(false)
  const [vocabError, setVocabError] = useState('')
  const persistSenses = senses => vocabStoreRef.current.replaceAllSenses(senses).then(
    () => setVocabError(''),
    () => setVocabError('Word changes could not be saved on this device. Check available storage before leaving.')
  )
  const [prefs, setPrefs] = useState(() => {
    let savedTheme = DEFAULT_PREFERENCES.readingTheme
    try {
      const stored = safeLocalStorage()?.getItem('sagaReadingTheme')
      if (stored && ['paper', 'ft', 'sepia', 'night'].includes(stored)) savedTheme = stored
    } catch { /* private mode */ }
    return { ...DEFAULT_PREFERENCES, readingTheme: savedTheme }
  })
  const [readingProgress, setReadingProgress] = useState(DEFAULT_READING_PROGRESS)
  const readingProgressRef = useRef(DEFAULT_READING_PROGRESS)
  readingProgressRef.current = readingProgress
  const [readingTelemetry, setReadingTelemetry] = useState(DEFAULT_READING_TELEMETRY)
  const readingTelemetryRef = useRef(DEFAULT_READING_TELEMETRY)
  readingTelemetryRef.current = readingTelemetry
  const wordsRef = useRef(words)
  wordsRef.current = words
  const prefsRef = useRef(prefs)
  prefsRef.current = prefs
  const [vocabReady, setVocabReady] = useState(false)
  // Sync and the dictionary index (1 MB) are downloaded after the first page, or as soon as another tab needs them.
  const [firstPageShown, setFirstPageShown] = useState(false)
  if (!firstPageShown && (stories.length > 0 || tab !== 'read')) setFirstPageShown(true)
  const [cloudAuth, setCloudAuth] = useState(() => ({ user: null, configured: isCloudConfigured(), ready: false }))
  const cloudUserRef = useRef(null)
  cloudUserRef.current = cloudAuth.user
  const [cloudSyncStatus, setCloudSyncStatus] = useState('idle')
  const [cloudAuthError, setCloudAuthError] = useState('')
  const [cloudPromptDismissed, setCloudPromptDismissed] = useState(() => {
    try { return safeLocalStorage()?.getItem('sagaCloudPromptDismissedV1') === '1' } catch { return false }
  })
  const applyingRemoteRef = useRef(false)
  const skipCloudPushWordsRef = useRef(null)
  const coordinatorRef = useRef(null)
  const prevWordIdsRef = useRef(new Set())
  const prevWordSigsRef = useRef(new Map())
  const catalogByIdRef = useRef(new Map())
  const [manifestArchives, setManifestArchives] = useState([])
  const loadedArchiveMonthsRef = useRef(new Set())
  const [wordsQuery, setWordsQuery] = useState('')
  const [wordsStatus, setWordsStatus] = useState('all')
  const [wordsTopic, setWordsTopic] = useState('all')
  const [wordsSort, setWordsSort] = useState('recent')
  const [expandedWords, setExpandedWords] = useState(() => new Set())
  const [visibleWordLimit, setVisibleWordLimit] = useState(50)
  const wordsSentinelRef = useRef(null)
  const [removingWords, setRemovingWords] = useState(() => new Set())
  const removeTimersRef = useRef(new Map())
  const savedTokenSet = useMemo(() => buildSavedTokenSet(words, lemmaMap), [words, lemmaMap])
  const [reviewMode, setReviewMode] = useState('learning')
  const [reviewDeck, setReviewDeck] = useState(() => buildDueReviewQueue(words))
  const [reviewIndex, setReviewIndex] = useState(0)
  const [revealed, setRevealed] = useState(false)
  const [reviewImgFailed, setReviewImgFailed] = useState(false)
  const [reviewedCount, setReviewedCount] = useState(0)
  const [finished, setFinished] = useState(false)
  const [reviewExitDir, setReviewExitDir] = useState('left')
  const gesture = useRef(null)
  const suppressWordClick = useRef(false)
  const wheelLock = useRef(0)
  const wheelAccum = useRef(0)
  const pointerGesture = useRef(null)
  const lastNavigationGesture = useRef(0)
  const swipeRafRef = useRef(0)
  const swipePendingRef = useRef(null)
  const swipeTargetsRef = useRef({ surface: null, layer: null, nextLayer: null, prevLayer: null })
  const storyViewportRef = useRef(null)
  const swipeSettleTimerRef = useRef(null)
  const themeMountedRef = useRef(false)
  const themeSwitchTimerRef = useRef(null)
  const [slide, setSlide] = useState(null)
  const slideTimer = useRef(null)
  const toggleWordMastered = senseId => {
    if (!senseId) return
    setWords(current =>
      current.map(item =>
        (item.id === senseId || item.word === senseId) ? { ...item, mastered: !item.mastered } : item
      )
    )
  }
  const removeSavedWord = senseId => {
    if (!senseId || removingWords.has(senseId)) return
    const finalize = () => {
      removeTimersRef.current.delete(senseId)
      setRemovingWords(prev => {
        if (!prev.has(senseId)) return prev
        const next = new Set(prev)
        next.delete(senseId)
        return next
      })
      setWords(current => removeSavedSense(current, senseId))
      setReviewDeck(prev => prev.filter(key => key !== senseId))
      setReviewIndex(0)
      setFinished(false)
      setRevealed(false)
    }
    if (prefersReducedMotion()) {
      finalize()
      return
    }
    setRemovingWords(prev => {
      const next = new Set(prev)
      next.add(senseId)
      return next
    })
    const timer = setTimeout(finalize, WORDS_REMOVE_MS)
    removeTimersRef.current.set(senseId, timer)
  }
  useEffect(() => () => {
    articleReaderRef.current?.stop()
    clearTimeout(justSavedTimerRef.current)
    clearTimeout(slideTimer.current)
    clearTimeout(swipeSettleTimerRef.current)
    clearTimeout(themeSwitchTimerRef.current)
    cancelAnimationFrame(swipeRafRef.current)
    clearTimeout(levelTimerRef.current)
    cancelAnimationFrame(levelRafRef.current)
    cancelAnimationFrame(levelRaf2Ref.current)
    removeTimersRef.current.forEach(timer => clearTimeout(timer))
    removeTimersRef.current.clear()
  }, [])
  useEffect(() => {
    if (tab !== 'read') articleReaderRef.current?.stop()
  }, [tab])
  const story = stories[storyIndex] || null
  const currentPage = story?.pages?.[page] || null
  const paginationCacheRef = useRef(null)
  if (!paginationCacheRef.current) {
    paginationCacheRef.current = createPaginationCache(120)
  }

  const getStoryMediaSig = (item, badImages) => {
    const src = item?.contentType === 'news' ? item.pages : (item?._sourcePages || item?.pages || [])
    return src
      .map(p => {
        if (!p?.image) return ''
        if (badImages?.has?.(p.image)) return 'X'
        const asset = photoResult(p.image)
        if (!asset) return 'P'
        if (asset.failed) return 'X'
        return `${asset.width || 0}x${asset.height || 0}`
      })
      .filter(Boolean)
      .join(',')
  }

  const getStoryContentSig = item => {
    const src = item?.contentType === 'news' ? item.pages : (item?._sourcePages || item?.pages || [])
    const headline = displayHeadline(item)
    let hash = 2166136261
    const feedStr = `${headline}\u0001${src.map(p => `${p?.image || ''}\u0002${p?.text || ''}`).join('\u0003')}`
    for (let i = 0; i < feedStr.length; i++) {
      hash ^= feedStr.charCodeAt(i)
      hash = Math.imul(hash, 16777619)
    }
    return `${src.length}:${(hash >>> 0).toString(36)}`
  }

  const getCachedOrLayoutPages = (item, reader, badImages, levelOverride = null) => {
    if (!item || !reader) return item?.pages || []
    const bounds = reader.getBoundingClientRect()
    if (bounds.width < 100 || bounds.height < 220) return item.pages
    const key = makePaginationCacheKey({
      storyId: storyId(item),
      readingLevel: levelOverride || readingLevelRef.current,
      colWidth: bounds.width,
      colHeight: bounds.height,
      mediaSig: getStoryMediaSig(item, badImages),
      contentSig: getStoryContentSig(item),
      fontVersion,
    })
    const cached = paginationCacheRef.current.get(key)
    if (cached) return cached
    const measured = layoutPages(item, reader, badImages)
    if (Array.isArray(measured) && measured.length) {
      paginationCacheRef.current.set(key, measured)
    }
    return measured
  }

  const pagesSignature = pages =>
    (Array.isArray(pages) ? pages : []).map(p => `${p.image}|${p.density || ''}|${p.readingScale || ''}|${p.microFit ? `${p.microFit.bodyPx || ''}/${p.microFit.lineHeight || ''}/${p.microFit.photoMaxPx || ''}` : ''}|${p.text}`).join('\u0000')

  const commitReadingLevel = level => {
    const prevStory = stories[storyIndex] || null
    const prevPages = prevStory?.pages || []
    const prevPageIndex = page
    readingLevelRef.current = level
    setReadingLevel(level)
    try { safeLocalStorage()?.setItem(NEWS_LEVEL_KEY, level) } catch { /* private mode */ }
    const reader = document.querySelector('.story-layer:not(.outgoing) .reader-gesture')
    const target = prevStory?.levelVariants ? paginateStory(applyNewsLevel(prevStory, level)) : null
    const targetPages = target && reader
      ? getCachedOrLayoutPages(target, reader, brokenImages, level)
      : target?.pages
    // The feed can append shards during the outgoing level animation.
    // Apply the level to the current queue, never replace it with the click-time snapshot.
    setStories(current => current.map(item => {
      if (!item.levelVariants) return item
      if (item === prevStory) return { ...target, pages: targetPages }
      return paginateStory(applyNewsLevel(item, level))
    }))
    if (targetPages && targetPages.length) {
      if (isFixedCardStory(prevStory)) {
        setPage(prevPageIndex >= prevPages.length ? targetPages.length : Math.min(prevPageIndex, targetPages.length - 1))
      } else {
        setPage(mapSemanticPageIndex(prevPages, prevPageIndex, targetPages))
      }
    } else {
      setPage(0)
    }
    setPageMotion(null)
    setLevelSettleKey(k => k + 1)
  }

  const changeReadingLevel = level => {
    if (!isNewsLevel(level) || level === levelTargetRef.current) return
    clearTimeout(levelTimerRef.current)
    cancelAnimationFrame(levelRafRef.current)
    cancelAnimationFrame(levelRaf2Ref.current)
    levelTargetRef.current = level
    setIndicatorLevel(level)
    stopSpeech()
    if (prefersReducedMotion() || tab !== 'read') {
      setLevelPhase('idle')
      commitReadingLevel(level)
      return
    }
    setLevelPhase('out')
    levelTimerRef.current = setTimeout(() => {
      levelTimerRef.current = null
      commitReadingLevel(level)
      levelRafRef.current = requestAnimationFrame(() => {
        levelRaf2Ref.current = requestAnimationFrame(() => {
          setLevelPhase('in')
          levelTimerRef.current = setTimeout(() => {
            levelTimerRef.current = null
            setLevelPhase('idle')
          }, 185)
        })
      })
    }, 85)
  }

  // Recalculate before paint when dimensions change; hit pagination cache in O(1)
  // when already warmed for (storyId, readingLevel, rounded viewport size).
  useLayoutEffect(() => {
    if (tab !== 'read' || !story) return
    let frame = 0
    let observer
    let cancelled = false
    const applyLayout = () => {
      if (cancelled) return
      const reader = document.querySelector('.story-layer:not(.outgoing) .reader-gesture')
      if (!reader) return
      fitPhoto(reader.querySelector('.article-media img'))
      const next = getCachedOrLayoutPages(story, reader, brokenImages)
      if (pagesSignature(story.pages) !== pagesSignature(next)) {
        const previousPages = story.pages
        setStories(old => old.map((item, i) => i === storyIndex ? { ...item, pages: next } : item))
        setPage(p => mapSemanticPageIndex(previousPages, p, next))
      }
    }
    const recalculate = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(applyLayout)
    }
    // Check synchronously before paint so cached/warmed stories never flash or reflow.
    applyLayout()
    const viewport = document.querySelector('.story-viewport')
    if (viewport && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(recalculate)
      observer.observe(viewport)
    }
    window.addEventListener('resize', recalculate)
    window.visualViewport?.addEventListener('resize', recalculate)
    document.fonts?.ready.then(recalculate).catch(() => {})
    return () => { cancelled = true; cancelAnimationFrame(frame); observer?.disconnect(); window.removeEventListener('resize', recalculate); window.visualViewport?.removeEventListener('resize', recalculate) }
  }, [tab, storyIndex, stories.length, readingLevel, story?._sourcePages, story?.pages, brokenImages, photoVersion, fontVersion])

  // Layer 3 idle warming: pre-compute exact balanced pagination for storyIndex + 1
  // (and storyIndex - 1 if uncached) during idle time so vertical swipes never reflow.
  useEffect(() => {
    if (tab !== 'read' || !stories.length) return undefined
    let cancelled = false
    const warmAdjacent = () => {
      if (cancelled) return
      const reader =
        Array.from(document.querySelectorAll('.story-layer:not(.outgoing) .reader-gesture')).find(el => el.querySelector('.article-heading')) ||
        document.querySelector('.story-layer-adjacent.story-layer-next .reader-gesture') ||
        document.querySelector('.story-layer:not(.outgoing) .reader-gesture')
      if (!reader) return
      const targets = [storyIndex + 1, storyIndex - 1].filter(
        idx => idx >= 0 && idx < storiesRef.current.length
      )
      const updates = new Map()
      for (const idx of targets) {
        const targetStory = storiesRef.current[idx]
        if (!targetStory) continue
        const measured = getCachedOrLayoutPages(targetStory, reader, brokenImages)
        if (measured && pagesSignature(targetStory.pages) !== pagesSignature(measured)) {
          updates.set(idx, measured)
        }
      }
      if (!cancelled && updates.size) {
        setStories(old => {
          let changed = false
          const nextList = old.map((item, idx) => {
            const warmed = updates.get(idx)
            if (!warmed || pagesSignature(item.pages) === pagesSignature(warmed)) return item
            changed = true
            return { ...item, pages: warmed }
          })
          return changed ? nextList : old
        })
      }
    }
    let handle = null
    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      handle = window.requestIdleCallback(warmAdjacent, { timeout: 600 })
      return () => {
        cancelled = true
        window.cancelIdleCallback?.(handle)
      }
    }
    handle = setTimeout(warmAdjacent, 120)
    return () => {
      cancelled = true
      clearTimeout(handle)
    }
  }, [tab, storyIndex, stories.length, readingLevel, brokenImages, photoVersion, fontVersion])

  useLayoutEffect(() => {
    let timer = null
    const applyHeight = () => {
      if (selectedRef.current) return
      const activeTag = document.activeElement?.tagName || ''
      if (/^(INPUT|TEXTAREA|SELECT)$/i.test(activeTag)) return
      const h = getAppHeight()
      if (h > 0) {
        document.documentElement.style.setProperty('--app-h', `${h}px`)
        setAppHeight(prev => (prev === h ? prev : h))
        const nextMode = resolveReaderMode()
        setReaderMode(prev => (prev === nextMode ? prev : nextMode))
      }
    }
    const scheduleHeight = () => {
      clearTimeout(timer)
      applyHeight()
      timer = setTimeout(applyHeight, 60)
    }
    applyHeight()
    window.addEventListener('resize', scheduleHeight)
    window.addEventListener('orientationchange', scheduleHeight)
    window.visualViewport?.addEventListener('resize', scheduleHeight)
    window.visualViewport?.addEventListener('scroll', scheduleHeight)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('resize', scheduleHeight)
      window.removeEventListener('orientationchange', scheduleHeight)
      window.visualViewport?.removeEventListener('resize', scheduleHeight)
      window.visualViewport?.removeEventListener('scroll', scheduleHeight)
    }
  }, [])

  useLayoutEffect(() => {
    const shell = appShellRef.current
    if (!shell) return undefined

    const applyAdaptiveLayout = () => {
      const w = window.innerWidth || 390
      const h = appHeight || getAppHeight() || window.innerHeight || 844
      const mode = readerMode || resolveReaderMode()
      const chrome = computeAdaptiveReaderChrome({ width: w, appHeight: h, mode })
      shell.style.setProperty('--saga-nav-h', `${chrome.navH}px`)
      shell.style.setProperty('--saga-topbar-h', `${chrome.topbarH}px`)
      shell.style.setProperty('--saga-pager-h', `${chrome.pagerH}px`)
      shell.style.setProperty('--saga-side-pad', `${chrome.sidePad}px`)

      const safeBottom = mode === 'compact-landscape'
        ? 0
        : Math.max(0, (parseFloat(getComputedStyle(shell).paddingBottom) || chrome.navH) - chrome.navH)
      const availHeight = Math.max(
        120,
        mode === 'compact-landscape'
          ? h - (chrome.topbarH + 6) - (chrome.pagerH + 2) - 12
          : h - chrome.navH - safeBottom - (chrome.topbarH + 6) - (chrome.pagerH + 2) - 4
      )
      const stageWidth = Math.max(200, Math.min(w, mode === 'desktop' ? 1120 : 640) - chrome.sidePad * 2 - 8)

      const layout = computeAdaptiveReaderLayout({ width: w, appHeight: h, availHeight, stageWidth, mode })
      adaptiveLayoutRef.current = { layout, availHeight, mode }
      shell.style.setProperty('--saga-vp-title-size', `${layout.titleSize}px`)
      shell.style.setProperty('--saga-vp-title-lh', String(layout.titleLineHeight))
      shell.style.setProperty('--saga-vp-body-size', `${layout.bodySize}px`)
      shell.style.setProperty('--saga-vp-body-lh', String(layout.bodyLineHeight))
      shell.style.setProperty('--saga-vp-caption-size', `${layout.captionSize}px`)
      shell.style.setProperty('--saga-vp-caption-lh', String(layout.captionLineHeight))
      shell.style.setProperty('--saga-vp-media-h', `${layout.mediaMaxH}px`)
      shell.style.setProperty('--saga-photo-max-h', `${layout.photoMaxH}px`)
      shell.style.setProperty('--saga-adaptive-photo-max-h', `${layout.photoMaxH}px`)
      shell.style.setProperty('--saga-pad-top', `${layout.padTop}px`)
      shell.style.setProperty('--saga-title-gap', `${layout.titleGap}px`)
      shell.style.setProperty('--saga-caption-gap', `${layout.captionGap}px`)
      shell.style.setProperty('--saga-media-gap', `${layout.mediaGap}px`)
      shell.setAttribute('data-layout-fit', layout.fitStatus)

      const reader = shell.querySelector('[data-story-slot="0"] .reader-gesture') || shell.querySelector('.story-layer:not(.outgoing) .reader-gesture')
      const img = reader?.querySelector('.article-media img.hero-photo')
      if (img) fitPhoto(img)
    }

    applyAdaptiveLayout()
    let frame = 0
    const scheduleAdaptiveLayout = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(applyAdaptiveLayout)
    }
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleAdaptiveLayout) : null
    if (ro) ro.observe(shell)
    window.addEventListener('resize', scheduleAdaptiveLayout)
    return () => {
      cancelAnimationFrame(frame)
      ro?.disconnect()
      window.removeEventListener('resize', scheduleAdaptiveLayout)
    }
  }, [tab, readerMode, appHeight])

  useLayoutEffect(() => {
    if (tab !== 'read') return
    const surface = document.querySelector('[data-story-slot="0"] .page-surface')
    if (surface) surface.scrollTop = 0
    const card = surface?.querySelector('.reading-card')
    if (card) card.scrollTop = 0
  }, [tab, storyIndex, page, readingLevel])

  useLayoutEffect(() => {
    if (tab !== 'read' || !story) return undefined
    const fitActiveCard = () => {
      const reader = document.querySelector('[data-story-slot="0"] .reader-gesture[data-editorial-layout="lore-cards-v2"]')
      const surface = reader?.querySelector('.page-surface')
      if (surface) {
        surface.style.removeProperty('--saga-fit-body-size')
        surface.style.removeProperty('--saga-fit-line-height')
        surface.style.removeProperty('--saga-dyn-photo-h')
        const levelBudget = measurePagePhotoMaxH(surface, story, page, story.readingLevel || readingLevel, adaptiveLayoutRef.current, fontVersion)
        if (levelBudget) {
          surface.style.setProperty('--saga-page-photo-max-h', `${levelBudget.photoMaxH}px`)
          surface.style.setProperty('--saga-page-media-max-h', `${levelBudget.mediaMaxH}px`)
        } else {
          surface.style.removeProperty('--saga-page-photo-max-h')
          surface.style.removeProperty('--saga-page-media-max-h')
        }
      }
      const card = surface?.querySelector('.reading-card')
      const textEl = card?.querySelector('.article-text')
      if (card && surface && textEl) {
        card.classList.remove('is-scrollable')
        card.onscroll = null
      }
      const img = reader?.querySelector('.article-media img')
      if (img) fitPhoto(img)
      if (debugLayoutEnabled && textEl) {
        const cs = window.getComputedStyle(textEl)
        setDebugLayoutInfo({
          vw: window.innerWidth,
          vh: window.innerHeight,
          vvH: Math.round(window.visualViewport?.height || 0),
          appH: document.documentElement.style.getPropertyValue('--app-h') || 'unset',
          fontSize: cs.fontSize,
          lineHeight: cs.lineHeight,
          scale: '1',
          fontFamily: cs.fontFamily,
        })
      }
    }
    fitActiveCard()
    const raf = requestAnimationFrame(fitActiveCard)
    window.addEventListener('resize', fitActiveCard)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', fitActiveCard)
    }
  }, [tab, storyIndex, page, story?.pages, readingLevel, fontVersion, photoVersion, prefs.readingTheme, debugLayoutEnabled, readerMode, appHeight])


  // D12: search BOTH verified reader pools rather than selecting a single
  // 58-image feed and pretending those 58 stories are infinite.
  // Newly published chunks are checked automatically while the app is open.
  const BUFFER_TARGET = QUEUE_TARGET
  const recommendationProfileRef = useRef(loadRecommendationProfile(safeLocalStorage()))
  const poolsRef = useRef([])
  const cursorRef = useRef(0)
  const doneRef = useRef(false)
  const lastManifestCheckRef = useRef(0)
  const wasLowOnStoriesRef = useRef(false)
  const wasCriticalOnStoriesRef = useRef(false)
  const retryAttemptRef = useRef(0)
  const retryTimerRef = useRef(null)
  const feedFailedRef = useRef(false)
  const afterBusyRef = useRef(false)
  const checkAfterBusyRef = useRef(false)
  const boundaryProbeRef = useRef({key:'',time:0})
  const storiesRef = useRef(stories)
  const storyIndexRef = useRef(storyIndex)
  storiesRef.current = stories
  storyIndexRef.current = storyIndex

  const scheduleRetry = () => {
    clearTimeout(retryTimerRef.current)
    // Only auto-retry in the background when the reader already has stories on screen.
    // When empty, stop cleanly so the screen never flickers between loading and error states.
    if (!storiesRef.current.length) return
    const delay = Math.min(60000, 4000 * 2 ** Math.min(retryAttemptRef.current++, 4))
    retryTimerRef.current = setTimeout(() => loadFeed({forceCheck:true}), delay)
  }

  const loadFeed = async ({forceCheck=false, forceScan=false, urgent=false, manual=false}={}) => {
    if (!historyReadyRef.current) return
    if (manual) {
      feedFailedRef.current = false
      retryAttemptRef.current = 0
      clearTimeout(retryTimerRef.current)
    }
    if (feedBusy.current) {
      if (urgent) afterBusyRef.current = true
      if (forceCheck) checkAfterBusyRef.current = true
      return
    }
    const remaining = queuedUnread(storiesRef.current.length, storyIndexRef.current)
    const checkDue = forceCheck || refreshDue({
      remaining, checkedAt:lastManifestCheckRef.current,
      noCatalog:!poolsRef.current.length,
    })
    if (remaining>=BUFFER_TARGET && !checkDue && !forceScan && !urgent) return
    feedBusy.current = true
    if (!storiesRef.current.length || urgent) setFeedLoading(true)
    setFeedRetrying(false)
    let appended = 0
    let newIds = []
    try {
      if (checkDue) {
        const catalog = await refreshCatalog({fetchImpl:fetch,baseUrl:import.meta.env.BASE_URL,pools:poolsRef.current})
        if (!catalog.hasAvailable) throw Error(`No curated DAILY LORE release yet: ${catalog.failures.join('; ')}`)
        if (catalog.hasAvailable) {
          const nextArchives = catalog.pools?.[0]?.manifest?.archives || []
          setManifestArchives(nextArchives)
        }
        poolsRef.current = catalog.pools
        newIds = catalog.newIds || []
        lastManifestCheckRef.current = catalog.checkedAt
        // An updated manifest rewinds only THAT pool, not the current article.
        doneRef.current = poolsRef.current.every(p=>p.done)
      }
      if (forceScan) poolsRef.current = poolsRef.current.map(p=>({...p,cursor:0,done:false}))
      if (remaining<BUFFER_TARGET || urgent || forceScan || newIds.length) {
        let result = await refillCatalog({fetchImpl:fetch,baseUrl:import.meta.env.BASE_URL,
          pools:poolsRef.current,seen:seenRef.current,loaded:loadedRef.current,seenAt:seenAtRef.current,
          profile:recommendationProfileRef.current,recent:storiesRef.current.slice(Math.max(0,storyIndexRef.current-5),storyIndexRef.current+1),
          target:storiesRef.current.length===0?12:Math.min(BUFFER_TARGET,Math.max(newIds.length,urgent?1:Math.max(1,BUFFER_TARGET-remaining))),urgent,
          // The first visit waits for two files only; the rest of the queue follows while the reader reads.
          ...(storiesRef.current.length===0&&{maxShards:2}),
          newsOnly:false,
          priorityIds:new Set(newIds)})
        if (!result.items.length && result.done && !storiesRef.current.length && result.pools.some(p => (p.manifest?.total || p.manifest?.count || 0) > 0)) {
          // Replay published articles cleanly when all unread stories have been read
          const rewound = result.pools.map(p => ({ ...p, cursor: 0, done: false }))
          result = await refillCatalog({fetchImpl:fetch,baseUrl:import.meta.env.BASE_URL,
            pools:rewound,seen:new Set(),loaded:new Set(),seenAt:seenAtRef.current,
            profile:recommendationProfileRef.current,recent:[],
            target:Math.max(40,BUFFER_TARGET),urgent:false,newsOnly:false,priorityIds:new Set()})
        }
        poolsRef.current = result.pools
        doneRef.current = result.done
        cursorRef.current = result.pools.reduce((total,p)=>total+p.cursor,0)
        setFeedCursor(cursorRef.current)
        setFeedDone(doneRef.current)
        appended = result.items.length
        if (result.items.length) {
          const prepared = result.items
            .filter(item => item.contentType === 'wiki')
            .map(item => paginateStory(applyNewsLevel(item, readingLevelRef.current)))
          for (const item of prepared) catalogByIdRef.current.set(storyId(item), item)
          const completedMap = readingProgressRef.current?.completed || {}
          const freshIds = new Set(newIds)
          const buildFeedWithReplay = (pool, doneMap) => {
            const unread = buildFeedQueue(pool, doneMap)
            return unread.length ? unread : buildFeedQueue(pool, {})
          }
          setStories(old => {
            if (!old.length) return buildFeedWithReplay(prepared, completedMap)
            const existingIds = new Set(old.map(storyId))
            const unreadIncoming = buildFeedQueue(
              prepared.filter(item => !existingIds.has(storyId(item))),
              completedMap
            )
            if (!unreadIncoming.length) return old
            if (!freshIds.size) return [...old, ...unreadIncoming]
            const immediate = unreadIncoming.filter(item => freshIds.has(storyId(item)))
            const later = unreadIncoming.filter(item => !freshIds.has(storyId(item)))
            const next = Math.min(storyIndexRef.current + 1, old.length)
            return [...old.slice(0, next), ...immediate, ...old.slice(next), ...later]
          })
          feedFailedRef.current = false
        }
        if (result.errors.length) {
          console.warn('Some reader sources temporarily unavailable:',result.errors)
          if (!appended) {
            feedFailedRef.current = true
            setFeedRetrying(true)
            scheduleRetry()
          }
        } else if (!appended && !storiesRef.current.length && catalogByIdRef.current.size === 0) {
          // Stop cleanly if the catalog returned zero readable items rather than looping.
          feedFailedRef.current = true
        } else {
          if (catalogByIdRef.current.size > 0 && !storiesRef.current.length) setFeedDone(true)
          feedFailedRef.current = false
          retryAttemptRef.current = 0
          clearTimeout(retryTimerRef.current)
        }
      } else setFeedDone(doneRef.current)
      if (!appended && doneRef.current && edgeControllerRef.current.isWaiting()) {
        edgeControllerRef.current.noMore()
      }
    } catch (error) {
      console.warn('Feed temporarily unavailable:',error?.message||error)
      feedFailedRef.current = true
      setFeedRetrying(true)
      scheduleRetry()
    } finally {
      feedBusy.current = false
      setFeedLoading(false)
      if (checkAfterBusyRef.current && !feedFailedRef.current) {
        checkAfterBusyRef.current = false
        afterBusyRef.current = false
        queueMicrotask(()=>loadFeed({forceCheck:true,urgent:edgeControllerRef.current.isWaiting()}))
      } else if (afterBusyRef.current && !feedFailedRef.current) {
        afterBusyRef.current = false
        if (edgeControllerRef.current.isWaiting()) {
          if (doneRef.current) edgeControllerRef.current.noMore()
          else queueMicrotask(()=>loadFeed({forceCheck:false,urgent:true}))
        }
      } else {
        checkAfterBusyRef.current = false
        afterBusyRef.current = false
      }
    }
  }
  const refreshFeed = () => loadFeed({forceCheck:true,forceScan:true,manual:true})
  useEffect(() => {
    let stopped = false
    initializeSeenHistory().then(({seen, db, seenAt}) => {
      if (stopped) { db?.close(); return }
      seenRef.current = new Set([...seenRef.current, ...seen])
      historyDbRef.current = db
      seenAtRef.current = seenAt || new Map()
      historyReadyRef.current = true
      loadFeed({forceCheck: true})
    })
    return () => {
      stopped = true
      clearTimeout(retryTimerRef.current)
      edgeControllerRef.current.cancel()
      historyDbRef.current?.close()
    }
  }, [])
  useEffect(() => {
    if (!story) return
    const id = storyId(story)
    if (seenRef.current.has(id)) return
    seenRef.current.add(id)
    persistReadMarker(historyDbRef.current, id, seenRef.current, safeLocalStorage(), seenAtRef.current)
    recommendationProfileRef.current = rememberReading(recommendationProfileRef.current, story, safeLocalStorage())
    if (canMutateActiveOwner() && cloudUserRef.current?.uid && !applyingRemoteRef.current) {
      pushMetaToCloud(cloudUserRef.current.uid, 'readingProgress', {
        ...readingProgressRef.current,
        seenIds: [...seenRef.current].slice(-2000),
      }).catch(() => {})
    }
  }, [storyIndex, story])
  useEffect(() => {
    if (!story) return
    trackResume(safeLocalStorage(), { id: storyId(story), title: displayHeadline(story), page, pageCount: story.pages?.length || 0 })
    // Moving on in another story is an answer too: stop asking.
    if (page > 0 || storyIndex > 0) setResume(null)
  }, [story, storyIndex, page])
  // A story withdrawn from the catalogue must not be offered.
  const resumeEntry = resume && story && (poolsRef.current[0]?.index || []).find(entry => entry.id === resume.id)
  useEffect(() => {
    if (tab !== 'read' || !historyReadyRef.current || !stories.length || feedFailedRef.current || feedRetrying) return
    const remaining = queuedUnread(stories.length, storyIndex)
    const low = lowOnStories(remaining)
    const enteredLow = low && !wasLowOnStoriesRef.current
    // Layer 1: early JSON shard prefetch whenever within 4 stories of the end
    const nearShardEdge = remaining <= 4
    const enteredCritical = nearShardEdge && !wasCriticalOnStoriesRef.current
    wasLowOnStoriesRef.current = low
    wasCriticalOnStoriesRef.current = nearShardEdge
    if (feedBusy.current && (enteredLow || enteredCritical)) checkAfterBusyRef.current = true
    // Silently prefetch and append the next shard when within 4 stories of the end
    // and more shards remain in manifest.json.
    if (!feedLoading && !feedBusy.current && nearShardEdge && (!feedDone || hasUnfetchedShards(poolsRef.current))) {
      loadFeed({ forceCheck: false })
    } else if (!feedLoading && !feedBusy.current && low &&
        (enteredLow || enteredCritical || refreshDue({remaining,checkedAt:lastManifestCheckRef.current}))) {
      loadFeed({forceCheck:true})
    } else if (!feedLoading && !feedBusy.current && !feedDone && remaining < BUFFER_TARGET) {
      loadFeed()
    }
  }, [tab, storyIndex, stories.length, feedCursor, feedDone, feedLoading, feedRetrying])
  useEffect(() => {
    if (tab !== 'read' || !historyReadyRef.current || !stories.length || feedFailedRef.current) return
    // Reaching the last ready story starts an urgent scan immediately — NOT
    // only after navigating backward and forward or repeating the swipe.
    // The key and cooldown prevent tight request loops on a finished archive.
    if (storyIndex < stories.length - 1) return
    const key = `${storyIndex}:${stories.length}:${poolsRef.current.map(p=>p.version + p.cursor).join('|')}`
    const now = Date.now()
    if (boundaryProbeRef.current.key === key && now - boundaryProbeRef.current.time < 15000) return
    if (doneRef.current && !storiesRef.current.length && now - lastManifestCheckRef.current < REFRESH_INTERVAL_MS) return
    boundaryProbeRef.current = {key, time: now}
    loadFeed({urgent: true, forceCheck: doneRef.current})
  }, [tab, storyIndex, stories.length, feedLoading, feedCursor, feedDone])
  // Limit mounted article data while preserving 40 previous stories for backwards
  // navigation. Seen IDs remain in IndexedDB; saved words stay untouched.
  useEffect(() => {
    if (slide || storyIndex < 100 || tab !== 'read') return
    const remove = storyIndex - 40
    storyIndexRef.current = 40
    setStories(old => {
      const retained=old.slice(remove)
      loadedRef.current=new Set(retained.map(storyId))
      return retained
    })
    setStoryIndex(40)
  }, [storyIndex, slide, tab])
  // A forward swipe at the edge is completed as soon as its next item arrives.
  useEffect(() => {
    if (tab !== 'read') { edgeControllerRef.current.cancel(); return }
    edgeControllerRef.current.onQueueChanged(storyIndex, stories.length)
  }, [tab, storyIndex, stories.length])
  // Probe the uncached manifest and catalog index every three minutes, and
  // immediately when the reader returns to the foreground.
  // Browser readers do not contain GitHub credentials or run a scraper.
  useEffect(() => {
    const check = () => {
      if (document.visibilityState === 'visible' && !feedFailedRef.current) loadFeed({forceCheck:true})
    }
    const onOnline = () => {
      if (document.visibilityState === 'visible') loadFeed({forceCheck:true,manual:true})
    }
    const timer = setInterval(check, REFRESH_INTERVAL_MS)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('focus', check)
    window.addEventListener('online', onOnline)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('focus', check)
      window.removeEventListener('online', onOnline)
    }
  }, [])

  useEffect(() => {
    let active = true
    const store = createVocabStore({ fallbackDefinition: offlineMeaning })
    vocabStoreRef.current = store
    store.init().then(({ senses, preferences, readingProgress: savedProgress, readingTelemetry: savedTelemetry }) => {
      if (!active) return
      vocabReadyRef.current = true
      if (Array.isArray(senses)) {
        prevWordIdsRef.current = new Set(senses.map(s => s.id).filter(Boolean))
        prevWordSigsRef.current = new Map(senses.filter(s => s?.id).map(s => [s.id, senseSyncSignature(s)]))
        setWords(senses)
        setReviewDeck(buildDueReviewQueue(senses))
      }
      if (preferences) setPrefs(prev => ({ ...prev, ...preferences }))
      if (savedTelemetry) setReadingTelemetry(savedTelemetry)
      if (savedProgress) {
        readingProgressRef.current = savedProgress
        setReadingProgress(savedProgress)
        const completedMap = savedProgress.completed || {}
        if (Object.keys(completedMap).length && catalogByIdRef.current.size > 0) {
          const allKnown = [...catalogByIdRef.current.values()]
          const unread = buildFeedQueue(allKnown, completedMap)
          const rebuilt = unread.length ? unread : buildFeedQueue(allKnown, {})
          setStories(rebuilt)
          storyIndexRef.current = 0
          setStoryIndex(0)
          setPage(0)
          setFeedDone(!rebuilt.length)
        }
      }
      setVocabReady(true)
    }).catch(() => {
      if (active) setVocabError('Could not load saved words. Saving and sync are paused to protect your collection.')
    })
    return () => { active = false }
  }, [])

  // Subscribe to Firebase Auth state (auto-degrades to Local-First when unconfigured)
  useEffect(() => {
    if (!firstPageShown) return undefined
    return subscribeAuthState(next => {
      setCloudAuth(next)
      if (!next.user) setCloudSyncStatus('idle')
    })
  }, [firstPageShown])

  // Coordinate account isolation, guest/account ownership, initial sync, and realtime updates
  useEffect(() => {
    if (!vocabReady || !vocabStoreRef.current) return undefined
    if (!coordinatorRef.current) {
      coordinatorRef.current = createCloudSessionCoordinator({
        vocabStore: vocabStoreRef.current,
        getActiveState: () => ({
          senses: wordsRef.current,
          preferences: prefsRef.current,
          readingProgress: readingProgressRef.current,
          readingTelemetry: readingTelemetryRef.current,
          seenIds: [...seenRef.current],
        }),
        applyActiveState: async (next, { replaceLocal = false, partial = false } = {}) => {
          applyingRemoteRef.current = true
          try {
            if (Array.isArray(next.senses)) {
              skipCloudPushWordsRef.current = next.senses
              prevWordIdsRef.current = new Set(next.senses.map(s => s.id).filter(Boolean))
              prevWordSigsRef.current = new Map(next.senses.filter(s => s?.id).map(s => [s.id, senseSyncSignature(s)]))
              wordsRef.current = next.senses
              setWords(next.senses)
              setReviewDeck(buildDueReviewQueue(next.senses))
              persistSenses(next.senses)
            }
            if (next.preferences) {
              const mergedPrefs = partial ? { ...prefsRef.current, ...next.preferences } : next.preferences
              prefsRef.current = mergedPrefs
              setPrefs(mergedPrefs)
              for (const [k, v] of Object.entries(mergedPrefs)) {
                if (k !== 'updatedAt') vocabStoreRef.current?.savePreference(k, v).catch(() => {})
              }
              if (['A', 'B', 'C'].includes(mergedPrefs.defaultLevel)) {
                const band = mergedPrefs.defaultLevel === 'A' ? 'A1-A2' : mergedPrefs.defaultLevel === 'C' ? 'C1-C2' : 'B1-B2'
                setReadingLevel(band)
                readingLevelRef.current = band
              }
            }
            if (next.readingProgress) {
              readingProgressRef.current = next.readingProgress
              setReadingProgress(next.readingProgress)
              vocabStoreRef.current?.saveReadingProgress(next.readingProgress).catch(() => {})
              const nextSeenIds = Array.isArray(next.seenIds)
                ? next.seenIds
                : Array.isArray(next.readingProgress.seenIds)
                  ? next.readingProgress.seenIds
                  : []
              seenRef.current = new Set([
                ...(replaceLocal ? [] : seenRef.current),
                ...nextSeenIds,
                ...Object.keys(next.readingProgress.completed || {}),
              ])
              replaceSeenHistory(historyDbRef.current, seenRef.current).catch(() => {})
              const allKnown = [...catalogByIdRef.current.values()]
              if (allKnown.length) {
                const combinedRead = buildCombinedReadMap(next.readingProgress, seenRef.current)
                const cur = storiesRef.current[storyIndexRef.current]
                const curRead = cur && Boolean(combinedRead[storyId(cur)])
                const unread = buildFeedQueue(allKnown, combinedRead)
                const rebuilt = unread.length ? unread : buildFeedQueue(allKnown, {})
                if (replaceLocal || curRead) {
                  setStories(rebuilt)
                  storyIndexRef.current = 0
                  setStoryIndex(0)
                  setPage(0)
                  setFeedDone(!rebuilt.length)
                }
              }
            }
            if (next.readingTelemetry) {
              readingTelemetryRef.current = next.readingTelemetry
              setReadingTelemetry(next.readingTelemetry)
              vocabStoreRef.current?.saveReadingTelemetry(next.readingTelemetry).catch(() => {})
            }
          } finally {
            applyingRemoteRef.current = false
          }
        },
        getActiveOwner,
        setActiveOwner,
        getLastCloudUid,
        setLastCloudUid,
        getOwnerTransition,
        setOwnerTransition,
        clearOwnerTransition,
        hasLegacyCloudMarkers,
        readDeletedSenseMap,
        replaceDeletedSenseMap,
        hasCloudDirty,
        markCloudDirty,
        syncFn: syncLocalAndCloud,
        flushFn: flushOutboxToCloud,
        subscribeFn: subscribeUserCloud,
        flushDelayMs: 300_000,
        signOutFn: signOutGoogle,
        getCurrentAuthUser,
        onStatus: setCloudSyncStatus,
      })
    }
    const coordinator = coordinatorRef.current
    if (cloudAuth.ready) {
      coordinator.handleAuthResolved(cloudAuth.user).catch(() => {})
    }

    const onOnline = () => {
      if (cloudAuth.ready && cloudAuth.user?.uid) coordinator.triggerSync().catch(() => {})
    }
    const onVisible = () => {
      // Hidden: send what is waiting before the phone freezes the tab. Visible: catch up.
      if (cloudAuth.ready && cloudAuth.user?.uid) {
        coordinator.triggerSync().catch(() => {})
      }
    }
    const onOffline = () => setCloudSyncStatus('offline')
    const onStorage = e => {
      if (e.key === 'sagaActiveOwnerV1') {
        coordinator.handleExternalOwnerChange(e.newValue)
      }
    }
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    window.addEventListener('storage', onStorage)
    document.addEventListener('visibilitychange', onVisible)

    return () => {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('storage', onStorage)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [cloudAuth.ready, cloudAuth.user?.uid, vocabReady])

  const handleGoogleSignIn = async () => {
    setCloudAuthError('')
    if (!cloudAuth.configured) {
      setCloudAuthError('Local-only mode on this build')
      return
    }
    setCloudSyncStatus('syncing')
    const res = await signInWithGoogle()
    if (!res.ok) {
      setCloudSyncStatus('idle')
      if (res.reason !== 'auth/popup-closed-by-user') {
        setCloudAuthError('Sign-in did not complete. Please try again.')
      }
    }
  }

  const handleGoogleSignOut = async () => {
    setCloudAuthError('')
    if (coordinatorRef.current) {
      const res = await coordinatorRef.current.safeSignOut()
      if (!res?.ok) {
        setCloudAuthError('Could not safely save offline progress before signing out.')
      }
      return
    }
    await signOutGoogle()
  }

  const dismissCloudPrompt = () => {
    setCloudPromptDismissed(true)
    try { safeLocalStorage()?.setItem('sagaCloudPromptDismissedV1', '1') } catch { /* private mode */ }
  }

  const canMutateActiveOwner = () => {
    if (coordinatorRef.current?.isSessionStale?.()) return false
    const uid = cloudUserRef.current?.uid
    if (uid) {
      const owner = getActiveOwner()
      if (owner && owner !== uid) return false
    }
    return true
  }

  const persistProgress = updater => {
    setReadingProgress(prev => {
      const next = typeof updater === 'function' ? updater(prev) : updater
      readingProgressRef.current = next
      if (!canMutateActiveOwner()) return next
      vocabStoreRef.current?.saveReadingProgress(next).catch(() => {})
      if (cloudUserRef.current?.uid && !applyingRemoteRef.current) {
        const payload = { ...next, seenIds: [...seenRef.current].slice(-2000) }
        if (coordinatorRef.current) coordinatorRef.current.enqueueMetaChange('readingProgress', payload).catch(() => {})
        else pushMetaToCloud(cloudUserRef.current.uid, 'readingProgress', payload).catch(() => {})
      }
      return next
    })
  }

  const persistTelemetry = updater => {
    setReadingTelemetry(prev => {
      const next = typeof updater === 'function' ? updater(prev) : updater
      readingTelemetryRef.current = next
      if (next !== prev && canMutateActiveOwner()) {
        vocabStoreRef.current?.saveReadingTelemetry(next).catch(() => {})
        if (cloudUserRef.current?.uid && !applyingRemoteRef.current) {
          if (coordinatorRef.current) coordinatorRef.current.enqueueMetaChange('readingTelemetry', next).catch(() => {})
          else pushMetaToCloud(cloudUserRef.current.uid, 'readingTelemetry', next).catch(() => {})
        }
      }
      return next
    })
  }

  const recordTodayStreak = () => {
    const today = todayDateKey()
    persistProgress(prev => {
      if (prev.streakDates.includes(today)) return prev
      return { ...prev, streakDates: [...prev.streakDates, today].sort() }
    })
  }

  const markStoryCompleted = item => {
    if (!item) return
    const id = storyId(item)
    const today = todayDateKey()
    persistTelemetry(prev =>
      recordTelemetrySession(prev, {
        storyId: id,
        level: readingLevelRef.current,
        totalWords: countStoryWords(item),
        completed: true,
      })
    )
    persistProgress(prev => {
      if (prev.completed[id]) {
        if (prev.streakDates.includes(today)) return prev
        return { ...prev, streakDates: [...prev.streakDates, today].sort() }
      }
      const nextCompleted = {
        ...prev.completed,
        [id]: {
          storyId: id,
          completedAt: Date.now(),
          level: readingLevelRef.current,
          title: displayHeadline(item),
          category: String(item.category || item.topic || 'General').trim(),
          cardCount: (item._sourcePages || item.pages || []).length,
        },
      }
      const nextDates = prev.streakDates.includes(today)
        ? prev.streakDates
        : [...prev.streakDates, today].sort()
      const nextInProgress = prev.inProgress?.storyId === id ? null : prev.inProgress
      return { completed: nextCompleted, streakDates: nextDates, inProgress: nextInProgress }
    })
  }

  const markStoryUnread = targetId => {
    if (!targetId) return
    persistProgress(prev => {
      if (!prev.completed[targetId]) return prev
      const nextCompleted = { ...prev.completed }
      delete nextCompleted[targetId]
      const allKnown = [...catalogByIdRef.current.values()]
      if (allKnown.length) {
        const rebuilt = buildFeedQueue(allKnown, nextCompleted)
        setStories(rebuilt)
        storyIndexRef.current = 0
        setStoryIndex(0)
        setPage(0)
      }
      return { ...prev, completed: nextCompleted }
    })
  }

  const ensureArchiveShardsLoaded = async () => {
    if (!manifestArchives.length) return []
    const loaded = []
    for (const shard of manifestArchives) {
      if (!shard?.path || loadedArchiveMonthsRef.current.has(shard.month)) continue
      loadedArchiveMonthsRef.current.add(shard.month)
      try {
        const raw = await fetchArchiveShard(fetch, import.meta.env.BASE_URL, shard.path)
        const prepared = raw
          .filter(item => item.contentType === 'wiki')
          .map(item => paginateStory(applyNewsLevel(item, readingLevelRef.current)))
        for (const item of prepared) catalogByIdRef.current.set(storyId(item), item)
        loaded.push(...prepared)
      } catch {
        loadedArchiveMonthsRef.current.delete(shard.month)
      }
    }
    return loaded
  }

  // Auto-mark story completed after dwelling >= 1.5s on its final card (N/N).
  useEffect(() => {
    if (tab !== 'read' || !story || !Array.isArray(story.pages) || !story.pages.length) return undefined
    const lastIdx = story.pages.length - 1
    if (page === lastIdx) {
      const timer = setTimeout(() => markStoryCompleted(story), 1500)
      return () => clearTimeout(timer)
    }
    if (page > 0 && page < lastIdx) {
      const id = storyId(story)
      persistProgress(prev => {
        if (prev.inProgress?.storyId === id && prev.inProgress?.cardIndex === page) return prev
        return { ...prev, inProgress: { storyId: id, cardIndex: page, updatedAt: Date.now() } }
      })
    }
    return undefined
  }, [tab, story, page])

  useEffect(() => {
    if (!vocabReadyRef.current || !vocabStoreRef.current) return
    if (skipCloudPushWordsRef.current === words) {
      skipCloudPushWordsRef.current = null
      return
    }
    if (!canMutateActiveOwner()) return
    persistSenses(words)
    const nextIds = new Set(words.map(w => w.id).filter(Boolean))
    const prevSigs = prevWordSigsRef.current
    const removedIds = [...prevWordIdsRef.current].filter(id => !nextIds.has(id))
    const changedSenses = words.filter(w => w?.id && prevSigs.get(w.id) !== senseSyncSignature(w))
    prevWordIdsRef.current = nextIds
    prevWordSigsRef.current = new Map(words.filter(w => w?.id).map(w => [w.id, senseSyncSignature(w)]))
    const uid = coordinatorRef.current?.getActiveUid?.() || cloudUserRef.current?.uid
    if (!uid || applyingRemoteRef.current) {
      if (!uid && words.length > 0 && !getActiveOwner()) setActiveOwner('guest')
      return
    }
    const ownerNow = getActiveOwner()
    if (ownerNow && ownerNow !== uid) return
    if (changedSenses.length === 0 && removedIds.length === 0) return
    for (const id of removedIds) recordDeletedSense(id, uid)
    coordinatorRef.current?.enqueueSenseChanges({ upsert: changedSenses, removeIds: removedIds }).catch(() => {})
  }, [words])

  useEffect(() => {
    setVisibleWordLimit(50)
  }, [wordsQuery, wordsStatus, wordsTopic, wordsSort, tab])

  useEffect(() => {
    if (tab !== 'words' || typeof IntersectionObserver === 'undefined') return undefined
    const el = wordsSentinelRef.current
    if (!el) return undefined
    const observer = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) {
        setVisibleWordLimit(n => n + 50)
      }
    }, { rootMargin: '220px 0px' })
    observer.observe(el)
    return () => observer.disconnect()
  }, [tab, wordsQuery, wordsStatus, wordsTopic, wordsSort, words.length, visibleWordLimit])

  useEffect(() => { setWords(current => current.map(item => !item.definition && offlineMeaning(item.word) ? { ...item, definition: offlineMeaning(item.word) } : item)) }, [])
  const selectedSavedSenses = useMemo(() => {
    const key = normalizeWordKey(lookup.lemma || selected)
    const fallbackKey = normalizeWordKey(selected)
    if (!key && !fallbackKey) return []
    return words.filter(w => {
      const wk = normalizeWordKey(w.word)
      return wk === key || wk === fallbackKey
    })
  }, [words, selected, lookup.lemma])
  const selectedSaved = selectedSavedSenses[0] || null
  const activeMeaning = selectContextualMeaning(lookup.options || [])
  const activeGlossary = Array.isArray(story?.glossary) ? story.glossary : null
  const highlightTarget = selectedSurface || selected
  // Avoid lookbehind regex: Safari on iOS 15 cannot parse it and may show a blank screen.
  const sentenceParts = (currentPage?.text || '').match(/[^.!?]+[.!?]*|[^.!?]+$/g) || [currentPage?.text || '']
  const selectedSentence = selectedSentenceOverride || (tab === 'words' && selectedSaved?.sentence) || sentenceParts.find(sentence => {
    const low = sentence.toLowerCase()
    const targetLow = (highlightTarget || '').toLowerCase()
    if (targetLow && targetLow.includes(' ')) return low.includes(targetLow)
    return low.split(/[^a-z'’-]+/).includes(targetLow || selected) || low.split(/[^a-z]+/).includes(targetLow || selected)
  })?.trim() || (tab !== 'read' && selectedSaved?.sentence) || currentPage?.text || ''

  const stopSpeech = () => {
    articleReaderRef.current?.stop()
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel()
    }
  }

  const clearDictionaryNow = () => {
    clearTimeout(sheetCloseTimerRef.current)
    sheetCloseTimerRef.current = null
    sheetDragRef.current = null
    setSheetClosing(false)
    setSelected('')
    setSelectedSurface('')
    setSelectedGlossaryEntry(null)
    setSelectedSentenceOverride('')
    setSelectedPhraseContext(null)
  }

  const closeDictionary = ({ immediate = false } = {}) => {
    stopSpeech()
    if (!selected) return
    clearDictionaryNow()
  }

  useEffect(() => () => { clearTimeout(sheetCloseTimerRef.current) }, [])

  useEffect(() => {
    if (!selected) return
    const onEscape = event => { if (event.key === 'Escape') closeDictionary() }
    window.addEventListener('keydown', onEscape)
    return () => window.removeEventListener('keydown', onEscape)
  }, [selected, sheetClosing])

  useEffect(() => {
    if (!firstPageShown) return undefined
    let active = true
    Promise.all([loadPhraseMap(), loadLemmaMap()])
      .then(([phrases, lemmas]) => {
        if (!active) return
        if (phrases && Object.keys(phrases).length) setStaticPhrases(phrases)
        if (lemmas && Object.keys(lemmas).length) setLemmaMap(lemmas)
      })
      .catch(() => {})
    return () => { active = false }
  }, [firstPageShown])

  useEffect(() => {
    if (!selected) return
    const rawTerm = selectedSurface || selected
    const activeStoryObj = fullArticleStory || story
    // Tier 1 (0ms synchronous): build-time contextual glossary + inflections + morphological lemmatizer
    const tier1 = resolveTier1Contextual(rawTerm, activeStoryObj)
      || resolveTier1Glossary(rawTerm, activeGlossary, selectedGlossaryEntry)
    const cacheKey = [activeStoryObj?.id, rawTerm, tier1?.lemma, selectedSentence].join('|')
    const cachedTier2 = dictLookupCache.get(cacheKey)

    if (tier1) {
      setLookup({ status: 'success', ...(cachedTier2 ? mergeDictionarySenses(tier1, cachedTier2) : tier1) })
      if (cachedTier2) return
      let active = true
      lookupDictionaryTerm(tier1.isPhrase ? tier1.lemma : rawTerm, {
        sentence: selectedSentence,
        glossary: null,
        glossaryEntry: null,
        phraseMap: staticPhrases,
        offlineFallback: offlineMeaning,
      })
        .then(result => {
          if (result?.options?.length) dictLookupCache.set(cacheKey, result)
          if (active && result?.options?.length) {
            setLookup({ status: 'success', ...mergeDictionarySenses(tier1, result) })
          }
        })
        .catch(() => {})
      return () => { active = false }
    }

    // Tier 1.5 (0ms synchronous): static multi-word phrase match
    const tier15 = resolveStaticPhrase(
      rawTerm,
      staticPhrases,
      lemmaMap,
      selectedGlossaryEntry,
      selectedSentence
    )
    if (tier15) {
      setLookup({ status: 'success', ...mergeDictionarySenses(null, { ...tier15, isPhrase: true }) })
      return
    }

    // Tier 2 cached hit (0ms synchronous)
    if (cachedTier2) {
      setLookup({ status: 'success', ...mergeDictionarySenses(null, cachedTier2) })
      return
    }

    let active = true
    setLookup({ status: 'loading', options: [] })
    lookupDictionaryTerm(rawTerm, {
      sentence: selectedSentence,
      glossary: activeGlossary,
      glossaryEntry: selectedGlossaryEntry,
      phraseMap: staticPhrases,
      offlineFallback: offlineMeaning,
    })
      .then(result => {
        const cleaned = mergeDictionarySenses(null, result)
        if (cleaned?.options?.length) dictLookupCache.set(cacheKey, cleaned)
        if (active) setLookup({ status: 'success', ...cleaned })
      })
      .catch(() => { if (active) setLookup({ status: 'error', options: [] }) })
    return () => { active = false }
  }, [selected, selectedSurface, selectedGlossaryEntry, selectedSentence, activeGlossary, story, fullArticleStory, staticPhrases, lemmaMap, retryCount])

  const toggleSaveMeaning = meaning => {
    if (!selected) return
    const def = formatDefinition(meaning?.definition || offlineMeaning(selected) || '')
    if (!def) return
    const canonicalWord = String(lookup.lemma || selected).trim()
    const cleanIpa = sanitizeIpaForHeadword(meaning?.phonetic || lookup.ipa || '', canonicalWord)
    const alreadySaved = selectedSavedSenses.some(
      s => normalizeSenseDef(s.definition) === normalizeSenseDef(def)
    )
    const activeStory = fullArticleStory || (tab === 'read' ? story : null)
    const resolvedPhoto = (fullArticleStory?.pages?.[0]?.image)
      || currentPage?.image
      || activeStory?.pages?.[0]?.image
      || selectedSaved?.photoUrl
      || ''
    const payload = {
      word: canonicalWord,
      displayWord: canonicalWord,
      surface: selectedSurface || selected,
      isPhrase: Boolean(lookup.isPhrase || /\s/.test(canonicalWord)),
      definition: def,
      vietnamese: '',
      cefr: resolveWordCefr(selected, meaning?.cefr || lookup.cefr || ''),
      phonetic: cleanIpa,
      partOfSpeech: meaning?.partOfSpeech || lookup.pos || '',
      example: meaning?.example || '',
      sentence: selectedSentence,
      storyTitle: activeStory ? displayHeadline(activeStory) : (selectedSaved?.storyTitle || ''),
      storyId: activeStory ? storyId(activeStory) : (selectedSaved?.storyId || ''),
      topic: activeStory?.topic || activeStory?.category || selectedSaved?.topic || '',
      photoUrl: resolvedPhoto,
      level: readingLevel,
      savedAt: Date.now(),
    }
    setWords(current => toggleSavedSense(current, payload).words)
    if (!alreadySaved) {
      setJustSavedWord(canonicalWord.toLowerCase())
      clearTimeout(justSavedTimerRef.current)
      justSavedTimerRef.current = setTimeout(() => setJustSavedWord(''), 420)
    }
  }

  const onSheetTouchStart = event => {
    if (event.touches.length !== 1 || sheetClosing) { sheetDragRef.current = null; return }
    const scrollEl = sheetScrollRef.current
    const startedInScroll = Boolean(scrollEl && scrollEl.contains(event.target))
    const canDragDown = !startedInScroll || scrollEl.scrollTop <= 0
    const canRubberUp = !startedInScroll
    const y = event.touches[0].clientY
    const now = performance.now()
    sheetDragRef.current = {
      startY: y,
      lastY: y,
      lastTime: now,
      velocity: 0,
      dy: 0,
      dragging: false,
      canDragDown,
      canRubberUp,
      startedInScroll,
    }
  }

  const onSheetTouchMove = event => {
    const drag = sheetDragRef.current
    if (!drag || event.touches.length !== 1 || sheetClosing) return
    const y = event.touches[0].clientY
    const rawDy = y - drag.startY
    if (!drag.dragging) {
      if (rawDy > 6) {
        if (!drag.canDragDown) {
          const scrollEl = sheetScrollRef.current
          if (drag.startedInScroll && scrollEl && scrollEl.scrollTop > 0) return
        }
        drag.dragging = true
      } else if (rawDy < -6 && drag.canRubberUp) {
        drag.dragging = true
      } else {
        if (rawDy < -4 && !drag.canRubberUp) drag.canDragDown = false
        return
      }
    }
    const visualDy = rawDy < 0 ? applySheetUpwardRubberBand(rawDy) : rawDy
    const now = performance.now()
    const dt = Math.max(1, now - drag.lastTime)
    const instantV = (y - drag.lastY) / dt
    drag.velocity = drag.velocity * 0.4 + instantV * 0.6
    drag.lastY = y
    drag.lastTime = now
    drag.dy = rawDy
    if (event.cancelable) event.preventDefault()
    const sheetEl = sheetRef.current
    const overlayEl = sheetOverlayRef.current
    const sheetHeight = sheetEl?.getBoundingClientRect().height || 360
    if (sheetEl) {
      sheetEl.style.transition = 'none'
      sheetEl.style.transform = `translate3d(0, ${visualDy}px, 0)`
    }
    if (overlayEl) {
      overlayEl.style.transition = 'none'
      overlayEl.style.opacity = String(sheetBackdropOpacity(Math.max(0, rawDy), sheetHeight))
    }
  }

  const onSheetTouchEnd = () => {
    const drag = sheetDragRef.current
    sheetDragRef.current = null
    if (!drag || !drag.dragging) return
    const sheetEl = sheetRef.current
    const overlayEl = sheetOverlayRef.current
    const sheetHeight = sheetEl?.getBoundingClientRect().height || 360
    if (shouldDismissSheet(drag.dy, sheetHeight, drag.velocity)) {
      stopSpeech()
      clearDictionaryNow()
    } else {
      const springMs = prefersReducedMotion() ? 0 : SHEET_OPEN_MS
      if (sheetEl) {
        sheetEl.style.transition = springMs ? `transform ${springMs}ms ${SPRING_EASING}` : 'none'
        sheetEl.style.transform = 'translate3d(0, 0, 0)'
      }
      if (overlayEl) {
        overlayEl.style.transition = springMs ? `opacity ${springMs}ms ${SILK_EASING}` : 'none'
        overlayEl.style.opacity = '1'
      }
      setTimeout(() => {
        if (sheetRef.current && !sheetDragRef.current) {
          sheetRef.current.style.transition = ''
          sheetRef.current.style.transform = ''
        }
        if (sheetOverlayRef.current && !sheetDragRef.current) {
          sheetOverlayRef.current.style.transition = ''
          sheetOverlayRef.current.style.opacity = ''
        }
      }, springMs + 20)
    }
  }

  // A user's chosen meaning must never be overwritten by later API responses.
  // Only fill a previously blank definition, preserving existing vocabulary.
  useEffect(() => {
    if (!selected || lookup.status !== 'success' || !activeMeaning) return
    setWords(current => {
      if (!current.some(item => item.word === selected && !item.definition)) return current
      return current.map(item => item.word === selected && !item.definition
        ? { ...item, definition: activeMeaning.definition, phonetic: activeMeaning.phonetic, partOfSpeech: activeMeaning.partOfSpeech, example: activeMeaning.example || '' }
        : item)
    })
  }, [selected, lookup])

  const speak = (value, locale) => {
    articleReaderRef.current?.playWordPronunciation(value, { speechRate: prefs.speechRate, locale })
  }
  const toggleArticleAudio = () => {
    if (articlePlaying) {
      stopSpeech()
      return
    }
    if (!story || !Array.isArray(story.pages) || story.pages.length === 0) return
    const startPage = page >= story.pages.length ? 0 : page
    if (startPage !== page) {
      setPageMotion(null)
      setPage(startPage)
    }
    articleReaderRef.current?.start({
      pages: story.pages,
      startPage,
      readingLevel: readingLevelRef.current,
      speechRate: prefs.speechRate,
    })
  }
  const changePage = direction => {
    if (!story) return
    if (direction > 0 && page >= story.pages.length - 1) markStoryCompleted(story)
    const next = Math.max(0, Math.min(story.pages.length, page + direction))
    if (next === page) return
    stopSpeech()
    setPageMotion(direction)
    setPage(next)
  }
  const navigateStory = (direction, { immediate = false } = {}) => {
    const from = storyIndexRef.current
    const fromStory = storiesRef.current[from]
    if (direction > 0 && fromStory && page >= (fromStory.pages?.length || 1) - 1) {
      markStoryCompleted(fromStory)
    }
    const next = from + direction
    if (next < 0 || next >= storiesRef.current.length) return
    stopSpeech()
    clearTimeout(slideTimer.current)
    if (typeof document !== 'undefined') {
      document.querySelectorAll('.story-layer, .story-layer-adjacent').forEach(node => {
        node.style.transition = ''
        node.style.transform = ''
        node.classList.remove('is-dragging')
      })
    }
    if (immediate) {
      setSlide(null)
      storyIndexRef.current = next
      setStoryIndex(next)
      setPage(0)
      setPageMotion(null)
      return
    }
    setSlide({ from, fromPage: page, direction, stamp: Date.now() })
    storyIndexRef.current = next
    setStoryIndex(next)
    setPage(0)
    setPageMotion(null)
    slideTimer.current = setTimeout(() => setSlide(null), prefersReducedMotion() ? 20 : SWIPE_SETTLE_MS + 20)
  }
  edgeActionsRef.current = {
    advance: navigateStory,
    requestMore: () => loadFeed({urgent: true, forceCheck: doneRef.current}),
  }
  const changeStory = (direction, options) => {
    if (direction > 0) edgeControllerRef.current.forward(storyIndexRef.current, storiesRef.current.length, options)
    else if (direction < 0) edgeControllerRef.current.backward(storyIndexRef.current, options)
  }
  const cacheSwipeTargets = () => {
    if (typeof document === 'undefined') return swipeTargetsRef.current
    const targets = {
      surface: document.querySelector('.story-layer:not(.outgoing) .page-surface'),
      layer: document.querySelector('.story-layer:not(.outgoing)'),
      nextLayer: document.querySelector('.story-layer-adjacent.story-layer-next'),
      prevLayer: document.querySelector('.story-layer-adjacent.story-layer-prev'),
    }
    swipeTargetsRef.current = targets
    return targets
  }
  // Interruptible 60fps iOS-grade touch tracking: GPU translate3d only, 0.25x boundary rubber-banding, zero setState during drag.
  const interruptActiveMotion = () => {
    if (typeof document === 'undefined') return
    clearTimeout(swipeSettleTimerRef.current)
    cancelAnimationFrame(swipeRafRef.current)
    swipePendingRef.current = null
    const { surface, layer, nextLayer, prevLayer } = cacheSwipeTargets()
    if (surface) {
      surface.style.transition = 'none'
      surface.classList.remove('is-dragging')
    }
    if (layer) {
      layer.style.transition = 'none'
      layer.classList.remove('is-dragging')
    }
    if (nextLayer) nextLayer.style.transition = 'none'
    if (prevLayer) prevLayer.style.transition = 'none'
  }
  const applySwipeTransform = (axis, dx, dy) => {
    if (typeof document === 'undefined' || !axis) return
    swipePendingRef.current = { axis, dx, dy }
    if (swipeRafRef.current) return
    swipeRafRef.current = requestAnimationFrame(() => {
      swipeRafRef.current = 0
      const pending = swipePendingRef.current
      if (!pending) return
      const { surface, layer, nextLayer, prevLayer } = swipeTargetsRef.current
      if (pending.axis === 'x') {
        if (!surface) return
        const atBoundary = (pending.dx > 0 && page === 0) || (pending.dx < 0 && page >= (story?.pages?.length ?? 0))
        const tx = applyRubberBand(pending.dx, atBoundary)
        surface.classList.add('is-dragging')
        surface.style.transition = 'none'
        surface.style.transform = `translate3d(${tx}px, 0, 0)`
      } else if (pending.axis === 'y') {
        if (!layer) return
        const atBoundary = (pending.dy > 0 && storyIndex === 0) || (pending.dy < 0 && storyIndex >= stories.length - 1 && feedDone)
        const ty = applyRubberBand(pending.dy, atBoundary)
        layer.classList.add('is-dragging')
        layer.style.transition = 'none'
        layer.style.transform = `translate3d(0, ${ty}px, 0)`
        if (ty < 0 && nextLayer) {
          nextLayer.style.transition = 'none'
          nextLayer.style.transform = `translate3d(0, calc(100% + ${ty}px), 0)`
          if (prevLayer) {
            prevLayer.style.transition = 'none'
            prevLayer.style.transform = 'translate3d(0, -100%, 0)'
          }
        } else if (ty > 0 && prevLayer) {
          prevLayer.style.transition = 'none'
          prevLayer.style.transform = `translate3d(0, calc(-100% + ${ty}px), 0)`
          if (nextLayer) {
            nextLayer.style.transition = 'none'
            nextLayer.style.transform = 'translate3d(0, 100%, 0)'
          }
        }
      }
    })
  }
  const releaseSwipeTransform = ({ spring = true } = {}) => {
    if (typeof document === 'undefined') return
    cancelAnimationFrame(swipeRafRef.current)
    swipeRafRef.current = 0
    swipePendingRef.current = null
    const reduced = prefersReducedMotion()
    const transitionVal = spring && !reduced ? 'transform 240ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none'
    const { surface, layer, nextLayer, prevLayer } = swipeTargetsRef.current
    if (surface) {
      surface.classList.remove('is-dragging')
      if (surface.style.transform) {
        surface.style.transition = transitionVal
        surface.style.transform = spring ? 'translate3d(0, 0, 0)' : ''
        if (!spring) surface.style.transition = ''
      }
    }
    if (layer) {
      layer.classList.remove('is-dragging')
      if (layer.style.transform) {
        layer.style.transition = transitionVal
        layer.style.transform = spring ? 'translate3d(0, 0, 0)' : ''
        if (!spring) layer.style.transition = ''
      }
    }
    if (nextLayer && nextLayer.style.transform) {
      nextLayer.style.transition = transitionVal
      nextLayer.style.transform = spring ? 'translate3d(0, 100%, 0)' : ''
      if (!spring) nextLayer.style.transition = ''
    }
    if (prevLayer && prevLayer.style.transform) {
      prevLayer.style.transition = transitionVal
      prevLayer.style.transform = spring ? 'translate3d(0, -100%, 0)' : ''
      if (!spring) prevLayer.style.transition = ''
    }
  }
  const getScrollableSurface = target => {
    // Landscape and desktop scroll the text card itself, not the page surface.
    const card = target?.closest?.('.reading-card')
    if (card && card.scrollHeight > card.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(card).overflowY)) return card
    const surface = target?.closest?.('.page-surface')
    if (!surface || surface.scrollHeight <= surface.clientHeight + 2) return null
    return surface
  }
  const canScrollSurfaceVertically = (surface, dy) => {
    if (!surface || surface.scrollHeight <= surface.clientHeight + 2) return false
    if (dy < 0) return surface.scrollTop + surface.clientHeight < surface.scrollHeight - 1
    if (dy > 0) return surface.scrollTop > 1
    return false
  }
  const finishNavigationGesture = (state, endX, endY) => {
    if (state.yieldToNativeScroll) {
      releaseSwipeTransform({ spring: false })
      return
    }
    const dx = endX - state.x
    const dy = endY - state.y
    const axis = state.axis || lockGestureAxis(dx, dy, 9)
    const now = Date.now()
    const viewportW = typeof window !== 'undefined' ? window.innerWidth : 390
    const viewportH = typeof window !== 'undefined' ? window.innerHeight : 844
    if (now - lastNavigationGesture.current < 140) {
      releaseSwipeTransform({ spring: true })
      return
    }
    if (axis === 'x' && shouldCompleteSwipe(dx, viewportW, state.vx, 22)) {
      const dir = dx < 0 ? 1 : -1
      const canMove = (dir > 0 && page < (story?.pages?.length ?? 0)) || (dir < 0 && page > 0)
      if (canMove) {
        cancelAnimationFrame(swipeRafRef.current)
        swipeRafRef.current = 0
        swipePendingRef.current = null
        lastNavigationGesture.current = now
        const { surface } = swipeTargetsRef.current
        const reduced = prefersReducedMotion()
        if (surface && !reduced) {
          surface.classList.remove('is-dragging')
          // Leave the way the finger was going, from where the finger let go.
          const leaveX = dir > 0 ? Math.min(dx, 0) - 48 : Math.max(dx, 0) + 48
          surface.style.transition = `transform ${PAGE_LEAVE_MS}ms cubic-bezier(0.22, 1, 0.36, 1), opacity ${PAGE_LEAVE_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`
          surface.style.transform = `translate3d(${leaveX}px, 0, 0)`
          surface.style.opacity = '0'
          clearTimeout(swipeSettleTimerRef.current)
          swipeSettleTimerRef.current = setTimeout(() => {
            if (surface) {
              surface.style.transition = ''
              surface.style.transform = ''
              surface.style.opacity = ''
            }
            changePage(dir)
          }, PAGE_LEAVE_MS)
        } else {
          releaseSwipeTransform({ spring: false })
          changePage(dir)
        }
        return
      }
    } else if (axis === 'y' && !canScrollSurfaceVertically(state.surface, dy) && shouldCompleteSwipe(dy, viewportH, state.vy, 22)) {
      const dir = dy < 0 ? 1 : -1
      const canMove = dir > 0 || storyIndex > 0
      if (canMove) {
        cancelAnimationFrame(swipeRafRef.current)
        swipeRafRef.current = 0
        swipePendingRef.current = null
        lastNavigationGesture.current = now
        const { layer, nextLayer, prevLayer } = swipeTargetsRef.current
        const incoming = dir > 0 ? nextLayer : prevLayer
        const reduced = prefersReducedMotion()
        if (layer && incoming && !reduced) {
          const ease240 = 'transform 240ms cubic-bezier(0.22, 1, 0.36, 1)'
          layer.classList.remove('is-dragging')
          layer.style.transition = ease240
          layer.style.transform = `translate3d(0, ${dir > 0 ? '-100%' : '100%'}, 0)`
          incoming.style.transition = ease240
          incoming.style.transform = 'translate3d(0, 0, 0)'
          clearTimeout(swipeSettleTimerRef.current)
          swipeSettleTimerRef.current = setTimeout(() => {
            navigateStory(dir, { immediate: true })
          }, 245)
        } else {
          releaseSwipeTransform({ spring: false })
          changeStory(dir)
        }
        return
      }
    }
    releaseSwipeTransform({ spring: true })
  }
  const trackGestureMove = (state, clientX, clientY) => {
    const dx = clientX - state.x
    const dy = clientY - state.y
    const now = performance.now()
    const dt = Math.max(1, now - state.lastTime)
    state.vx = state.vx * 0.4 + ((clientX - state.lastX) / dt) * 0.6
    state.vy = state.vy * 0.4 + ((clientY - state.lastY) / dt) * 0.6
    state.lastX = clientX
    state.lastY = clientY
    state.lastTime = now
    if (!state.axis) {
      state.axis = lockGestureAxis(dx, dy, 9)
      if (state.axis === 'y' && canScrollSurfaceVertically(state.surface, dy)) {
        state.yieldToNativeScroll = true
        releaseSwipeTransform({ spring: false })
        return { dx, dy }
      }
    }
    if (state.yieldToNativeScroll) return { dx, dy }
    if (state.axis) applySwipeTransform(state.axis, dx, dy)
    return { dx, dy }
  }
  // Pointer events catch edge gestures missed by touchend after late image
  // loads or a mobile browser cancel. The touch fallback is deduplicated.
  // Horizontal swipes (LOCKED_X) are NEVER blocked even if .page-surface overflows vertically.
  const isReaderControl = target => target.closest('button:not(.word-token), a, summary, select, label')
  const startPointer = event => {
    if (event.pointerType !== 'touch' || selected || fullArticleOpen || isReaderControl(event.target)) return
    interruptActiveMotion()
    const now = performance.now()
    pointerGesture.current = {
      id: event.pointerId, x: event.clientX, y: event.clientY,
      lastX: event.clientX, lastY: event.clientY, lastTime: now,
      vx: 0, vy: 0, axis: null,
      surface: getScrollableSurface(event.target),
      yieldToNativeScroll: false,
    }
  }
  const movePointer = event => {
    if (!pointerGesture.current || pointerGesture.current.id !== event.pointerId) return
    if (gesture.current) return // touch handlers already tracking this finger
    trackGestureMove(pointerGesture.current, event.clientX, event.clientY)
  }
  const endPointer = event => {
    if (!pointerGesture.current || pointerGesture.current.id !== event.pointerId) return
    const state = pointerGesture.current
    pointerGesture.current = null
    if (gesture.current) return // touchend follows and finishes this finger; finishing twice undid the motion
    finishNavigationGesture(state, event.clientX, event.clientY)
  }
  const cancelPointer = () => {
    pointerGesture.current = null
    // The browser cancels the pointer once it treats a vertical drag as a pan, while touch events go on.
    if (!gesture.current) releaseSwipeTransform({ spring: true })
  }
  const wordsByKey = useMemo(() => new Map(words.map(w => [w.id, w])), [words])
  const groupedWords = useMemo(() => groupSavedWords(words), [words])
  const savedTopics = useMemo(() => getSavedTopics(words), [words])
  const wordsView = useMemo(
    () => filterAndGroupSenses(words, { query: wordsQuery, status: wordsStatus, topic: wordsTopic, sort: wordsSort }),
    [words, wordsQuery, wordsStatus, wordsTopic, wordsSort]
  )
  const dueCount = useMemo(() => words.filter(s => isSenseDue(s)).length, [words])
  const wordCounts = useMemo(() => countWordStates(words), [words])
  const completedEntries = useMemo(
    () => Object.values(readingProgress.completed || {}).sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0)),
    [readingProgress.completed]
  )
  const activityHeatmap = useMemo(
    () => buildActivityHeatmap({ readingProgress, senses: words, months: 5 }),
    [readingProgress, words]
  )

  const READING_THEMES = [
    { id: 'paper', label: 'Paper', swatch: '#F7F6F2', ink: '#141414' },
    { id: 'ft', label: 'FT Pink', swatch: '#FFF1E5', ink: '#33302E' },
    { id: 'sepia', label: 'Sepia', swatch: '#F1E6D0', ink: '#2B2219' },
    { id: 'night', label: 'Night', swatch: '#161514', ink: '#E4E0D8' },
  ]
  const AUDIO_SPEED_STOPS = [0.75, 0.9, 1.0, 1.15, 1.25]
  const DISPLAY_SPEED_STOPS = [0.75, 1.0, 1.25]

  useEffect(() => {
    const themeId = prefs.readingTheme || 'paper'
    const root = document.documentElement
    if (themeMountedRef.current) {
      root.classList.add('is-theme-switching')
      clearTimeout(themeSwitchTimerRef.current)
      themeSwitchTimerRef.current = setTimeout(() => {
        root.classList.remove('is-theme-switching')
      }, 250)
    } else {
      themeMountedRef.current = true
    }
    root.dataset.theme = themeId
    const metaColor = READING_THEMES.find(t => t.id === themeId)?.swatch || '#F7F6F2'
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', metaColor)
  }, [prefs.readingTheme])

  const updatePreference = (key, value) => {
    setPrefs(prev => {
      const next = { ...prev, [key]: value }
      prefsRef.current = next
      if (canMutateActiveOwner() && cloudUserRef.current?.uid && !applyingRemoteRef.current) {
        if (coordinatorRef.current) coordinatorRef.current.enqueueMetaChange('preferences', next).catch(() => {})
        else pushMetaToCloud(cloudUserRef.current.uid, 'preferences', next).catch(() => {})
      }
      return next
    })
    if (canMutateActiveOwner()) {
      vocabStoreRef.current?.savePreference(key, value).catch(() => {})
    }
    if (key === 'readingTheme') {
      try { safeLocalStorage()?.setItem('sagaReadingTheme', value) } catch { /* private mode */ }
    }
    if (key === 'defaultLevel') {
      const band = value === 'A' ? 'A1-A2' : value === 'C' ? 'C1-C2' : 'B1-B2'
      try { safeLocalStorage()?.setItem(NEWS_LEVEL_KEY, band) } catch { /* private mode */ }
      if (band !== levelTargetRef.current) changeReadingLevel(band)
    }
  }
  const effectiveReviewDeck = useMemo(
    () => reviewDeck.filter(key => wordsByKey.has(key)),
    [reviewDeck, wordsByKey]
  )
  const activeReviewKey = effectiveReviewDeck.length
    ? effectiveReviewDeck[Math.min(reviewIndex, effectiveReviewDeck.length - 1)]
    : null
  const activeReviewWord = activeReviewKey ? (wordsByKey.get(activeReviewKey) || null) : null
  const activeReviewPhotoUrl = useMemo(() => resolveFlashcardImage(activeReviewWord, {
    stories,
    catalogById: catalogByIdRef.current,
    poolCache: poolsRef.current?.[0]?.cache,
    getStoryId: storyId,
    getHeadline: displayHeadline,
  }), [activeReviewWord, stories])
  useEffect(() => {
    setReviewImgFailed(false)
  }, [activeReviewKey, activeReviewPhotoUrl])
  const activeReviewMeaning = activeReviewWord
    ? (activeReviewWord.definition || offlineMeaning(activeReviewWord.word) || 'No definition yet. Open this word in Words to retry.')
    : ''
  const activeCloze = useMemo(
    () => (activeReviewWord ? buildClozeCard(activeReviewWord) : null),
    [activeReviewWord]
  )
  const activeIntervals = useMemo(
    () => (activeReviewWord ? previewReviewIntervals(activeReviewWord) : null),
    [activeReviewWord]
  )

  const startReviewSession = (mode = 'due', { shuffle = false, sourceWords = words } = {}) => {
    const keys = buildDueReviewQueue(sourceWords, { practiceAhead: mode === 'practice' || mode === 'mastered' })
    const nextDeck = shuffle ? shuffleDeckKeys(keys) : keys
    setReviewMode(mode)
    setReviewDeck(nextDeck)
    setReviewIndex(0)
    setRevealed(false)
    setReviewedCount(0)
    setFinished(false)
  }

  const handleSrsRating = gradeKey => {
    if (!activeReviewWord) return
    const updated = rateSense(activeReviewWord, gradeKey)
    setWords(current => current.map(item => (item.id === activeReviewWord.id ? updated : item)))
    recordTodayStreak()
    setReviewedCount(c => c + 1)
    setRevealed(false)
    if (reviewIndex + 1 >= effectiveReviewDeck.length) {
      setFinished(true)
    } else {
      setReviewIndex(i => i + 1)
    }
  }

  const openNewest = async entry => {
    const pool = poolsRef.current[0]
    setOpeningNewest(true)
    setNewestError(false)
    try {
      if (!newestEntries(pool).includes(entry)) throw Error('Catalog changed')
      const { items } = await refillCatalog({ fetchImpl: fetch, baseUrl: import.meta.env.BASE_URL,
        pools: [{ ...pool, index: [entry] }], target: 1 })
      if (!newestDialog.current?.open) return
      if (!items.length || poolsRef.current[0]?.manifest !== pool.manifest) throw Error('Story unavailable')
      const prepared = paginateStory(applyNewsLevel(items[0], readingLevelRef.current))
      catalogByIdRef.current.set(entry.id, prepared)
      loadedRef.current.add(entry.id)
      setStories(old => [prepared, ...old.filter(item => storyId(item) !== entry.id)])
      setStoryIndex(0)
      setPage(0)
      setPageMotion(null)
      newestDialog.current.close()
    } catch {
      setNewestError(true)
    } finally {
      setOpeningNewest(false)
    }
  }

  const openStoryFromReview = async (targetStoryId, targetTitle, startPage = 0) => {
    const matchStory = s =>
      (targetStoryId && storyId(s) === targetStoryId) || (targetTitle && displayHeadline(s) === targetTitle)
    const idx = storiesRef.current.findIndex(matchStory)
    if (idx >= 0) {
      storyIndexRef.current = idx
      setStoryIndex(idx)
      setPage(startPage)
      setPageMotion(null)
    } else {
      let found = (targetStoryId && catalogByIdRef.current.get(targetStoryId))
        || [...catalogByIdRef.current.values()].find(matchStory)
      if (!found) {
        const pool = poolsRef.current?.[0]
        if (pool?.cache instanceof Map) {
          for (const shardItems of pool.cache.values()) {
            const hit = Array.isArray(shardItems) ? shardItems.find(matchStory) : null
            if (hit) { found = hit; break }
          }
        }
        if (!found && Array.isArray(pool?.index)) {
          const entry = pool.index.find(e => (targetStoryId && e.id === targetStoryId) || (targetTitle && e.title === targetTitle))
          if (entry?.shard && /^\d{4,}$/.test(entry.shard)) {
            try {
              const res = await fetch(`${import.meta.env.BASE_URL}${pool.path}/${entry.shard}.json`)
              if (res.ok) {
                const shardItems = await res.json()
                if (Array.isArray(shardItems)) found = shardItems.find(matchStory) || null
              }
            } catch { /* fall through to archive shards */ }
          }
        }
      }
      if (!found && manifestArchives.length) {
        await ensureArchiveShardsLoaded()
        found = (targetStoryId && catalogByIdRef.current.get(targetStoryId))
          || [...catalogByIdRef.current.values()].find(matchStory)
      }
      if (found) {
        const prepared = paginateStory(applyNewsLevel(found, readingLevelRef.current))
        catalogByIdRef.current.set(storyId(prepared), prepared)
        setStories(old => {
          const existingIdx = old.findIndex(s => storyId(s) === storyId(prepared))
          if (existingIdx >= 0) {
            storyIndexRef.current = existingIdx
            setStoryIndex(existingIdx)
            return old
          }
          storyIndexRef.current = 0
          setStoryIndex(0)
          return [prepared, ...old]
        })
        setPage(startPage)
        setPageMotion(null)
      }
    }
    setTabSwitchedToRead(true)
    setTab('read')
  }

  const continueResume = () => {
    setResume(null)
    openStoryFromReview(resume.id, resume.title, resume.page)
  }
  const dismissResume = () => {
    clearResume(safeLocalStorage())
    setResume(null)
  }

  const shuffleCurrentReview = () => {
    if (effectiveReviewDeck.length < 2) return
    setReviewDeck(shuffleDeckKeys(effectiveReviewDeck))
    setReviewIndex(0)
    setRevealed(false)
    setFinished(false)
  }

  const handleReviewOutcome = (markGood, { direction } = {}) => {
    if (!activeReviewWord) return
    const targetWord = activeReviewWord
    const gradeKey = markGood ? 'good' : 'again'
    const exitDirection = direction || (markGood ? 'right' : 'left')
    setReviewExitDir(exitDirection)
    const updated = rateSense(targetWord, gradeKey)
    setWords(current => current.map(item => (item.id === targetWord.id ? updated : item)))
    recordTodayStreak()
    setReviewedCount(c => c + 1)
    if (reviewIndex + 1 >= effectiveReviewDeck.length) {
      setFinished(true)
      setRevealed(false)
    } else {
      setReviewIndex(i => i + 1)
      setRevealed(false)
    }
  }

  const onReviewCardClick = event => {
    if (event.target?.closest?.('.review-card-speak, .editorial-reveal-btn, .cloze-rate-btn')) return
    setRevealed(r => !r)
  }
  // Treat word buttons as part of the reading surface, not as navigation controls.
  // Horizontal swipes (LOCKED_X) always work; vertical swipes (LOCKED_Y) only yield
  // to native scroll when .page-surface actually overflows and is not at its edge.
  const startGesture = event => {
    if (event.touches.length !== 1 || selected || fullArticleOpen) {
      if (gesture.current) cancelGesture()
      gesture.current = null
      return
    }
    if (isReaderControl(event.target)) {
      gesture.current = null
      return
    }
    interruptActiveMotion()
    suppressWordClick.current = false
    const t = event.touches[0]
    const now = performance.now()
    gesture.current = {
      x: t.clientX, y: t.clientY, lastX: t.clientX, lastY: t.clientY,
      lastTime: now, vx: 0, vy: 0, axis: null, moved: false,
      surface: getScrollableSurface(event.target),
      yieldToNativeScroll: false,
    }
  }
  const moveGesture = event => {
    if (!gesture.current) return
    if (event.touches.length !== 1) {
      cancelGesture()
      return
    }
    const t = event.touches[0]
    const { dx, dy } = trackGestureMove(gesture.current, t.clientX, t.clientY)
    if (Math.max(Math.abs(dx), Math.abs(dy)) > 10) {
      gesture.current.moved = true
      suppressWordClick.current = true
    }
  }
  const endGesture = event => {
    if (!gesture.current || selected || fullArticleOpen) return
    const state = gesture.current
    gesture.current = null
    const t = event.changedTouches[0]
    finishNavigationGesture(state, t.clientX, t.clientY)
  }
  const cancelGesture = () => { gesture.current = null; releaseSwipeTransform({ spring: true }); suppressWordClick.current = false }
  const onWordClick = (event, word, glossaryEntry = null, surfaceText = '', sentenceText = '') => {
    if (suppressWordClick.current) {
      event.preventDefault()
      suppressWordClick.current = false
      return
    }
    stopSpeech()
    clearTimeout(sheetCloseTimerRef.current)
    sheetCloseTimerRef.current = null
    setSheetClosing(false)
    const activeStory = fullArticleStory || (tab === 'read' ? story : null)
    const cleanSentence = String(sentenceText || '').trim()
      || event?.currentTarget?.closest?.('.saga-sentence')?.textContent?.trim()
      || ''
    const rawSurface = glossaryEntry?.isStaticPhrase ? glossaryEntry.surface : surfaceText || word
    setSelectedGlossaryEntry(glossaryEntry || null)
    setSelectedSurface(rawSurface)
    setSelectedSentenceOverride(cleanSentence)
    setSelectedPhraseContext(word.includes(' ') ? { phrase: word, phraseSurface: rawSurface, mode: 'phrase' } : null)
    setSelected(word)
    if (activeStory && word) {
      persistTelemetry(prev =>
        recordTelemetrySession(prev, {
          storyId: storyId(activeStory),
          level: readingLevelRef.current,
          totalWords: countStoryWords(activeStory),
          tappedWord: word,
          completed: false,
        })
      )
    }
  }
  // Layer 2: Polite sequential image preload + decode (concurrency = 1, 250ms pause)
  // prioritized as: +1 lead -> next page -> +2, +3 leads -> later pages -> -1 lead.
  // Cancels any queued items immediately when storyIndex changes, and never
  // poisons photoLoad/brokenImages cache on background preload failure.
  useEffect(() => {
    if (tab !== 'read' || !story) return undefined
    let active = true
    const plan = collectPreloadPlan(stories, storyIndex, { brokenImages })
    const queue = buildPreloadQueue(plan)
    if (!queue.length) return undefined
    const nextLead = plan.upcomingLeads[0] || ''
    const controller = startSequentialPreload(queue, {
      pauseMs: 250,
      onItemDone: (url, result, meta) => {
        if (!active || meta?.alreadyReady || !result?.url) return
        if (url === nextLead || url === plan.previousLead || plan.currentRemaining.includes(url)) {
          setPhotoVersion(n => n + 1)
        }
      },
    })
    return () => {
      active = false
      controller.cancel()
    }
  }, [tab, storyIndex, stories, brokenImages])

  // Bonus: Silently prefetch the Wikipedia full article when the user reaches
  // the closing card (skipped when Data Saver / slow-2g is active).
  useEffect(() => {
    if (tab !== 'read' || !story) return
    if (page !== story.pages.length) return
    if (isDataSaverEnabled()) return
    prefetchFullArticle({
      sourceTitle: story.sourceTitle,
      sourcePageId: story.sourcePageId,
      title: displayHeadline(story),
    })
  }, [tab, story, page])
  // V20.1: refresh the keyboard handler whenever the page changes. V20
  // omitted `page` from the dependencies, so ArrowRight kept reading a stale
  // page index (often page 0) and could not progress beyond page 2.
  useEffect(() => {
    const onKey = event => handleReaderArrowKey(event, {
      enabled: tab === 'read' && !selected && !newestDialog.current?.open && !showCredits && !fullArticleOpen && !!story,
      onNextPage: () => changePage(1),
      onPrevPage: () => changePage(-1),
      onNextStory: () => changeStory(1),
      onPrevStory: () => changeStory(-1),
    })
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [tab, selected, showCredits, fullArticleOpen, page, storyIndex, story?.pages?.length, stories.length])

  useEffect(() => {
    if (tab !== 'review' || selected || showCredits || finished || !activeReviewWord) return
    const onReviewKey = event => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const tag = event.target?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (event.key === ' ' || event.key === 'Enter') {
        if (event.target?.closest?.('.review-card-speak, .review-shuffle-btn, .review-hint-trigger, .soft-review-btn, .cloze-rate-btn')) return
        event.preventDefault()
        setRevealed(r => !r)
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault()
        handleReviewOutcome(false, { direction: 'left' })
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        handleReviewOutcome(true, { direction: 'right' })
      }
    }
    window.addEventListener('keydown', onReviewKey)
    return () => window.removeEventListener('keydown', onReviewKey)
  }, [tab, selected, showCredits, finished, activeReviewWord, reviewIndex, effectiveReviewDeck.length])

  useEffect(() => {
    const el = storyViewportRef.current
    if (!el || tab !== 'read') return undefined
    const onNativeTouchMove = event => {
      const g = gesture.current
      if (!g || event.touches.length !== 1) return
      if (g.yieldToNativeScroll) return
      if (g.axis === 'x' || g.axis === 'y') {
        if (event.cancelable) event.preventDefault()
      }
    }
    el.addEventListener('touchmove', onNativeTouchMove, { passive: false })
    return () => el.removeEventListener('touchmove', onNativeTouchMove)
  }, [tab])

  // Desktop: wheel navigates stories instead of scrolling the reading screen,
  // unless an overflowing .page-surface still has room to scroll in that direction.
  const onReaderWheel = event => {
    if (selected || fullArticleOpen || event.ctrlKey) return
    const surface = getScrollableSurface(event.target)
    if (surface && canScrollSurfaceVertically(surface, -event.deltaY)) return
    if (event.cancelable) event.preventDefault()
    const now = Date.now()
    if (now < wheelLock.current) return
    if (wheelAccum.current && Math.sign(wheelAccum.current) !== Math.sign(event.deltaY)) wheelAccum.current = 0
    wheelAccum.current += event.deltaY
    if (Math.abs(wheelAccum.current) < 65) return
    const direction = wheelAccum.current > 0 ? 1 : -1
    wheelAccum.current = 0
    wheelLock.current = now + 650
    changeStory(direction)
  }

  // Each story has its own vertical screen; horizontal pages are independent.
  const renderStory = (item, index, pageNumber, interactive, { imagePriority = interactive ? 'high' : 'low' } = {}) => {
    const closing = pageNumber === item.pages.length
    const itemPage = closing ? null : (item.pages[pageNumber] || item.pages[0])
    const highlightActive = Boolean(interactive && articlePlaying && activeSentenceIndex !== null)
    const pagePhotoMissing = !itemPage?.image || brokenImages.has(itemPage.image)
    const coverPhotoMissing = !item.pages[0]?.image || brokenImages.has(item.pages[0].image)
    const pageHasPhoto = Boolean(!closing && !pagePhotoMissing)
    const dotTotal = item.pages.length
    const topicLabel = shortCategoryLabel(readerSection(item))
    const handleReadFullArticleClick = event => {
      if (!interactive || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
      event.preventDefault()
      stopSpeech()
      setFullArticleStory(item)
    }
    // Body paragraphs (word buttons + sentences), shared by the old layout and PageFrame.
    const renderParagraphs = () => {
      const cleanText = stripCitationMarkers(itemPage.text || '')
      const paraBlocks = splitParagraphs(cleanText)
      const blocks = paraBlocks.length ? paraBlocks : [cleanText]
      let runningSentenceIdx = 0
      return blocks.map((blockText, pIdx) => {
        const blockSentences = splitPageIntoSentences(blockText)
        return <p key={pIdx} className="article-paragraph">{blockSentences.map((seg, localIdx) => {
          const sIdx = runningSentenceIdx++
          const [, leading, core, trailing] = seg.match(/^(\s*)([\s\S]*?)(\s*)$/) || ['', '', seg, '']
          const tokens = core ? tokenizeWithGlossary(core, item.glossary, staticPhrases, lemmaMap, item.phrases) : []
          const clustered = groupTokenClusters(tokens)
          const isCurrentSentence = highlightActive && activeSentenceIndex === sIdx
          const isDimmedSentence = highlightActive && activeSentenceIndex !== sIdx
          const sentenceClass = 'saga-sentence' + (isCurrentSentence ? ' saga-sentence--active' : '') + (isDimmedSentence ? ' saga-sentence--dimmed' : '')
          const renderWordButton = (token, key) => {
            const saved = isTokenSaved(token, savedTokenSet, lemmaMap)
            const newlySaved = Boolean(saved && justSavedWord && (String(token.lookupKey || '').toLowerCase() === justSavedWord || String(token.text || '').toLowerCase() === justSavedWord))
            return <button key={key} type="button" disabled={!interactive} className={'word-token ' + (token.kind === 'glossary' ? 'glossary-token ' : token.kind === 'phrase' ? 'phrase-token ' : '') + (saved ? 'known ' : '') + (newlySaved ? 'just-saved' : '')} onClick={event => onWordClick(event, token.lookupKey, token.entry, token.text)}>{token.text}</button>
          }
          return <Fragment key={localIdx}>{leading}{core && <span className={sentenceClass} data-sentence-index={sIdx}>{clustered.map((piece, i) => {
            if (piece.kind === 'text') return piece.text
            if (piece.kind === 'cluster') {
              return <span key={i} className="saga-word-cluster">{piece.leading || ''}{renderWordButton(piece.token)}{piece.clinging || ''}</span>
            }
            return renderWordButton(piece.token, i)
          })}</span>}{trailing}</Fragment>
        })}</p>
      })
    }
    const editorialLayout = isFixedCardStory(item) ? 'lore-cards-v2' : (item.readerLayoutVersion === 3 ? 'shared' : '')
    return <div className="reader-gesture" data-reading-level={item.readingLevel || ''} data-editorial-layout={editorialLayout} data-reading-scale={isFixedCardStory(item) ? '' : (itemPage?.readingScale || '')} aria-hidden={!interactive} onTouchStart={interactive ? startGesture : undefined} onTouchMove={interactive ? moveGesture : undefined} onTouchEnd={interactive ? endGesture : undefined} onTouchCancel={interactive ? cancelGesture : undefined} onPointerDown={interactive ? startPointer : undefined} onPointerMove={interactive ? movePointer : undefined} onPointerUp={interactive ? endPointer : undefined} onPointerCancel={interactive ? cancelPointer : undefined}>
      <header className="topbar lore-reader-topbar">
        <div className="saga-topbar-slot saga-topbar-left">
          {interactive && item.levelVariants && (
            <LevelSegmentedControl readingLevel={indicatorLevel} onChange={changeReadingLevel} />
          )}
        </div>
        <button className="saga-toolbar-story newest-trigger" type="button" disabled={!interactive}
          aria-haspopup="dialog" aria-label="Newest" onClick={() => {
            stopSpeech()
            setNewest(newestEntries(poolsRef.current[0]))
            setNewestError(false)
            newestDialog.current.showModal()
          }}>
          <span className="saga-toolbar-story" title={topicLabel}>{topicLabel}</span>Newest ▾
        </button>
        <div className="saga-topbar-slot saga-topbar-right">
          {interactive && <button type="button" className={'icon-button saga-toolbar-audio' + (articlePlaying ? ' is-speaking' : '')} onClick={toggleArticleAudio} aria-pressed={articlePlaying} aria-label={articlePlaying ? 'Stop reading aloud' : 'Read aloud'} title={articlePlaying ? 'Stop reading aloud' : 'Read aloud'}><span className="audio-label" aria-hidden="true">{articlePlaying ? 'STOP' : 'LISTEN'}</span><Icon name="volume" size={18}/></button>}
        </div>
      </header>
      <div key={`${index}:${pageNumber}:${indicatorLevel}`} data-page-kind={closing ? 'end-card' : (pageHasPhoto ? 'article-media-text' : 'article-text-only')} data-level-phase={interactive ? levelPhase : 'idle'} className={'page-surface ' + (!closing && !pageHasPhoto ? 'saga-page--text-only ' : '') + (interactive && pageMotion ? (pageMotion > 0 ? 'page-enter-left' : 'page-enter-right') : '')}>
      {closing ? <section className="story-end" aria-label="Article completed">
        <div className="story-end-center"><Icon name="book" size={56}/><h2>That's the short version.</h2>
          {safeStoryUrl(item.sourceUrl) && <a className="story-end-cta" href={safeStoryUrl(item.sourceUrl)} target="_blank" rel="noopener noreferrer" onClick={handleReadFullArticleClick}>Read the full article</a>}
        </div>
        <div className="story-end-actions">
          <div className="story-end-next">Swipe up for the next story</div>
          <button type="button" className="story-credits" onClick={event => { creditsTrigger.current = event.currentTarget; setShowCredits(true) }}>Credits</button>
        </div>
      </section> : <>
      <div className={'post-head article-heading lore-article-heading ' + (pagePhotoMissing ? 'post-head--no-image ' : '') + (coverPhotoMissing ? 'post-head--cover-no-image ' : '') + (pageNumber > 0 ? 'post-head--continued ' : '') + (pageNumber > 0 && item.contentType !== 'news' ? 'article-heading-continued' : '')}>
        <h1 className={displayHeadline(item).length > 45 ? 'lore-headline-long' : ''} title={displayHeadline(item)} aria-live={item.contentType === 'news' ? 'polite' : undefined}>{displayHeadline(item)}</h1>
        {pageNumber === 0 && editorialDeck(item) && <p className="deck lore-deck">{editorialDeck(item)}</p>}
      </div>
      <div className={"article-media " + (pagePhotoMissing ? "article-media-empty" : "")}>
        <ArticlePhoto key={itemPage.image || 'no-photo'} image={pagePhotoMissing ? '' : itemPage.image}
          label={photoLabel(itemPage)} fullCaption={itemPage.caption} priority={imagePriority} background={!interactive} photoVersion={photoVersion}
          onBroken={interactive ? markBrokenImage : undefined}
          onReady={interactive ? () => setPhotoVersion(n => n + 1) : undefined} />
      </div>
      <section className={'reading-card ' + (pagePhotoMissing ? 'reading-card-no-photo' : 'reading-card-with-photo')}><div className="reading-topline" aria-hidden="true" />
        <div key={levelSettleKey ? `lvl-${levelSettleKey}` : 'lvl-0'} className={'article-text' + (levelSettleKey > 0 ? ' saga-level-settle' : '')}>{renderParagraphs()}</div>
      </section>
      </>}
      </div>
      <div className="page-control" aria-label={closing ? "Article completed" : `Page ${pageNumber + 1} of ${item.pages.length}`} data-page-num={pageNumber + 1} data-page-total={item.pages.length}>
        <div className="lore-page-row">
          <div className="lore-page-nav">
            <button type="button" className="page-arrow page-arrow-prev" aria-label="Previous page" title="Previous page (←)" disabled={!interactive || pageNumber === 0} onClick={() => changePage(-1)}><Icon name="left" size={17}/></button>
            <div className="dots" aria-hidden="true">{(() => {
              const visible = Math.min(dotTotal, 11)
              const activeDot = closing ? dotTotal - 1 : pageNumber
              const first = Math.max(0, Math.min(activeDot - Math.floor(visible / 2), dotTotal - visible))
              return Array.from({ length: visible }, (_, i) => first + i).map(i =>
                <span key={i} className={activeDot === i ? 'active' : ''}/>)
            })()}</div>
            <button type="button" className="page-arrow page-arrow-next" aria-label="Next page" title="Next page (→)" disabled={!interactive || closing} onClick={() => changePage(1)}><Icon name="right" size={17}/></button>
          </div>
        </div>
      </div>
    </div>
  }
  const sheetDepthActive = Boolean(tab === 'read' && selected && !sheetClosing)
  const openTab = key => {
    if (key === 'read' && tab === 'read' && story && storyIndex === stories.length - 1) {
      changeStory(1)
      return
    }
    setTabSwitchedToRead(key === 'read' && tab !== 'read')
    if (key === 'review' && tab !== 'review') {
      startReviewSession('learning', { sourceWords: words })
    }
    setTab(key)
    closeDictionary({ immediate: true })
  }
  return (
    <div
      ref={appShellRef}
      className={"app-shell " + (tab === "read" ? "reading-mode lore-editorial-v5" : tab === "review" ? "is-review-tab" : "")}
      data-reader-mode={readerMode}
      data-active-tab={tab}
    >
      {vocabError && <div className="vocab-error" role="alert">{vocabError}</div>}
      <main className="app-content">
        {tab === 'read' && <div ref={storyViewportRef} className={'story-viewport' + (sheetDepthActive ? ' is-depth-scaled' : '') + (tabSwitchedToRead ? ' saga-tab-enter' : '')} onWheel={onReaderWheel}>
          {(() => {
            const windowIndices = []
            if (storyIndex > 0 && stories[storyIndex - 1]) windowIndices.push(storyIndex - 1)
            if (stories[storyIndex]) windowIndices.push(storyIndex)
            if (storyIndex + 1 < stories.length && stories[storyIndex + 1]) windowIndices.push(storyIndex + 1)
            if (slide && stories[slide.from] && !windowIndices.includes(slide.from)) {
              windowIndices.unshift(slide.from)
            }
            return windowIndices.map(idx => {
              const item = stories[idx]
              const isActive = idx === storyIndex
              const isOutgoing = Boolean(slide && slide.from === idx && !isActive)
              const isPrev = !isActive && !isOutgoing && idx < storyIndex
              const cardKey = `story-card-${idx}-${storyId(item)}`
              let className = 'story-layer'
              if (isActive) {
                className += ' ' + (slide ? (slide.direction > 0 ? 'enter-from-bottom' : 'enter-from-top') : (initialStoryReveal ? 'story-layer--reveal' : ''))
              } else if (isOutgoing) {
                className += ' outgoing ' + (slide.direction > 0 ? 'slide-up' : 'slide-down')
              } else {
                className = 'story-layer-adjacent ' + (isPrev ? 'story-layer-prev' : 'story-layer-next')
              }
              const pageNum = isActive ? page : (isOutgoing ? slide.fromPage : 0)
              return (
                <div
                  key={cardKey}
                  className={className.trim()}
                  data-story-slot={isActive ? '0' : isOutgoing ? 'outgoing' : (isPrev ? '-1' : '+1')}
                  data-story-index={idx}
                  data-story-id={storyId(item)}
                  aria-hidden={!isActive || undefined}
                >
                  {renderStory(item, idx, pageNum, isActive, { imagePriority: isActive ? 'high' : 'low' })}
                </div>
              )
            })
          })()}
          {resumeEntry && (
            <aside className="resume-prompt" aria-label="Continue reading">
              <p role="status">Continue reading <strong>{resume.title}</strong>? You stopped on page {resume.page + 1}.</p>
              <div>
                <button type="button" className="cloud-touchpoint-cta" onClick={continueResume}>Continue</button>
                <button type="button" className="resume-prompt-no" onClick={dismissResume}>Not now</button>
              </div>
            </aside>
          )}
          {!story && (feedLoading ? (
            <div className="feed-skeleton" data-page-kind="loading" role="status" aria-live="polite" aria-label="Loading stories">
              <div className="feed-skeleton-bar feed-skeleton-eyebrow" aria-hidden="true" />
              <div className="feed-skeleton-head" aria-hidden="true">
                <div className="feed-skeleton-bar feed-skeleton-title" />
                <div className="feed-skeleton-bar feed-skeleton-title-short" />
              </div>
              <div className="feed-skeleton-photo" aria-hidden="true" />
              <div className="feed-skeleton-lines" aria-hidden="true">
                <div className="feed-skeleton-bar feed-skeleton-line" />
                <div className="feed-skeleton-bar feed-skeleton-line feed-skeleton-line-95" />
                <div className="feed-skeleton-bar feed-skeleton-line feed-skeleton-line-90" />
                <div className="feed-skeleton-bar feed-skeleton-line feed-skeleton-line-68" />
              </div>
              <p className="feed-skeleton-label">Loading stories...</p>
            </div>
          ) : (
            <div className="feed-empty" data-page-kind={feedDone || completedEntries.length > 0 ? 'empty' : 'error'}>
              <h2>{feedDone || completedEntries.length > 0 ? <>All caught up<span className="period">.</span></> : 'Unable to load stories right now.'}</h2>
              <p>{feedDone || completedEntries.length > 0 ? 'New stories arrive automatically every day.' : 'Please check your connection and try again.'}</p>
              {!(feedDone || completedEntries.length > 0) && (
                <button type="button" className="empty-text-link" onClick={refreshFeed}>Try again</button>
              )}
            </div>
          ))}
        </div>}
        {tab === 'words' && (
          <div key="tab-words" className="saga-tab-panel saga-tab-panel--words">
            <header className="section-header words-header">
              <span className="soft-eyebrow">Vocabulary</span>
              <h1>Saved words<span className="period">.</span></h1>
              <p className="soft-subtitle">{groupedWords.length} {groupedWords.length === 1 ? 'word' : 'words'} from your reading.</p>
            </header>
            {groupedWords.length === 0 ? (
              <div className="empty">
                <Icon name="bookmark" size={40}/>
                <h2>Your collection begins here.</h2>
                <p>Read a story, tap a word, and save it to keep learning.</p>
                <button type="button" className="empty-text-link" onClick={() => { setTabSwitchedToRead(true); setTab('read') }}>Start reading →</button>
              </div>
            ) : (
              <>
                {!cloudAuth.user && cloudAuth.configured && !cloudPromptDismissed && words.length >= 5 && (
                  <aside className="cloud-touchpoint-banner" aria-label="Back up saved words">
                    <div className="cloud-touchpoint-copy">
                      <strong>{words.length} words saved locally</strong>
                      <span>Connect Google to sync your vocabulary &amp; review streak across devices.</span>
                    </div>
                    <div className="cloud-touchpoint-actions">
                      <button type="button" className="cloud-touchpoint-cta" onClick={handleGoogleSignIn}>
                        Sign in with Google
                      </button>
                      <button type="button" className="cloud-touchpoint-dismiss" onClick={dismissCloudPrompt} aria-label="Dismiss backup reminder">
                        <Icon name="close" size={14} />
                      </button>
                    </div>
                  </aside>
                )}
                <div className="vocab-toolbar">
                  <div className="vocab-search-box">
                    <Icon name="search" size={15}/>
                    <input
                      type="search"
                      className="vocab-search-input"
                      placeholder="Search words..."
                      value={wordsQuery}
                      onChange={e => setWordsQuery(e.target.value)}
                      aria-label="Search words"
                    />
                    {wordsQuery && (
                      <button type="button" className="vocab-search-clear" onClick={() => setWordsQuery('')} aria-label="Clear search">
                        <Icon name="close" size={14}/>
                      </button>
                    )}
                  </div>
                  {savedTopics.length > 1 && (
                    <div className="vocab-topic-row" role="group" aria-label="Filter by topic">
                      <button
                        type="button"
                        className={'vocab-topic-link' + (wordsTopic === 'all' ? ' is-active' : '')}
                        aria-pressed={wordsTopic === 'all'}
                        onClick={() => setWordsTopic('all')}
                      >
                        All topics
                      </button>
                      {savedTopics.map(t => (
                        <button
                          key={t}
                          type="button"
                          className={'vocab-topic-link' + (wordsTopic === t ? ' is-active' : '')}
                          aria-pressed={wordsTopic === t}
                          onClick={() => setWordsTopic(t)}
                        >
                          {t}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {wordsView.groups.length === 0 ? (
                  <div className="vocab-no-matches">
                    <p>No saved words match this filter.</p>
                    <button type="button" className="empty-text-link" onClick={() => { setWordsQuery(''); setWordsStatus('all'); setWordsTopic('all') }}>Reset filters</button>
                  </div>
                ) : (() => {
                  const toggleExpandedWord = key => {
                    setExpandedWords(prev => {
                      const next = new Set(prev)
                      if (next.has(key)) next.delete(key)
                      else next.add(key)
                      return next
                    })
                  }
                  const renderGroupCard = (group, idx) => {
                    const multi = group.senses.length > 1
                    const allMastered = group.senses.every(s => isSenseCefrMastered(s))
                    const item = group.senses[0]
                    const isExpanded = expandedWords.has(group.key)
                    return (
                      <m.article
                        initial={{ opacity: 0, scale: 0.97 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0, scale: 0.96 }}
                        transition={{ duration: MOTION_DURATIONS.wordsList, delay: Math.min(idx, 6) * 0.015, ease: EASE_OUT_EXPO }}
                        className={'saved-item' + (isExpanded ? ' is-expanded' : ' is-collapsed') + (allMastered ? ' is-mastered' : '') + (!multi && removingWords.has(item.id) ? ' is-removing' : '')}
                        style={{ '--stagger-idx': Math.min(idx, 7) }}
                        key={`${wordsSort}:${group.key}`}
                      >
                        <div className="saved-item-top" onClick={() => toggleExpandedWord(group.key)}>
                          <div className="saved-item-head">
                            <h2 className="saved-word-title">
                              <button
                                type="button"
                                className="saved-word-open"
                                aria-expanded={isExpanded}
                                onClick={e => {
                                  e.stopPropagation()
                                  toggleExpandedWord(group.key)
                                }}
                              >
                                {group.word}
                              </button>
                            </h2>
                            {(() => {
                              const wordCefr = resolveWordCefr(group.word, item.cefr)
                              const displayPos = !multi && item.partOfSpeech
                                ? item.partOfSpeech.trim().toLowerCase().replace(/^proper\s+noun$/i, 'noun')
                                : ''
                              return (
                                <span className="saved-item-meta">
                                  {displayPos && <span className="saved-item-pos">{displayPos}</span>}
                                  {displayPos && item.phonetic && <span className="saved-item-sep" aria-hidden="true">·</span>}
                                  {item.phonetic && <span className="saved-item-ipa">{item.phonetic}</span>}
                                  {(displayPos || item.phonetic) && <span className="saved-item-sep" aria-hidden="true">·</span>}
                                  <span className="saved-item-cefr">{wordCefr}</span>
                                </span>
                              )
                            })()}
                            {!multi && isSenseCefrMastered(item) && (
                              <span className="saved-mastered-tag">Mastered</span>
                            )}
                            {!isExpanded && (item.definition || offlineMeaning(group.word)) && (
                              <p className="saved-item-def-preview">{item.definition || offlineMeaning(group.word)}</p>
                            )}
                          </div>
                          <div className="saved-item-actions">
                            <button
                              type="button"
                              className="saved-item-icon-btn saved-item-speak"
                              onClick={e => { e.stopPropagation(); speak(group.word) }}
                              aria-label={`Listen to ${group.word}`}
                              title="Listen"
                            >
                              <Icon name="volume" size={16}/>
                            </button>
                            <button
                              type="button"
                              className="saved-item-icon-btn saved-item-remove"
                              onClick={e => {
                                e.stopPropagation()
                                if (multi) group.senses.forEach(s => removeSavedWord(s.id))
                                else removeSavedWord(item.id)
                              }}
                              aria-label={`Remove ${group.word}`}
                              title="Remove"
                            >
                              <Icon name="close" size={16}/>
                            </button>
                          </div>
                        </div>
                        {isExpanded && (!multi ? (
                          <div className="saved-item-details">
                            {(item.definition || offlineMeaning(group.word)) && (
                              <p className="saved-item-def">{item.definition || offlineMeaning(group.word)}</p>
                            )}
                            {item.sentence && (
                              <blockquote className="saved-item-quote">
                                <HighlightedContext sentence={item.sentence} word={group.word} />
                              </blockquote>
                            )}
                          </div>
                        ) : (
                          <div className="saved-sense-list">
                            {group.senses.map((sense, sIdx) => {
                              const defText = sense.definition || offlineMeaning(group.word)
                              const sensePos = sense.partOfSpeech
                                ? sense.partOfSpeech.trim().toLowerCase().replace(/^proper\s+noun$/i, 'noun')
                                : ''
                              return (
                                <div
                                  key={sense.id}
                                  className={'saved-sense-item' + (isSenseCefrMastered(sense) ? ' is-mastered' : '') + (removingWords.has(sense.id) ? ' is-removing' : '')}
                                >
                                  <div className="saved-sense-head">
                                    <span className="saved-sense-meta">
                                      <span className="saved-sense-idx">{sIdx + 1}.</span>
                                      {sensePos && <span className="saved-item-pos">{sensePos}</span>}
                                      {isSenseCefrMastered(sense) && <span className="saved-mastered-tag">Mastered</span>}
                                    </span>
                                    <div className="saved-item-actions">
                                      <button
                                        type="button"
                                        className="saved-item-icon-btn saved-item-remove"
                                        onClick={() => removeSavedWord(sense.id)}
                                        aria-label={`Remove meaning ${sIdx + 1} of ${group.word}`}
                                        title="Remove meaning"
                                      >
                                        <Icon name="close" size={15}/>
                                      </button>
                                    </div>
                                  </div>
                                  {defText && <p className="saved-item-def">{defText}</p>}
                                  {sense.sentence && (
                                    <blockquote className="saved-item-quote">
                                      <HighlightedContext sentence={sense.sentence} word={group.word} />
                                    </blockquote>
                                  )}
                                </div>
                              )
                            })}
                          </div>
                        ))}
                      </m.article>
                    )
                  }

                  const totalGroups = wordsView.groups.length
                  const hasMore = visibleWordLimit < totalGroups

                  if (wordsSort === 'story' && wordsView.storySections) {
                    let rendered = 0
                    const slicedSections = []
                    for (const sec of wordsView.storySections) {
                      if (rendered >= visibleWordLimit) break
                      const take = sec.groups.slice(0, visibleWordLimit - rendered)
                      rendered += take.length
                      slicedSections.push({ ...sec, groups: take })
                    }
                    return (
                      <div className="saved-list">
                        {slicedSections.map(sec => (
                          <section key={sec.storyTitle} className="saved-story-section">
                            <h3 className="saved-story-heading">{sec.storyTitle}</h3>
                            <AnimatePresence initial={false}>{sec.groups.map((g, i) => renderGroupCard(g, i))}</AnimatePresence>
                          </section>
                        ))}
                        {hasMore && (
                          <div ref={wordsSentinelRef} className="vocab-load-more">
                            <button type="button" className="outline" onClick={() => setVisibleWordLimit(n => n + 50)}>
                              Show more ({totalGroups - visibleWordLimit} remaining)
                            </button>
                          </div>
                        )}
                      </div>
                    )
                  }

                  const visibleGroups = wordsView.groups.slice(0, visibleWordLimit)
                  return (
                    <div className="saved-list">
                      <AnimatePresence initial={false}>{visibleGroups.map((group, idx) => renderGroupCard(group, idx))}</AnimatePresence>
                      {hasMore && (
                        <div ref={wordsSentinelRef} className="vocab-load-more">
                          <button type="button" className="outline" onClick={() => setVisibleWordLimit(n => n + 50)}>
                            Show more ({totalGroups - visibleWordLimit} remaining)
                          </button>
                        </div>
                      )}
                    </div>
                  )
                })()}
              </>
            )}
          </div>
        )}
        {tab === 'review' && (
          <div key="tab-review" className="saga-tab-panel saga-tab-panel--review">
            <header className="section-header">
              <h1>Daily review<span className="period">.</span></h1>
            </header>
            {words.length === 0 ? (
              <div className="empty">
                <Icon name="layers" size={40}/>
                <h2>Nothing to review yet.</h2>
                <p>Save a few words while reading to start your daily deck.</p>
                <button type="button" className="empty-text-link" onClick={() => { setTabSwitchedToRead(true); setTab('read') }}>Start reading →</button>
              </div>
            ) : (!activeReviewWord || finished) ? (
              <div className="empty review-complete-empty">
                <h2>Session complete<span className="period">.</span></h2>
                <button
                  type="button"
                  className="review-back-link"
                  onClick={() => { setTabSwitchedToRead(true); setTab('read') }}
                >
                  Back to reading →
                </button>
              </div>
            ) : (
              <div className="review-stage">
                <div
                  className="review-progress-bar"
                  role="progressbar"
                  aria-label="Remaining review cards"
                  aria-valuemin={0}
                  aria-valuemax={effectiveReviewDeck.length}
                  aria-valuenow={Math.max(0, effectiveReviewDeck.length - reviewIndex)}
                >
                  <span
                    className="review-progress-fill"
                    style={{
                      width: `${effectiveReviewDeck.length > 0 ? Math.max(0, ((effectiveReviewDeck.length - reviewIndex) / effectiveReviewDeck.length) * 100) : 0}%`,
                    }}
                  />
                </div>
                <div className="cloze-stage">
                  <AnimatePresence mode="wait" custom={reviewExitDir}>
                    <m.div
                      key={`${activeReviewWord.id}:${reviewIndex}`}
                      custom={reviewExitDir}
                      variants={{
                        initial: { opacity: 0, scale: 0.98 },
                        animate: {
                          opacity: 1,
                          scale: 1,
                          x: 0,
                          transition: { duration: MOTION_DURATIONS.reviewEnter, ease: EASE_OUT_EXPO },
                        },
                        exit: (dir) => ({
                          opacity: 0,
                          x: dir === 'left' ? -28 : 28,
                          transition: { duration: MOTION_DURATIONS.reviewExit, ease: EASE_OUT_EXPO },
                        }),
                      }}
                      initial="initial"
                      animate="animate"
                      exit="exit"
                      className="cloze-card-motion-wrap"
                    >
                      <div className="cloze-card-scene" onClick={onReviewCardClick}>
                        <article className="cloze-card editorial-flashcard" data-revealed={revealed ? 'true' : undefined}>
                      {(() => {
                        const counterLabel = `${Math.min(reviewIndex + 1, effectiveReviewDeck.length)} / ${effectiveReviewDeck.length}`
                        const displayPos = activeReviewWord.pos
                          ? activeReviewWord.pos.trim().toLowerCase().replace(/^proper\s+noun$/i, 'noun')
                          : ''
                        const mediaBlock = (
                          <div className="editorial-card-media-wrap">
                            <div className="editorial-card-media">
                              {activeReviewPhotoUrl && !reviewImgFailed ? (
                                <img
                                  className="cloze-card-photo"
                                  src={activeReviewPhotoUrl}
                                  alt={activeReviewWord.word}
                                  decoding="async"
                                  draggable={false}
                                  onError={() => setReviewImgFailed(true)}
                                />
                              ) : (
                                <div className="editorial-card-monogram" aria-hidden="true">
                                  <div className="editorial-card-monogram-inner">
                                    <span>{(activeReviewWord.displayWord || activeReviewWord.word || '?').trim().charAt(0).toUpperCase()}</span>
                                  </div>
                                </div>
                              )}
                            </div>
                          </div>
                        )
                        return (
                          <>
                            <div className="cloze-face cloze-face--front" aria-hidden={revealed || undefined}>
                              <div className="editorial-card-eyebrow">
                                <span className="editorial-card-counter">{counterLabel}</span>
                              </div>
                              <div className="cloze-front-main">
                                {mediaBlock}
                                {activeCloze?.hasCloze ? (
                                  <p className="cloze-prompt">
                                    {activeCloze.before}
                                    <span className="cloze-blank" aria-label="blank">___</span>
                                    {activeCloze.after}
                                  </p>
                                ) : (
                                  <p className="cloze-prompt">{activeCloze?.fallbackPrompt || activeReviewMeaning}</p>
                                )}
                              </div>
                            </div>
                            <div className="cloze-face cloze-face--back" aria-hidden={!revealed || undefined}>
                              <div className="editorial-card-eyebrow">
                                <span className="editorial-card-counter">{counterLabel}</span>
                              </div>
                              {mediaBlock}
                              <div className="cloze-card-body cloze-card-answer">
                                <div className="cloze-answer-header">
                                  <div className="cloze-answer-head">
                                    <strong className="review-word">{activeReviewWord.displayWord || activeReviewWord.word}</strong>
                                    <button
                                      type="button"
                                      className="review-card-speak"
                                      aria-label={`Listen to ${activeReviewWord.word}`}
                                      title="Listen"
                                      onPointerDown={e => e.stopPropagation()}
                                      onClick={e => { e.stopPropagation(); speak(activeReviewWord.word) }}
                                    >
                                      <Icon name="volume" size={18}/>
                                    </button>
                                  </div>
                                  {(displayPos || activeReviewWord.ipa || activeReviewWord.cefr) && (
                                    <p className="editorial-card-meta cloze-answer-meta">
                                      {displayPos && <span className="editorial-meta-primary">{displayPos}</span>}
                                      {displayPos && activeReviewWord.ipa && <span className="editorial-meta-sep" aria-hidden="true">|</span>}
                                      {activeReviewWord.ipa && <span className="review-card-ipa">{activeReviewWord.ipa}</span>}
                                      {activeReviewWord.cefr && (displayPos || activeReviewWord.ipa) && <span className="editorial-meta-sep" aria-hidden="true">|</span>}
                                      {activeReviewWord.cefr && <span className="saved-item-cefr cloze-cefr-pill">{activeReviewWord.cefr}</span>}
                                    </p>
                                  )}
                                </div>
                                {activeCloze?.sentence && (
                                  <p className="cloze-completed-sentence">
                                    <HighlightedContext sentence={activeCloze.sentence} word={activeReviewWord.word} />
                                  </p>
                                )}
                                <p className="review-meaning cloze-answer-def">
                                  <span className="cloze-meaning-label">Meaning:</span> {activeReviewMeaning}
                                </p>
                              </div>
                            </div>
                          </>
                        )
                      })()}
                        </article>
                      </div>
                    </m.div>
                  </AnimatePresence>
                </div>
                <div className="soft-review-actions">
                  {!revealed ? (
                    <button type="button" className="soft-review-btn soft-review-btn--flip" onClick={() => setRevealed(true)}>
                      Flip card
                    </button>
                  ) : (
                    <>
                      <m.button
                        type="button"
                        className="soft-review-btn soft-review-btn--again"
                        whileTap={{ scale: 0.97 }}
                        transition={{ duration: MOTION_DURATIONS.tap, ease: EASE_OUT_EXPO }}
                        onClick={() => handleReviewOutcome(false, { direction: 'left' })}
                      >
                        Again
                      </m.button>
                      <m.button
                        type="button"
                        className="soft-review-btn soft-review-btn--good"
                        whileTap={{ scale: 0.97 }}
                        transition={{ duration: MOTION_DURATIONS.tap, ease: EASE_OUT_EXPO }}
                        onClick={() => handleReviewOutcome(true, { direction: 'right' })}
                      >
                        Got it
                      </m.button>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
        {tab === 'profile' && (
          <div key="tab-profile" className="saga-tab-panel saga-tab-panel--profile">
            {/* Tier 1 — Account & Sync */}
            <section className="profile-tier profile-tier--account" aria-label="Account and cloud sync">
              {cloudAuth.user ? (
                <div className="profile-account-bar" data-sync-status={cloudSyncStatus}>
                  <span className="profile-user-avatar" aria-hidden="true">
                    {cloudAuth.user.photoURL ? (
                      <img src={cloudAuth.user.photoURL} alt="" decoding="async" referrerPolicy="no-referrer" />
                    ) : (
                      <span>{(cloudAuth.user.displayName || 'R').slice(0, 1).toUpperCase()}</span>
                    )}
                  </span>
                  <span className="profile-account-copy">
                    <span className="profile-account-name">{cloudAuth.user.displayName || 'Reader'}</span>
                    <span className="soft-account-subrow">
                      <span className="profile-account-email">{maskEmail(cloudAuth.user.email)}</span>
                      <span className={'profile-sync-badge is-' + (cloudSyncStatus || 'idle')}>
                        <span className="profile-sync-dot" aria-hidden="true" />
                        {cloudSyncStatus === 'syncing' ? 'Syncing' : cloudSyncStatus === 'error' ? 'Offline' : 'Synced'}
                      </span>
                    </span>
                  </span>
                </div>
              ) : (
                <div className="profile-guest-card">
                  <div className="profile-guest-copy">
                    <h2 className="profile-guest-title">Keep your archive everywhere</h2>
                    <p className="profile-guest-sub" role={cloudAuthError ? 'status' : undefined}>
                      {cloudAuthError || 'Sync your saved words, reading streak, and paper preferences across devices.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="profile-google-pill"
                    onClick={handleGoogleSignIn}
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
                      <path fill="currentColor" d="M21.8 12.2c0-.7-.1-1.4-.2-2H12v3.9h5.5c-.2 1.3-1 2.4-2.1 3.1v2.6h3.4c2-1.8 3-4.6 3-7.6Z" opacity="0.92"/>
                      <path fill="currentColor" d="M12 22c2.8 0 5.1-.9 6.8-2.5l-3.4-2.6c-.9.6-2.1 1-3.4 1-2.6 0-4.9-1.8-5.7-4.2H2.8v2.7C4.5 19.8 8 22 12 22Z" opacity="0.82"/>
                      <path fill="currentColor" d="M6.3 13.7c-.2-.6-.3-1.1-.3-1.7s.1-1.1.3-1.7V7.6H2.8C2.1 9 1.8 10.5 1.8 12s.4 3 1 4.4l3.5-2.7Z" opacity="0.72"/>
                      <path fill="currentColor" d="M12 6.1c1.5 0 2.9.5 3.9 1.5l3-3C17.1 2.9 14.8 2 12 2 8 2 4.5 4.2 2.8 7.6l3.5 2.7C7.1 7.9 9.4 6.1 12 6.1Z" opacity="0.92"/>
                    </svg>
                    <span>Continue with Google</span>
                  </button>
                </div>
              )}
            </section>

            {/* Tier 3 — Reading Rhythm (This week) */}
            <section className="profile-tier profile-tier--rhythm" aria-label="Reading rhythm">
              <div className="soft-rhythm-block">
                <h2 className="soft-rhythm-heading">This week</h2>
                <div className="profile-week-strip" role="img" aria-label="Current 7-day reading activity strip">
                  {activityHeatmap.currentWeek7.map(day => (
                    <div key={day.key} className={'profile-week-day' + (day.isToday ? ' is-today' : '')}>
                      <span className="profile-week-day-label">{day.shortDay}</span>
                      <span
                        className={
                          'profile-heatmap-cell profile-week-cell'
                          + (day.isToday ? ' is-today' : '')
                          + (day.isFuture ? ' is-future' : '')
                        }
                        data-level={day.level}
                        title={day.isFuture ? '' : `${day.dateKey}: ${day.count} ${day.count === 1 ? 'activity' : 'activities'}`}
                      />
                    </div>
                  ))}
                </div>
              </div>
            </section>

            {/* Tier 4 — Reading Preferences */}
            <section className="profile-tier profile-tier--prefs" aria-label="Reading preferences">
              <h2 className="profile-section-title">Reading preferences</h2>

              <div className="profile-pref-row profile-pref-row--stack">
                <span className="profile-pref-label">Default reading level</span>
                <div className="profile-level-pill" role="group" aria-label="Default reading level">
                  {[
                    { code: 'A', label: 'A1–A2', sub: 'Beginner' },
                    { code: 'B', label: 'B1–B2', sub: 'Intermediate' },
                    { code: 'C', label: 'C1–C2', sub: 'Advanced' },
                  ].map(opt => {
                    const active = (prefs.defaultLevel || 'B') === opt.code
                    return (
                      <button
                        key={opt.code}
                        type="button"
                        className={'profile-level-pill-btn' + (active ? ' is-active' : '')}
                        aria-pressed={active}
                        onClick={() => updatePreference('defaultLevel', opt.code)}
                      >
                        <span className="soft-level-main">{opt.label}</span>
                        <span className="soft-level-sub">{opt.sub}</span>
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="profile-pref-row profile-pref-row--stack">
                <span className="profile-pref-label">Audio playback speed</span>
                <div className="profile-speed-stops" role="group" aria-label="Audio playback speed">
                  {DISPLAY_SPEED_STOPS.map(stop => {
                    const currentRate = Number(prefs.speechRate || 1)
                    const closest = DISPLAY_SPEED_STOPS.reduce((best, s) =>
                      Math.abs(s - currentRate) < Math.abs(best - currentRate) ? s : best
                    , DISPLAY_SPEED_STOPS[1])
                    const active = stop === closest
                    const displayLabel = stop === 1.0 ? '1.0×' : `${stop}×`
                    return (
                      <button
                        key={stop}
                        type="button"
                        className={'profile-speed-stop-btn' + (active ? ' is-active' : '')}
                        aria-pressed={active}
                        onClick={() => updatePreference('speechRate', stop)}
                      >
                        {displayLabel}
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="profile-pref-row profile-pref-row--stack">
                <span className="profile-pref-label">Paper tone</span>
                <div className="profile-tone-swatches" role="group" aria-label="Paper tone">
                  {READING_THEMES.map(theme => {
                    const active = (prefs.readingTheme || 'paper') === theme.id
                    return (
                      <button
                        key={theme.id}
                        type="button"
                        className={'profile-tone-btn' + (active ? ' is-active' : '')}
                        aria-pressed={active}
                        onClick={() => updatePreference('readingTheme', theme.id)}
                      >
                        <span
                          className="profile-tone-circle"
                          style={{ backgroundColor: theme.swatch, color: theme.ink }}
                          aria-hidden="true"
                        >
                          Aa
                        </span>
                        <span className="profile-tone-label">{theme.label}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            </section>

            {/* Tier 5 — Account Utilities */}
            {cloudAuth.user && (
              <section className="profile-tier profile-tier--utilities" aria-label="Account utilities">
                <button type="button" className="profile-signout-pill" onClick={handleGoogleSignOut}>
                  Sign out
                </button>
              </section>
            )}
          </div>
        )}
      </main>
      <dialog ref={newestDialog} className="newest-list" aria-labelledby="newest-title">
        <div className="sheet-header"><strong id="newest-title">Newest</strong>
          <button type="button" aria-label="Close newest" onClick={() => newestDialog.current.close()}>×</button>
        </div>
        {newestError && <p role="alert">Could not load this story. Reopen Newest to retry.</p>}
        {!newest.length && <p>No recent stories available.</p>}
        {newest.map(entry => <button key={entry.id} type="button" disabled={openingNewest} onClick={() => openNewest(entry)}>
          <time dateTime={entry.publishedAt}>{new Date(entry.publishedAt).toLocaleDateString('en-GB')}</time>
          {entry.title}
        </button>)}
      </dialog>
      <nav className="bottom-nav" aria-label="Main navigation">{[['read', 'book', 'Read'], ['words', 'bookmark', 'Words'], ['review', 'layers', 'Review'], ['profile', 'user', 'Profile']].map(([key, icon, label]) => (
        <button key={key} className={tab === key ? 'current' : ''} onClick={() => openTab(key)}>
          <Icon name={icon} size={23}/><span>{label}</span>
          {tab === key && (
            <m.div
              layoutId="bottom-nav-indicator"
              className="bottom-nav-indicator"
              transition={{ duration: MOTION_DURATIONS.dots, ease: EASE_OUT_EXPO }}
              aria-hidden="true"
            />
          )}
        </button>
      ))}</nav>
      <AnimatePresence>
        {showCredits && story && (
          <m.div
            key="sources-overlay"
            className="overlay"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: { duration: MOTION_DURATIONS.sheetOpen, ease: EASE_OUT_EXPO } }}
            exit={{ opacity: 0, pointerEvents: 'none', transition: { duration: MOTION_DURATIONS.sheetClose, ease: EASE_OUT_EXPO } }}
            onClick={() => setShowCredits(false)}
          >
            <m.section
              className="definition-sheet sources-sheet"
              role="dialog"
              aria-label="Sources and licenses"
              aria-modal="true"
              onKeyDown={event => handleReaderDialogKey(event, () => setShowCredits(false))}
              initial={{ transform: 'translate3d(0, 100%, 0)' }}
              animate={{ transform: 'translate3d(0, 0, 0)', transition: { duration: MOTION_DURATIONS.sheetOpen, ease: EASE_OUT_EXPO } }}
              exit={{ transform: 'translate3d(0, 100%, 0)', transition: { duration: MOTION_DURATIONS.sheetClose, ease: EASE_OUT_EXPO } }}
              onClick={event => event.stopPropagation()}
            >
          <div className="sheet-header"><span>ABOUT THIS ARTICLE</span><button autoFocus aria-label="Close sources" onClick={() => setShowCredits(false)}>×</button></div>
          <h2>Sources &amp; credits</h2>
          <p><strong>Article:</strong> {story.attribution || story.sourceTitle || story.title}</p>
          <p><strong>Text license:</strong> {story.license || 'See original article for terms'} {safeStoryUrl(story.licenseUrl) && <a href={safeStoryUrl(story.licenseUrl)} target="_blank" rel="noopener noreferrer">License terms ↗</a>}</p>
          {story.sourceMediaCredit && <p><strong>Original media attribution:</strong> {story.sourceMediaCredit}</p>}
          {safeStoryUrl(story.sourceUrl) && <a href={safeStoryUrl(story.sourceUrl)} target="_blank" rel="noopener noreferrer">Original article ↗</a>}
          {story.contentType==='wiki'&&safeStoryUrl(story.sourceRevisionUrl)&&<p><a href={safeStoryUrl(story.sourceRevisionUrl)} target="_blank" rel="noopener noreferrer">Pinned Wikipedia revision ↗</a></p>}
          <div className="source-credit-list"><strong>Image attributions</strong>{(() => {
            const pages = story._sourcePages || story.pages
            const distinct = [...new Map(pages.filter(p => p.image).map(p => [p.image,p])).values()]
            return distinct.length ? distinct.map((p,i) => <p key={i}>{safeStoryUrl(p.imageProvenance?.creditUrl) && p.imageProvenance.credit ? <a href={safeStoryUrl(p.imageProvenance.creditUrl)} target="_blank" rel="noopener noreferrer">{p.imageProvenance.credit}</a> : p.imageProvenance?.credit || p.caption || photoLabel(p)} {p.imageProvenance?.license || ''} {safeStoryUrl(p.imageProvenance?.licenseUrl) && <a href={safeStoryUrl(p.imageProvenance.licenseUrl)} target="_blank" rel="noopener noreferrer">Image license ↗</a>} {safeStoryUrl(p.imageProvenance?.imagePageUrl) && <a href={safeStoryUrl(p.imageProvenance.imagePageUrl)} target="_blank" rel="noopener noreferrer">{p.imageProvenance?.originType === 'wikimedia-commons' ? 'Wikimedia Commons file ↗' : p.imageProvenance?.originType === 'openverse' ? 'Openverse photograph ↗' : 'Original image ↗'}</a>} {p.imageProvenance?.originType === 'wikipedia-embedded' && safeStoryUrl(p.imageProvenance?.sourceImageUrl) && <a href={safeStoryUrl(p.imageProvenance.sourceImageUrl)} target="_blank" rel="noopener noreferrer">Image in original article ↗</a>}</p>) : <p>No verified reusable images in this article.</p>
          })()}</div>
          <button className="primary" onClick={() => setShowCredits(false)}>Back to reading</button>
            </m.section>
          </m.div>
        )}
      </AnimatePresence>
      {fullArticleStory && (
        <FullArticleModal
          story={fullArticleStory}
          headline={displayHeadline(fullArticleStory)}
          safeStoryUrl={safeStoryUrl}
          brokenImages={brokenImages}
          onBrokenImage={markBrokenImage}
          staticPhrases={staticPhrases}
          lemmaMap={lemmaMap}
          savedTokenSet={savedTokenSet}
          justSavedWord={justSavedWord}
          readingLevel={readingLevel}
          onWordClick={onWordClick}
          onClose={() => setFullArticleStory(null)}
          stopParentSpeech={stopSpeech}
          dictionaryOpen={Boolean(selected)}
          creditsOpen={showCredits}
          onOpenCredits={() => setShowCredits(true)}
        />
      )}
      <AnimatePresence>
        {selected && (
          <m.div
            key="dictionary-overlay"
            ref={sheetOverlayRef}
            className="overlay dictionary-overlay"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: { duration: MOTION_DURATIONS.sheetOpen, ease: EASE_OUT_EXPO } }}
            exit={{ opacity: 0, pointerEvents: 'none', transition: { duration: MOTION_DURATIONS.sheetClose, ease: EASE_OUT_EXPO } }}
            onClick={() => closeDictionary()}
          >
            <m.div
              ref={sheetRef}
              className="definition-sheet dictionary-sheet"
              role="dialog"
              aria-modal="true"
              aria-label={`Meaning of ${selected} in context`}
              initial={{ transform: 'translate3d(0, 100%, 0)' }}
              animate={{ transform: 'translate3d(0, 0, 0)', transition: { duration: MOTION_DURATIONS.sheetOpen, ease: EASE_OUT_EXPO } }}
              exit={{ transform: 'translate3d(0, 100%, 0)', transition: { duration: MOTION_DURATIONS.sheetClose, ease: EASE_OUT_EXPO } }}
              onClick={e => e.stopPropagation()}
              onTouchStart={onSheetTouchStart}
              onTouchMove={onSheetTouchMove}
              onTouchEnd={onSheetTouchEnd}
              onTouchCancel={onSheetTouchEnd}
            >
          {(() => {
            const headingWord = (lookup.lemma || lookup.surface || selected) || selected
            const displayWord = headingWord ? headingWord.charAt(0).toUpperCase() + headingWord.slice(1) : ''
            const posBadge = lookup.pos || activeMeaning?.partOfSpeech || ''
            const forms = dictionaryForms(headingWord, posBadge, lemmaMap)
            const ipaText = sanitizeIpaForHeadword(lookup.ipa || activeMeaning?.phonetic || '', headingWord)
            const POS_ABBR = {
              noun: 'n.',
              verb: 'v.',
              adjective: 'adj.',
              adverb: 'adv.',
              preposition: 'prep.',
              conjunction: 'conj.',
              pronoun: 'pron.',
              interjection: 'interj.',
              determiner: 'det.',
              phrase: 'phr.',
              idiom: 'phr.',
              'phrasal verb': 'phr. v.',
            }
            const abbreviatePos = raw => {
              const key = String(raw || '').trim().toLowerCase()
              return POS_ABBR[key] || key
            }
            const allOptions = lookup.options || []
            const tier1Def = String(lookup.en_def || activeMeaning?.definition || '').trim()
            const displayOptions = []
            const seenDefs = new Set()
            if (lookup.tier === 1 && tier1Def) {
              seenDefs.add(normalizeSenseDef(tier1Def))
              displayOptions.push({
                definition: tier1Def,
                cefr: String(lookup.cefr || activeMeaning?.cefr || '').trim(),
                contextual: Boolean(lookup.contextual || lookup.tier === 1),
                phonetic: ipaText,
                partOfSpeech: posBadge,
                example: activeMeaning?.example || '',
              })
            }
            for (const opt of allOptions) {
              const optDef = String(opt.en_def || opt.definition || '').trim()
              const key = normalizeSenseDef(optDef)
              if (!optDef || seenDefs.has(key)) continue
              seenDefs.add(key)
              displayOptions.push({
                definition: optDef,
                cefr: String(opt.cefr || '').trim(),
                contextual: Boolean(opt.contextual),
                phonetic: opt.phonetic || ipaText,
                partOfSpeech: opt.partOfSpeech || posBadge,
                example: opt.example || '',
              })
            }
            const savedDefSet = new Set(selectedSavedSenses.map(s => normalizeSenseDef(s.definition)))
            const cefrBadge = String(activeMeaning?.cefr || lookup.cefr || displayOptions[0]?.cefr || '').trim().toUpperCase()
            return <>
              <div className="dict-sheet-header">
                <div className="dict-head-row">
                  <div className="dict-head-title-wrap">
                    <h2>{displayWord}</h2>
                    {cefrBadge && (
                      <span className="dict-cefr-badge saved-item-cefr" aria-label={`CEFR level ${cefrBadge}`}>
                        {cefrBadge}
                      </span>
                    )}
                    {ipaText && <span className="dict-ipa">{ipaText}</span>}
                    <span className="dict-accents">{['GB','US'].map(region => (
                      <button key={region} type="button" className="dict-speak-btn" onClick={() => speak(headingWord, 'en-' + region)}
                        aria-label={'Listen to ' + headingWord + (region === 'GB' ? ' in British English' : ' in American English')}>
                        {region === 'GB' ? 'UK' : 'US'}
                      </button>
                    ))}</span>
                  </div>
                  <button type="button" className="dict-close-btn" onClick={() => closeDictionary()} aria-label="Close">
                    <Icon name="close" size={20}/>
                  </button>
                </div>
                {selectedPhraseContext?.word && (
                  <button
                    type="button"
                    className="dict-phrase-toggle"
                    onClick={() => {
                      if (selectedPhraseContext.mode === 'phrase') {
                        setSelectedPhraseContext(prev => ({ ...prev, mode: 'word' }))
                        setSelectedSurface(selectedPhraseContext.wordSurface || selectedPhraseContext.word)
                        setSelected(selectedPhraseContext.word)
                      } else {
                        setSelectedPhraseContext(prev => ({ ...prev, mode: 'phrase' }))
                        setSelectedSurface(selectedPhraseContext.phraseSurface || selectedPhraseContext.phrase)
                        setSelected(selectedPhraseContext.phrase)
                      }
                    }}
                  >
                    {selectedPhraseContext.mode === 'phrase'
                      ? `Look up “${selectedPhraseContext.word}” alone →`
                      : `← Back to “${selectedPhraseContext.phrase}”`}
                  </button>
                )}
              </div>
              <div ref={sheetScrollRef} className="lookup-details">
                {selectedSurface && selectedSurface.toLowerCase() !== headingWord.toLowerCase() && <p className="dict-surface">In the text: {selectedSurface}</p>}
                {lookup.status === 'loading' && <p className="dict-status-note">Looking up the word...</p>}
                {lookup.status === 'success' && <>
                  {displayOptions.length > 0 ? (
                    <div className="contextual-meaning dict-tier2-meanings">
                      {displayOptions.map((opt, idx) => {
                        const rowSaved = savedDefSet.has(normalizeSenseDef(opt.definition))
                        return (
                          <div
                            key={`${idx}:${opt.definition.slice(0, 24)}`}
                            className={'dict-sense-row dict-sense-tappable' + (rowSaved ? ' is-saved' : '')}
                            onClick={() => toggleSaveMeaning(opt)}
                          >
                            <div className="dict-sense-body">
                              <div className="dict-sense-line">
                                {opt.partOfSpeech && (
                                  <span className="dict-sense-pos">{abbreviatePos(opt.partOfSpeech)}</span>
                                )}
                                <span className="dict-sense-def">{opt.definition}</span>
                              </div>
                              {(opt.example || (idx === 0 && selectedSentence)) && <p className="dict-sense-example">{opt.example || selectedSentence}</p>}
                            </div>
                            <button
                              type="button"
                              className={'dict-sense-bookmark-btn' + (rowSaved ? ' is-saved' : '')}
                              aria-pressed={rowSaved}
                              aria-label={rowSaved ? 'Remove saved meaning' : 'Save meaning'}
                              onClick={event => {
                                event.stopPropagation()
                                toggleSaveMeaning(opt)
                              }}
                            >
                              <m.span
                                key={rowSaved ? 'saved' : 'unsaved'}
                                initial={{ scale: 0.84 }}
                                animate={{ scale: 1 }}
                                transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
                                style={{ display: 'inline-flex' }}
                              >
                                <svg width="18" height="18" viewBox="0 0 24 24" fill={rowSaved ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                  <path d="M6 3.5h12v17l-6-4-6 4v-17Z"/>
                                </svg>
                              </m.span>
                            </button>
                          </div>
                        )
                      })}
                    </div>
                  ) : (
                    <div className="no-contextual-meaning">
                      <p>No local definition found for “{selectedSurface || selected}”.</p>
                    </div>
                  )}
                </>}
                {forms.length > 0 && <p className="dict-sense-example" aria-label="Word forms">Forms: {forms.join(' · ')}</p>}
                <a className="dict-phrase-toggle" href={buildCambridgeUrl(headingWord)} target="_blank" rel="noopener noreferrer">Cambridge Dictionary ↗</a>
                {lookup.status === 'error' && <><p className="dict-status-note">Dictionary temporarily unavailable.</p><button className="retry-link" onClick={() => setRetryCount(n => n + 1)}>Try again</button></>}
              </div>
            </>
          })()}
            </m.div>
          </m.div>
        )}
      </AnimatePresence>
      {debugLayoutEnabled && tab === 'read' && debugLayoutInfo && (
        <aside className="saga-debug-layout" aria-live="off">
          {debugLayoutInfo.vw}x{debugLayoutInfo.vh} · vv:{debugLayoutInfo.vvH} · --app-h:{debugLayoutInfo.appH} · fs:{debugLayoutInfo.fontSize} · lh:{debugLayoutInfo.lineHeight} · sc:{debugLayoutInfo.scale} · {debugLayoutInfo.fontFamily.split(',')[0].replace(/["']/g, '')}
        </aside>
      )}
    </div>
  )
}

export default App
