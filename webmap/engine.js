/**
 * Browser spread engine ported from PathogenPy/spread_engine.py and
 * PathogenPy/spread_simulation.py.
 *
 * Plain ES module with no build step and no external dependencies.
 * Runs in modern browsers, macOS JavaScriptCore (jsc), and Node.js.
 *
 * See docs/feature_contracts/web_map.md and docs/notes/web_map_engine.md.
 */

export const STALL_CAP = 25;
export const TREE_SURFACES = ["land_cover", "soil", "terrain", "wetness", "exposure"];
export const WIND_MODES = new Set(["airborne", "vector"]);

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/**
 * Decode a base64 string into a Uint8Array. Works in browsers, jsc, and Node.
 */
export function decodeBase64Bytes(b64) {
  if (typeof atob === "function") {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  }
  if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(b64, "base64");
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  throw new Error("No base64 decoder available (expected global atob or Buffer)");
}

/**
 * Decode a row-major, bottom-up uint8 grid (nlcd or hillshade) from base64.
 */
export function decodeUint8Grid(b64, nRows, nCols) {
  const bytes = decodeBase64Bytes(b64);
  const expected = nRows * nCols;
  if (bytes.length !== expected) {
    throw new Error(`Expected ${expected} uint8 bytes, got ${bytes.length}`);
  }
  return bytes;
}

/**
 * Decode a row-major, bottom-up little-endian float32 grid from base64.
 */
export function decodeFloat32Grid(b64, nRows, nCols) {
  const bytes = decodeBase64Bytes(b64);
  const count = nRows * nCols;
  if (bytes.byteLength !== count * 4) {
    throw new Error(`Expected ${count * 4} float32 bytes, got ${bytes.byteLength}`);
  }
  if (IS_LITTLE_ENDIAN && bytes.byteOffset % 4 === 0) {
    return new Float32Array(bytes.buffer, bytes.byteOffset, count);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = view.getFloat32(i * 4, true);
  }
  return out;
}

/**
 * Decode a row-major, bottom-up little-endian uint16 normalized grid (0..65535 -> 0..1)
 * from base64 into a Float32Array.
 */
export function decodeUint16NormalizedGrid(b64, nRows, nCols) {
  const bytes = decodeBase64Bytes(b64);
  const count = nRows * nCols;
  if (bytes.byteLength !== count * 2) {
    throw new Error(`Expected ${count * 2} uint16 bytes, got ${bytes.byteLength}`);
  }
  const out = new Float32Array(count);
  if (IS_LITTLE_ENDIAN && bytes.byteOffset % 2 === 0) {
    const u16 = new Uint16Array(bytes.buffer, bytes.byteOffset, count);
    for (let i = 0; i < count; i++) {
      out[i] = u16[i] / 65535.0;
    }
    return out;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < count; i++) {
    out[i] = view.getUint16(i * 2, true) / 65535.0;
  }
  return out;
}

function decodeScoredGrid(site, name) {
  const { n_rows: nRows, n_cols: nCols } = site.grid;
  const enc = site.grid_encoding?.[name] ?? "float32 little-endian";
  if (enc.startsWith("uint16")) {
    return decodeUint16NormalizedGrid(site.grids[name], nRows, nCols);
  }
  return decodeFloat32Grid(site.grids[name], nRows, nCols);
}

/**
 * Decode all exported grids for one site entry from site_data.json or site_eugene.json.
 * Call once per site load and pass into computeRisk / simulateSpread via
 * options.decodedGrids so trees do not re-decode grids on every run.
 */
export function decodeSiteGrids(site, gridSurfaces = TREE_SURFACES) {
  const { n_rows: nRows, n_cols: nCols } = site.grid;
  const decoded = {};
  if (site.grids.nlcd !== undefined) {
    decoded.nlcd = decodeUint8Grid(site.grids.nlcd, nRows, nCols);
  }
  if (site.grids.hillshade !== undefined) {
    decoded.hillshade = decodeUint8Grid(site.grids.hillshade, nRows, nCols);
  }
  for (const name of gridSurfaces) {
    if (site.grids[name] !== undefined) {
      decoded[name] = decodeScoredGrid(site, name);
    }
  }
  return decoded;
}

