# SAGA — tìm mã theo nhiệm vụ

Đường dẫn trong mã dưới đây tính từ root. Cột test: tên ngắn = `scripts/test/<tên>.test.mjs`
(chạy `node --test scripts/test/page-contract.test.mjs` chẳng hạn); `e:` = `tests/e2e/<tên>.spec.mjs`
(Playwright, cấu hình `playwright.config.mjs`). Đây là điểm bắt đầu, không thay cổng bàn giao trong [AGENTS](../AGENTS.md).

`index.html` → `src/main.jsx` (`createRoot`, `LazyMotion`) → `src/App.jsx` (`App`).
Trong bảng, **App** chỉ file đó. Tab, Level, từ đang chọn, bộ ôn và các hook React
(`useState`, `useEffect`, `useMemo`, `useRef`) ở App, không phải các service hay route độc lập.
`lib/` dưới đây viết tắt cho `src/lib/`; `services/` cho `src/services/`.

| Nhiệm vụ | Module | Mở trước | Symbol / khóa tìm | Phụ thuộc cần đối chiếu | Test đích |
| --- | --- | --- | --- | --- | --- |
| Nạp/đổi bài | Reader | `lib/continuousReader.js` | `refreshCatalog`, `refillCatalog` | `lib/feedQueue.js` (`fetchManifest`), `lib/seenHistory.js`, App | saga-wiki-reader, history |
| Bố cục Read | App | App | `ArticlePhoto`, `LevelSegmentedControl` | `src/App.css`, `lib/photoPresentation.js` | e:read-geometric-invariants |
| Chia trang | Read | App | `layoutPages`, `planAnchoredWikiPages` | `lib/readerPagination.js`, `lib/pageContract.js`, `lib/paginationCache.js` | paragraph-pagination, page-contract |
| Vuốt trang/bài | Navigation | `lib/gesturePhysics.js` | `lockGestureAxis`, `shouldCompleteSwipe` | App (`applySwipeTransform`), `lib/edgeNavigation.js` | e:reader-touch-gestures |
| Lỗi điện thoại | Viewport | `src/styles/reader-responsive.css` | `.reading-card`, `getAppHeight` trong App | `src/App.css`, `src/styles/tokens.css` | e:reader-responsive-geometry, ios15-css-compat |
| Nút/tab, giao diện chung | Shell | App | `Icon`, `tab` | `src/styles/soft-tabs.css`, `src/index.css` | e:saga-qa |
| Tra từ/cụm | Dictionary | `services/dictionaryService.js` | `lookupDictionaryTerm`, `resolveTier1Glossary` | `src/utils/dictionaryTokenizer.js`, `lib/contextualDictionary.js`, `public/dict/manifest.json` | contextual-dictionary, dictionary-sprint2 |
| Lưu nghĩa | Words | App | `toggleSaveMeaning`, `toggleSavedSense` | `lib/vocabStudy.js`, `lib/vocabDb.js`, `lib/savedWordsMatch.js` | vocabStudy, vocabDb-sprint3 |
| Tìm/lọc từ | Words | `lib/vocabDb.js` | `filterAndGroupSenses`, `foldVietnamese` | App (`wordsQuery`) | vocabDb-sprint3 |
| Ôn và chấm | Review | `lib/srs.js` | `buildDueReviewQueue`, `rateSense` | App (`startReviewSession`), `lib/cloze.js` | srs-cloze-sprint4, e:review-mobile-layout |
| Tiến độ, đồng bộ | Storage | `lib/vocabDb.js` | `createVocabStore`, `normalizeReadingProgress` | `lib/safeStorage.js`, `services/cloudSync.js`, `lib/cloudSyncMerge.js`, `lib/cloudOutbox.js` | safe-storage, cloud-sync, saga-004-incremental-sync |
| Chọn và biên tập Wiki | Pipeline | `scripts/publish_wiki_batch.mjs` | `runPublishWikiBatch` | `scripts/build_wiki_queue.mjs`, `scripts/prepare_wiki_pool.mjs`, `scripts/wiki/source.mjs` | wiki-batch-pipeline, saga-wiki-source |
| Quyền và ghép ảnh | Media | `scripts/wiki/batch-media.mjs` | `verifyRealPhoto`, `validateImageAlignment` | `scripts/publish_wiki_batch.mjs` | safe-media-policy, caption-regression |
| Ba cấp CEFR | Profiler | `scripts/wiki/cefrProfiler.mjs` | `evaluateArticleCEFR`, `evaluateAbsoluteCEFRGate` | `scripts/lib/sharedPublishGate.mjs`, `docs/CEFR-QUALITY-CONTROL.md` | cefr-profiler, f3-cefr-tolerance |
| Kiểm định trước ghi | QA | `scripts/lib/sharedPublishGate.mjs` | `runSharedPublishGate` | `scripts/lib/storyContract.mjs`, `scripts/lib/dictionaryPreflightGate.mjs`, `scripts/lib/stagedLayoutGate.mjs`, `src/lib/v3ContentUiContract.js` | shared-publish-gate, staged-layout-gate |
| Lỗi build | npm/Vite | `package.json` | `build`, `runPrebuildCleanAndGuard`, `buildReaderIndex` | `scripts/prebuild-clean-public.mjs`, `scripts/build-reader-index.mjs`, `vite.config.js` | prebuild-clean-public, saga-wiki-catalog |
| Kiểm tra deploy | Cloudflare | `wrangler.jsonc` | `assets.directory`, `contentHash` | `public/_headers`, `public/wiki-reader/manifest.json`, `.github/workflows/qa-smoke-test.yml` | So SHA/checks, manifest live và e:saga-qa trên bản tương ứng |

## Từ nguồn đến bản phát hành

- `.github/workflows/saga-auto-publish.yml` nối queue → pool → batch → kiểm tra → index.
  `.github/workflows/saga-rewrite-old-articles.yml` là luồng thủ công có thể ghi `main`.
  Xem [trạng thái Wiki](SAGA_WIKI_PROGRESS.md) trước khi suy ra lịch thực chạy.
- Studio: `scripts/prepare_studio_batch.mjs` → `scripts/import_external_batch.mjs` (test external-import-batch).
  Inbox riêng: `.github/workflows/ingest-content-inbox.yml` → `scripts/ingest-content-inbox.mjs`
  (test wiki-scale-and-inbox). News `scripts/discover/` không phải nguồn feed hiện tại.
- `scripts/build-reader-index.mjs` → `public/wiki-reader/manifest.json` trỏ index và shard;
  `scripts/lore-verify.mjs` kiểm kho. Đọc metadata trước, không liệt kê bài.
- `package-lock.json` cố định dependency. `npm run dev` để phát triển; build chạy guard → index →
  Vite → `dist/`. Guard có thể khôi phục và dọn dữ liệu public trong CI; không thử trên dữ liệu đang sửa.
  Cấu hình assets không chứng minh phiên bản nào đã triển khai.
