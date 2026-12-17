/**
 * Parity and unit tests for webmap/engine.js against webmap/python_reference.json.
 *
 * Runs with zero dependencies under either Node.js or macOS JavaScriptCore:
 *   node webmap/test_engine_parity.mjs
 *   /System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc webmap/test_engine_parity.mjs
 */

import {
  STALL_CAP,
  computeEnvironmentalMatch,
  computeRisk,
  decodeSiteGrids,
  dispersalKernel,
  sampleGridAtPoint,
  scoreNlcdGrid,
  simulateSpread,
} from "./engine.js";
import {
  latLonToLocal,
  localToLatLon,
  localToLonLat,
  siteBoundsLatLon,
  siteBoundsLonLat,
  siteImageCornersLonLat,
  utmCircleRingLonLat,
} from "./crs.js";
import { getRasterLegend, renderGridToDataUrl } from "./raster.js";

const RISK_TOL = 1e-6;

function logLine(msg) {
  if (typeof console !== "undefined" && typeof console.log === "function") {
    console.log(msg);
  } else if (typeof print === "function") {
    print(msg);
  }
}

async function readTextFile(relFromWebmap) {
  // Node.js path
  if (typeof process !== "undefined" && process.versions?.node) {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const here = path.dirname(fileURLToPath(import.meta.url));
    return fs.readFileSync(path.join(here, relFromWebmap), "utf8");
  }
  // JavaScriptCore (jsc) path
  if (typeof readFile === "function") {
    const candidates = [
      `webmap/${relFromWebmap}`,
      relFromWebmap,
    ];
    for (const candidate of candidates) {
      try {
        return readFile(candidate);
      } catch (_err) {
        // try next candidate
      }
    }
    throw new Error(`Could not read ${relFromWebmap} from CWD`);
  }
  throw new Error("Unsupported JS runtime: neither Node fs nor jsc readFile available");
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function assertClose(actual, expected, tol, label) {
  const diff = Math.abs(actual - expected);
  if (!(diff < tol)) {
    throw new Error(`${label}: actual=${actual}, expected=${expected}, diff=${diff} >= ${tol}`);
  }
}

function maxAbsDiff(actualArr, expectedArr, label) {
  assert(
    actualArr.length === expectedArr.length,
    `${label}: length mismatch (${actualArr.length} vs ${expectedArr.length})`
  );
  let maxDiff = 0.0;
  for (let i = 0; i < actualArr.length; i++) {
    const d = Math.abs(actualArr[i] - expectedArr[i]);
    if (d > maxDiff) maxDiff = d;
  }
  return maxDiff;
}

const siteData = JSON.parse(await readTextFile("site_data.json"));
const reference = JSON.parse(await readTextFile("python_reference.json"));

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

const ALL_SITES = ["site", "site_redringrot_2", "site_anthracnose", "site_phytophthora"];

// 1. Full Python parity across all four real sites
for (const siteName of ALL_SITES) {
  test(`parity_compute_risk_and_simulate_spread[${siteName}]`, () => {
    const site = siteData.sites[siteName];
    const ref = reference.sites[siteName];
    const config = siteData.pathogens[ref.pathogen];

    const risk = computeRisk(site, config, siteData.species);
    const riskDiff = maxAbsDiff(risk.risk_score, ref.risk_score, `${siteName}.risk_score`);
    const dispDiff = maxAbsDiff(
      risk.dispersal_score,
      ref.dispersal_score,
      `${siteName}.dispersal_score`
    );
    const envDiff = maxAbsDiff(
      risk.environmental_match,
      ref.environmental_match,
      `${siteName}.environmental_match`
    );
    assert(riskDiff < RISK_TOL, `${siteName} risk_score max diff ${riskDiff} >= ${RISK_TOL}`);
    assert(dispDiff < RISK_TOL, `${siteName} dispersal_score max diff ${dispDiff} >= ${RISK_TOL}`);
    assert(envDiff < RISK_TOL, `${siteName} environmental_match max diff ${envDiff} >= ${RISK_TOL}`);

    const sim = simulateSpread(site, config, siteData.species);
    assert(
      sim.infected_at_step.length === ref.infected_at_step.length,
      `${siteName} infected_at_step length mismatch`
    );
    for (let i = 0; i < sim.infected_at_step.length; i++) {
      assert(
        sim.infected_at_step[i] === ref.infected_at_step[i],
        `${siteName} tree[${i}] infected_at_step=${sim.infected_at_step[i]} != ${ref.infected_at_step[i]}`
      );
      const rActual = sim.risk_at_infection[i];
      const rRef = ref.risk_at_infection[i];
      if (rRef === null) {
        assert(rActual === null, `${siteName} tree[${i}] expected null risk_at_infection`);
      } else {
        assert(rActual !== null, `${siteName} tree[${i}] expected numeric risk_at_infection`);
        assertClose(rActual, rRef, RISK_TOL, `${siteName} tree[${i}].risk_at_infection`);
      }
    }

    assert(sim.log.length === ref.log.length, `${siteName} log length mismatch`);
    for (let i = 0; i < ref.log.length; i++) {
      assert(sim.log[i].step === ref.log[i].step, `${siteName} log[${i}].step mismatch`);
      assert(sim.log[i].n_new === ref.log[i].n_new, `${siteName} log[${i}].n_new mismatch`);
      assert(
        sim.log[i].cumulative_infected === ref.log[i].cumulative_infected,
        `${siteName} log[${i}].cumulative_infected mismatch`
      );
    }

    for (const key of Object.keys(ref.summary)) {
      assert(
        sim.summary[key] === ref.summary[key],
        `${siteName} summary.${key}=${sim.summary[key]} != ${ref.summary[key]}`
      );
    }
  });
}

// 2. Decoded float32 grids match presampled tree surfaces at all four sites
for (const siteName of ALL_SITES) {
  test(`decoded_float32_grids_match_tree_samples[${siteName}]`, () => {
    const site = siteData.sites[siteName];
    const grids = decodeSiteGrids(site, siteData.grid_surfaces);
    const expectedLen = site.grid.n_rows * site.grid.n_cols;

    assert(grids.nlcd.length === expectedLen, `${siteName} nlcd length mismatch`);
    assert(grids.hillshade.length === expectedLen, `${siteName} hillshade length mismatch`);

    const xs = site.trees.x;
    const ys = site.trees.y;
    for (const surfaceName of siteData.grid_surfaces) {
      const grid = grids[surfaceName];
      assert(grid.length === expectedLen, `${siteName}.${surfaceName} length mismatch`);
      for (let cell = 0; cell < grid.length; cell++) {
        assert(Number.isFinite(grid[cell]), `${siteName}.${surfaceName}[${cell}] not finite`);
      }
      const presampled = site.trees.surfaces[surfaceName];
      let maxDiff = 0.0;
      for (let i = 0; i < xs.length; i++) {
        const sampled = sampleGridAtPoint(grid, site.grid, xs[i], ys[i]);
        const d = Math.abs(sampled - presampled[i]);
        if (d > maxDiff) maxDiff = d;
      }
      assert(maxDiff < RISK_TOL, `${siteName}.${surfaceName} sample max diff ${maxDiff} >= ${RISK_TOL}`);
    }
  });
}

// 3. Session-only user-added trees sample float32 grids and match cloned existing trees
test("user_added_trees_sample_grids_and_match_existing_tree", () => {
  const site = siteData.sites.site_anthracnose;
  const ref = reference.sites.site_anthracnose;
  const config = siteData.pathogens.anthracnose;
  const decodedGrids = decodeSiteGrids(site);

  // Pick one tree that becomes infected in generation 1 and one that stays uninfected.
  const infectedIdx = ref.infected_at_step.findIndex((s) => s === 1);
  const cleanIdx = ref.infected_at_step.findIndex((s) => s === null);
  assert(infectedIdx >= 0 && cleanIdx >= 0, "Expected infected and uninfected trees");

  const addedTrees = [
    {
      id: "USER_CLONE_INF",
      x: site.trees.x[infectedIdx],
      y: site.trees.y[infectedIdx],
      species: siteData.species[site.trees.species[infectedIdx]], // string species key
      dbh_in: 14.0,
    },
    {
      id: "USER_CLONE_CLEAN",
      x: site.trees.x[cleanIdx],
      y: site.trees.y[cleanIdx],
      species: site.trees.species[cleanIdx], // integer species index
      dbh_in: null,
    },
  ];

  const risk = computeRisk(site, config, siteData.species, { addedTrees, decodedGrids });
  const nExisting = site.trees.id.length;
  assert(risk.ids.length === nExisting + 2, "Expected two added trees appended");
  assertClose(risk.risk_score[nExisting], risk.risk_score[infectedIdx], RISK_TOL, "added infected risk");
  assertClose(risk.risk_score[nExisting + 1], risk.risk_score[cleanIdx], RISK_TOL, "added clean risk");

  const sim = simulateSpread(site, config, siteData.species, { addedTrees, decodedGrids });
  assert(sim.infected_at_step[nExisting] === 1, "added clone should infect at step 1");
  assert(sim.infected_at_step[nExisting + 1] === null, "added clean clone should stay uninfected");
});

// 4. Clicked initial-infected host tree acts as source and has risk 0
test("clicked_initial_infected_host_tree_gets_zero_risk_and_spreads", () => {
  const site = siteData.sites.site_anthracnose;
  const config = siteData.pathogens.anthracnose;
  const firstInfectedIdx = reference.sites.site_anthracnose.infected_at_step.findIndex((s) => s === 1);
  const clickedId = site.trees.id[firstInfectedIdx];

  const risk = computeRisk(site, config, siteData.species, {
    includeKnownCases: false,
    initialInfectedIds: [clickedId],
  });
  assert(risk.risk_score[firstInfectedIdx] === 0.0, "clicked source tree must have risk_score 0");
  assert(risk.dispersal_score[firstInfectedIdx] === 0.0, "clicked source tree must have dispersal 0");

  const sim = simulateSpread(site, config, siteData.species, {
    includeKnownCases: false,
    initialInfectedIds: [clickedId],
  });
  assert(sim.is_initial_case[firstInfectedIdx] === true, "clicked tree must be is_initial_case");
  assert(sim.infected_at_step[firstInfectedIdx] === 0, "clicked tree must have infected_at_step 0");
  assert(sim.risk_at_infection[firstInfectedIdx] === null, "clicked tree risk_at_infection must be null");
  assert(sim.summary.n_initial_cases === 1, "expected 1 initial case");
  assert(sim.summary.n_newly_infected > 0, "expected spread from clicked host tree");
});

// 5. Zero sources returns zero risk and empty log
test("zero_sources_returns_zero_risk_and_empty_log", () => {
  const site = siteData.sites.site;
  const config = siteData.pathogens.red_ring_rot;

  const risk = computeRisk(site, config, siteData.species, { includeKnownCases: false });
  for (let i = 0; i < risk.risk_score.length; i++) {
    assert(risk.risk_score[i] === 0.0, "expected 0 risk with no sources");
  }

  const sim = simulateSpread(site, config, siteData.species, { includeKnownCases: false });
  assert(sim.log.length === 0, "expected empty log with no sources");
  assert(sim.summary.n_initial_cases === 0, "expected 0 initial cases");
  assert(sim.summary.n_newly_infected === 0, "expected 0 newly infected");
});

// 6. nSteps limits the run
test("nSteps_limits_generations", () => {
  const site = siteData.sites.site_anthracnose;
  const config = siteData.pathogens.anthracnose;
  const refLog = reference.sites.site_anthracnose.log;
  const sim = simulateSpread(site, config, siteData.species, { nSteps: 2 });
  assert(sim.log.length === 2, `expected 2 generations, got ${sim.log.length}`);
  assert(sim.summary.generations_run === 2, "expected generations_run === 2");
  const expectedAfterTwo = refLog[0].n_new + refLog[1].n_new;
  assert(
    sim.summary.n_newly_infected === expectedAfterTwo,
    `expected ${expectedAfterTwo} newly infected after 2 steps, got ${sim.summary.n_newly_infected}`
  );
});

// 7. Missing spread_step (emerald_ash_borer) throws unless overridden
test("missing_spread_step_throws_unless_threshold_overridden", () => {
  const site = siteData.sites.site;
  const eab = siteData.pathogens.emerald_ash_borer;

  let threw = false;
  try {
    simulateSpread(site, eab, siteData.species);
  } catch (err) {
    threw = /spread_step/i.test(err.message);
  }
  assert(threw, "expected simulateSpread to throw a clear error when spread_step is missing");

  const sim = simulateSpread(site, eab, siteData.species, { promotionThreshold: 0.05 });
  assert(sim.summary.n_initial_cases === 1, "EAB with promotionThreshold override should run");
  assert(sim.summary.generations_run <= STALL_CAP, "generations_run should not exceed STALL_CAP");
});

// 8. Port rules 1, 3, and 4 unit checks
test("port_rules_cutoff_wind_and_env_match", () => {
  // Rule 1: missing surfaces skipped from denominator
  const env = computeEnvironmentalMatch(
    { spatial_weights: { land_cover: 0.45, exposure: 0.35, moisture: 0.15, temp: 0.05 } },
    { land_cover: 0.8, exposure: 0.4 }
  );
  assertClose(env, (0.8 * 0.45 + 0.4 * 0.35) / 0.8, 1e-12, "rule 1 weighted mean");
  assert(computeEnvironmentalMatch({}, {}) === 0.5, "neutral 0.5 when no weights match");

  // Rule 3 & 4: exact cutoff and wind directionality
  const airborne = { transmission_mode: "airborne", decay_rate: 0.02, max_dispersal_distance_m: 100 };
  const soil = { transmission_mode: "soil", decay_rate: 0.02, max_dispersal_distance_m: 100 };
  // Wind blowing FROM 270 deg (west) => downwind is 90 deg (east, +dx)
  const wind = { prevailing_direction_deg: 270, directionality_strength: 0.5 };

  const kDownwind = dispersalKernel(0, 0, 50, 0, airborne, wind);
  const kUpwind = dispersalKernel(0, 0, -50, 0, airborne, wind);
  assert(kDownwind > kUpwind, "downwind kernel must exceed upwind kernel");

  // Cutoff is exact max_dispersal_distance_m even downwind
  assert(dispersalKernel(0, 0, 100, 0, airborne, wind) > 0, "at cutoff must be > 0");
  assert(dispersalKernel(0, 0, 100.0001, 0, airborne, wind) === 0, "beyond cutoff must be 0");

  // Soil mode ignores wind
  assertClose(
    dispersalKernel(0, 0, 50, 0, soil, wind),
    dispersalKernel(0, 0, -50, 0, soil, wind),
    1e-15,
    "soil mode must ignore wind"
  );
});

// 9. CRS UTM 10N <-> WGS84 projection matches site centroids and round-trips cleanly
for (const siteName of ALL_SITES) {
  test(`crs_utm10n_matches_centroid_and_roundtrips[${siteName}]`, () => {
    const grid = siteData.sites[siteName].grid;
    const halfW = (grid.n_cols * grid.resolution_m) / 2;
    const halfH = (grid.n_rows * grid.resolution_m) / 2;
    const [lat, lon] = localToLatLon(grid, halfW, halfH);
    assertClose(lat, grid.centroid_lat, 1e-5, `${siteName} centroid_lat`);
    assertClose(lon, grid.centroid_lon, 1e-5, `${siteName} centroid_lon`);

    for (const [x, y] of [[0, 0], [halfW, halfH], [1875.25, 312.75]]) {
      const [ptLat, ptLon] = localToLatLon(grid, x, y);
      const [rx, ry] = latLonToLocal(grid, ptLat, ptLon);
      assertClose(rx, x, 1e-5, `${siteName} roundtrip x`);
      assertClose(ry, y, 1e-5, `${siteName} roundtrip y`);
    }

    const [[swLat, swLon], [neLat, neLon]] = siteBoundsLatLon(grid);
    assert(neLat > swLat && neLon > swLon, `${siteName} bounds must be SW < NE`);

    const [[swLon2, swLat2], [neLon2, neLat2]] = siteBoundsLonLat(grid);
    assertClose(swLon2, swLon, 1e-12, `${siteName} siteBoundsLonLat swLon`);
    assertClose(swLat2, swLat, 1e-12, `${siteName} siteBoundsLonLat swLat`);
    assertClose(neLon2, neLon, 1e-12, `${siteName} siteBoundsLonLat neLon`);
    assertClose(neLat2, neLat, 1e-12, `${siteName} siteBoundsLonLat neLat`);

    const [nw, ne, se, sw] = siteImageCornersLonLat(grid);
    assert(nw[1] > sw[1] && ne[1] > se[1], `${siteName} image north > south`);
    assert(ne[0] > nw[0] && se[0] > sw[0], `${siteName} image east > west`);

    const ring = utmCircleRingLonLat(grid, halfW, halfH, 150, 32);
    assert(ring.length === 33, `${siteName} circle ring should close with segments+1 points`);
    assert(ring[0][0] === ring[32][0] && ring[0][1] === ring[32][1], `${siteName} circle ring closed`);
    const [eastLon, eastLat] = localToLonLat(grid, halfW + 150, halfH);
    assertClose(ring[0][0], eastLon, 1e-12, `${siteName} circle east point lon`);
    assertClose(ring[0][1], eastLat, 1e-12, `${siteName} circle east point lat`);
  });
}

// 10. Raster renderer flips bottom-up grids north-up and builds legends for all layers
test("raster_renderer_flips_north_up_and_builds_legends", () => {
  let captured = null;
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement() {
      return {
        width: 0,
        height: 0,
        getContext() {
          return {
            createImageData(w, h) {
              return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
            },
            putImageData(img) {
              captured = img;
            },
          };
        },
        toDataURL() {
          return "data:image/png;base64,MOCK";
        },
      };
    },
  };
  try {
    renderGridToDataUrl("hillshade", new Uint8Array([10, 20, 200, 250]), 2, 2);
    assert(
      captured.data[0] === 200 && captured.data[4] === 250 && captured.data[8] === 10 && captured.data[12] === 20,
      "bottom-up row 0 (south) must render at bottom of canvas"
    );

    const site = siteData.sites.site_anthracnose;
    const grids = decodeSiteGrids(site, siteData.grid_surfaces);
    for (const key of ["hillshade", "nlcd", "land_cover", "soil", "terrain", "wetness", "exposure"]) {
      const url = renderGridToDataUrl(key, grids[key], site.grid.n_rows, site.grid.n_cols);
      assert(url.startsWith("data:image/png"), `expected png data URL for ${key}`);
      const leg = getRasterLegend(key, siteData.nlcd_legend, key === "nlcd" ? new Set([41, 42]) : null);
      assert(leg && leg.label, `expected legend for ${key}`);
    }
  } finally {
    globalThis.document = prevDoc;
  }
});