/**
 * Nearest-neighbor lookup in a row-major, bottom-up grid (row 0 = origin_y).
 * x and y are in metres relative to the site origin.
 */
export function sampleGridAtPoint(gridArray, gridMeta, x, y) {
  const res = gridMeta.resolution_m;
  const nRows = gridMeta.n_rows;
  const nCols = gridMeta.n_cols;
  let col = Math.floor(x / res);
  let row = Math.floor(y / res);
  if (col < 0) col = 0;
  else if (col >= nCols) col = nCols - 1;
  if (row < 0) row = 0;
  else if (row >= nRows) row = nRows - 1;
  return gridArray[row * nCols + col];
}

/**
 * Sample all available scored surfaces at local site coordinates (x, y).
 * Used for session-only user-added trees.
 */
export function sampleSurfacesAtPoint(decodedGrids, gridMeta, x, y, surfaceNames = TREE_SURFACES) {
  const sampled = {};
  for (const name of surfaceNames) {
    const grid = decodedGrids[name];
    if (grid !== undefined) {
      sampled[name] = sampleGridAtPoint(grid, gridMeta, x, y);
    }
  }
  return sampled;
}

/**
 * Port rule 1: weighted mean of pathogenConfig.spatial_weights over the
 * surfaces present in `surfaces`. Missing surfaces are skipped and do not
 * enter the denominator. Returns neutral 0.5 if no weighted surface is present.
 */
export function computeEnvironmentalMatch(pathogenConfig, surfaces) {
  const weights = pathogenConfig.spatial_weights;
  if (!weights || !surfaces) {
    return 0.5;
  }
  let weightedSum = 0.0;
  let totalWeight = 0.0;
  for (const [name, weight] of Object.entries(weights)) {
    const value = surfaces[name];
    if (value === undefined || value === null) {
      continue;
    }
    weightedSum += value * weight;
    totalWeight += weight;
  }
  if (totalWeight <= 0.0) {
    return 0.5;
  }
  return weightedSum / totalWeight;
}

/**
 * Convert a 36-sector frequency array or IEM dict ({'355-004': 8.4, ...})
 * into a Float64Array(36) ordered by sector center 0, 10, ..., 350 degrees
 * (direction wind blows FROM).
 */
export function parseSectorFrequencies(sectorFrequencies) {
  if (ArrayBuffer.isView(sectorFrequencies) && sectorFrequencies.length === 36) {
    return sectorFrequencies;
  }
  const freqs = new Float64Array(36);
  if (Array.isArray(sectorFrequencies)) {
    if (sectorFrequencies.length !== 36) {
      throw new Error(`sector_frequencies must have 36 entries, got ${sectorFrequencies.length}`);
    }
    for (let i = 0; i < 36; i++) {
      freqs[i] = Number(sectorFrequencies[i]) || 0.0;
    }
    return freqs;
  }
  for (const [label, value] of Object.entries(sectorFrequencies)) {
    const centerDeg = (parseInt(String(label).slice(0, 3), 10) + 5) % 360;
    const idx = Math.floor(centerDeg / 10) % 36;
    freqs[idx] = Number(value) || 0.0;
  }
  return freqs;
}

function prepareWindObject(wind) {
  if (!wind || !wind.sector_frequencies) {
    return wind;
  }
  const freqs = parseSectorFrequencies(wind.sector_frequencies);
  let sum = 0.0;
  for (let i = 0; i < 36; i++) sum += freqs[i];
  const meanF = sum / 36.0;
  const activeFrac = clamp01(1.0 - (Number(wind.calm_percent) || 0.0) / 100.0);
  return {
    ...wind,
    _roseFreqs: freqs,
    _roseMeanF: meanF,
    _roseActiveFrac: activeFrac,
  };
}

/**
 * Port rules 3 and 4: exponential dispersal kernel with hard cutoff at
 * max_dispersal_distance_m and optional directional wind bias for airborne
 * and vector transmission modes.
 *
 * When wind.sector_frequencies is present, uses the full 36-sector wind rose
 * with circular linear interpolation and calm_percent scaling. Otherwise falls
 * back to the single-vector cosine kernel.
 */
