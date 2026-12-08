# Feature contract: interactive web map

## Problem
The spread engine runs only in Python. Users see static PNG outputs. They cannot pick their own source trees or change parameters and see the result.

## Goal
Make an interactive web map that runs the spread engine in the browser. The user clicks trees to infect them, picks a pathogen, and changes parameters. The map recomputes single-step risk and multi-generation spread live.

This is an illustrative what-if tool. It is not a forecast. Every view must show that caveat.

## Phases
1. **Data export (this pass).** `webmap/export_web_data.py` writes the browser data and a Python parity fixture.
2. **Engine port.** `web/engine.js` ports `compute_risk` and `simulate_spread`.
3. **Parity test.** A Node test compares the port with the fixture.
4. **Map UI.** Site and pathogen pickers, click-to-infect, parameter sliders, risk and spread views, epidemic curve.
5. **Hosting.** GitHub Pages with Leaflet, or a claude.ai artifact. Not decided.

## Scope of phase 1
1. `webmap/export_web_data.py`. It runs in the plain `.venv`. It needs no arcpy.
2. `webmap/site_data.json`. For each of the three real sites:
   - grid metadata, wind summary, known cases,
   - grids as base64: NLCD codes and hillshade (uint8), and the five scored surfaces (float32),
   - per host tree: x and y in metres from the site origin, species index, DBH, and the five scored surfaces (`land_cover`, `soil`, `terrain`, `wetness`, `exposure`) sampled at the tree.
   - It also holds the full `PATHOGENS` config and the species list.
3. `webmap/python_reference.json`. For each site's default pathogen: `compute_risk` output and `simulate_spread` output per tree.

## Inputs
- `data/site`, `data/site_anthracnose`, `data/site_phytophthora`.
- `build_host_inventory`, `load_site_grid`, `wind_rose.json`, `pathogens.PATHOGENS`.

## Engine port rules (phase 2 must match Python)
1. Environmental match is the weighted mean of the pathogen's `spatial_weights` surfaces. Skip surfaces the site does not have. Divide by the weights of the present surfaces only.
2. Dispersal is the max over sources, not the sum.
3. The cutoff is exactly `max_dispersal_distance_m`. Wind changes the decay rate, not the cutoff.
4. Wind applies only to `airborne` and `vector` modes. Bearing is `atan2(dx, dy)`, 0 = north. Downwind = `prevailing_direction_deg + 180`.
5. `stress_index` is 0 for all POS trees. Stress has no effect at these sites yet.

## Success criteria (phase 1)
1. The exporter runs in the plain `.venv` and writes both JSON files.
2. The reference reproduces the current runner results: red ring rot 5 trees over 2 generations, anthracnose 27 trees over 6 generations, phytophthora no spread. These counts exclude initial cases.
3. A Python check that uses only `site_data.json` and the five port rules reproduces the reference: risk within 1e-6, `infected_at_step` exact. This shows the exported data is enough for the port.
4. Sampling the float32 grids at each existing tree gives its presampled values within 1e-6.
5. All existing tests still pass.

## Open questions
1. Hosting target (phase 5).

## User-added trees (decided 2026-12-07)
1. Users can add trees they find in the field. They click the map and set species and DBH.
2. Added trees last for the current session only. A page reload clears them.
3. An added tree has no presampled surfaces. The browser samples the five scored grids at the tree's cell (nearest neighbour, the same rule as `_sample_grid_at_points`). The export writes all five scored grids as float32 for this.
4. Existing trees keep their presampled values. This keeps exact parity for them.
5. Keep added trees as a plain list of `{id, x, y, species, dbh_in}`. This lets a later version save them in the browser, export them as a file, or share them through a server. Those options are future work, not in scope now.

## Non-goals
- No change to model code or model output.
- No lat/lon conversion of tree points. That depends on the hosting decision.
- No calibration or validation of the model.
