# SAGA — English World-Knowledge Reader

SAGA is a React/Vite reader for sourced English world-knowledge articles at https://saga.id.vn/. It offers three independent CEFR reading levels (`A1-A2`, `B1-B2`, `C1-C2`), adaptive mobile pages, and vocabulary learning through Read, Words, and Review.

Read [project context](docs/SAGA_CONTEXT.md) for current architecture, verified status, open issues, and release rules. Contributors should also read [AGENTS.md](AGENTS.md).

## Local development

```sh
npm ci
npm run dev
npm test
node scripts/lore-verify.mjs
npm run lint
npm run build
```

## Catalog & Content Pipelines

- **Active Reader Catalog:** `public/wiki-reader/` (`manifest.json`, shard JSONs, `catalog-index-*.json`), serving verified `contentType: "wiki"` articles adapted under CC BY-SA 4.0 from English Wikipedia.
- **Three Pipelines:**
  1. **Wiki Auto-Publish (active):** `scripts/build_wiki_queue.mjs` + `scripts/publish_wiki_batch.mjs`, scheduled via `.github/workflows/auto-wiki-publish.yml` using free-tier Gemini keys from GitHub Actions Secrets. Only the publishing workflow (or an explicitly approved release) may push catalog commits to `main`.
  2. **Studio / External Import (manual):** `scripts/prepare_studio_batch.mjs` (`npm run studio:prepare`) + `scripts/import_external_batch.mjs` (`npm run import:batch`) for zero-API-token batch preparation and validated import.
  3. **News Discover (inactive):** `scripts/discover-collect.mjs`, `scripts/discover-live-qa.mjs`, and `scripts/discover-publish.mjs` remain in the repo without an active scheduled workflow.
- **CEFR & Media Gates:** All Wiki and Studio articles pass deterministic CEFR lexical + syntactic checks (`evaluateArticleCEFR` and `evaluateAbsoluteCEFRGate` in `scripts/wiki/cefrProfiler.mjs`) and strict Wikimedia Commons per-image license/non-graphic verification (`scripts/wiki/batch-media.mjs`).
- **Static Dictionary:** `public/dict/` (CC BY-SA 4.0 Wiktionary-derived shards, see `public/dict/ATTRIBUTION.md` / `manifest.json`). Do not manually delete published shards or commit API secrets.
