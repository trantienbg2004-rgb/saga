# Báo cáo Tối ưu Luồng Lấy Bài SAGA (`Auto Wiki Publish`)

- **Nhánh tối ưu:** `opt/pipeline-yield` (tách từ `origin/main` tại `57d3421f`)
- **Trạng thái:** Draft PR chờ chủ dự án nghiệm thu — **KHÔNG merge vào `main`**, **KHÔNG chạy workflow xuất bản**, **KHÔNG gọi Gemini/Groq thật**.

---

## 1. Tóm tắt điều hành (10 dòng)

1. **Nút thắt thật:** Phân tích **14 lượt chạy trong 7 ngày gần nhất** (`200` ứng viên → chỉ `31` bài đậu, **tỷ lệ đậu `15.5%`**; riêng 3 lượt ổn định ngày 14/12 là `20/89 = 22.5%`). Tỷ lệ đậu thấp dẫn trực tiếp đến hết trần thời gian `MAX_RUNTIME_MS = 2700s` (`budget_exhausted` ở 3 lượt schedule 45 phút) và đốt trung bình **~30–69 lượt gọi AI / bài đậu**.
2. **Thủ phạm lớn nhất:** `Missing Tier 1 glossary` (65 lần, trong đó **58/65 = 89.2%** từ đã có sẵn trong `public/dict/`), `cefr_c1_b2PlusTypesPct < 35%` (31 lần), `page_char_bounds` 205–245 (31 lần), `photo_vision_under_5` (23 lần), và `length_parity_gap <= 20` (20 lần).
3. **Đã sửa (F1–F5, 6 commit độc lập):**
   - `F1`: Sửa phân loại từ (hậu tố an toàn `-ness/-less/-ful`, thán từ `oh/ah/wow…`, chính tả Anh–Mỹ `armour→armor`, chuẩn hóa Unicode `Ötzi`).
   - `F2`: Bổ sung glossary tất định từ `public/dict/` làm fallback trước khi gọi micro-delta AI (giảm lỗi thiếu glossary khi replay từ `72 → 7`, giảm **90.3%**).
   - `F3`: Thêm dung sai sát ngưỡng có tên `CEFR_DIFFICULTY_NEAR_MISS_TOLERANCE = 0.03` và `C1_MIN_B2_PLUS_TYPES_PCT = 31.0` (cũ `35.0`), giữ nguyên 100% khoảng cách thứ bậc `A < B < C` (`minGapAboveA = 0.22`, `minGapAboveB = 0.80`).
   - `F4`: Nới biên ký tự mới `200–265` (cũ `205–245`, vẫn thấp hơn 20 ký tự so với trần `285` đã đo không tràn ở `320×568`) và parity `<= 35` (cũ `<= 20`), giảm 54% lỗi parity và 64% lỗi quá ký tự trên replay.
   - `F5`: Thêm bộ chặn dao động repair (`createRepairOscillationGuard`), trần `MAX_AI_CALLS_PER_ARTICLE = 10`, và cơ chế lưu bản nháp rớt (`SAGA_SAVE_FAILED_DRAFTS=1`) cho `scripts/tools/replay-gates.mjs`.
4. **Kỳ vọng sản lượng mới (công thức & giả định):** Với lịch `8 lượt/ngày`, giả định tỷ lệ đậu tăng từ `22.5%` → `50–65%` và số lượt gọi trung bình giảm từ `~30` → `~8–12 lượt/bài`, công suất thực tế tăng từ **`~40–60 bài/ngày`** lên **`~100–160 bài/ngày`** với cùng 6 API free (`0 đồng`), trong giới hạn runtime 45 phút/lượt.

---

## 2. Bảng Baseline Giai đoạn 1 (14 lượt chạy trong 7 ngày gần nhất)

- **Tổng hợp 14 lượt:** `200` ứng viên quét | **`31` bài đậu (`15.5%`)** | `27` rớt ảnh | `77` rớt chất lượng (**8** bài đúng 1 lỗi, **69** bài `>= 2` lỗi chồng nhau) | Stop reasons: `completed=4`, `budget_exhausted=3`, `infrastructure_failure=7`.
- **Tổng lượt gọi AI:** Gemini `933/1581` (`429=36`, `5xx=418`), Groq `98/561` (`429=231`).
- **Tái hiện offline (`scripts/tools/replay-gates.mjs`):** Đã kiểm tra `data/wiki-checkpoints/` (`527` file, `0` file lưu bản nháp rớt) và GitHub Actions artifacts (`0` artifacts). Vì không khôi phục được bản nháp rớt lịch sử, dùng 24 bài đã publish trong `public/wiki-reader/` làm bộ hồi quy + bổ sung cơ chế lưu nháp rớt `data/failed-drafts/` ở F5.