export function dispersalKernel(srcX, srcY, targetX, targetY, pathogenConfig, wind = null) {
  const dx = targetX - srcX;
  const dy = targetY - srcY;
  const dist = Math.sqrt(dx * dx + dy * dy);
  if (dist > pathogenConfig.max_dispersal_distance_m) {
    return 0.0;
  }

  let rate = pathogenConfig.decay_rate;
  if (wind != null && WIND_MODES.has(pathogenConfig.transmission_mode)) {
    const bearingDeg = ((Math.atan2(dx, dy) * RAD_TO_DEG) % 360 + 360) % 360;
    if (wind._roseFreqs || wind.sector_frequencies) {
      const freqs = wind._roseFreqs ?? parseSectorFrequencies(wind.sector_frequencies);
      let meanF = wind._roseMeanF;
      if (meanF === undefined) {
        let sum = 0.0;
        for (let i = 0; i < 36; i++) sum += freqs[i];
        meanF = sum / 36.0;
      }
      const activeFrac =
        wind._roseActiveFrac !== undefined
          ? wind._roseActiveFrac
          : clamp01(1.0 - (Number(wind.calm_percent) || 0.0) / 100.0);
      if (meanF > 0.0 && activeFrac > 0.0) {
        const fromDeg = (bearingDeg + 180.0) % 360.0;
        const pos = fromDeg / 10.0;
        const base = Math.floor(pos);
        const i0 = base % 36;
        const i1 = (i0 + 1) % 36;
        const frac = pos - base;
        const f = freqs[i0] * (1.0 - frac) + freqs[i1] * frac;
        const bias = (f - meanF) / (f + meanF);
        rate = rate * (1.0 - activeFrac * bias);
      }
    } else {
      const downwindDeg = ((wind.prevailing_direction_deg + 180) % 360 + 360) % 360;
      const alignment = Math.cos((bearingDeg - downwindDeg) * DEG_TO_RAD);
      rate = rate * (1 - wind.directionality_strength * alignment);
    }
  }
  return Math.exp(-rate * dist);
}

function clamp01(value) {
  if (value <= 0.0) return 0.0;
  if (value >= 1.0) return 1.0;
  return value;
}

/**
 * Look up a single NLCD uint8 code in a pathogen's land_cover_scores map.
 */
export function scoreNlcdCode(code, landCoverScores) {
  if (!landCoverScores) return 0.0;
  const raw = landCoverScores[code] ?? landCoverScores[String(code)];
  if (raw === undefined || raw === null) return 0.0;
  return clamp01(Number(raw));
}

function buildNlcdLut(landCoverScores) {
  const lut = new Float32Array(256);
  for (const [k, v] of Object.entries(landCoverScores)) {
    const code = Number(k);
    if (code >= 0 && code < 256) {
      lut[code] = clamp01(Number(v));
    }
  }
  return lut;
}

/**
 * Score a raw uint8 NLCD grid into a 0-1 Float32Array using a pathogen's
 * land_cover_scores dictionary.
 */
export function scoreNlcdGrid(nlcdGrid, landCoverScores) {
  const lut = landCoverScores ? buildNlcdLut(landCoverScores) : new Float32Array(256);
  const out = new Float32Array(nlcdGrid.length);
  for (let i = 0; i < nlcdGrid.length; i++) {
    out[i] = lut[nlcdGrid[i]];
  }
  return out;
}

function resolveSpeciesKey(speciesValue, speciesList) {
  if (typeof speciesValue === "number") {
    return speciesList[speciesValue];
  }
  return speciesValue;
}

function resolveNeededGrids(site, pathogenConfig, decodedGrids) {
  if (decodedGrids) {
    return decodedGrids;
  }
  const weights = pathogenConfig.spatial_weights ?? {};
  const grids = {};
  for (const name of Object.keys(weights)) {
    if (site.grids && site.grids[name] !== undefined) {
      grids[name] = decodeScoredGrid(site, name);
    }
  }
  if (pathogenConfig.land_cover_scores && site.grids && site.grids.nlcd !== undefined) {
    grids.nlcd = decodeUint8Grid(site.grids.nlcd, site.grid.n_rows, site.grid.n_cols);
  }
  return grids;
}

