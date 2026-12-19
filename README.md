# SAGA — English World-Knowledge Reader

SAGA is a React/Vite reader for sourced English world-knowledge articles at https://saga.id.vn/. It offers three independent CEFR reading levels (`A1-A2`, `B1-B2`, `C1-C2`), adaptive mobile pages, and vocabulary learning through Read, Words, and Review.

Start with [AGENTS.md](AGENTS.md). For ongoing work see [handoff](docs/CURRENT_STATUS.md); for architecture see [project context](docs/SAGA_CONTEXT.md).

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

The Reader uses `public/wiki-reader/`. See the [code and test map](docs/PROJECT_MAP.md)
for publishing, imports and validation, and [Wiki status](docs/SAGA_WIKI_PROGRESS.md)
for the last verified scheduler state. A configured schedule does not mean it is enabled.
Keep [dictionary attribution](public/dict/ATTRIBUTION.md) and per-image license evidence.