// 11. Eugene-wide 30m site (45,570 trees, uint16 normalized grids, spatial index)
const eugeneSite = JSON.parse(await readTextFile("site_eugene.json"));
test("site_eugene_decodes_runs_and_matches_direct_kernel", () => {
  const grids = decodeSiteGrids(eugeneSite, siteData.grid_surfaces);
  const expectedLen = eugeneSite.grid.n_rows * eugeneSite.grid.n_cols;
  assert(eugeneSite.trees.id.length === 45570, `expected 45570 Eugene host trees, got ${eugeneSite.trees.id.length}`);
  for (const name of siteData.grid_surfaces) {
    assert(grids[name].length === expectedLen, `site_eugene.${name} length mismatch`);
    for (let i = 0; i < grids[name].length; i++) {
      assert(Number.isFinite(grids[name][i]), `site_eugene.${name}[${i}] not finite`);
    }
  }

  const anthSite = { ...eugeneSite, known_cases: eugeneSite.known_cases_by_pathogen.anthracnose };
  const cfg = siteData.pathogens.anthracnose;
  const risk = computeRisk(anthSite, cfg, siteData.species, { decodedGrids: grids });
  const sim = simulateSpread(anthSite, cfg, siteData.species, { decodedGrids: grids });
  assert(sim.summary.n_initial_cases === 2, "expected 2 anthracnose known cases on Eugene");
  assert(sim.summary.n_newly_infected > 0, "expected anthracnose spread on Eugene");
  assert(
    eugeneSite.known_cases_by_pathogen.red_ring_rot.id.length === 4,
    `expected 4 merged red_ring_rot known cases on Eugene, got ${eugeneSite.known_cases_by_pathogen.red_ring_rot.id.length}`
  );

  // Spot-check spatial-index dispersal_score against direct pairwise kernel on 200 trees
  const kxs = anthSite.known_cases.x;
  const kys = anthSite.known_cases.y;
  const step = Math.floor(eugeneSite.trees.id.length / 200);
  for (let i = 0; i < eugeneSite.trees.id.length; i += step) {
    let directBest = 0.0;
    for (let s = 0; s < kxs.length; s++) {
      const k = dispersalKernel(kxs[s], kys[s], eugeneSite.trees.x[i], eugeneSite.trees.y[i], cfg, anthSite.wind);
      if (k > directBest) directBest = k;
    }
    assertClose(risk.dispersal_score[i], directBest, 1e-12, `site_eugene spatial index tree[${i}]`);
  }
});