function buildSpatialIndex(xs, ys, n, cellSize) {
  const buckets = new Map();
  const stride = 200001;
  const offset = 100000;
  for (let i = 0; i < n; i++) {
    const cx = Math.floor(xs[i] / cellSize);
    const cy = Math.floor(ys[i] / cellSize);
    const key = (cx + offset) * stride + (cy + offset);
    let list = buckets.get(key);
    if (list === undefined) {
      list = [];
      buckets.set(key, list);
    }
    list.push(i);
  }
  return { buckets, cellSize, stride, offset };
}

function updateBestFromSource(best, spatialIndex, xs, ys, skipMask, srcX, srcY, pathogenConfig, wind) {
  const maxDist = pathogenConfig.max_dispersal_distance_m;
  if (spatialIndex === null) {
    const n = xs.length;
    for (let i = 0; i < n; i++) {
      if (skipMask && skipMask[i]) continue;
      const k = dispersalKernel(srcX, srcY, xs[i], ys[i], pathogenConfig, wind);
      if (k > best[i]) best[i] = k;
    }
    return;
  }

  const { buckets, cellSize, stride, offset } = spatialIndex;
  const cx0 = Math.floor(srcX / cellSize);
  const cy0 = Math.floor(srcY / cellSize);
  const rCells = Math.ceil(Math.max(0, maxDist) / cellSize);

  for (let dx = -rCells; dx <= rCells; dx++) {
    const rowBase = (cx0 + dx + offset) * stride;
    for (let dy = -rCells; dy <= rCells; dy++) {
      const list = buckets.get(rowBase + (cy0 + dy + offset));
      if (list === undefined) continue;
      for (let m = 0; m < list.length; m++) {
        const i = list[m];
        if (skipMask && skipMask[i]) continue;
        const k = dispersalKernel(srcX, srcY, xs[i], ys[i], pathogenConfig, wind);
        if (k > best[i]) best[i] = k;
      }
    }
  }
}

