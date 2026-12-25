# SAGA V1 — V3 card contract

Runtime bounds: [Reader](../src/lib/v3ContentUiContract.js), [publisher](../scripts/lib/storyContract.mjs), [shared gate](../scripts/lib/sharedPublishGate.mjs). [Layout acceptance](READER_LAYOUT_CONTRACT.md).

| New publication | Requirement |
| --- | --- |
| Structure | 5–10 aligned pages (prefer 6–8 when supported) for cardFloorVersion 2 (including import); the legacy Reader still accepts four. Each new page needs a distinct eligible photo. Reject insufficient material rather than filling a slot. |
| Body | 200–285 visible graphemes including the final page; aim for 225–265. Maximum spread at one index: 60. Legacy Reader ceiling: 285. |
| Words | A1–A2 30–58, B1–B2 28–54, C1–C2 24–50, subject to stricter editorial checks. |
| Headline and caption | Each at most 44 characters for new publications. The Reader accepts legacy captions up to 64. |
| Media | Unique photo per page, identical sequence across levels. At least 640×350, aspect 0.65–2.0. Validate author, license, original page, pixels, relevance and caption. |

Choose one distinct idea per supported photo. Preserve core claims, order, uncertainty and exceptions. Use concrete everyday language at A, connected explanations at B and precise syntax at C. Require a common supporting passage at each index; shared IDs alone cannot prove equivalence. Independently review final text against pinned passages.

December 20 baseline: 111 five-page, five six-page and one seven-page articles. Body lengths across 1,776 cells: p5 208, median 228, p95 257. These are production distributions, not learning outcomes. Compare comprehension, completion and delayed recall with real learners before recommending an optimal length.
