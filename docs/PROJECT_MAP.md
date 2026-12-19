# SAGA — bản đồ mã

Test: ghép tên với `scripts/test/` và `.test.mjs`; tiền tố `e:` dùng `tests/e2e/` và `.spec.mjs`
(Playwright, `playwright.config.mjs`). Cổng bàn giao: [AGENTS](../AGENTS.md).

`index.html` → `src/main.jsx` (`createRoot`, `LazyMotion`) → `src/App.jsx` (`App`).
**App** giữ state tab, Level, nghĩa và bộ ôn qua hook React. `lib/` và `services/` tính từ `src/`.

| Nhiệm vụ | Module | Mở trước | Symbol / khóa tìm | Phụ thuộc cần đối chiếu | Test đích |
| --- | --- | --- | --- | --- | --- |
| Nạp/đổi bài | Reader | `lib/continuousReader.js` | `refreshCatalog`, `refillCatalog` | `lib/feedQueue.js` (`fetchManifest`), `lib/seenHistory.js`, App | saga-wiki-reader, history |
| Bố cục Read | App | App | `ArticlePhoto`, `LevelSegmentedControl` | `src/App.css`, `lib/photoPresentation.js` | e:read-geometric-invariants |
| Chia trang | Read | App | `layoutPages`, `planAnchoredWikiPages` | `lib/readerPagination.js`, `lib/pageContract.js`, `lib/paginationCache.js` | paragraph-pagination, page-contract |
| Vuốt trang/bài | Navigation | `lib/gesturePhysics.js` | `lockGestureAxis`, `shouldCompleteSwipe` | App (`applySwipeTransform`), `lib/edgeNavigation.js` | e:reader-touch-gestures |
| Lỗi điện thoại | Viewport | `src/styles/reader-responsive.css` | `.reading-card`, `getAppHeight` trong App | `src/App.css`, `src/styles/tokens.css` | e:reader-responsive-geometry, ios15-css-compat |
| Nút/tab, giao diện chung | Shell | App | `bottom-nav`, `tab` | `src/styles/reader-responsive.css`, `src/styles/soft-tabs.css` | e:saga-qa |
| Tra từ/cụm | Dictionary | `services/dictionaryService.js` | `resolveTier1Glossary`, `lookupDictionaryTerm` | App (`onWordClick`), `src/utils/dictionaryTokenizer.js`, `public/dict/manifest.json` | dictionary-upgrade, sprint7a-dictionary-phrases |
| Nghĩa theo câu | Dictionary | `services/dictionaryService.js` | `rerankSensesByContext` | App → `lib/contextualDictionary.js` (`selectContextualMeaning` lấy lựa chọn đầu) | dictionary-v1-benchmark, contextual-dictionary |
| Lưu nghĩa | Words | App | `toggleSaveMeaning`, `toggleSavedSense` | `lib/vocabStudy.js`, `lib/vocabDb.js`, `lib/savedWordsMatch.js` | vocabStudy, vocabDb-sprint3 |
| Tìm/lọc từ | Words | `lib/vocabDb.js` | `filterAndGroupSenses`, `foldVietnamese` | App (`wordsQuery`) | vocabDb-sprint3 |
| Ôn và chấm | Review | `lib/srs.js` | `buildDueReviewQueue`, `rateSense` | App (`startReviewSession`), `lib/cloze.js` | srs-cloze-sprint4, e:review-mobile-layout |
| Tiến độ, đồng bộ | Storage | `lib/vocabDb.js` | `createVocabStore`, `normalizeReadingProgress` | App → `lib/cloudSessionCoordinator.js`, `lib/safeStorage.js`, `services/cloudSync.js`, `lib/cloudSyncMerge.js`, `lib/cloudOutbox.js` | safe-storage, cloud-sync, saga-004-incremental-sync |
| Chọn và biên tập Wiki | Pipeline | `scripts/publish_wiki_batch.mjs` | `runPublishWikiBatch` | `scripts/build_wiki_queue.mjs`, `scripts/prepare_wiki_pool.mjs`, `scripts/wiki/source.mjs` | wiki-batch-pipeline, saga-wiki-source |
| Quyền và ghép ảnh | Media | `scripts/wiki/batch-media.mjs` | `verifyRealPhoto`, `assignFixedCardPhotos` | `scripts/publish_wiki_batch.mjs` | wiki-batch-pipeline, lore-cards-v2, safe-media-policy, caption-regression |
| Ba cấp CEFR | Profiler | `scripts/wiki/cefrProfiler.mjs` | `evaluateArticleCEFR`, `evaluateAbsoluteCEFRGate` | `scripts/lib/sharedPublishGate.mjs`, `docs/CEFR-QUALITY-CONTROL.md` | cefr-profiler, f3-cefr-tolerance |
| Kiểm định trước ghi | QA | `scripts/lib/sharedPublishGate.mjs` | `runSharedPublishGate` | `scripts/lib/storyContract.mjs`, `scripts/lib/dictionaryPreflightGate.mjs`, `scripts/lib/stagedLayoutGate.mjs`, `src/lib/v3ContentUiContract.js` | shared-publish-gate, staged-layout-gate |
| Lỗi build | npm/Vite | `package.json` | `build`, `runPrebuildCleanAndGuard` | `scripts/prebuild-clean-public.mjs`, `vite.config.js` | prebuild-clean-public |
| Dọn và kiểm index Wiki | CLI | `scripts/build-reader-index.mjs` | `pruneStaleWikiIndexes`, `verifyWikiRelease` | `scripts/wiki/catalog.mjs`, `scripts/lore-verify.mjs` | wiki-scale-and-inbox, saga-wiki-data |
| Ghi kho Wiki | Catalog | `scripts/wiki/catalog.mjs` | `appendWikiStories`, `replaceWikiStory` | `scripts/publish_wiki_batch.mjs` | saga-wiki-catalog, wiki-publish-reliability |
| Kiểm tra deploy | Cloudflare | `wrangler.jsonc` | `assets.directory`, `contentHash` | `public/_headers`, `public/wiki-reader/manifest.json`, `.github/workflows/qa-smoke-test.yml` | So SHA/checks, manifest live và e:saga-qa trên bản tương ứng |