function prepareRunState(site, pathogenConfig, speciesList, options = {}) {
  const trees = site.trees;
  const addedTrees = options.addedTrees ?? [];
  const nExisting = trees.id.length;
  const nAdded = addedTrees.length;
  const n = nExisting + nAdded;

  const ids = new Array(n);
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  const susceptibility = new Float64Array(n);
  const envMatch = new Float64Array(n);
  const stressAmp = new Float64Array(n);

  const hostSusc = pathogenConfig.host_susceptibility ?? {};
  const stressMult = pathogenConfig.stress_multiplier;

  // Resolve present weighted surfaces once for existing columnar trees.
  const weights = pathogenConfig.spatial_weights ?? {};
  const lcScores = pathogenConfig.land_cover_scores ?? null;
  const hasPresampled = Boolean(trees.surfaces);
  const existingWeightedSurfaces = [];
  let existingWeightSum = 0.0;
  let sharedGrids = null;

  let nlcdGrid = options.decodedGrids?.nlcd ?? null;
  if (!nlcdGrid && lcScores && weights.land_cover !== undefined && site.grids?.nlcd !== undefined) {
    nlcdGrid = decodeUint8Grid(site.grids.nlcd, site.grid.n_rows, site.grid.n_cols);
  }
  const lcLut = lcScores && nlcdGrid ? buildNlcdLut(lcScores) : null;
  let dynamicLandCoverWeight = 0.0;

  if (hasPresampled) {
    for (const [name, weight] of Object.entries(weights)) {
      if (name === "land_cover" && lcLut) {
        dynamicLandCoverWeight = weight;
        existingWeightSum += weight;
        continue;
      }
      const col = trees.surfaces[name];
      if (col !== undefined) {
        existingWeightedSurfaces.push([col, weight]);
        existingWeightSum += weight;
      }
    }
  } else {
    sharedGrids = resolveNeededGrids(site, pathogenConfig, options.decodedGrids);
    if (!nlcdGrid && sharedGrids.nlcd) {
      nlcdGrid = sharedGrids.nlcd;
    }
    for (const [name, weight] of Object.entries(weights)) {
      if (name === "land_cover" && lcLut) {
        dynamicLandCoverWeight = weight;
        existingWeightSum += weight;
        continue;
      }
      const grid = sharedGrids[name];
      if (grid !== undefined) {
        existingWeightedSurfaces.push([grid, weight]);
        existingWeightSum += weight;
      }
    }
  }

  const gridMeta = site.grid;
  const gridRes = gridMeta.resolution_m;
  const gridRows = gridMeta.n_rows;
  const gridCols = gridMeta.n_cols;

  for (let i = 0; i < nExisting; i++) {
    ids[i] = trees.id[i];
    const tx = trees.x[i];
    const ty = trees.y[i];
    xs[i] = tx;
    ys[i] = ty;

    const sp = speciesList[trees.species[i]];
    susceptibility[i] = hostSusc[sp] ?? 0.0;

    if (existingWeightSum > 0.0) {
      let sum = 0.0;
      let cellIdx = -1;
      if (!hasPresampled || dynamicLandCoverWeight > 0.0) {
        let col = Math.floor(tx / gridRes);
        let row = Math.floor(ty / gridRes);
        if (col < 0) col = 0;
        else if (col >= gridCols) col = gridCols - 1;
        if (row < 0) row = 0;
        else if (row >= gridRows) row = gridRows - 1;
        cellIdx = row * gridCols + col;
      }
      if (hasPresampled) {
        for (let k = 0; k < existingWeightedSurfaces.length; k++) {
          sum += existingWeightedSurfaces[k][0][i] * existingWeightedSurfaces[k][1];
        }
      } else {
        for (let k = 0; k < existingWeightedSurfaces.length; k++) {
          sum += existingWeightedSurfaces[k][0][cellIdx] * existingWeightedSurfaces[k][1];
        }
      }
      if (dynamicLandCoverWeight > 0.0) {
        sum += lcLut[nlcdGrid[cellIdx]] * dynamicLandCoverWeight;
      }
      envMatch[i] = sum / existingWeightSum;
    } else {
      envMatch[i] = 0.5;
    }

    const stressIdx = trees.stress_index ? trees.stress_index[i] : 0.0;
    stressAmp[i] = 1.0 + (stressMult - 1.0) * stressIdx;
  }

  if (nAdded > 0) {
    const grids = sharedGrids ?? resolveNeededGrids(site, pathogenConfig, options.decodedGrids);
    const weightedGridNames = Object.keys(weights).filter((name) => grids[name] !== undefined);

    for (let a = 0; a < nAdded; a++) {
      const idx = nExisting + a;
      const tree = addedTrees[a];
      ids[idx] = tree.id;
      xs[idx] = tree.x;
      ys[idx] = tree.y;

      const sp = resolveSpeciesKey(tree.species, speciesList);
      susceptibility[idx] = hostSusc[sp] ?? 0.0;

      if (tree.surfaces) {
        envMatch[idx] = computeEnvironmentalMatch(pathogenConfig, tree.surfaces);
      } else {
        const sampled = sampleSurfacesAtPoint(grids, gridMeta, tree.x, tree.y, weightedGridNames);
        if (lcLut && weights.land_cover !== undefined) {
          sampled.land_cover = lcLut[sampleGridAtPoint(nlcdGrid, gridMeta, tree.x, tree.y)];
        }
        envMatch[idx] = computeEnvironmentalMatch(pathogenConfig, sampled);
      }

      const stressIdx = tree.stress_index ?? 0.0;
      stressAmp[idx] = 1.0 + (stressMult - 1.0) * stressIdx;
    }
  }

  const initialSet =
    options.initialInfectedIds instanceof Set
      ? options.initialInfectedIds
      : options.initialInfectedIds
        ? new Set(options.initialInfectedIds)
        : null;

  const isInitialHost = new Uint8Array(n);
  const sourceXs = [];
  const sourceYs = [];

  if (options.sources != null) {
    for (const src of options.sources) {
      sourceXs.push(src.x);
      sourceYs.push(src.y);
    }
  } else if (options.includeKnownCases !== false && site.known_cases) {
    const kxs = site.known_cases.x;
    const kys = site.known_cases.y;
    for (let k = 0; k < kxs.length; k++) {
      sourceXs.push(kxs[k]);
      sourceYs.push(kys[k]);
    }
  }

  const nExternalSources = sourceXs.length;
  let nInitialHosts = 0;
  if (initialSet && initialSet.size > 0) {
    for (let i = 0; i < n; i++) {
      if (initialSet.has(ids[i])) {
        isInitialHost[i] = 1;
        sourceXs.push(xs[i]);
        sourceYs.push(ys[i]);
        nInitialHosts++;
      }
    }
  }

  const rawWind = options.wind !== undefined ? options.wind : (site.wind ?? null);
  const wind = prepareWindObject(rawWind);

  return {
    n,
    ids,
    xs,
    ys,
    susceptibility,
    envMatch,
    stressAmp,
    isInitialHost,
    sourceXs,
    sourceYs,
    nInitialCases: nExternalSources + nInitialHosts,
    wind,
  };
}