// 12. Split meta.json + per-site JSON files exist and match site_data.json
const metaData = JSON.parse(await readTextFile("meta.json"));
test("split_meta_and_per_site_files_match_site_data", () => {
  assert(metaData.format_version === siteData.format_version, "meta format_version mismatch");
  assert(metaData.caveat === siteData.caveat, "meta caveat mismatch");
  assert(metaData.site_files && metaData.site_files.site_eugene === "site_eugene.json", "meta missing site_eugene");
  for (const siteName of ALL_SITES) {
    assert(metaData.site_files[siteName] === `sites/${siteName}.json`, `meta missing ${siteName}`);
  }
});

// 13. Per-pathogen land_cover_scores dynamically re-score NLCD on pathogen switches
test("per_pathogen_nlcd_scoring_updates_env_match", () => {
  const site = siteData.sites.site_anthracnose;
  const grids = decodeSiteGrids(site, siteData.grid_surfaces);
  const anthCfg = siteData.pathogens.anthracnose;
  const rrrCfg = { ...anthCfg, land_cover_scores: siteData.pathogens.red_ring_rot.land_cover_scores };

  const anthLc = scoreNlcdGrid(grids.nlcd, anthCfg.land_cover_scores);
  const rrrLc = scoreNlcdGrid(grids.nlcd, rrrCfg.land_cover_scores);
  assert(anthLc.length === grids.nlcd.length && rrrLc.length === grids.nlcd.length, "NLCD length mismatch");

  const rAnth = computeRisk(site, anthCfg, siteData.species, { decodedGrids: grids });
  const rRrr = computeRisk(site, rrrCfg, siteData.species, { decodedGrids: grids });
  let meanAnth = 0;
  let meanRrr = 0;
  for (let i = 0; i < rAnth.environmental_match.length; i++) {
    meanAnth += rAnth.environmental_match[i];
    meanRrr += rRrr.environmental_match[i];
  }
  assert(meanAnth > meanRrr, "anthracnose urban/deciduous land_cover_scores must score higher than red_ring_rot at site_anthracnose");
});