### Phân bổ lý do rớt trên 14 lượt
| Nhóm lỗi | Số lần xuất hiện |
| --- | ---: |
| `missing_tier1_glossary` | 65 |
| `cefr_c1_b2PlusTypesPct` | 31 |
| `page_char_bounds` (205–245) | 31 |
| `photo_vision_under_5` | 23 |
| `length_parity_gap` (`<= 20`) | 20 |
| `missing_fact_citation` | 11 |
| `cefr_b1_difficulty` | 8 |
| `cefr_c1_difficulty` / `caption_too_long` / `textbook_colon_headline` / `photo_insufficient` | 4 mỗi loại |

### Sơ đồ pipeline cho 1 bài & vị trí Vision
`wiki_queue.json` / `preparedPool` (`publish_wiki_batch.mjs:4950`) → `fetchWikipediaParsePage` (`source.mjs`) → **`collectTwoTierArticlePhotos` 3 tầng** (`batch-media.mjs:1239`) → **`SAGA_PIXEL_FILTER`** (`publish_wiki_batch.mjs:5018`) → **`filterPhotosWithVision` (1 call)** (`publish_wiki_batch.mjs:5038`) → **Bù 1 lượt sau Vision nếu `< 5` ảnh** (`publish_wiki_batch.mjs:5055`) → **Cổng bỏ bài `< 5` ảnh** (`publish_wiki_batch.mjs:5114`) → **`preselectCardPhotos` khóa cứng 5–6 ảnh** (`publish_wiki_batch.mjs:4083`) → **Viết 3 cấp độ + repair** (`publish_wiki_batch.mjs:4080-5390`) → **`runSharedPublishGate` + đo layout Chromium + ghi shard**.
- **Kết luận:** **Vision chạy TRƯỚC bước viết bài.** Bài chỉ bị loại vì ảnh *sau* bước viết nếu `assignFixedCardPhotos` phát hiện ảnh trùng/sai ID (`publish_wiki_batch.mjs:5434`), nhưng thực tế 0 ca rớt ở bước đó trong 14 lượt.

---

## 3. Kết luận kiểm chứng Giả thuyết H1–H7

| Giả thuyết | Kết luận | Bằng chứng (`file:dòng` & số liệu thật) |
| --- | --- | --- |
| **H1** (Phân loại từ sai gây đòi glossary oan) | **ĐÚNG** | Toàn bộ 11 từ (`random`, `pyramid`, `dragon`, `armor`, `crystal`, `rifle`, `fairness`, `distinct`, `george`, `ötzi`, `oh`) trả về `unlisted` trong `data/cefr_wordlist.json` (8,803 từ). `fair` là A1 nhưng `fairness` không được bỏ hậu tố `-ness` (`cefrProfiler.mjs:604-635`); `oh` không có trong `GATE_STOPWORDS` (`cefrProfiler.mjs:570`); `armour` thiếu trong `UK_TO_US` (`cefrProfiler.mjs:579`); tên riêng không bị chuyển chữ thường trước (`cefrProfiler.mjs:691`), nhưng đầu câu + dấu `ö` (`Ötzi`) chưa fold Unicode (`cefrProfiler.mjs:252`). Quét 14 log: **58/65 (89.2%)** từ thiếu glossary đã có sẵn trong `public/dict/`. |
| **H2** (`glossaryHydrator.mjs` bỏ qua từ có trong `public/dict/`) | **ĐÚNG** | `glossaryHydrator.mjs:209,215,224` từ chối mọi nghĩa từ `public/dict/` nếu chứa dù chỉ 1 từ B2+ (`!isSimpleDefinition`) hoặc `match.totalScore <= 0`, dù `validateStoryGlossaryTier1` (`cefrProfiler.mjs:983`) chỉ coi định nghĩa B2+ là *warning*, còn thiếu mục là *hard error*. Ngoài ra `publish_wiki_batch.mjs:4028` chỉ gọi micro-delta AI khi `textErrors === 0`. |
| **H3** (Các gate xung đột gây dao động repair) | **ĐÚNG** | Trong 77 bài rớt chất lượng, **69/77 (89.6%)** rớt vì `>= 2` lỗi chồng nhau (`page_char_bounds` + `length_parity_gap` + `cefr_c1_b2PlusTypesPct` + `missing_tier1_glossary`), tiêu tốn 7–8 calls/bài trong nhánh 3-step rồi vẫn rớt. |
| **H4** (`b2PlusTypesPct` tính theo từng trang gây nhiễu) | **SAI** | `evaluateAbsoluteCEFRGate` (`cefrProfiler.mjs:810-880`) **đã tính `b2PlusTypesPct` theo cả bài** (`stdDev = 4.38%`, `min = 35.4%`, `median = 40.4%` trên 24 bài publish), không phải theo từng trang (`stdDev = 11.87%`). Do đó không sửa cách tính, chỉ nới nhẹ ngưỡng ở F3. |
| **H5** (Giới hạn `205–245` chặt hơn khả năng hiển thị thật) | **ĐÚNG** | Các bài đã publish có trang dài tới **`285` ký tự** (`The Icy World of Enceladus`, `282` ở `Understanding Homelessness`, `281` ở `Sheep`) và `E3.2 [320x568]` xác nhận **381/381 trang fit 0 overflow, clearance >= 8px**. Ngưỡng cũ `245` & `parity <= 20` (`src/lib/v3ContentUiContract.js:55-61`) loại oan nhiều bài 246–256 ký tự. |
| **H6** (Vì sao Groq ít được gọi) | **ĐÚNG** | `scripts/lib/llmRouter.mjs:644-649` loại thẳng Groq khỏi `single_pass` & `multi_level_patch`, ưu tiên `['gemini', 'groq']` cho mọi prompt `> 3000` token / `repair` / `cefr_review`, và chặn Groq khi `used60s + est > 6500` TPM (`llmRouter.mjs:64,687`). Trong 14 lượt, Groq dính `231/561` lỗi 429 khi gánh fallback bão 5xx ngày 7–8/12. Không có `GROQ_API_KEY` cục bộ nên giữ Groq làm fallback (không tự chuyển write sang Groq). |
| **H7** (Phân tích ~20% rớt ảnh & hiệu quả commit `6a5f5efb`) | **ĐÚNG** | 23/27 ca rớt ảnh là `photo_vision_under_5` (nhiều ca còn `3–4` ảnh với `tier2=0`). Bản vá `6a5f5efb` đã xử lý bù 1 lượt từ ảnh dự phòng & Tier 2/3 sau Vision; phần còn lại là chủ đề trừu tượng (vd: Esperanto, Christmas, Neuroscience) có nhiều sơ đồ/ảnh lạc thời kỳ. |

