// Remembers the one story the reader left half-read, so reopening can offer it again.
const KEY = 'saga_resume_reading_v1'

export function loadResume(storage) {
  try {
    const saved = JSON.parse(storage?.getItem(KEY) || 'null')
    return saved?.id && typeof saved.title === 'string' && Number.isInteger(saved.page) && saved.page > 0 ? saved : null
  } catch {
    return null
  }
}

export function clearResume(storage) {
  try { storage?.removeItem(KEY) } catch { /* private mode */ }
}

/** Page 0 is "not started yet" and keeps the older record; the last page counts as finished. */
export function trackResume(storage, { id, title, page, pageCount }) {
  if (!id || page <= 0) return
  if (page >= pageCount - 1) {
    if (loadResume(storage)?.id === id) clearResume(storage)
    return
  }
  try { storage?.setItem(KEY, JSON.stringify({ id, title, page })) } catch { /* private mode */ }
}