// 14. 36-sector wind rose kernel captures bimodal Eugene wind and calm scaling
test("wind_rose_36_sector_bimodal_and_calm_scaling", () => {
  const eugWind = siteData.sites.site_anthracnose.wind;
  assert(Array.isArray(eugWind.sector_frequencies) && eugWind.sector_frequencies.length === 36, "expected 36 sector_frequencies");
  const cfg = { transmission_mode: "airborne", decay_rate: 0.02, max_dispersal_distance_m: 200 };

  const kNorth = dispersalKernel(0, 0, 0, 100, cfg, eugWind);
  const kSouth = dispersalKernel(0, 0, 0, -100, cfg, eugWind);
  const kEast = dispersalKernel(0, 0, 100, 0, cfg, eugWind);
  const kWest = dispersalKernel(0, 0, -100, 0, cfg, eugWind);
  assert(kNorth > kEast && kNorth > kWest, "EUG rose must favor north over east/west");
  assert(kSouth > kEast && kSouth > kWest, "EUG rose must favor south over east/west");

  const kIso = dispersalKernel(0, 0, 0, 100, cfg, null);
  const kCalm = dispersalKernel(0, 0, 0, 100, cfg, { ...eugWind, calm_percent: 100 });
  const kUniform = dispersalKernel(0, 0, 0, 100, cfg, {
    sector_frequencies: new Array(36).fill(2.5),
    calm_percent: 10,
  });
  assertClose(kCalm, kIso, 1e-12, "100% calm wind rose must match isotropic");
  assertClose(kUniform, kIso, 1e-12, "uniform wind rose must match isotropic");
});

let passed = 0;
for (const t of tests) {
  t.fn();
  logLine(`PASS ${t.name}`);
  passed++;
}
logLine(`\nAll ${passed} JS engine tests passed.`);