---

## 4. Danh sách Commit & Kết quả Replay Trước/Sau

| Commit | Mục | Thay đổi chính | Kết quả `replay-gates.mjs --rehydrate` (24 bài publish) | Rủi ro & cách revert |
| --- | --- | --- | --- | --- |
| `9097b801` | 1.5 | Thêm `scripts/tools/replay-gates.mjs` | Baseline: `passedAll=10/24`, `glossaryOk=20/24` (`72` missing), `parityOk=11/24` (`57` parity, `97` char_over) | Rủi ro thấp (tool offline). `git revert 9097b801` |
| `fecbf5be` | F1 | `cefrProfiler.mjs`: `TRANSPARENT_DERIV_SUFFIXES=['ness','less','ful']`, thán từ, `armour→armor`, `stripDiacritics` | `cefrOk=24/24`, `strictHierarchyOk=24/24`, 0 hồi quy; thêm `f1-word-classification.test.mjs` | Rủi ro rất thấp. `git revert fecbf5be` |
| `60ad83f6` | F2 | `glossaryHydrator.mjs`: ưu tiên A1-B1, fallback nghĩa context-matched từ `public/dict/` (`HYDRATE_MAX_DEF_CHARS=220`) | Missing glossary giảm **`72 → 7` (-90.3%)**, `glossaryOk=21/24`; thêm `f2-deterministic-glossary.test.mjs` | Rủi ro thấp (có thể tăng soft warning định nghĩa B2+ thay vì vứt bài). `git revert 60ad83f6` |
| `5e3d285d` | F3 | `cefrProfiler.mjs`: `CEFR_DIFFICULTY_NEAR_MISS_TOLERANCE=0.03` (B: `3.45..4.88`, C: `>=4.57`), `C1_MIN_B2_PLUS_TYPES_PCT=31.0` (cũ `35.0`) | `cefrOk=24/24`, `strictHierarchyOk=24/24` (`A: 2.54..3.41`, `B: 3.49..4.02`, `C: 4.78..5.93`, `gapBA>=0.45`, `gapCB>=1.16`) | Rủi ro thấp, giữ cứng `minGapAboveA=0.22`, `minGapAboveB=0.80`. `git revert 5e3d285d` |
| `02140cf2` | F4 | `v3ContentUiContract.js`: `V3_NEW_BATCH_MIN_CHARS=200` (cũ `205`), `MAX_CHARS=265` (cũ `245`), `MAX_LEVEL_DIFF=35` (cũ `20`); cập nhật unit test biên tương ứng | `parity` giảm **`57 → 26` (-54%)**, `char_over` giảm **`97 → 35` (-64%)**, `parityOk=13/24`, `passedAll=11/24` | Đã kiểm chứng Playwright `320×568` (0 tràn). `git revert 02140cf2` |
| `de01ee64` | F5 | `publish_wiki_batch.mjs`: `MAX_AI_CALLS_PER_ARTICLE=10`, `createRepairOscillationGuard()`, opt-in `SAGA_SAVE_FAILED_DRAFTS=1` | Chặn vòng lặp A→B→A & 3 lần lặp lỗi giống nhau; thêm `f5-repair-guards.test.mjs` | Rủi ro rất thấp. `git revert de01ee64` |
| `b0112904` | Test | Đồng bộ 4 assertion ngưỡng cũ (`205/245/20`, `4.6`) trong 3 file test cũ (`editorial-layout-v3`, `external-import-batch`, `pr2-cefr-b-and-length`) | `npm test` xanh **`539/539` (0 fail, 0 skip)** | Chỉ cập nhật assertion theo hằng số F3/F4. `git revert b0112904` |

