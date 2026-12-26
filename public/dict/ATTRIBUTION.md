# SAGA Static Dictionary Attribution

The static dictionary shards in `public/dict/` are derived from Wiktionary data via Kaikki.org and word-frequency lists.

## License

- **Dictionary definitions, IPA, and lexical entries:** [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) (inherited from Wiktionary / Kaikki.org extracts).
- **Adaptations:** Definitions and multi-word phrase entries are normalized, trimmed, and sharded for SAGA's offline $0-runtime Reader lookup (`src/services/dictionaryService.js`).
- **Learner definitions:** About 4,000 common words carry new short definitions and examples written for SAGA with AI help and checked by script and by sampling. They are shared under the same CC BY-SA 4.0 terms.

## Upstream Sources

Recorded in `public/dict/manifest.json`:

1. **Simple English Wiktionary extract (Kaikki.org):**
   - Source: `https://kaikki.org/dictionary/downloads/simple/simple-extract.jsonl.gz`
   - License: CC BY-SA 4.0 / GFDL (Wiktionary contributors)
2. **English Wiktionary extract (Kaikki.org):**
   - Source: `https://kaikki.org/dictionary/English/kaikki.org-dictionary-English.jsonl.gz`
   - License: CC BY-SA 4.0 / GFDL (Wiktionary contributors)
3. **Word frequency ranking (FrequencyWords):**
   - Source: `https://raw.githubusercontent.com/hermitdave/FrequencyWords/master/content/2018/en/en_full.txt`
   - Used for frequency-based ordering and learner vocabulary prioritization.

The optional [usage examples](./usage-examples.json) are adapted from the Simple English Wiktionary extract above by Wiktionary contributors, under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). SAGA filters entries to active vocabulary, shortens definitions and pairs them with usage examples. To see contributors for an entry, use the history link on its page at https://simple.wiktionary.org/.

## Lookup Architecture

1. **Tier 1 (0ms):** Per-story contextual `glossary` entries.
2. **Tier 1.25 (optional):** Curated `/dict/learner-lexicon.json` when present.
3. **Tier 1.5:** Multi-word phrases (`/dict/phrases.json`).
4. **Tier 2:** Sharded static dictionary (`/dict/<prefix>.json` + `/dict/lemmas.json`) with context-aware POS re-ranking.
