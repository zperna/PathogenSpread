# Design note: Leaflet web map UI

Contract: `docs/feature_contracts/web_map.md`, phase 4.

## Architecture
- Static, build-free ES modules inside `webmap/`:
  - `index.html`: page shell, Leaflet 1.9.4 CDN links, sidebar controls, map container, epidemic curve container.
  - `styles.css`: layout, controls, caveat banners, legends, and responsive breakpoints.
  - `crs.js`: closed-form WGS84 UTM Zone 10N (`EPSG:32610`) <-> lat/lon conversion using the same GRS80/WGS84 ellipsoid constants as `PathogenPy/crs_transform.py`.
  - `raster.js`: converts bottom-up `Uint8Array` / `Float32Array` grids to north-up RGBA `<canvas>` data URLs for Leaflet `L.imageOverlay`.
  - `app.js`: state store, Leaflet map + Canvas tree layer (`L.canvas()`), interactive modes, slider bindings, and SVG epidemic curve.
  - `engine.js`: unchanged Phase 2 spread engine.

## Coordinate handling
- `site_data.json` keeps exact local metre coordinates `(x, y)` from `(origin_x, origin_y)`. The spread engine continues to run in local metres with zero parity drift.
- `crs.js` converts `(origin_x + x, origin_y + y)` to `[lat, lon]` only for Leaflet display, and converts clicked `[lat, lon]` back to local `(x, y)` for session-only user-added trees.
- Eugene sits near `-123.08°` longitude, right next to the UTM 10N central meridian (`-123.0°`). Grid convergence is under `0.06°`, so an axis-aligned `L.imageOverlay` bound from the SW and NE corners introduces sub-metre distortion across the 2 km AOI.

## Rendering and interaction
- Leaflet runs with `preferCanvas: true` and a dedicated `L.canvas()` renderer for host trees so 2,330 trees update in a few milliseconds when sliders move.
- Existing host tree `L.circleMarker` instances are created once per site load and restyled in place (`setStyle`) on parameter/view/generation changes to avoid DOM/layer churn.
- Known cases are rendered as distinct diamond/star `L.divIcon` markers (at most 2 per site).
- Session-only user-added trees are stored as plain `{id, x, y, species, dbh_in}` objects (plus a Set of initial-infected IDs if toggled as source) and drawn with a distinct white-ring highlight.
- Three clear map click behaviors controlled by a segmented mode switch:
  1. **Inspect** (default): clicking a tree opens details with a button to toggle infection.
  2. **Infect**: clicking any tree immediately toggles it as an initial source.
  3. **Add tree**: clicking anywhere inside the 2 km × 2 km AOI places a session-only tree using the selected species and DBH.

## Emerald Ash Borer handling
- `emerald_ash_borer` has no `spread_step` in `pathogens.py`. In Spread view, the UI supplies a scenario default threshold of `0.05` via `options.promotionThreshold` and notes that it is a UI scenario default, not a `pathogens.py` value.
