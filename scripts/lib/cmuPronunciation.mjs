/** Pronunciations from the free CMU Pronouncing Dictionary, with regular endings and compounds built from their parts. */
export const CMUDICT_URL = 'https://raw.githubusercontent.com/cmusphinx/cmudict/master/cmudict.dict'

export function parseCmudict(text) {
  const out = new Map()
  for (const line of text.split('\n')) {
    const m = line.replace(/ #.*/, '').match(/^([^\s(]+) (.+)$/)
    if (m) out.set(m[1], m[2].trim())
  }
  return out
}

const american = w => w.replace(/is(ation|ing|ed?)$/, 'iz$1').replace(/yse(d?)$/, 'yze$1').replace(/our/, 'or').replace(/efence/, 'efense')

/** ARPABET for the word, or '' when no sound rule covers it. `known` says which parts of a compound are real words. */
export function pronounce(word, cmu, known = () => false) {
  const get = w => cmu.get(w) || cmu.get(american(w)) || ''
  const derive = w => {
    let b = get(w)
    if (b) return b
    if (w.includes('-')) {
      const parts = w.split('-').map(derive)
      return parts.every(Boolean) ? parts.map((x, i) => i ? x.replace(/1/g, '2') : x).join(' ') : ''
    }
    if (/ically$/.test(w) && (b = get(w.slice(0, -4)) || get(w.slice(0, -2)))) return `${b.replace(/ AH0 L$/, '')} L IY0`
    if (/ily$/.test(w) && (b = get(`${w.slice(0, -3)}y`))) return `${b.replace(/IY0$/, 'AH0')} L IY0`
    if (/[^l]ly$/.test(w) && / AH0 L$/.test(b = get(`${w.slice(0, -1)}e`))) return b.replace(/ AH0 L$/, ' L IY0')
    if (/lessly$/.test(w) && (b = get(w.slice(0, -6)))) return `${b} L AH0 S L IY0`
    if (/ly$/.test(w) && (b = get(w.slice(0, -2)))) return `${b.replace(/ L$/, '')} L IY0`
    if (/iness$/.test(w) && (b = get(`${w.slice(0, -5)}y`))) return `${b} N AH0 S`
    if (/(?:ness|less)$/.test(w) && (b = get(w.slice(0, -4)))) return `${b} ${w.endsWith('ness') ? 'N' : 'L'} AH0 S`
    if (/^un/.test(w) && (b = derive(w.slice(2)))) return `AH2 N ${b}`
    if (/^over/.test(w) && (b = get(w.slice(4)))) return `OW2 V ER0 ${b}`
    if (/^anti/.test(w) && (b = get(w.slice(4)))) return `AE2 N T IY0 ${b}`
    for (let i = 4; i <= w.length - 3; i++) {
      const [x, y] = [w.slice(0, i), w.slice(i)]
      if (known(x) && known(y) && get(x) && get(y)) return `${get(x)} ${get(y).replace(/1/g, '2')}`
    }
    return ''
  }
  return derive(word)
}
