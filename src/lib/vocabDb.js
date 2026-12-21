import { safeLocalStorage } from './safeStorage.js'

// Scalable IndexedDB Vocabulary Store (saga_vocab_db v1) with automatic
// legacy localStorage migration, Vietnamese diacritic-insensitive search,
// multi-facet filtering/grouping, preferences, and JSON/Anki CSV backup.

import { makeSenseId, normalizeWordKey } from './vocabStudy.js'

export const VOCAB_DB_NAME = 'saga_vocab_db'
export const VOCAB_DB_VERSION = 3
export const SNAPSHOTS_DB_NAME = 'saga_account_snapshots_db'
export const SNAPSHOTS_DB_VERSION = 2
export const OUTBOX_FALLBACK_PREFIX = 'sagaCloudOutboxV1:'
export const LEGACY_WORDS_KEY = 'dailyLoreWords'
export const FALLBACK_PREFS_KEY = 'sagaVocabPrefsV1'
export const FALLBACK_PROGRESS_KEY = 'sagaReadingProgressV1'
export const FALLBACK_TELEMETRY_KEY = 'sagaReadingTelemetryV1'
export const ACCOUNT_SNAPSHOT_PREFIX = 'sagaAccountSnapshotV1:'
const MIGRATION_PREF_KEY = 'migrated_from_localstorage_v1'

export const DEFAULT_PREFERENCES = Object.freeze({
  defaultLevel: 'B',
  speechRate: 1.0,
  readingTheme: 'paper',
  reducedMotionOverride: false,
  displayName: 'Reader',
})

export const DEFAULT_READING_PROGRESS = Object.freeze({
  completed: {},
  streakDates: [],
  inProgress: null,
})

export const DEFAULT_READING_TELEMETRY = Object.freeze({
  sessions: {},
  baseline: null,
})

export function normalizeReadingTelemetry(raw) {
  if (!raw || typeof raw !== 'object') return { sessions: {}, baseline: null }
  const sessions = {}
  if (raw.sessions && typeof raw.sessions === 'object') {
    for (const [key, entry] of Object.entries(raw.sessions)) {
      if (!key || !entry || typeof entry !== 'object') continue
      const level = ['A', 'B', 'C'].includes(entry.level) ? entry.level : 'B'
      const totalWords = Math.max(0, Number(entry.totalWords) || 0)
      const tappedWords = [...new Set(
        (Array.isArray(entry.tappedWords) ? entry.tappedWords : [])
          .map(w => String(w || '').trim().toLowerCase())
          .filter(Boolean)
      )]
      sessions[key] = {
        storyId: String(entry.storyId || key.split('::')[0] || ''),
        level,
        totalWords,
        tappedWords,
        completed: entry.completed === undefined ? totalWords > 0 : Boolean(entry.completed),
        updatedAt: Number.isFinite(Number(entry.updatedAt)) ? Number(entry.updatedAt) : Date.now(),
      }
    }
  }
  const b = raw.baseline && typeof raw.baseline === 'object' ? raw.baseline : null
  const baseline = b && b.level
    ? {
        level: String(b.level),
        score: Number.isFinite(Number(b.score)) ? Number(b.score) : 0,
        falseAlarms: Math.max(0, Number(b.falseAlarms) || 0),
        knownCount: Math.max(0, Number(b.knownCount) || 0),
        totalReal: Math.max(1, Number(b.totalReal) || 36),
        completedAt: Number.isFinite(Number(b.completedAt)) ? Number(b.completedAt) : Date.now(),
      }
    : null
  return { sessions, baseline }
}