## Từ nguồn đến bản phát hành

- `.github/workflows/saga-auto-publish.yml` nối queue → pool → batch → kiểm kho.
  `.github/workflows/saga-rewrite-old-articles.yml` là luồng thủ công có thể ghi `main`.
  Đối chiếu [lịch thực chạy](SAGA_WIKI_PROGRESS.md).
- Studio: `scripts/prepare_studio_batch.mjs` → `scripts/import_external_batch.mjs` (test external-import-batch).
  Inbox riêng: `.github/workflows/ingest-content-inbox.yml` → `scripts/ingest-content-inbox.mjs`
  (test wiki-scale-and-inbox). News `scripts/discover/` không phải nguồn feed hiện tại.

## Phân biệt đọc, ghi và build

- Ghi: sau gate và `verifyCandidateBindingBeforeWrite`, batch thêm hoặc thay bài qua hai hàm ở hàng Ghi kho.
  `rewriteWikiCatalog` tái tạo shard, index và manifest (có xóa file, ví dụ `scripts/repair_wiki_photos.mjs`).
  Không phải bước build.
- `package-lock.json` khóa dependency. Theo `package.json`, `npm run build` chạy guard (trong CI có thể
  checkout và clean `public/wiki-reader/`, `public/dict/`) → CLI index → Vite ghi `dist/`.
  `npm run build:index` chỉ chạy CLI: đọc `public/wiki-reader/manifest.json`, xóa index hash cũ khác `catalogIndex`
  rồi kiểm bằng `verifyWikiRelease` → `readWikiCatalog`. Không chạy để thăm dò.
- `scripts/lore-verify.mjs` import hàm kiểm với `requirePhotoPerPage: true`, đọc lại kho và xét CEFR
  ngoài `data/cefr_known_failures.json`; import không kích hoạt nhánh CLI. Export `buildReaderIndex` ghi kho Lore cũ
  (đích `public/lore-reader/` không có ở mốc V1; caller `scripts/discover-publish.mjs`), không tạo index Wiki.
- Từ điển: `rankMeaningOptions` có test nhưng không có caller trong `src/` tại V1.
