# Design note and summary: mobile web map optimization

Contract: `docs/feature_contracts/web_map_mobile.md`.

## Approach
1. **Split per-site payloads (`webmap/export_web_data.py`).**
   - Keeps `webmap/site_data.json` and `webmap/python_reference.json` unchanged for parity tests.
   - Writes `webmap/meta.json` (3.06 KB) with shared `pathogens`, `species`, `nlcd_legend`, grid/surface metadata, and `site_files` mapping.
   - Writes one JSON file per detailed 2 km site under `webmap/sites/` (`site.json` 1.38 MB, `site_anthracnose.json` 1.39 MB, `site_phytophthora.json` 1.27 MB, `site_redringrot_2.json` 1.40 MB).
   - `webmap/app.js` loads `meta.json` and only the initial site (`site_eugene` on both desktop and mobile), lazy-loading the 2 km sites on demand through `ensureSiteLoaded`. Falls back to `site_data.json` if `meta.json` is unavailable.
2. **Mobile layout (`webmap/index.html`, `webmap/styles.css`, `webmap/app.js`).**
   - Added `viewport-fit=cover`, `theme-color`, and `env(safe-area-inset-*)` padding for notched phones.
   - Topbar wraps cleanly on narrow screens so the caveat pill stays readable with no horizontal overflow.
   - Sidebar starts collapsed on `<= 900px`, shows a tap-outside backdrop dimmer and a `Done` close button, and auto-closes after picking a site or switching to Inspect/Infect mode.
   - Added a mobile bottom dock (`<= 900px`) with quick `Inspect` / `Infect` / `Add` mode buttons, a synced mini generation scrubber (`Play` + slider + `+N` badge), and mutually exclusive `Chart` / `Legend` toggles that open `.curve-card` or `#legend-sheet` above the dock with zero overlap.
   - Desktop layout (`> 900px`) is unchanged.
3. **Touch ergonomics and popups.**
   - `findTreeAtPoint` uses a `24px` hit radius on coarse pointers (`matchMedia("(pointer: coarse)")`) and `11px` on mouse.
   - Mobile `select` and `input[type="number"]` use `16px` font size to prevent iOS Safari auto-zoom.
   - Mobile buttons, checkboxes, and slider thumbs meet touch target sizing (`>= 36–44px` hit areas, `touch-action: manipulation`).
   - Leaflet popups clamp `maxWidth` to viewport width and pad bottom auto-pan clearance above the mobile dock.
4. **Performance.**
   - `TreeCanvasLayer._redraw` caps canvas DPR at `Math.min(window.devicePixelRatio || 1, 2)`.
   - Parameter sliders update numeric readouts immediately on `input`, debounce `recomputeAndRender` (`100ms` on >10k trees, `25ms` on 2 km sites), and flush on `change`.
5. **Hosting.**
   - `.github/workflows/pages.yml` deploys `meta.json`, `sites/*.json`, and `site_eugene.json` alongside the static runtime files.

## Verification (2026-12-12)
- Command: `.\.venv\Scripts\python.exe webmap\export_web_data.py`
  - Wrote `webmap/meta.json` (3.06 KB) + 4 per-site files under `webmap/sites/` (1.27–1.40 MB each) + `site_data.json` (5.45 MB) + `python_reference.json` (0.31 MB).
  - Initial download dropped from 11.50 MB to 6.05 MB (-47%) on both desktop and mobile (`meta.json` 3.06 KB + `site_eugene.json` 6.05 MB); 2 km sites load on demand (~1.27–1.40 MB each).
- Command: `.\.venv\Scripts\pytest.exe tests/ -v`
  - Result: 65 passed, 1 skipped (`test_js_engine.py` skipped locally because `node` is not in `PATH`; GitHub Actions runs `node webmap/test_engine_parity.mjs` on Node 20).
  - New test `test_split_meta_and_site_files_match_site_data` verified `meta.json` and every `sites/<name>.json` match `site_data.json` exactly.
- DOM ID check: verified all 77 element IDs bound in `webmap/app.js` exist in `webmap/index.html` (`missing: []`).

## Remaining
1. Commit and push to `origin/main` so GitHub Actions runs `node webmap/test_engine_parity.mjs` and deploys to GitHub Pages.
2. Spot-check the live GitHub Pages URL on a physical phone (or Chrome DevTools device emulator) to confirm touch feel and safe-area margins.