export function todayDateKey(now = Date.now()) {
  const d = new Date(now)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function computeReadingStreak(streakDates, now = Date.now()) {
  const unique = [...new Set((Array.isArray(streakDates) ? streakDates : []).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort()
  if (!unique.length) return 0
  const set = new Set(unique)
  const today = todayDateKey(now)
  const yesterday = todayDateKey(now - 86400000)
  let cursor = set.has(today) ? now : set.has(yesterday) ? now - 86400000 : null
  if (cursor === null) return 0
  let streak = 0
  while (set.has(todayDateKey(cursor))) {
    streak += 1
    cursor -= 86400000
  }
  return streak
}

export function computeLongestStreak(dateKeys) {
  const unique = [...new Set((Array.isArray(dateKeys) ? dateKeys : []).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort()
  if (!unique.length) return 0
  let best = 1
  let run = 1
  let prevDay = null
  for (const key of unique) {
    const [y, m, d] = key.split('-').map(Number)
    const dayNum = Math.floor(Date.UTC(y, m - 1, d) / 86400000)
    if (prevDay !== null) {
      if (dayNum - prevDay === 1) {
        run += 1
        if (run > best) best = run
      } else {
        run = 1
      }
    }
    prevDay = dayNum
  }
  return best
}

const HEATMAP_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function buildActivityHeatmap({ readingProgress, senses, months = 5, now = Date.now() } = {}) {
  const counts = new Map()
  const bump = (dateKey, amount = 1) => {
    if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return
    counts.set(dateKey, (counts.get(dateKey) || 0) + amount)
  }

  const completed = readingProgress?.completed && typeof readingProgress.completed === 'object'
    ? Object.values(readingProgress.completed)
    : []
  for (const entry of completed) {
    if (Number.isFinite(Number(entry?.completedAt))) {
      bump(todayDateKey(Number(entry.completedAt)), 2)
    }
  }

  for (const sense of Array.isArray(senses) ? senses : []) {
    const savedAt = Number(sense?.savedAt ?? sense?.added)
    if (Number.isFinite(savedAt) && savedAt > 0) bump(todayDateKey(savedAt), 1)
    const lastReview = Number(sense?.fsrs?.last_review)
    if (Number.isFinite(lastReview) && lastReview > 0) bump(todayDateKey(lastReview), 1)
  }

  for (const d of Array.isArray(readingProgress?.streakDates) ? readingProgress.streakDates : []) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && !counts.has(d)) counts.set(d, 1)
  }

  const activeDates = [...counts.keys()]
  const currentStreak = computeReadingStreak(activeDates, now)
  const bestStreak = Math.max(currentStreak, computeLongestStreak(activeDates))

  const today = new Date(now)
  const todayKey = todayDateKey(now)
  const totalMonths = Math.max(3, Math.min(12, Number(months) || 5))
  const monthBlocks = []

  for (let offset = totalMonths - 1; offset >= 0; offset -= 1) {
    const ref = new Date(today.getFullYear(), today.getMonth() - offset, 1)
    const year = ref.getFullYear()
    const month = ref.getMonth()
    const daysInMonth = new Date(year, month + 1, 0).getDate()
    const leadingPad = (ref.getDay() + 6) % 7
    const weekCount = Math.ceil((leadingPad + daysInMonth) / 7)
    const totalSlots = weekCount * 7
    const cells = []

    for (let slot = 0; slot < totalSlots; slot += 1) {
      const dayNum = slot - leadingPad + 1
      if (dayNum < 1 || dayNum > daysInMonth) {
        cells.push({ key: `${year}-${month}-pad-${slot}`, isEmpty: true, isFuture: false, isToday: false, count: 0, level: -1 })
        continue
      }
      const cellDate = new Date(year, month, dayNum)
      const dateKey = todayDateKey(cellDate.getTime())
      const isFuture = dateKey > todayKey
      const count = isFuture ? 0 : (counts.get(dateKey) || 0)
      const level = isFuture ? -1 : count === 0 ? 0 : count === 1 ? 1 : count <= 3 ? 2 : count <= 6 ? 3 : 4
      cells.push({
        key: dateKey,
        dateKey,
        count,
        level,
        isEmpty: false,
        isFuture,
        isToday: dateKey === todayKey,
      })
    }

    monthBlocks.push({
      id: `${year}-${String(month + 1).padStart(2, '0')}`,
      label: HEATMAP_MONTHS[month],
      weekCount,
      cells,
    })
  }

  // Continuous 12-week rectangular grid (Mon–Sun rows, current week anchored flush right)
  const totalWeeks = 12
  const todayDow = (today.getDay() + 6) % 7 // 0=Mon..6=Sun
  const currentWeekMon = new Date(today.getFullYear(), today.getMonth(), today.getDate() - todayDow)
  const gridStartMon = new Date(currentWeekMon.getFullYear(), currentWeekMon.getMonth(), currentWeekMon.getDate() - (totalWeeks - 1) * 7)
  const weeks12 = []
  const monthLabels12 = []
  let lastMonthSeen = -1

  for (let w = 0; w < totalWeeks; w += 1) {
    const colCells = []
    for (let d = 0; d < 7; d += 1) {
      const cellDate = new Date(gridStartMon.getFullYear(), gridStartMon.getMonth(), gridStartMon.getDate() + w * 7 + d)
      const dateKey = todayDateKey(cellDate.getTime())
      const isFuture = dateKey > todayKey
      const count = isFuture ? 0 : (counts.get(dateKey) || 0)
      const level = isFuture ? -1 : count === 0 ? 0 : count === 1 ? 1 : count <= 3 ? 2 : count <= 6 ? 3 : 4
      if (d === 0 && cellDate.getMonth() !== lastMonthSeen) {
        lastMonthSeen = cellDate.getMonth()
        monthLabels12.push({ colIndex: w, label: HEATMAP_MONTHS[lastMonthSeen] })
      }
      colCells.push({
        key: dateKey,
        dateKey,
        dayNum: cellDate.getDate(),
        dow: d,
        shortDay: ['M', 'T', 'W', 'T', 'F', 'S', 'S'][d],
        count,
        level,
        isEmpty: false,
        isFuture,
        isToday: dateKey === todayKey,
      })
    }
    weeks12.push(colCells)
  }

  return {
    monthBlocks,
    weeks12,
    monthLabels12,
    currentWeek7: weeks12[weeks12.length - 1] || [],
    currentStreak,
    bestStreak,
    totalActiveDays: activeDates.length,
  }
}

export function normalizeReadingProgress(raw) {
  if (!raw || typeof raw !== 'object') return { completed: {}, streakDates: [], inProgress: null }
  const completed = {}
  if (raw.completed && typeof raw.completed === 'object') {
    for (const [id, entry] of Object.entries(raw.completed)) {
      if (!id || !entry || typeof entry !== 'object') continue
      completed[id] = {
        storyId: String(entry.storyId || id),
        completedAt: Number.isFinite(Number(entry.completedAt)) ? Number(entry.completedAt) : Date.now(),
        level: String(entry.level || 'B1-B2'),
        title: String(entry.title || '').trim(),
        category: String(entry.category || '').trim(),
        cardCount: Number.isFinite(Number(entry.cardCount)) ? Number(entry.cardCount) : 0,
      }
    }
  }
  const streakDates = [...new Set((Array.isArray(raw.streakDates) ? raw.streakDates : []).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort()
  const inProgress = raw.inProgress && typeof raw.inProgress === 'object' && raw.inProgress.storyId
    ? {
        storyId: String(raw.inProgress.storyId),
        cardIndex: Math.max(0, Number(raw.inProgress.cardIndex) || 0),
        updatedAt: Number.isFinite(Number(raw.inProgress.updatedAt)) ? Number(raw.inProgress.updatedAt) : Date.now(),
      }
    : null
  return { completed, streakDates, inProgress }
}

export function foldVietnamese(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .trim()
}

export function defaultFsrs(savedAt = Date.now(), mastered = false) {
  const ts = Number.isFinite(Number(savedAt)) ? Number(savedAt) : Date.now()
  if (mastered) {
    return {
      state: 2,
      due: ts + 30 * 86400000,
      stability: 30,
      difficulty: 4,
      elapsed_days: 0,
      scheduled_days: 30,
      reps: 3,
      lapses: 0,
      last_review: ts,
    }
  }
  return {
    state: 0,
    due: ts,
    stability: 0,
    difficulty: 0,
    elapsed_days: 0,
    scheduled_days: 0,
    reps: 0,
    lapses: 0,
    last_review: null,
  }
}

export function normalizeSenseRecord(item, fallbackDefinition = '') {
  if (!item || typeof item !== 'object') return null
  const displayWord = String(item.displayWord || item.word || '').trim()
  const word = normalizeWordKey(item.word || displayWord)
  if (!word) return null

  const rawDef = String(item.definition || item.en || item.meaning || '').trim()
  const rawSentence = String(item.contextSentence || item.sentence || '').trim()
  const isLegacyPlaceholder = /^(Definition not available|Look up this word|Definition unavailable)/i.test(rawDef)
  const isSentenceCopy = Boolean(rawDef && rawSentence && rawDef === rawSentence)
  const definition = rawDef && !isLegacyPlaceholder && !isSentenceCopy ? rawDef : String(fallbackDefinition || '').trim()

  const savedAt = Number.isFinite(Number(item.savedAt ?? item.added)) ? Number(item.savedAt ?? item.added) : Date.now()
  const id = String(item.id || '').trim() || makeSenseId(word, definition)

  const rawFsrs = item.fsrs && typeof item.fsrs === 'object' ? item.fsrs : null
  const baseFsrs = defaultFsrs(savedAt, Boolean(item.mastered))
  const fsrs = rawFsrs
    ? {
        state: Number.isFinite(Number(rawFsrs.state)) ? Number(rawFsrs.state) : baseFsrs.state,
        due: Number.isFinite(Number(rawFsrs.due)) ? Number(rawFsrs.due) : baseFsrs.due,
        stability: Number.isFinite(Number(rawFsrs.stability)) ? Number(rawFsrs.stability) : baseFsrs.stability,
        difficulty: Number.isFinite(Number(rawFsrs.difficulty)) ? Number(rawFsrs.difficulty) : baseFsrs.difficulty,
        elapsed_days: Number.isFinite(Number(rawFsrs.elapsed_days)) ? Number(rawFsrs.elapsed_days) : 0,
        scheduled_days: Number.isFinite(Number(rawFsrs.scheduled_days)) ? Number(rawFsrs.scheduled_days) : 0,
        reps: Number.isFinite(Number(rawFsrs.reps)) ? Number(rawFsrs.reps) : baseFsrs.reps,
        lapses: Number.isFinite(Number(rawFsrs.lapses)) ? Number(rawFsrs.lapses) : 0,
        last_review: rawFsrs.last_review ?? baseFsrs.last_review,
      }
    : baseFsrs

  const mastered = Boolean(item.mastered || (fsrs.reps >= 3 && fsrs.state === 2))
  const ipa = String(item.ipa || item.phonetic || '').trim()
  const pos = String(item.pos || item.partOfSpeech || '').trim()
  const articleTitle = String(item.articleTitle || item.storyTitle || '').trim()

  return {
    id,
    word,
    displayWord: displayWord || word,
    surface: String(item.surface || '').trim(),
    isPhrase: Boolean(item.isPhrase || /\s/.test(word)),
    ipa,
    phonetic: ipa,
    pos,
    partOfSpeech: pos,
    definition,
    vietnamese: String(item.vietnamese || item.vi || '').trim(),
    cefr: String(item.cefr || '').trim().toUpperCase(),
    example: String(item.example || '').trim(),
    contextSentence: rawSentence,
    sentence: rawSentence,
    storyId: String(item.storyId || '').trim(),
    articleTitle,
    storyTitle: articleTitle,
    topic: String(item.topic || '').trim(),
    photoUrl: String(item.photoUrl || '').trim(),
    level: String(item.level || '').trim(),
    savedAt,
    added: savedAt,
    mastered,
    fsrs,
  }
}

export function isSenseMastered(sense) {
  return Boolean(sense?.mastered || ((sense?.fsrs?.reps ?? 0) >= 3 && (sense?.fsrs?.state ?? 0) === 2))
}

export function isSenseDue(sense, now = Date.now()) {
  if (!sense) return false
  if (isSenseMastered(sense)) return false
  const due = Number(sense?.fsrs?.due)
  return !Number.isFinite(due) || due <= now
}

export function isSenseNew(sense) {
  return (sense?.fsrs?.state ?? 0) === 0 && (sense?.fsrs?.reps ?? 0) === 0 && !isSenseMastered(sense)
}

export function isSenseHard(sense) {
  return (sense?.fsrs?.lapses ?? 0) >= 2
}

export function getSavedTopics(senses) {
  const counts = new Map()
  for (const s of Array.isArray(senses) ? senses : []) {
    const t = String(s?.topic || '').trim()
    if (!t) continue
    counts.set(t, (counts.get(t) || 0) + 1)
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([topic]) => topic)
}

export function filterAndGroupSenses(
  senses,
  { query = '', status = 'all', topic = 'all', sort = 'recent', now = Date.now() } = {}
) {
  const list = Array.isArray(senses) ? senses : []
  const foldedQuery = foldVietnamese(query)

  const filtered = list.filter(sense => {
    if (!sense?.word) return false
    if (status === 'due' && !isSenseDue(sense, now)) return false
    if (status === 'new' && !isSenseNew(sense)) return false
    if (status === 'hard' && !isSenseHard(sense)) return false
    if (status === 'mastered' && !isSenseMastered(sense)) return false
    if (topic && topic !== 'all' && String(sense.topic || '') !== topic) return false
    if (foldedQuery) {
      const hay = foldVietnamese(
        [sense.word, sense.displayWord, sense.definition, sense.contextSentence || sense.sentence, sense.vietnamese]
          .filter(Boolean)
          .join(' ')
      )
      if (!hay.includes(foldedQuery)) return false
    }
    return true
  })

  const buildWordGroups = items => {
    const groups = []
    const byKey = new Map()
    for (const item of items) {
      const key = normalizeWordKey(item.word)
      let g = byKey.get(key)
      if (!g) {
        g = {
          key,
          word: item.displayWord || item.word,
          phonetic: item.ipa || item.phonetic || '',
          latestSavedAt: Number(item.savedAt ?? item.added ?? 0),
          storyTitle: item.articleTitle || item.storyTitle || '',
          senses: [],
        }
        byKey.set(key, g)
        groups.push(g)
      }
      if (!g.phonetic && (item.ipa || item.phonetic)) g.phonetic = item.ipa || item.phonetic
      const ts = Number(item.savedAt ?? item.added ?? 0)
      if (ts > g.latestSavedAt) g.latestSavedAt = ts
      g.senses.push(item)
    }
    if (sort === 'az') {
      groups.sort((a, b) => a.word.localeCompare(b.word))
    } else {
      groups.sort((a, b) => b.latestSavedAt - a.latestSavedAt)
    }
    return groups
  }

  if (sort === 'story') {
    const byStory = new Map()
    for (const item of filtered) {
      const title = String(item.articleTitle || item.storyTitle || '').trim() || 'Other saved words'
      if (!byStory.has(title)) byStory.set(title, [])
      byStory.get(title).push(item)
    }
    const sections = [...byStory.entries()].map(([storyTitle, items]) => {
      const groups = buildWordGroups(items)
      const latest = Math.max(0, ...groups.map(g => g.latestSavedAt))
      return { storyTitle, latest, groups }
    })
    sections.sort((a, b) => b.latest - a.latest)
    return { filtered, groups: buildWordGroups(filtered), storySections: sections }
  }

  return { filtered, groups: buildWordGroups(filtered), storySections: null }
}

export function exportVocabJson(senses, preferences = DEFAULT_PREFERENCES) {
  return JSON.stringify(
    {
      version: 1,
      exportedAt: new Date().toISOString(),
      preferences: { ...DEFAULT_PREFERENCES, ...preferences },
      senses: (Array.isArray(senses) ? senses : []).map(s => normalizeSenseRecord(s)).filter(Boolean),
    },
    null,
    2
  )
}

function csvCell(value) {
  const str = String(value ?? '')
  return /[",\r\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str
}

export function exportAnkiCsv(senses) {
  const header = ['Word', 'POS', 'IPA', 'Definition', 'Vietnamese', 'Context', 'Topic', 'Article', 'CEFR']
  const rows = [header.join(',')]
  for (const raw of Array.isArray(senses) ? senses : []) {
    const s = normalizeSenseRecord(raw)
    if (!s) continue
    rows.push(
      [
        s.displayWord || s.word,
        s.pos,
        s.ipa,
        s.definition,
        s.vietnamese,
        s.contextSentence,
        s.topic,
        s.articleTitle,
        s.cefr,
      ]
        .map(csvCell)
        .join(',')
    )
  }
  return rows.join('\n')
}

export function parseImportVocabJson(rawText, existingSenses = []) {
  const parsed = typeof rawText === 'string' ? JSON.parse(rawText) : rawText
  const incoming = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.senses)
      ? parsed.senses
      : []
  const byId = new Map()
  for (const s of Array.isArray(existingSenses) ? existingSenses : []) {
    const norm = normalizeSenseRecord(s)
    if (norm) byId.set(norm.id, norm)
  }
  let added = 0
  let skipped = 0
  for (const item of incoming) {
    const norm = normalizeSenseRecord(item)
    if (!norm) continue
    if (byId.has(norm.id)) {
      skipped += 1
      continue
    }
    byId.set(norm.id, norm)
    added += 1
  }
  const importedPrefs = parsed && !Array.isArray(parsed) && parsed.preferences && typeof parsed.preferences === 'object'
    ? parsed.preferences
    : null
  return { senses: [...byId.values()], added, skipped, preferences: importedPrefs }
}

function openVocabIdb(indexedDBImpl) {
  return new Promise((resolve, reject) => {
    if (!indexedDBImpl) {
      reject(new Error('IndexedDB unavailable'))
      return
    }
    let req
    try {
      req = indexedDBImpl.open(VOCAB_DB_NAME, VOCAB_DB_VERSION)
    } catch (err) {
      reject(err)
      return
    }
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('senses')) {
        const store = db.createObjectStore('senses', { keyPath: 'id' })
        store.createIndex('word', 'word', { unique: false })
        store.createIndex('savedAt', 'savedAt', { unique: false })
        store.createIndex('topic', 'topic', { unique: false })
      }
      if (!db.objectStoreNames.contains('preferences')) {
        db.createObjectStore('preferences', { keyPath: 'key' })
      }
      if (!db.objectStoreNames.contains('reading_progress')) {
        db.createObjectStore('reading_progress', { keyPath: 'key' })
      }
      if (!db.objectStoreNames.contains('reading_telemetry')) {
        db.createObjectStore('reading_telemetry', { keyPath: 'key' })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'))
  })
}

function openSnapshotsIdb(indexedDBImpl, { blockedTimeoutMs = 1500, onVersionChange = null } = {}) {
  return new Promise((resolve, reject) => {
    if (!indexedDBImpl) {
      reject(new Error('IndexedDB unavailable'))
      return
    }
    let req
    try {
      req = indexedDBImpl.open(SNAPSHOTS_DB_NAME, SNAPSHOTS_DB_VERSION)
    } catch (err) {
      reject(err)
      return
    }
    let settled = false
    let blockedTimer = null
    let overallTimer = null
    const clearTimers = () => {
      if (blockedTimer) {
        clearTimeout(blockedTimer)
        blockedTimer = null
      }
      if (overallTimer) {
        clearTimeout(overallTimer)
        overallTimer = null
      }
    }
    const failBlocked = () => {
      clearTimers()
      if (settled) return
      settled = true
      const err = new Error('IndexedDB snapshots upgrade blocked')
      err.code = 'SNAPSHOTS_DB_BLOCKED'
      reject(err)
    }
    overallTimer = setTimeout(failBlocked, blockedTimeoutMs + 500)
    req.onupgradeneeded = () => {
      clearTimers()
      const db = req.result
      if (!db.objectStoreNames.contains('account_snapshots')) {
        db.createObjectStore('account_snapshots', { keyPath: 'uid' })
      }
      if (!db.objectStoreNames.contains('pending_outbox')) {
        db.createObjectStore('pending_outbox', { keyPath: 'uid' })
      }
    }
    req.onblocked = () => {
      if (settled || blockedTimer) return
      blockedTimer = setTimeout(failBlocked, blockedTimeoutMs)
    }
    req.onsuccess = () => {
      clearTimers()
      const db = req.result
      if (settled) {
        try { db.close() } catch { /* ignore */ }
        return
      }
      settled = true
      db.onversionchange = () => {
        try { db.close() } catch { /* ignore */ }
        if (typeof onVersionChange === 'function') onVersionChange()
      }
      resolve(db)
    }
    req.onerror = () => {
      clearTimers()
      if (settled) return
      settled = true
      reject(req.error || new Error('IndexedDB open failed'))
    }
  })
}

function idbTx(db, storeName, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode)
    const store = tx.objectStore(storeName)
    let result
    try {
      result = fn(store)
    } catch (err) {
      tx.abort()
      reject(err)
      return
    }
    tx.oncomplete = () => resolve(result?.result !== undefined ? result.result : result)
    tx.onerror = () => reject(tx.error || new Error('IndexedDB tx error'))
    tx.onabort = () => reject(tx.error || new Error('IndexedDB tx aborted'))
  })
}

export function createVocabStore({
  indexedDBImpl = typeof indexedDB === 'undefined' ? null : indexedDB,
  storage = safeLocalStorage(),
  fallbackDefinition = () => '',
} = {}) {
  let dbPromise = null
  let snapshotsDbPromise = null

  const getDb = async () => {
    if (!indexedDBImpl) return null
    if (!dbPromise) {
      dbPromise = openVocabIdb(indexedDBImpl).catch(() => null)
    }
    return dbPromise
  }

  const getSnapshotsDb = async () => {
    if (!indexedDBImpl) return null
    if (!snapshotsDbPromise) {
      snapshotsDbPromise = openSnapshotsIdb(indexedDBImpl, {
        onVersionChange: () => { snapshotsDbPromise = null },
      }).catch(err => {
        snapshotsDbPromise = null
        if (err?.code === 'SNAPSHOTS_DB_BLOCKED') throw err
        return null
      })
    }
    return snapshotsDbPromise
  }

  const readLegacyLocal = () => {
    if (!storage) return []
    try {
      const raw = JSON.parse(storage.getItem(LEGACY_WORDS_KEY) || '[]')
      return Array.isArray(raw)
        ? raw.map(item => normalizeSenseRecord(item, fallbackDefinition(item?.word))).filter(Boolean)
        : []
    } catch {
      return []
    }
  }

  const writeLegacyLocal = senses => {
    if (!storage) throw new Error('Vocabulary storage unavailable')
    storage.setItem(LEGACY_WORDS_KEY, JSON.stringify(senses))
  }

  const readFallbackPrefs = () => {
    if (!storage) return { ...DEFAULT_PREFERENCES }
    try {
      const raw = JSON.parse(storage.getItem(FALLBACK_PREFS_KEY) || '{}')
      return { ...DEFAULT_PREFERENCES, ...(raw && typeof raw === 'object' ? raw : {}) }
    } catch {
      return { ...DEFAULT_PREFERENCES }
    }
  }

  const writeFallbackPrefs = prefs => {
    if (!storage) return
    try {
      storage.setItem(FALLBACK_PREFS_KEY, JSON.stringify(prefs))
    } catch {
      // Ignore quota / private mode errors
    }
  }

  const readFallbackProgress = () => {
    if (!storage) return normalizeReadingProgress(null)
    try {
      return normalizeReadingProgress(JSON.parse(storage.getItem(FALLBACK_PROGRESS_KEY) || '{}'))
    } catch {
      return normalizeReadingProgress(null)
    }
  }

  const writeFallbackProgress = progress => {
    if (!storage) return
    try {
      storage.setItem(FALLBACK_PROGRESS_KEY, JSON.stringify(normalizeReadingProgress(progress)))
    } catch {
      // Ignore quota / private mode errors
    }
  }

  const readFallbackTelemetry = () => {
    if (!storage) return normalizeReadingTelemetry(null)
    try {
      return normalizeReadingTelemetry(JSON.parse(storage.getItem(FALLBACK_TELEMETRY_KEY) || '{}'))
    } catch {
      return normalizeReadingTelemetry(null)
    }
  }

  const writeFallbackTelemetry = telemetry => {
    if (!storage) return
    try {
      storage.setItem(FALLBACK_TELEMETRY_KEY, JSON.stringify(normalizeReadingTelemetry(telemetry)))
    } catch {
      // Ignore quota / private mode errors
    }
  }

  return {
    async init() {
      const db = await getDb()
      if (!db) {
        return {
          senses: readLegacyLocal(),
          preferences: readFallbackPrefs(),
          readingProgress: readFallbackProgress(),
          readingTelemetry: readFallbackTelemetry(),
          backend: 'localStorage',
        }
      }

      const prefRows = await idbTx(db, 'preferences', 'readonly', store => store.getAll())
      const prefMap = Object.fromEntries((prefRows || []).map(r => [r.key, r.value]))
      let senses = (await idbTx(db, 'senses', 'readonly', store => store.getAll()) || [])
        .map(item => normalizeSenseRecord(item, fallbackDefinition(item?.word)))
        .filter(Boolean)

      const progRows = db.objectStoreNames.contains('reading_progress')
        ? (await idbTx(db, 'reading_progress', 'readonly', store => store.getAll()) || [])
        : []
      const progMap = Object.fromEntries(progRows.map(r => [r.key, r.value]))
      const fallbackProg = readFallbackProgress()
      const readingProgress = normalizeReadingProgress({
        completed: progMap.completed || fallbackProg.completed,
        streakDates: progMap.streakDates || fallbackProg.streakDates,
        inProgress: progMap.inProgress !== undefined ? progMap.inProgress : fallbackProg.inProgress,
      })

      const telRows = db.objectStoreNames.contains('reading_telemetry')
        ? (await idbTx(db, 'reading_telemetry', 'readonly', store => store.getAll()) || [])
        : []
      const telMap = Object.fromEntries(telRows.map(r => [r.key, r.value]))
      const fallbackTel = readFallbackTelemetry()
      const readingTelemetry = normalizeReadingTelemetry({
        sessions: telMap.sessions || fallbackTel.sessions,
        baseline: telMap.baseline !== undefined ? telMap.baseline : fallbackTel.baseline,
      })

      // One-time automatic migration from legacy localStorage
      if (!prefMap[MIGRATION_PREF_KEY]) {
        const legacy = readLegacyLocal()
        if (legacy.length) {
          const existingIds = new Set(senses.map(s => s.id))
          const toInsert = legacy.filter(s => !existingIds.has(s.id))
          if (toInsert.length) {
            await idbTx(db, 'senses', 'readwrite', store => {
              for (const row of toInsert) store.put(row)
            })
            senses = [...senses, ...toInsert]
          }
        }
        await idbTx(db, 'preferences', 'readwrite', store => {
          store.put({ key: MIGRATION_PREF_KEY, value: true })
        })
      }

      const preferences = {
        ...DEFAULT_PREFERENCES,
        ...(prefMap.defaultLevel ? { defaultLevel: prefMap.defaultLevel } : {}),
        ...(Number.isFinite(Number(prefMap.speechRate)) ? { speechRate: Number(prefMap.speechRate) } : {}),
        ...(typeof prefMap.readingTheme === 'string' && prefMap.readingTheme.trim() ? { readingTheme: prefMap.readingTheme.trim() } : {}),
        ...(typeof prefMap.reducedMotionOverride === 'boolean' ? { reducedMotionOverride: prefMap.reducedMotionOverride } : {}),
        ...(typeof prefMap.displayName === 'string' && prefMap.displayName.trim() ? { displayName: prefMap.displayName.trim() } : {}),
      }
      return { senses, preferences, readingProgress, readingTelemetry, backend: 'indexedDB' }
    },

    async replaceAllSenses(senses) {
      const normalized = (Array.isArray(senses) ? senses : []).map(s => normalizeSenseRecord(s)).filter(Boolean)
      const db = await getDb()
      if (!db) {
        writeLegacyLocal(normalized)
        return
      }
      await idbTx(db, 'senses', 'readwrite', store => {
        store.clear()
        for (const s of normalized) store.put(s)
      })
      // Keep localStorage mirror only when compact (<= 200 senses) so 1,000+ words never hit 5MB quota
      if (normalized.length <= 200) {
        try { writeLegacyLocal(normalized) } catch { /* IndexedDB already committed. */ }
      }
    },

    async savePreference(key, value) {
      const nextFallback = { ...readFallbackPrefs(), [key]: value }
      writeFallbackPrefs(nextFallback)
      const db = await getDb()
      if (!db) return
      await idbTx(db, 'preferences', 'readwrite', store => {
        store.put({ key, value })
      })
    },

    async saveReadingProgress(progress) {
      const norm = normalizeReadingProgress(progress)
      writeFallbackProgress(norm)
      const db = await getDb()
      if (!db || !db.objectStoreNames.contains('reading_progress')) return
      await idbTx(db, 'reading_progress', 'readwrite', store => {
        store.put({ key: 'completed', value: norm.completed })
        store.put({ key: 'streakDates', value: norm.streakDates })
        store.put({ key: 'inProgress', value: norm.inProgress })
      })
    },

    async saveReadingTelemetry(telemetry) {
      const norm = normalizeReadingTelemetry(telemetry)
      writeFallbackTelemetry(norm)
      const db = await getDb()
      if (!db || !db.objectStoreNames.contains('reading_telemetry')) return
      await idbTx(db, 'reading_telemetry', 'readwrite', store => {
        store.put({ key: 'sessions', value: norm.sessions })
        store.put({ key: 'baseline', value: norm.baseline })
      })
    },

    async saveAccountSnapshot(uid, snapshot) {
      const owner = String(uid || '').trim()
      if (!owner) return { ok: false, reason: 'invalid-uid' }
      const normalized = {
        uid: owner,
        senses: (Array.isArray(snapshot?.senses) ? snapshot.senses : [])
          .map(s => normalizeSenseRecord(s, fallbackDefinition(s?.word)))
          .filter(Boolean),
        preferences: { ...DEFAULT_PREFERENCES, ...(snapshot?.preferences && typeof snapshot.preferences === 'object' ? snapshot.preferences : {}) },
        readingProgress: normalizeReadingProgress(snapshot?.readingProgress),
        readingTelemetry: normalizeReadingTelemetry(snapshot?.readingTelemetry),
        seenIds: Array.isArray(snapshot?.seenIds) ? [...new Set(snapshot.seenIds.filter(x => typeof x === 'string' && x))].slice(-2000) : [],
        deletedMap: snapshot?.deletedMap && typeof snapshot.deletedMap === 'object' ? { ...snapshot.deletedMap } : {},
        pendingOps: snapshot?.pendingOps && typeof snapshot.pendingOps === 'object' ? { ...snapshot.pendingOps } : {},
        syncMeta: snapshot?.syncMeta && typeof snapshot.syncMeta === 'object' ? { ...snapshot.syncMeta } : { localRev: 0, lastReconciledAt: 0 },
        dirty: Boolean(snapshot?.dirty),
        updatedAt: Number(snapshot?.updatedAt) || Date.now(),
      }
      let db = null
      try {
        db = await getSnapshotsDb()
      } catch (err) {
        if (err?.code === 'SNAPSHOTS_DB_BLOCKED') return { ok: false, reason: 'idb-blocked', error: err }
      }
      if (db && db.objectStoreNames.contains('account_snapshots')) {
        try {
          await idbTx(db, 'account_snapshots', 'readwrite', store => {
            store.put(normalized)
          })
          return { ok: true, backend: 'indexedDB' }
        } catch (err) {
          const isQuota = err?.name === 'QuotaExceededError' || /quota/i.test(String(err?.message || ''))
          return { ok: false, reason: isQuota ? 'quota-exceeded' : 'idb-tx-failed', error: err }
        }
      }
      if (!storage) return { ok: false, reason: 'storage-unavailable' }
      try {
        storage.setItem(`${ACCOUNT_SNAPSHOT_PREFIX}${owner}`, JSON.stringify(normalized))
        return { ok: true, backend: 'localStorage' }
      } catch (err) {
        const isQuota = err?.name === 'QuotaExceededError' || /quota/i.test(String(err?.message || ''))
        return { ok: false, reason: isQuota ? 'quota-exceeded' : 'storage-error', error: err }
      }
    },

    async loadAccountSnapshot(uid) {
      const owner = String(uid || '').trim()
      if (!owner) return null
      let db = null
      try {
        db = await getSnapshotsDb()
      } catch (err) {
        if (err?.code === 'SNAPSHOTS_DB_BLOCKED') throw err
      }
      if (db && db.objectStoreNames.contains('account_snapshots')) {
        try {
          const row = await idbTx(db, 'account_snapshots', 'readonly', store => store.get(owner))
          if (row && typeof row === 'object') {
            return {
              ...row,
              senses: (Array.isArray(row.senses) ? row.senses : [])
                .map(s => normalizeSenseRecord(s, fallbackDefinition(s?.word)))
                .filter(Boolean),
              preferences: { ...DEFAULT_PREFERENCES, ...(row.preferences && typeof row.preferences === 'object' ? row.preferences : {}) },
              readingProgress: normalizeReadingProgress(row.readingProgress),
              readingTelemetry: normalizeReadingTelemetry(row.readingTelemetry),
              seenIds: Array.isArray(row.seenIds) ? row.seenIds.filter(x => typeof x === 'string' && x) : [],
              deletedMap: row.deletedMap && typeof row.deletedMap === 'object' ? row.deletedMap : {},
              pendingOps: row.pendingOps && typeof row.pendingOps === 'object' ? row.pendingOps : {},
              syncMeta: row.syncMeta && typeof row.syncMeta === 'object' ? row.syncMeta : { localRev: 0, lastReconciledAt: 0 },
              dirty: Boolean(row.dirty),
            }
          }
        } catch {
          // Fall through to localStorage fallback
        }
      }
      if (!storage) return null
      try {
        const raw = storage.getItem(`${ACCOUNT_SNAPSHOT_PREFIX}${owner}`)
        if (!raw) return null
        const row = JSON.parse(raw)
        if (!row || typeof row !== 'object') return null
        return {
          ...row,
          senses: (Array.isArray(row.senses) ? row.senses : [])
            .map(s => normalizeSenseRecord(s, fallbackDefinition(s?.word)))
            .filter(Boolean),
          preferences: { ...DEFAULT_PREFERENCES, ...(row.preferences && typeof row.preferences === 'object' ? row.preferences : {}) },
          readingProgress: normalizeReadingProgress(row.readingProgress),
          readingTelemetry: normalizeReadingTelemetry(row.readingTelemetry),
          seenIds: Array.isArray(row.seenIds) ? row.seenIds.filter(x => typeof x === 'string' && x) : [],
          deletedMap: row.deletedMap && typeof row.deletedMap === 'object' ? row.deletedMap : {},
          pendingOps: row.pendingOps && typeof row.pendingOps === 'object' ? row.pendingOps : {},
          syncMeta: row.syncMeta && typeof row.syncMeta === 'object' ? row.syncMeta : { localRev: 0, lastReconciledAt: 0 },
          dirty: Boolean(row.dirty),
        }
      } catch {
        return null
      }
    },

    async clearAccountSnapshot(uid) {
      const owner = String(uid || '').trim()
      if (!owner) return
      let db = null
      try {
        db = await getSnapshotsDb()
      } catch (err) {
        if (err?.code === 'SNAPSHOTS_DB_BLOCKED') return { ok: false, reason: 'idb-blocked', error: err }
      }
      if (db && db.objectStoreNames.contains('account_snapshots')) {
        try {
          await idbTx(db, 'account_snapshots', 'readwrite', store => {
            store.delete(owner)
          })
        } catch {
          // Ignore
        }
      }
      if (storage) {
        try { storage.removeItem(`${ACCOUNT_SNAPSHOT_PREFIX}${owner}`) } catch { /* ignore */ }
      }
    },

    async saveOutbox(uid, outbox) {
      const owner = String(uid || '').trim()
      if (!owner) return { ok: false, reason: 'invalid-uid' }
      const normalized = {
        uid: owner,
        localRev: Number(outbox?.localRev) > 0 ? Math.floor(Number(outbox.localRev)) : 0,
        ops: outbox?.ops && typeof outbox.ops === 'object' ? { ...outbox.ops } : {},
        updatedAt: Date.now(),
      }
      let db = null
      try {
        db = await getSnapshotsDb()
      } catch (err) {
        if (err?.code === 'SNAPSHOTS_DB_BLOCKED') return { ok: false, reason: 'idb-blocked', error: err }
      }
      if (db && db.objectStoreNames.contains('pending_outbox')) {
        try {
          await idbTx(db, 'pending_outbox', 'readwrite', store => {
            store.put(normalized)
          })
          return { ok: true, backend: 'indexedDB' }
        } catch (err) {
          const isQuota = err?.name === 'QuotaExceededError' || /quota/i.test(String(err?.message || ''))
          return { ok: false, reason: isQuota ? 'quota-exceeded' : 'idb-tx-failed', error: err }
        }
      }
      if (!storage) return { ok: false, reason: 'storage-unavailable' }
      try {
        storage.setItem(`${OUTBOX_FALLBACK_PREFIX}${owner}`, JSON.stringify(normalized))
        return { ok: true, backend: 'localStorage' }
      } catch (err) {
        const isQuota = err?.name === 'QuotaExceededError' || /quota/i.test(String(err?.message || ''))
        return { ok: false, reason: isQuota ? 'quota-exceeded' : 'storage-error', error: err }
      }
    },

    async loadOutbox(uid) {
      const owner = String(uid || '').trim()
      if (!owner) return { localRev: 0, ops: {}, hasRecord: false }
      let db = null
      try {
        db = await getSnapshotsDb()
      } catch (err) {
        if (err?.code === 'SNAPSHOTS_DB_BLOCKED') throw err
      }
      if (db && db.objectStoreNames.contains('pending_outbox')) {
        try {
          const row = await idbTx(db, 'pending_outbox', 'readonly', store => store.get(owner))
          if (row && typeof row === 'object') {
            return {
              localRev: Number(row.localRev) > 0 ? Math.floor(Number(row.localRev)) : 0,
              ops: row.ops && typeof row.ops === 'object' ? row.ops : {},
              hasRecord: true,
            }
          }
        } catch {
          // Fall through to localStorage fallback
        }
      }
      if (!storage) return { localRev: 0, ops: {}, hasRecord: false }
      try {
        const raw = storage.getItem(`${OUTBOX_FALLBACK_PREFIX}${owner}`)
        if (!raw) return { localRev: 0, ops: {}, hasRecord: false }
        const row = JSON.parse(raw)
        return {
          localRev: Number(row?.localRev) > 0 ? Math.floor(Number(row.localRev)) : 0,
          ops: row?.ops && typeof row.ops === 'object' ? row.ops : {},
          hasRecord: true,
        }
      } catch {
        return { localRev: 0, ops: {}, hasRecord: false }
      }
    },

    async clearOutbox(uid) {
      const owner = String(uid || '').trim()
      if (!owner) return
      let db = null
      try {
        db = await getSnapshotsDb()
      } catch (err) {
        if (err?.code === 'SNAPSHOTS_DB_BLOCKED') return { ok: false, reason: 'idb-blocked', error: err }
      }
      if (db && db.objectStoreNames.contains('pending_outbox')) {
        try {
          await idbTx(db, 'pending_outbox', 'readwrite', store => {
            store.delete(owner)
          })
        } catch {
          // Ignore
        }
      }
      if (storage) {
        try { storage.removeItem(`${OUTBOX_FALLBACK_PREFIX}${owner}`) } catch { /* ignore */ }
      }
    },
  }
}