---

## 5. Bằng chứng chất lượng không giảm

- **Thứ bậc CEFR giữ 100% (`24/24` bài):** `A1-A2` `[2.54..3.41]` < `B1-B2` `[3.49..4.02]` < `C1-C2` `[4.78..5.93]`; `gapBA >= 0.45`, `gapCB >= 1.16`.
- **Layout không tràn:** Playwright `reader-layout-v3-audit.spec.mjs` (bao gồm bài thật `Missile` và boundary fixture `285` ký tự ở `320×568`, `360×640`, `390×844`, `430×932`, `1280×800`) và `reader-responsive-geometry.spec.mjs` đều **PASS 100%**.
- **An toàn ảnh & bản quyền:** Giữ nguyên 100% `isUnsafePhotoMetadata`, `BLOCKED_CLINICAL_GRAPHIC`, `unsafe_content` trong Vision, và kiểm tra license; `safe-media-policy.test.mjs` pass 100%.
- **Toàn bộ kiểm thử tự động:** `npm test` (**`539/539` pass, `0` fail, `0` skip**), `npm run lint` (`0` errors), `npm run build` (`0` errors), `git diff --check` (`0` errors).

---

## 6. Chưa làm / Cần chủ dự án quyết định

1. **F6 (Chuyển write/repair sang Groq):** Không có `GROQ_API_KEY` trong môi trường local nên chưa chạy 10 lượt thử chất lượng Groq. Giữ nguyên Groq làm fallback khi Gemini lỗi 429/5xx. Nếu muốn chia tải chủ động sang Groq, nên test thử 10 bài riêng trước khi bật.
2. **F7 (Đề xuất điều chỉnh Runtime — KHÔNG tự sửa workflow):** Với 3 key Gemini (`PROVIDER_PACING_MS = 2000ms` → tối đa ~30 RPM/key = 90 RPM tổng, rất dư so với `concurrency = 3`), có thể giữ `concurrency = 3` (hoặc nâng lên `4` khi muốn nhanh hơn) và bật `SAGA_SAVE_FAILED_DRAFTS=1` tạm thời 1–2 lượt để thu thập bản nháp rớt thật cho `replay-gates.mjs`.
3. **Các unit test cũ được cập nhật theo ngưỡng mới (có chủ đích, không skip/xóa):** Đã đồng bộ các assertion hardcode ngưỡng cũ (`205/245/20`, `4.6`) sang ngưỡng mới F3/F4 (`200/265/35`, `4.57`) trong 5 file: `scripts/test/v3-content-ui-contract.test.mjs`, `scripts/test/wiki-scale-and-inbox.test.mjs`, `scripts/test/editorial-layout-v3.test.mjs`, `scripts/test/external-import-batch.test.mjs`, và `scripts/test/pr2-cefr-b-and-length.test.mjs`.

---

## 7. Checklist nghiệm thu sáng mai cho chủ dự án

1. **Review Draft PR** từ `opt/pipeline-yield` → `main` (kiểm tra các commit nhỏ, mỗi commit độc lập).
2. **Chuyển PR sang Ready & Merge** vào `main` (chờ `QA Smoke Test` xanh).
3. **Chạy thử có kiểm soát:** Vào GitHub Actions → `Auto Wiki Publish` → `Run workflow` với `count = 3`, `dry_run = false`.
4. **Các chỉ số cần kiểm tra trong log:**
   - Tỷ lệ đậu (`published / scanned`) kỳ vọng tăng từ `~22%` lên `>= 45%`.
   - Số lỗi `Missing Tier 1 glossary` giảm gần về `0`.
   - Số lượt gọi AI trung bình (`calls / published`) giảm mạnh so với mức `~30` cũ.
   - Kiểm tra 1–2 bài mới trên `https://saga.id.vn` bằng điện thoại (bố cục, tra từ, 3 level A/B/C).
5. **Cách rollback nếu có bất thường:** Dùng `git revert <sha>` cho từng commit cụ thể ở Mục 4 (ví dụ chỉ revert `02140cf2` nếu muốn quay lại biên ký tự cũ `205–245`) mà không ảnh hưởng các tối ưu khác.
