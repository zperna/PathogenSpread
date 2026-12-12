# Design note and summary: per-pathogen land cover scores

Contract: `docs/feature_contracts/per_pathogen_land_cover.md`.

## Approach
1. **Pathogen configs (`PathogenPy/pathogens.py`):**
   - Added a `land_cover_scores` dict (all 15 NLCD 2016 codes, `0.0–1.0`) to each of the four pathogens:
     - `red_ring_rot`: favors evergreen (`0.95`) and mixed (`0.75`) forest; deciduous forest drops to `0.25`.
     - `anthracnose`: favors deciduous (`0.95`), mixed (`0.80`), woody wetlands (`0.75`), and urban developed open/low/medium canopy (`0.75`, `0.65`, `0.45`); evergreen drops to `0.25`.
     - `phytophthora`: favors woody wetlands (`0.95`) and mixed/deciduous/evergreen forest (`0.85`, `0.80`, `0.75`).
     - `emerald_ash_borer`: favors woody wetlands (`0.95`), deciduous (`0.80`), mixed (`0.65`), and urban developed open/low (`0.65`, `0.55`); evergreen drops to `0.15`.
   - Adjusted `anthracnose` `promotion_threshold` from `0.035` to `0.046` (matching the new nonzero p70 hazard at `site_anthracnose`) and changed `#slider-threshold` `step` to `0.001` in `webmap/index.html` so `0.046` does not snap to `0.045`. Kept `red_ring_rot` (`0.060`) and `phytophthora` (`0.050`) unchanged.
2. **Python spatial inputs and spread engine (`PathogenPy/spatial_inputs.py`, `PathogenPy/spread_engine.py`):**
   - Kept `NLCD_SCORE_MAP` as fallback and added `score_land_cover_for_pathogen`.
   - `load_site_grid` now returns `"nlcd_codes"` alongside `"land_cover"`.
   - `_combine_spatial_environment` maps `"nlcd_codes"` through `pathogen_config["land_cover_scores"]` using a vectorized lookup whenever both are present.
   - `generate_synthetic_spatial_surfaces` omits `"nlcd_codes"`, so synthetic grove runs and tests remain unchanged.
3. **Browser engine, UI, and exporters (`webmap/`):**
   - `webmap/engine.js`: added `scoreNlcdCode` and `scoreNlcdGrid`. `prepareRunState` scores `land_cover` dynamically from the uint8 `nlcd` grid using `pathogenConfig.land_cover_scores` for both existing and user-added trees.
   - `webmap/raster.js` and `webmap/app.js`: switching pathogens dynamically updates the `land_cover` raster overlay, NLCD legend scores, and tree popup `LC` readout. Also removed a hardcoded `11` px hit-test override in `handleMapClick` so coarse-pointer taps use the 24 px default.
   - `webmap/export_web_data.py` and `webmap/export_eugene_web_data.py`: exported default-pathogen scored `land_cover` grids, updated `site_data.json`, `python_reference.json`, `meta.json`, `sites/*.json`, and `site_eugene.json`.

## Verification (2026-12-12)
- Re-ran `run_real_site_risk_raster.py`, `run_real_site_tree_risk.py`, `run_real_site_tree_spread.py`, `export_tree_points.py`, `export_field_check_list.py`, `webmap/export_web_data.py`, and `webmap/export_eugene_web_data.py`.
- Command: `.\.venv\Scripts\pytest.exe tests/ -v`
  - Result: 67 passed, 1 skipped (`node` not in local `PATH`; GitHub Actions runs `webmap/test_engine_parity.mjs` on Node 20).

### Before vs. after (final thresholds)

| Site | Pathogen | Mean LC (after) | Peak risk (before → after) | Nonzero p70 hazard | Threshold | Spread count (before → after) | Spread gens (before → after) |
|---|---|---:|---|---:|---:|---|---|
| `site` | `red_ring_rot` | 0.425 | 0.210 → 0.233 | 0.016 | 0.060 | +5 → +5 | 1 → 1 |
| `site_redringrot_2` | `red_ring_rot` | 0.393 | — → 0.306 | 0.131 | 0.060 | +644 → +647 | 20 → 20 |
| `site_anthracnose` | `anthracnose` | 0.421 (was 0.129) | 0.086 → 0.187 | 0.046 | 0.046 (was 0.035) | +27 → +86 (+88 at 0.035) | 5 → 9 |
| `site_phytophthora` | `phytophthora` | 0.272 | 0.000 → 0.000 | 0.000 | 0.050 | +0 → +0 | 0 → 0 |

## Remaining
1. Re-run `PathogenPy/arcpy_export/import_risk_raster.py` in ArcGIS Pro Python if you want the local `.tif` risk rasters in `outputs/` updated from the refreshed `.npy` arrays.
2. Commit and push to `origin/main` so GitHub Actions runs the Node 20 parity suite and deploys to GitHub Pages.
