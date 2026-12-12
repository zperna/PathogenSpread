# Design note and summary: full 36-sector wind rose kernel

Contract: `docs/feature_contracts/wind_rose_kernel.md`.

## Approach
1. **Python engine (`PathogenPy/spread_engine.py`):**
   - Added `parse_sector_frequencies` to convert either the IEM dict format (`{"355-004": ...}`) or a 36-element list into a float array ordered $0^\circ, 10^\circ, \dots, 350^\circ$ (blowing FROM).
   - Updated `_dispersal_kernel`: when `wind_bias` contains `sector_frequencies`, circularly interpolates $f(\theta_{\text{from}})$ at $\theta_{\text{from}} = (b + 180^\circ) \bmod 360^\circ$, computes bounded bias $(f - \bar{f}) / (f + \bar{f}) \in [-1, 1)$, and scales anisotropy by `active_frac = clip(1 - calm_percent / 100, 0, 1)`.
   - Kept the single-vector cosine formula as an automatic fallback when `sector_frequencies` is absent.
2. **Real-site runners:**
   - Updated `run_real_site_risk_raster.py`, `run_real_site_tree_risk.py`, and `run_real_site_tree_spread.py` to pass `calm_percent` and `sector_frequencies` from `wind_rose.json`.
3. **Web map (`webmap/`):**
   - `export_web_data.py` and `export_eugene_web_data.py` serialize `sector_frequencies` as a compact 36-element array (6-decimal precision) inside `site.wind`.
   - `engine.js` ports `parseSectorFrequencies` and the 36-sector kernel in `dispersalKernel`, caching parsed arrays per run inside `prepareRunState` for O(1) lookups across 45,570 trees.
   - `index.html` and `app.js` render a live 36-sector downwind polar rose SVG in the sidebar compass and add a `Station Rose (36)` vs `Manual Vector` toggle so users can inspect the real bimodal wind rose by default or switch to manual direction/strength sliders for what-if scenarios.

## Verification (2026-12-12)
- Re-ran `run_real_site_risk_raster.py`, `run_real_site_tree_risk.py`, `run_real_site_tree_spread.py`, `export_tree_points.py`, `export_field_check_list.py`, `webmap/export_web_data.py`, and `webmap/export_eugene_web_data.py`.
- Command: `.\.venv\Scripts\pytest.exe tests/ -v`
  - Result: 74 passed, 1 skipped (`node` not in local `PATH`; GitHub Actions runs `webmap/test_engine_parity.mjs` on Node 20, including new test 14 `wind_rose_36_sector_bimodal_and_calm_scaling`).
- DOM ID check: all 81 IDs bound in `webmap/app.js` exist in `webmap/index.html` (`missing: []`).

### Before (single vector) vs. after (36-sector rose + calm scaling)

| Site | Station (calm) | Pathogen | Peak tree risk (before → after) | Spread count (before → after) | Spread gens (before → after) |
|---|---|---|---:|---|---|
| `site` | `77S` (54.8%) | `red_ring_rot` | 0.233 → 0.199 | +5 → +7 | 1 → 4 |
| `site_redringrot_2` | `77S` (54.8%) | `red_ring_rot` | 0.306 → 0.302 | +647 → +552 | 20 → 20 |
| `site_anthracnose` | `EUG` (13.1%) | `anthracnose` | 0.187 → 0.162 | +86 → +84 | 9 → 13 |
| `site_phytophthora` | `EUG` (13.1%) | `phytophthora` | 0.000 → 0.000 | +0 → +0 | 0 → 0 |

Key behavioral shifts confirmed:
- At `site_anthracnose`, north-axis tree `POS75224` (96.8 m north of the known case) moved into the top-10 field-check list (`risk = 0.076`), reflecting Eugene's real southerly wind peak blowing spores northward.
- At `site` and `site_redringrot_2`, Creswell's `54.77%` calm fraction moderated peak wind exaggeration while preserving its bimodal NNE/SSE dispersal axes.
- Soil-borne `phytophthora` outputs are bit-for-bit unchanged.

## Remaining
1. Commit and push to `origin/main` so GitHub Actions runs the Node 20 parity suite and deploys to GitHub Pages.
2. Optional future work: seasonal 36-sector wind roses (e.g. spring months for `anthracnose`) when seasonal dispersal timing is prioritized.
