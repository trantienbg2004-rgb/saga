# SAGA Reader layout acceptance

[Content budgets](V3_CONTENT_UI_CONTRACT.md) and [runtime geometry](../src/lib/v3ContentUiContract.js) govern Read.

- Left-align the full headline with natural wrapping. Never clamp, justify or shrink it for a single level.
- Preserve the photo and topic when changing levels. Fit the whole image at its intrinsic ratio. Keep the caption separate and the last word reachable above pager and navigation.
- At narrow heights or high zoom allow vertical scrolling before a gesture advances stories. Keep horizontal paging and word taps independent. Landscape and desktop may use separate media and text columns.
- Measure only the active layer after fonts, photo and transitions settle. A loading placeholder is not a decoded image.
- Run the [full matrix](../tests/e2e/e3-dynamic-v3-catalog-qa.spec.mjs) at 320×568, 360×800, 390×844, 414×736, 430×932, 844×390, 768×1024 and 1440×900. Geometry is not proof of accurate captions or image rights. Also run staged layout, touch and responsive tests, inspect light/night screenshots and verify physical devices separately.
