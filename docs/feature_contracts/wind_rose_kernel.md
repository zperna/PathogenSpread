# Feature contract: full 36-sector wind rose kernel

## Problem
The airborne and vector dispersal kernel in `PathogenPy/spread_engine.py` and `webmap/engine.js` collapses each site's wind data into one circular mean direction (`prevailing_direction_deg`) and one scalar (`directionality_strength`).
1. Eugene (`EUG`) has a bimodal Willamette Valley wind pattern with peaks from the north (`355-004`, 8.40%) and south (`175-184`, 7.83%). The circular mean (`224.7°`, strength `0.156`) points northeast and misses both dominant axes.
2. Creswell (`77S`) is calm for `54.77%` of observations, yet `directionality_strength` (`0.428`) ignores calm readings completely.
3. Every `data/*/wind_rose.json` file already stores all 36 ten-degree sector frequencies and `calm_percent`.

## Goal
Weight airborne and vector dispersal using the full 36-sector frequency distribution and `calm_percent` stored in `wind_rose.json`, while keeping single-vector cosine wind as a fallback for manual what-if scenarios and legacy callers.

## Math
For a target at compass bearing $b = \operatorname{atan2}(\Delta x, \Delta y) \bmod 360^\circ$ from a source ($0^\circ = \text{north}$, $90^\circ = \text{east}$):
1. Wind blowing toward bearing $b$ originates from $\theta_{\text{from}} = (b + 180^\circ) \bmod 360^\circ$.
2. Convert `sector_frequencies` into a 36-element array $f_0, \dots, f_{35}$ ordered by sector center $0^\circ, 10^\circ, \dots, 350^\circ$ (where `"355-004"` is $0^\circ$, `"005-014"` is $10^\circ$, etc.).
3. Interpolate $f(\theta_{\text{from}})$ linearly between adjacent 10-degree sector centers (wrapping across $350^\circ \leftrightarrow 0^\circ$).
4. Let $\bar{f} = \frac{1}{36} \sum_{s=0}^{35} f_s$ be the uniform active-sector mean, and let $a = \operatorname{clip}(1 - \text{calm\_percent}/100, 0, 1)$ be the active-wind fraction.
5. Define the bounded directional bias in $[-1, +1)$:
   $$\text{bias}(b) = \frac{f(\theta_{\text{from}}) - \bar{f}}{f(\theta_{\text{from}}) + \bar{f}}$$
6. Compute the effective decay rate:
   $$\lambda_{\text{eff}}(b) = \lambda \cdot \left(1 - a \cdot \text{bias}(b)\right)$$
   - Uniform wind ($f = \bar{f}$) or 100% calm ($a = 0$) reduces exactly to the isotropic kernel ($\lambda_{\text{eff}} = \lambda$).
   - Because $\text{bias} < 1$ and $a \le 1$, $\lambda_{\text{eff}} > 0$ always.
   - The hard cutoff at `max_dispersal_distance_m` stays unchanged.
7. Fallback: when a `wind` dict omits `sector_frequencies`, use the existing single-vector cosine formula $\lambda_{\text{eff}} = \lambda (1 - s \cos(b - (\theta_{\text{prev}} + 180^\circ)))$.

## Scope
1. **Python engine and runners (`PathogenPy/`):**
   - `spread_engine.py`: add sector-array parsing + circular linear interpolation in `_dispersal_kernel` when `wind_bias` includes `sector_frequencies`.
   - `run_real_site_risk_raster.py`, `run_real_site_tree_risk.py`, `run_real_site_tree_spread.py`: pass `sector_frequencies` and `calm_percent` from `wind_rose.json` in `load_wind`.
2. **Browser engine, UI, and exporters (`webmap/`):**
   - `webmap/export_web_data.py` and `webmap/export_eugene_web_data.py`: include `sector_frequencies` (36-element array ordered $0^\circ \dots 350^\circ$) in `site.wind`.
   - `webmap/engine.js`: port the exact 36-sector wind rose kernel in `dispersalKernel` (matching Python within `1e-6`), with fallback to single-vector cosine when `sector_frequencies` is omitted.
   - `webmap/index.html`, `webmap/styles.css`, `webmap/app.js`: render a 36-sector polar wind rose in the sidebar compass for station wind mode, and provide a `Station Rose` vs `Manual Vector` toggle so users can still run manual direction/strength what-ifs.
3. **Tests and artifacts:**
   - Add `tests/test_wind_rose_kernel.py` covering isotropy, calm damping, bimodal N/S symmetry, wrap-around interpolation, soil-mode exclusion, and cosine fallback.
   - Update `tests/test_web_data.py` and `webmap/test_engine_parity.mjs` to test full Python/JS parity with the 36-sector wind rose across all 4 detailed sites.
   - Re-run all real-site scripts and web map exporters and record before/after hazard and spread counts in `docs/notes/wind_rose_kernel.md`.

## Success criteria
1. On Eugene (`EUG`), targets due north ($0^\circ$) and due south ($180^\circ$) both score strictly higher than targets at equal distance due east ($90^\circ$) or due west ($270^\circ$).
2. A uniform 36-sector wind rose or a 100% calm wind rose matches the isotropic kernel (`wind=None`) within `1e-12`.
3. Increasing `calm_percent` monotonically reduces wind anisotropy.
4. Python and JS engines match `python_reference.json` within `1e-6` risk and exact `infected_at_step` across all 4 detailed sites.
5. All `pytest` checks pass.

## Non-goals
- Do not fetch seasonal wind roses from IEM in this pass (uses annual `data/*/wind_rose.json` already tracked in git).
- Do not change `promotion_threshold` values in this pass.
- Do not apply wind bias to soil-borne pathogens (`phytophthora`).
