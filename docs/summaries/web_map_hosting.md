# Summary: GitHub Pages hosting setup (phase 5)

Contract: `docs/feature_contracts/web_map.md`.

## What changed
1. `.github/workflows/pages.yml` was added. On pushes to `main` touching `webmap/**` (or manual dispatch), it runs `node webmap/test_engine_parity.mjs`, stages only the 8 static runtime browser files (`index.html`, `styles.css`, `app.js`, `engine.js`, `crs.js`, `raster.js`, `site_data.json`, `site_eugene.json`) plus `.nojekyll`, and deploys to GitHub Pages at `https://zperna.github.io/PathogenSpread/`.
2. `docs/feature_contracts/web_map.md` was updated to mark Phase 5 done.
3. `README.md` was updated with an Interactive Web Map section, the `webmap/` directory layout, and current test coverage.

## Verification
- Confirmed every file copied in `.github/workflows/pages.yml` exists in `webmap/` (total staged payload ~10.0 MB raw, ~3.5 MB gzipped over CDN).
- Full local test suite (`.venv/bin/python -m pytest -q`) passes (51/51, including all 17 JS tests in `webmap/test_engine_parity.mjs`).

## One-time GitHub setup after push
1. Push `main` to `origin`.
2. In GitHub: **Settings → Pages → Build and deployment → Source**, select **GitHub Actions**.
3. The workflow deploys automatically on push (or trigger manually from **Actions → Deploy Web Map to GitHub Pages → Run workflow**).
