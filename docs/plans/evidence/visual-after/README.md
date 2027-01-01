# Visual overhaul evidence, 2026-12-31

Lab captures from one local production build with the synthetic e2e seed (`WOS_MOCK_MODE=1`). Screenshots are reduced (1440 and wider at half size, 128 colours) to keep the repo small.

- `before-*` / `after-*`: the same page and state before (main `5377aa1`) and after this branch. `dark-1440`, `dark-390`, `light-1440`, and `light-1440-empty-*` for empty workspaces.
- `after-dark-1024-*`, `after-dark-1920-*`: the other checked widths.
- `design-metrics-before.json`, `design-metrics-after.json`, `design-metrics-after-reduced-motion.json`: per page, theme, width and state: words above the fold, page height, script KB, load time, layout shift and overflow, from a local measurement spec that is not committed.
- `visual-after-visual-metrics.json`, `operations-audit.json`: `VISUAL_LABEL=after-visual` and `OPS_LABEL=after-visual` runs.
- `keyboard-review.json`: focus stops per page (visible indicator, hidden stops, overflow) at four widths, both themes, reduced motion on.
