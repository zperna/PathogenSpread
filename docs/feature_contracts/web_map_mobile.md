# Feature contract: mobile web map optimization

## Problem
The interactive web map in `webmap/` was built for desktop viewports. On phones (`<= 900px`):
1. The sidebar opens by default and covers up to 88% of the map with no tap-outside close.
2. The epidemic curve card (`280px`) and legend card (`185px`) overlap on narrow screens.
3. The topbar overflows horizontally because `.caveat-pill` does not wrap.
4. Initial page load downloads both `site_data.json` (5.45 MB) and `site_eugene.json` (6.05 MB) upfront (11.5 MB total).
5. Touch targets, hit-test radius (`11px`), and `12.5px` inputs trigger iOS auto-zoom and missed taps.
6. Parameter sliders recompute synchronously on every `input` event, and canvas rendering uses uncapped `devicePixelRatio` on 45,570 trees.

## Goal
Make `webmap/` fast and usable on phones and tablets while preserving desktop layout and exact engine parity. Every view must still display the non-forecast caveat.

## Scope
1. **Per-site data split (`webmap/export_web_data.py`):**
   - Keep `webmap/site_data.json` and `webmap/python_reference.json` unchanged in schema for parity tests.
   - Also write `webmap/meta.json` (shared pathogens, species, legend, surface metadata, and available site list) and `webmap/sites/<site_name>.json` (one file per detailed 2 km site).
   - `webmap/app.js` loads `meta.json` plus only the initial site (`site_eugene` on both desktop and mobile), lazy-loading the 2 km sites on demand via `ensureSiteLoaded`. Falls back to `site_data.json` if `meta.json` is absent.
2. **Mobile layout (`webmap/index.html`, `webmap/styles.css`, `webmap/app.js`):**
   - Add `viewport-fit=cover` and safe-area inset padding.
   - Start `.sidebar` collapsed on `<= 900px`, add a tap-outside backdrop dimmer and a drawer close button, and auto-close after picking a site or switching to Inspect/Infect mode.
   - Add a compact mobile bottom dock (`<= 900px`) with quick mode buttons (`Inspect`, `Infect`, `Add`), a synced mini generation scrubber (`Play` + slider), and mutually exclusive `Chart` and `Legend` sheet toggles so cards never overlap.
   - Keep the caveat banner visible on all viewports without horizontal overflow.
3. **Touch ergonomics and popups:**
   - Use `24px` tap hit radius on coarse pointers (`11px` on mouse).
   - Set mobile `select` and `input[type="number"]` font size to `16px` to prevent iOS Safari zoom.
   - Size mobile buttons, checkboxes, and range slider thumbs for touch (`>= 40px` hit areas).
   - Clamp Leaflet popup width and bottom auto-pan padding for narrow screens and the mobile dock.
4. **Mobile performance:**
   - Cap canvas `devicePixelRatio` at `2` in `TreeCanvasLayer._redraw`.
   - Debounce parameter slider recomputes (`recomputeAndRender`) during drag while keeping value readouts live and flushing immediately on `change`.
5. **Hosting and tests:**
   - Update `.github/workflows/pages.yml` to deploy `webmap/meta.json` and `webmap/sites/*.json` alongside the static assets and `site_eugene.json`.
   - Extend `tests/test_web_data.py` to verify `meta.json` and `sites/<site_name>.json` match `site_data.json` exactly.

## Success criteria
1. `webmap/export_web_data.py` writes `meta.json` (< 10 KB) and `webmap/sites/<site>.json` (~1.2–1.5 MB each) alongside `site_data.json` and `python_reference.json`.
2. Initial download drops from 11.5 MB to 6.05 MB (`meta.json` + `site_eugene.json`), with 2 km sites (~1.3–1.4 MB each) loaded only when selected.
3. On viewports `<= 900px`, sidebar starts collapsed, no floating cards overlap, caveat stays visible without horizontal scroll, and all interactive controls work via the mobile dock or drawer.
4. Desktop layout (`> 900px`) and all JS/Python engine parity outputs remain unchanged.
5. All `pytest` checks pass, including new tests verifying split JSON parity.

## Non-goals
- No change to `webmap/engine.js` math or Python spread-engine outputs.
- No build step or external CSS/JS framework.
- No offline service worker / PWA caching in this iteration.
