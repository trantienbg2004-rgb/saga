// Smart 1-Sentence Cloze Generator for SAGA Contextual Flashcards.
import { splitHighlightedContext } from './vocabStudy.js'

function splitSentences(text) {
  const clean = String(text || '').replace(/\s+/gu, ' ').trim()
  if (!clean) return []
  return (clean.match(/[^.!?]+[.!?]*|[^.!?]+$/gu) || [clean])
    .map(s => s.trim())
    .filter(Boolean)
}

export function extractSingleSentence(contextSentence, targetWord) {
  const sentences = splitSentences(contextSentence)
  if (!sentences.length) return ''
  for (const sentence of sentences) {
    const segs = splitHighlightedContext(sentence, targetWord)
    if (segs.some(s => s.match)) return sentence
  }
  return sentences[0]
}

function buildPhraseHint(text) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean)
  if (!words.length) return '___'
  if (words.length === 1) {
    const ch = words[0][0]?.toLowerCase() || ''
    return ch ? `${ch}___` : '___'
  }
  return words
    .map(w => {
      const ch = w[0]?.toLowerCase() || ''
      return ch + '_'.repeat(Math.max(1, Math.min(w.length - 1, 5)))
    })
    .join(' ')
}

export function buildClozeCard(sense) {
  const canonical = String(sense?.displayWord || sense?.word || '').trim()
  const surface = String(sense?.surface || '').trim()
  const target = canonical || surface
  const hint = buildPhraseHint(target)
  const rawContext = String(sense?.contextSentence || sense?.sentence || '').trim()
  const fallbackPrompt = String(sense?.definition || '').trim() || 'Recall this word'

  if (!rawContext || !target) {
    return {
      hasCloze: false,
      before: '',
      blanked: target,
      after: '',
      sentence: rawContext,
      hint,
      fallbackPrompt,
    }
  }

  // Try exact inflected surface first (e.g. "flying" for lemma "fly"), then canonical lemma/phrase.
  const matchTargets = surface && surface.toLowerCase() !== target.toLowerCase()
    ? [surface, target]
    : [target]

  let sentence = ''
  let segments = []
  let matchIdx = -1
  for (const cand of matchTargets) {
    const s = extractSingleSentence(rawContext, cand)
    const segs = splitHighlightedContext(s, cand)
    const idx = segs.findIndex(seg => seg.match)
    if (idx !== -1) {
      sentence = s
      segments = segs
      matchIdx = idx
      break
    }
  }

  if (matchIdx === -1) {
    return {
      hasCloze: false,
      before: '',
      blanked: target,
      after: '',
      sentence: sentence || extractSingleSentence(rawContext, target),
      hint,
      fallbackPrompt,
    }
  }

  const before = segments.slice(0, matchIdx).map(s => s.text).join('')
  const blanked = segments[matchIdx].text
  const after = segments.slice(matchIdx + 1).map(s => s.text).join('')

  return {
    hasCloze: true,
    before,
    blanked,
    after,
    sentence,
    hint: buildPhraseHint(blanked),
    fallbackPrompt,
  }
}
