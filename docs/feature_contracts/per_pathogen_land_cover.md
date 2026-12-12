# Feature contract: per-pathogen land cover scores

## Problem
One global `NLCD_SCORE_MAP` in `PathogenPy/spatial_inputs.py` scores land cover for all four pathogens. It rates evergreen forest (`0.9`) above deciduous forest (`0.6`) and scores developed classes low (`0.05` to `0.30`).
1. Anthracnose hosts (sycamore, dogwood, maple, oak) are deciduous and mostly stand in urban developed classes. At `data/site_anthracnose`, 95% of inventory trees are on developed classes or water, giving mean `land_cover = 0.129` and suppressing peak risk to `0.086`.
2. Emerald ash borer hosts (Oregon ash, green ash) live in riparian wetlands, deciduous stands, and urban streets, not evergreen conifer stands.
3. Red ring rot hosts (Douglas-fir, western hemlock, pine) are evergreen conifers, so deciduous forest should score low rather than `0.6`.
4. Phytophthora hosts span wetland and forested habitats.

## Goal
Store an NLCD 2016 suitability map (`land_cover_scores`) inside each pathogen config in `PathogenPy/pathogens.py`. Both Python (raster and per-tree modes) and the browser engine (`webmap/engine.js`) score land cover dynamically from the raw NLCD codes using the active pathogen's map.

These maps remain documented domain-judgment placeholders, not calibrated pathology curves.

## Scope
1. **Pathogen configs (`PathogenPy/pathogens.py`):**
   - Add `land_cover_scores` (dict of NLCD 2016 integer code to `0.0–1.0` float) to `red_ring_rot`, `anthracnose`, `phytophthora`, and `emerald_ash_borer`.
   - Recalibrate `anthracnose` `promotion_threshold` from `0.035` to `0.046` (nonzero p70 single-step hazard at `site_anthracnose`), and set `#slider-threshold` step to `0.001` in `webmap/index.html`. Keep `red_ring_rot` (`0.06`) and `phytophthora` (`0.05`) thresholds unchanged.
2. **Spatial inputs and spread engine (`PathogenPy/spatial_inputs.py`, `PathogenPy/spread_engine.py`):**
   - Keep `NLCD_SCORE_MAP` as the default fallback when a pathogen config omits `land_cover_scores`.
   - Add `score_land_cover_for_pathogen(nlcd_codes, pathogen_config, default_map=NLCD_SCORE_MAP)`.
   - Have `load_site_grid(data_dir)` include `"nlcd_codes": landcover_codes` in the returned environment dict alongside `"land_cover"`.
   - Synthetic environments from `generate_synthetic_spatial_surfaces` do not set `"nlcd_codes"`, so synthetic tests and `run_red_ring_rot_grove.py` keep using their synthetic `land_cover` surface unchanged.
   - In `_combine_spatial_environment`, when `surface_name == "land_cover"`, if `"land_cover_scores"` is in `pathogen_config` and `"nlcd_codes"` is in `environment`, sample `"nlcd_codes"` and map via `pathogen_config["land_cover_scores"]`.
3. **Browser engine, raster overlays, and exporters (`webmap/`):**
   - `webmap/engine.js`: add `scoreNlcdGrid(nlcdGrid, landCoverScores)` and use `pathogenConfig.land_cover_scores` with the site's uint8 `nlcd` grid for both existing and user-added trees when present.
   - `webmap/export_web_data.py`: export `trees.surfaces.land_cover` and `grids.land_cover` scored for each site's default pathogen, and regenerate `site_data.json`, `python_reference.json`, `meta.json`, and `sites/*.json`.
   - `webmap/export_eugene_web_data.py`: regenerate `site_eugene.json` with default pathogen (`anthracnose`) land cover grid (while `engine.js` scores live from `nlcd` on pathogen switches).
   - `webmap/app.js` and `webmap/raster.js`: update the `land_cover` raster overlay, NLCD legend score labels, and tree popup `LC` readout dynamically when the active pathogen changes.
4. **Real-site runner outputs and tests:**
   - Re-run real-site risk raster, per-tree risk, spread, shapefile, and field-check scripts so tracked `outputs/` reflect the new model.
   - Add unit tests in `tests/test_spatial_inputs.py`, `tests/test_web_data.py`, and `webmap/test_engine_parity.mjs` verifying pathogen-specific NLCD scoring and Python/JS parity across all 4 detailed sites.

## Success criteria
1. Switching pathogen on the same real site grid changes `land_cover` scores according to `pathogen_config["land_cover_scores"]`.
2. Anthracnose scores deciduous forest (`41`) and developed open/low classes (`21`, `22`) higher than evergreen forest (`42`); red ring rot scores evergreen forest (`42`) higher than deciduous forest (`41`).
3. Synthetic grove scenario (`run_red_ring_rot_grove.py` and `test_red_ring_rot_grove.py`) is unaffected.
4. Python and JS engines reproduce `python_reference.json` within `1e-6` risk and exact `infected_at_step` across all 4 detailed sites.
5. New hazard ranges and spread counts are recorded in `docs/notes/per_pathogen_land_cover.md` so thresholds can be reviewed before any threshold change.

## Non-goals
- Do not replace NLCD with local host-density calculations in this pass.
- Do not re-run `arcpy_export/export_site_layers.py` (raw `landcover.npy` already exists for every site).