/**
 * Single-step per-tree risk score (0-1), porting spread_engine.compute_risk.
 *
 * Already-infected host trees (listed in options.initialInfectedIds) act as
 * sources and receive risk_score = 0, matching Python.
 */
export function computeRisk(site, pathogenConfig, speciesList, options = {}) {
  const state = prepareRunState(site, pathogenConfig, speciesList, options);
  const {
    n,
    ids,
    xs,
    ys,
    susceptibility,
    envMatch,
    stressAmp,
    isInitialHost,
    sourceXs,
    sourceYs,
    wind,
  } = state;

  const riskScore = new Float64Array(n);
  const dispersalScore = new Float64Array(n);
  const outSusceptibility = new Float64Array(n);
  const outEnvMatch = new Float64Array(n);
  const outStressAmp = new Float64Array(n);
  outStressAmp.fill(1.0);

  const nSources = sourceXs.length;
  if (nSources === 0 || n === 0) {
    return {
      ids,
      risk_score: riskScore,
      dispersal_score: dispersalScore,
      susceptibility: outSusceptibility,
      environmental_match: outEnvMatch,
      stress_amplification: outStressAmp,
    };
  }

  const maxDist = pathogenConfig.max_dispersal_distance_m;
  const spatialIndex =
    n > 500
      ? buildSpatialIndex(xs, ys, n, Math.max(50, Math.min(maxDist > 0 ? maxDist : 50, 500)))
      : null;

  // Port rule 2: dispersal is the max over sources, not the sum.
  for (let s = 0; s < nSources; s++) {
    updateBestFromSource(
      dispersalScore,
      spatialIndex,
      xs,
      ys,
      isInitialHost,
      sourceXs[s],
      sourceYs[s],
      pathogenConfig,
      wind
    );
  }

  for (let i = 0; i < n; i++) {
    if (isInitialHost[i]) {
      continue;
    }
    const susc = susceptibility[i];
    const env = envMatch[i];
    const stress = stressAmp[i];

    outSusceptibility[i] = susc;
    outEnvMatch[i] = env;
    outStressAmp[i] = stress;
    riskScore[i] = clamp01(dispersalScore[i] * susc * env * stress);
  }

  return {
    ids,
    risk_score: riskScore,
    dispersal_score: dispersalScore,
    susceptibility: outSusceptibility,
    environmental_match: outEnvMatch,
    stress_amplification: outStressAmp,
  };
}

/**
 * Deterministic multi-generation spread simulation, porting
 * spread_simulation.simulate_spread.
 *
 * Uses incremental max over sources (Port rule 2): each generation updates the
 * best dispersal kernel only from newly promoted trees.
 */
