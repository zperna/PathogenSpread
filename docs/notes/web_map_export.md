# Design note: web map data export

Contract: `docs/feature_contracts/web_map.md`, phase 1.

## Approach
1. For each site, call `build_host_inventory(write_cache=False)`. This does not rewrite the tracked `host_inventory.csv` files.
2. Split the inventory. Host rows are trees. Known-case rows are sources. `build_host_inventory` appends the known cases last, so host order is kept.
3. Call `load_site_grid` for the scored surfaces. Sample each surface at each tree with `spread_engine._sample_grid_at_points`. This is the same function the engine uses, so the samples match exactly.
4. Call `compute_risk` and `simulate_spread` on the full inventory for the reference. Write host rows only, in the same order as `site_data.json`.

## Data layout
- Tree data is columnar (one array per field). This keeps the file small.
- Tree x and y are metres from the grid origin, rounded to 1e-6 m. The kernel changes by less than 1e-7 at that rounding.
- Sampled surfaces are rounded to 1e-9.
- Grids are row-major and bottom-up (row 0 = `origin_y`), the same as the `.npy` files. The browser must flip rows to draw them north-up.
- The five scored grids are little-endian float32. The browser samples them for user-added trees: `col = floor(x / resolution_m)`, `row = floor(y / resolution_m)`, clipped to the grid. Existing trees use their presampled values for exact parity.
- float32 makes `site_data.json` 4.05 MB (1.7 MB gzipped). uint8 was 1.49 MB but had score error up to 0.002. uint16 would be smaller, but float32 needs no scaling step in the browser.
- Hillshade uses sun azimuth 315 degrees and altitude 45 degrees. NaN cells are mid grey.

## Assumptions
1. Known-case species codes (`PsMe`, `PlHi`, `ChLa`) are not engine keys. The engine reads only source positions, so the export stores only id, x, and y for known cases.
2. Site list and default pathogen per site come from `run_real_site_tree_spread.RUNS` (`data/site_registry.json`).
3. `simulate_spread` runs to stall with `n_steps=None` (cap 25), as in the runner.
4. `webmap/export_eugene_web_data.py` merges known cases across all registered sites that share a pathogen key, deduplicating by `tree_id`. This prevents later clusters of the same pathogen (such as `site_redringrot_2`) from overwriting earlier clusters (`site`).