export function simulateSpread(site, pathogenConfig, speciesList, options = {}) {
  const threshold =
    options.promotionThreshold !== undefined
      ? options.promotionThreshold
      : pathogenConfig.spread_step?.promotion_threshold;

  if (threshold === undefined || threshold === null || Number.isNaN(threshold)) {
    throw new Error(
      `pathogen_config for ${pathogenConfig.display_name ?? "?"} has no ` +
        `'spread_step' block and no promotionThreshold override was provided`
    );
  }

  const state = prepareRunState(site, pathogenConfig, speciesList, options);
  const {
    n,
    ids,
    xs,
    ys,
    susceptibility,
    envMatch,
    stressAmp,
    isInitialHost,
    sourceXs,
    sourceYs,
    nInitialCases,
    wind,
  } = state;

  const isInitialCase = new Array(n);
  const infected = new Array(n);
  const infectedAtStep = new Array(n);
  const riskAtInfection = new Array(n);
  const staticFactor = new Float64Array(n);
  const best = new Float64Array(n);

  let nSusceptible = 0;
  for (let i = 0; i < n; i++) {
    if (isInitialHost[i]) {
      isInitialCase[i] = true;
      infected[i] = true;
      infectedAtStep[i] = 0;
      riskAtInfection[i] = null;
    } else {
      isInitialCase[i] = false;
      infected[i] = false;
      infectedAtStep[i] = null;
      riskAtInfection[i] = null;
      staticFactor[i] = susceptibility[i] * envMatch[i] * stressAmp[i];
      nSusceptible++;
    }
  }

  const maxDist = pathogenConfig.max_dispersal_distance_m;
  const spatialIndex =
    n > 500
      ? buildSpatialIndex(xs, ys, n, Math.max(50, Math.min(maxDist > 0 ? maxDist : 50, 500)))
      : null;

  const nInitialSources = sourceXs.length;
  if (nInitialSources > 0 && nSusceptible > 0) {
    for (let s = 0; s < nInitialSources; s++) {
      updateBestFromSource(
        best,
        spatialIndex,
        xs,
        ys,
        infected,
        sourceXs[s],
        sourceYs[s],
        pathogenConfig,
        wind
      );
    }
  }

  const cap = options.nSteps == null ? STALL_CAP : options.nSteps;
  const log = [];
  let cumulativeInfected = nInitialCases;

  for (let step = 1; step <= cap; step++) {
    if (cumulativeInfected === 0 || nSusceptible === 0) {
      break;
    }

    const promotedIndices = [];
    const promotedRisks = [];
    const promotedIds = [];

    for (let i = 0; i < n; i++) {
      if (infected[i]) continue;
      const hazard = clamp01(best[i] * staticFactor[i]);
      if (hazard >= threshold) {
        promotedIndices.push(i);
        promotedRisks.push(hazard);
        promotedIds.push(ids[i]);
      }
    }

    if (promotedIndices.length === 0) {
      log.push({
        step,
        n_new: 0,
        newly_infected: [],
        cumulative_infected: cumulativeInfected,
      });
      break;
    }

    for (let p = 0; p < promotedIndices.length; p++) {
      const idx = promotedIndices[p];
      infected[idx] = true;
      infectedAtStep[idx] = step;
      riskAtInfection[idx] = promotedRisks[p];
    }

    cumulativeInfected += promotedIndices.length;
    nSusceptible -= promotedIndices.length;

    log.push({
      step,
      n_new: promotedIndices.length,
      newly_infected: promotedIds,
      cumulative_infected: cumulativeInfected,
    });

    if (nSusceptible > 0 && step < cap) {
      for (let p = 0; p < promotedIndices.length; p++) {
        const srcIdx = promotedIndices[p];
        updateBestFromSource(
          best,
          spatialIndex,
          xs,
          ys,
          infected,
          xs[srcIdx],
          ys[srcIdx],
          pathogenConfig,
          wind
        );
      }
    }
  }

  const generationsWithSpread = log.reduce((acc, e) => acc + (e.n_new > 0 ? 1 : 0), 0);

  return {
    ids,
    is_initial_case: isInitialCase,
    infected,
    infected_at_step: infectedAtStep,
    risk_at_infection: riskAtInfection,
    log,
    summary: {
      n_initial_cases: nInitialCases,
      n_newly_infected: cumulativeInfected - nInitialCases,
      n_cumulative_infected: cumulativeInfected,
      generations_with_spread: generationsWithSpread,
      generations_run: log.length,
    },
  };
}
