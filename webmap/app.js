/**
 * Interactive MapLibre GL JS web map for PathogenSpread.
 * Runs engine.js live in the browser against split site JSONs and
 * site_eugene.json (all 45,570 Eugene host trees at 30 m).
 */

import {
  WIND_MODES,
  computeRisk,
  decodeSiteGrids,
  sampleGridAtPoint,
  sampleSurfacesAtPoint,
  scoreNlcdCode,
  scoreNlcdGrid,
  simulateSpread,
} from "./engine.js";
import {
  latLonToLocal,
  localToLonLat,
  siteBoundsLonLat,
  siteImageCornersLonLat,
  utmCircleRingLonLat,
} from "./crs.js";
import { getRasterLegend, renderGridToDataUrl } from "./raster.js";

const SITE_ORDER = [
  "site_eugene",
  "site_anthracnose",
  "site",
  "site_redringrot_2",
  "site_phytophthora",
];

const SITE_LABELS = {
  site_eugene: "All of Eugene (45,570 trees · 30 m)",
  site_anthracnose: "Anthracnose 2 km Site (10 m detail)",
  site: "Red Ring Rot 2 km Site 1 (10 m detail)",
  site_redringrot_2: "Red Ring Rot 2 km Site 2 (10 m detail)",
  site_phytophthora: "Phytophthora 2 km Site (10 m detail)",
};

const EAB_DEFAULT_THRESHOLD = 0.05;

function makeRasterStyle(url, attribution, maxzoom = 19) {
  return {
    version: 8,
    sources: {
      "basemap-raster": {
        type: "raster",
        tiles: [url],
        tileSize: 256,
        maxzoom,
        attribution,
      },
    },
    layers: [
      {
        id: "basemap-raster-layer",
        type: "raster",
        source: "basemap-raster",
      },
    ],
  };
}

const BASEMAPS = {
  ofm_positron: "https://tiles.openfreemap.org/styles/positron",
  ofm_liberty: "https://tiles.openfreemap.org/styles/liberty",
  esri_topo: makeRasterStyle(
    "https://services.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}",
    "Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ, USGS, Intermap, iPC, NRCAN, METI, TomTom",
    19
  ),
  osm: makeRasterStyle(
    "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    19
  ),
  satellite: makeRasterStyle(
    "https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    "Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics, USDA, USGS",
    19
  ),
};

const GEN_PALETTE = [
  "#dc2626", // gen 1
  "#ea580c", // gen 2
  "#f59e0b", // gen 3
  "#eab308", // gen 4
  "#84cc16", // gen 5
  "#14b8a6", // gen 6
  "#0284c7", // gen 7
  "#6366f1", // gen 8+
];

const RISK_STOPS = [
  [0.0, [254, 243, 199]],
  [0.04, [253, 186, 116]],
  [0.12, [249, 115, 22]],
  [0.25, [220, 38, 38]],
  [0.5, [127, 29, 29]],
];

const EMPTY_FC = { type: "FeatureCollection", features: [] };

const TREE_HIT_LAYERS = [
  "trees-active-added",
  "trees-active-sources",
  "trees-active-highlight",
  "trees-base-susceptible",
  "trees-base-nonhost",
];

const state = {
  siteData: null,
  siteFiles: {},
  siteName: "site_eugene",
  pathogenKey: "anthracnose",
  viewMode: "spread", // "spread" | "risk"
  clickMode: "inspect", // "inspect" | "infect" | "add"
  mobileSheet: null, // null | "curve" | "legend"
  includeKnownCases: true,
  initialInfectedIds: new Set(),
  addedTrees: [], // [{id, x, y, species, dbh_in}]
  nextAddedId: 1,
  params: {
    promotion_threshold: 0.046,
    max_dispersal_distance_m: 200,
    decay_rate: 0.02,
    windEnabled: true,
    windMode: "rose", // "rose" | "manual"
    prevailing_direction_deg: 224.7,
    directionality_strength: 0.156,
  },
  currentGen: 0,
  playing: false,
  playTimer: null,
  recomputeTimer: null,
  basemapKey: "ofm_positron",
  overlayKey: "none",
  overlayOpacity: 0.55,
  showRangeRings: true,
  lastRisk: null,
  lastSim: null,
};

function isMobileViewport() {
  return Boolean(window.matchMedia && window.matchMedia("(max-width: 900px)").matches);
}

function isCoarsePointer() {
  return Boolean(window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
}

function syncMobileDockHeight() {
  if (!el.mobileDock || !el.mapStage) return;
  const h = el.mobileDock.offsetHeight || 0;
  if (h > 0) {
    el.mapStage.style.setProperty("--mobile-dock-h", `${h}px`);
  }
}

function setSidebarOpen(open) {
  if (!el.sidebar) return;
  el.sidebar.classList.toggle("collapsed", !open);
  if (el.sidebarBackdrop) {
    el.sidebarBackdrop.classList.toggle("hidden", !open || !isMobileViewport());
  }
  if (el.btnToggleSidebar) {
    el.btnToggleSidebar.setAttribute("aria-expanded", String(open));
  }
  if (open && isMobileViewport()) {
    setMobileSheet(null);
  }
  setTimeout(() => map && map.resize(), 220);
}

function setMobileSheet(sheet) {
  state.mobileSheet = state.mobileSheet === sheet ? null : sheet;
  const openCurve = state.mobileSheet === "curve";
  const openLegend = state.mobileSheet === "legend";
  if (el.curveCard) el.curveCard.classList.toggle("mobile-open", openCurve);
  if (el.legendSheet) el.legendSheet.classList.toggle("mobile-open", openLegend);
  if (el.btnToggleCurve) {
    el.btnToggleCurve.classList.toggle("active", openCurve);
    el.btnToggleCurve.setAttribute("aria-expanded", String(openCurve));
  }
  if (el.btnToggleLegend) {
    el.btnToggleLegend.classList.toggle("active", openLegend);
    el.btnToggleLegend.setAttribute("aria-expanded", String(openLegend));
  }
  if (state.mobileSheet && isMobileViewport()) {
    setSidebarOpen(false);
  }
  syncMobileDockHeight();
}

function scheduleRecompute(resetGenToEnd = true) {
  if (state.recomputeTimer) {
    clearTimeout(state.recomputeTimer);
  }
  const site = state.siteData?.sites?.[state.siteName];
  const delay = site && site.trees.id.length > 10000 ? 100 : 25;
  state.recomputeTimer = setTimeout(() => {
    state.recomputeTimer = null;
    recomputeAndRender(resetGenToEnd);
  }, delay);
}

function flushRecompute(resetGenToEnd = true) {
  if (state.recomputeTimer) {
    clearTimeout(state.recomputeTimer);
    state.recomputeTimer = null;
    recomputeAndRender(resetGenToEnd);
  }
}

// Per-site caches
const decodedGridsCache = new Map();
const rasterUrlCache = new Map();
const presentNlcdCache = new Map();
const hostLonLatCache = new Map(); // siteName -> { lons: Float64Array, lats: Float64Array }
const baseGeoJsonCache = new Map(); // siteName -> GeoJSON FeatureCollection

// MapLibre objects
let map;
let styleReady = false;
let knownCaseMarkers = [];
let activePopup = null;

const el = {};

function closeActivePopup() {
  if (activePopup) {
    activePopup.remove();
    activePopup = null;
  }
}

function formatSpecies(key) {
  return String(key)
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function riskColor(score) {
  if (score <= 0) return "#94a3b8";
  const clamped = Math.min(score, RISK_STOPS[RISK_STOPS.length - 1][0]);
  for (let i = 0; i < RISK_STOPS.length - 1; i++) {
    const [t0, c0] = RISK_STOPS[i];
    const [t1, c1] = RISK_STOPS[i + 1];
    if (clamped >= t0 && clamped <= t1) {
      const f = t1 === t0 ? 0 : (clamped - t0) / (t1 - t0);
      const r = Math.round(c0[0] + (c1[0] - c0[0]) * f);
      const g = Math.round(c0[1] + (c1[1] - c0[1]) * f);
      const b = Math.round(c0[2] + (c1[2] - c0[2]) * f);
      return `rgb(${r},${g},${b})`;
    }
  }
  return "#7f1d1d";
}

function generationColor(step) {
  if (step === 0) return "#9f1239";
  return GEN_PALETTE[Math.min(step - 1, GEN_PALETTE.length - 1)];
}

function rawSite() {
  return state.siteData.sites[state.siteName];
}

function currentKnownCases() {
  const site = rawSite();
  if (site.known_cases_by_pathogen && site.known_cases_by_pathogen[state.pathogenKey]) {
    return site.known_cases_by_pathogen[state.pathogenKey];
  }
  return site.known_cases ?? { id: [], x: [], y: [] };
}

function currentSite() {
  const site = rawSite();
  if (site.known_cases_by_pathogen) {
    return { ...site, known_cases: currentKnownCases() };
  }
  return site;
}

function basePathogen() {
  return state.siteData.pathogens[state.pathogenKey];
}

function effectivePathogenConfig() {
  const base = basePathogen();
  return {
    ...base,
    max_dispersal_distance_m: state.params.max_dispersal_distance_m,
    decay_rate: state.params.decay_rate,
    spread_step: {
      ...(base.spread_step ?? { step_label: "generation" }),
      promotion_threshold: state.params.promotion_threshold,
    },
  };
}

function effectiveWind() {
  if (!state.params.windEnabled) return null;
  const siteWind = currentSite().wind;
  if (state.params.windMode === "rose" && siteWind?.sector_frequencies) {
    return siteWind;
  }
  return {
    prevailing_direction_deg: state.params.prevailing_direction_deg,
    directionality_strength: state.params.directionality_strength,
  };
}

function getDecodedGrids(siteName) {
  if (!decodedGridsCache.has(siteName)) {
    decodedGridsCache.set(
      siteName,
      decodeSiteGrids(state.siteData.sites[siteName], state.siteData.grid_surfaces)
    );
  }
  return decodedGridsCache.get(siteName);
}

function getHostLonLats(siteName) {
  if (!hostLonLatCache.has(siteName)) {
    const site = state.siteData.sites[siteName];
    const xs = site.trees.x;
    const ys = site.trees.y;
    const n = xs.length;
    const lons = new Float64Array(n);
    const lats = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const [lon, lat] = localToLonLat(site.grid, xs[i], ys[i]);
      lons[i] = lon;
      lats[i] = lat;
    }
    hostLonLatCache.set(siteName, { lons, lats });
  }
  return hostLonLatCache.get(siteName);
}

function getBaseTreesGeoJson(siteName) {
  if (!baseGeoJsonCache.has(siteName)) {
    const site = state.siteData.sites[siteName];
    const { lons, lats } = getHostLonLats(siteName);
    const spArr = site.trees.species;
    const n = lons.length;
    const features = new Array(n);
    for (let i = 0; i < n; i++) {
      features[i] = {
        type: "Feature",
        geometry: { type: "Point", coordinates: [lons[i], lats[i]] },
        properties: { idx: i, sp: spArr[i], isAdded: false },
      };
    }
    baseGeoJsonCache.set(siteName, { type: "FeatureCollection", features });
  }
  return baseGeoJsonCache.get(siteName);
}

function getPresentNlcdCodes(siteName) {
  if (!presentNlcdCache.has(siteName)) {
    const grids = getDecodedGrids(siteName);
    const set = new Set();
    for (let i = 0; i < grids.nlcd.length; i++) {
      set.add(grids.nlcd[i]);
    }
    presentNlcdCache.set(siteName, set);
  }
  return presentNlcdCache.get(siteName);
}

async function ensureSiteLoaded(siteName) {
  if (state.siteData.sites[siteName]) {
    return;
  }
  const relPath = state.siteFiles[siteName] ?? (siteName === "site_eugene" ? "site_eugene.json" : null);
  if (!relPath) {
    throw new Error(`No data file registered for ${siteName}`);
  }
  const label = SITE_LABELS[siteName] ?? siteName;
  el.loadingOverlay.textContent = `Loading ${label}…`;
  el.loadingOverlay.classList.remove("hidden");
  try {
    const resp = await fetch(`./${relPath}`);
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} loading ${relPath}`);
    }
    state.siteData.sites[siteName] = await resp.json();
  } finally {
    el.loadingOverlay.classList.add("hidden");
  }
}

function buildAoiGeoJson(site) {
  const [nw, ne, se, sw] = siteImageCornersLonLat(site.grid);
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: {
          type: "LineString",
          coordinates: [nw, ne, se, sw, nw],
        },
        properties: {},
      },
    ],
  };
}

function buildRangeRingsGeoJson() {
  if (!state.showRangeRings || !state.siteData?.sites?.[state.siteName]) {
    return EMPTY_FC;
  }
  const site = currentSite();
  const maxDist = state.params.max_dispersal_distance_m;
  const ringCenters = [];

  if (state.includeKnownCases) {
    for (let k = 0; k < site.known_cases.id.length; k++) {
      ringCenters.push([site.known_cases.x[k], site.known_cases.y[k]]);
    }
  }

  const nExisting = site.trees.id.length;
  for (let i = 0; i < nExisting; i++) {
    if (state.initialInfectedIds.has(site.trees.id[i])) {
      ringCenters.push([site.trees.x[i], site.trees.y[i]]);
    }
  }
  for (const t of state.addedTrees) {
    if (state.initialInfectedIds.has(t.id)) {
      ringCenters.push([t.x, t.y]);
    }
  }

  const features = ringCenters.slice(0, 12).map(([x, y]) => ({
    type: "Feature",
    geometry: {
      type: "LineString",
      coordinates: utmCircleRingLonLat(site.grid, x, y, maxDist, 64),
    },
    properties: {},
  }));

  return { type: "FeatureCollection", features };
}

function buildActiveTreesGeoJson() {
  if (!state.lastRisk || !state.lastSim || !state.siteData?.sites?.[state.siteName]) {
    return EMPTY_FC;
  }

  const site = rawSite();
  const { lons, lats } = getHostLonLats(state.siteName);
  const nExisting = lons.length;
  const risk = state.lastRisk;
  const sim = state.lastSim;
  const isRiskView = state.viewMode === "risk";
  const curGen = state.currentGen;
  const threshold = state.params.promotion_threshold;
  const features = [];

  for (let i = 0; i < nExisting; i++) {
    if (sim.is_initial_case[i]) {
      features.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: [lons[i], lats[i]] },
        properties: { idx: i, isAdded: false, kind: "source" },
      });
      continue;
    }

    if (isRiskView) {
      const score = risk.risk_score[i];
      if (score > 0) {
        const over = score >= threshold;
        features.push({
          type: "Feature",
          geometry: { type: "Point", coordinates: [lons[i], lats[i]] },
          properties: {
            idx: i,
            isAdded: false,
            kind: "highlight",
            color: riskColor(score),
            stroke: over ? "#0f172a" : "#7c2d12",
            radius: over ? 5.0 : 3.8,
            strokeWidth: over ? 1.1 : 0.6,
          },
        });
      }
    } else {
      const step = sim.infected_at_step[i];
      if (step !== null && step <= curGen) {
        const isFront = step === curGen;
        features.push({
          type: "Feature",
          geometry: { type: "Point", coordinates: [lons[i], lats[i]] },
          properties: {
            idx: i,
            isAdded: false,
            kind: "highlight",
            color: generationColor(step),
            stroke: "#0f172a",
            radius: isFront ? 5.6 : 4.6,
            strokeWidth: isFront ? 1.4 : 0.85,
          },
        });
      }
    }
  }

  for (let a = 0; a < state.addedTrees.length; a++) {
    const tree = state.addedTrees[a];
    const idx = nExisting + a;
    const [lon, lat] = localToLonLat(site.grid, tree.x, tree.y);

    let fill = "#0f766e";
    if (sim.is_initial_case[idx]) {
      fill = "#9f1239";
    } else if (isRiskView) {
      fill = risk.risk_score[idx] > 0 ? riskColor(risk.risk_score[idx]) : "#64748b";
    } else {
      const step = sim.infected_at_step[idx];
      fill = step !== null && step <= curGen ? generationColor(step) : "#64748b";
    }

    features.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: [lon, lat] },
      properties: {
        idx,
        isAdded: true,
        kind: "added",
        color: fill,
      },
    });
  }

  return { type: "FeatureCollection", features };
}

function getSusceptibleSpeciesIndices() {
  const hostSusc = basePathogen().host_susceptibility ?? {};
  const indices = [];
  for (let i = 0; i < state.siteData.species.length; i++) {
    const sp = state.siteData.species[i];
    if ((hostSusc[sp] ?? 0) > 0) {
      indices.push(i);
    }
  }
  return indices;
}

function ensureCustomLayers() {
  if (!map || !styleReady) return;

  if (!map.getSource("aoi-box")) {
    map.addSource("aoi-box", { type: "geojson", data: EMPTY_FC });
    map.addLayer({
      id: "aoi-box-layer",
      type: "line",
      source: "aoi-box",
      paint: {
        "line-color": "#334155",
        "line-width": 1.5,
        "line-dasharray": [4, 3],
      },
    });
  }

  if (!map.getSource("range-rings")) {
    map.addSource("range-rings", { type: "geojson", data: EMPTY_FC });
    map.addLayer({
      id: "range-rings-layer",
      type: "line",
      source: "range-rings",
      paint: {
        "line-color": "#0f766e",
        "line-width": 1.3,
        "line-opacity": 0.6,
        "line-dasharray": [3, 3],
      },
    });
  }

  if (!map.getSource("trees-base")) {
    map.addSource("trees-base", { type: "geojson", data: EMPTY_FC });
    map.addLayer({
      id: "trees-base-nonhost",
      type: "circle",
      source: "trees-base",
      paint: {
        "circle-color": "#94a3b8",
        "circle-opacity": 0.24,
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 1.4, 13, 1.7, 15, 2.1, 17, 2.7],
      },
    });
    map.addLayer({
      id: "trees-base-susceptible",
      type: "circle",
      source: "trees-base",
      paint: {
        "circle-color": "#475569",
        "circle-opacity": 0.44,
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 1.8, 13, 2.2, 15, 2.8, 17, 3.6],
      },
    });
  }

  if (!map.getSource("trees-active")) {
    map.addSource("trees-active", { type: "geojson", data: EMPTY_FC });
    map.addLayer({
      id: "trees-active-highlight",
      type: "circle",
      source: "trees-active",
      filter: ["==", ["get", "kind"], "highlight"],
      paint: {
        "circle-color": ["get", "color"],
        "circle-opacity": 0.92,
        "circle-stroke-color": ["get", "stroke"],
        "circle-stroke-width": ["get", "strokeWidth"],
        "circle-radius": [
          "interpolate",
          ["linear"],
          ["zoom"],
          11,
          ["*", ["get", "radius"], 0.65],
          13,
          ["*", ["get", "radius"], 0.82],
          15,
          ["get", "radius"],
          17,
          ["*", ["get", "radius"], 1.25],
        ],
      },
    });
    map.addLayer({
      id: "trees-active-sources",
      type: "circle",
      source: "trees-active",
      filter: ["==", ["get", "kind"], "source"],
      paint: {
        "circle-color": "#9f1239",
        "circle-opacity": 0.96,
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 2.0,
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 5.2, 13, 5.6, 15, 6.2, 17, 7.6],
      },
    });
    map.addLayer({
      id: "trees-active-added",
      type: "circle",
      source: "trees-active",
      filter: ["==", ["get", "kind"], "added"],
      paint: {
        "circle-color": ["get", "color"],
        "circle-opacity": 0.95,
        "circle-stroke-color": "#06b6d4",
        "circle-stroke-width": 2.4,
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 5.2, 13, 5.6, 15, 6.2, 17, 7.5],
      },
    });
  }
}

function updateBaseTreeFiltersAndStyle() {
  if (!map || !styleReady || !map.getLayer("trees-base-susceptible") || !state.siteData) return;
  const suscIndices = getSusceptibleSpeciesIndices();
  const isSuscExpr = ["in", ["get", "sp"], ["literal", suscIndices]];
  map.setFilter("trees-base-susceptible", isSuscExpr);
  map.setFilter("trees-base-nonhost", ["!", isSuscExpr]);
  map.setPaintProperty(
    "trees-base-susceptible",
    "circle-color",
    state.viewMode === "risk" ? "#64748b" : "#475569"
  );
  map.setPaintProperty(
    "trees-base-susceptible",
    "circle-opacity",
    state.viewMode === "risk" ? 0.42 : 0.44
  );
}

function updateActiveTreesSource() {
  if (!map || !styleReady) return;
  const src = map.getSource("trees-active");
  if (src) {
    src.setData(buildActiveTreesGeoJson());
  }
}

function syncAllMapLayers() {
  if (!map || !styleReady || !state.siteData?.sites?.[state.siteName]) return;
  ensureCustomLayers();

  const site = rawSite();
  map.getSource("aoi-box").setData(buildAoiGeoJson(site));
  map.getSource("trees-base").setData(getBaseTreesGeoJson(state.siteName));
  updateBaseTreeFiltersAndStyle();
  updateActiveTreesSource();
  renderRangeRings();
  updateRasterOverlay();
}

function showHint(message, timeoutMs = 0) {
  clearTimeout(showHint._timer);
  if (!message) {
    el.floatingHint.classList.add("hidden");
    return;
  }
  el.floatingHint.textContent = message;
  el.floatingHint.classList.remove("hidden");
  if (timeoutMs > 0) {
    showHint._timer = setTimeout(() => {
      updateModeHint();
    }, timeoutMs);
  }
}

function updateModeHint() {
  const verb = isCoarsePointer() ? "tap" : "click";
  if (state.clickMode === "infect") {
    showHint(`Infect mode: ${verb} any tree to toggle it as an initial infection source`);
  } else if (state.clickMode === "add") {
    const sp = formatSpecies(el.selectAddSpecies.value);
    showHint(`Add Tree mode: ${verb} inside the dashed site boundary to place a session-only ${sp}`);
  } else {
    showHint("");
  }
}

function stopPlayback() {
  if (state.playTimer) {
    clearInterval(state.playTimer);
    state.playTimer = null;
  }
  state.playing = false;
  el.btnPlay.textContent = "Play";
  if (el.btnMobilePlay) {
    el.btnMobilePlay.textContent = "Play";
  }
}

function loadDefaultParamsForCurrentSelection() {
  const site = currentSite();
  const pathogen = basePathogen();

  state.params.promotion_threshold =
    pathogen.spread_step?.promotion_threshold ?? EAB_DEFAULT_THRESHOLD;
  state.params.max_dispersal_distance_m = pathogen.max_dispersal_distance_m;
  state.params.decay_rate = pathogen.decay_rate;
  state.params.windEnabled = true;
  state.params.windMode = site.wind?.sector_frequencies ? "rose" : "manual";
  state.params.prevailing_direction_deg = site.wind.prevailing_direction_deg;
  state.params.directionality_strength = site.wind.directionality_strength;

  const maxSliderCeiling = Math.max(1000, pathogen.max_dispersal_distance_m);
  el.sliderMaxDist.max = String(maxSliderCeiling);
  el.sliderMaxDist.step = maxSliderCeiling > 1000 ? "10" : "5";

  syncParamControlsFromState();
}

function syncParamControlsFromState() {
  const pathogen = basePathogen();
  const isWindMode = WIND_MODES.has(pathogen.transmission_mode);

  el.sliderThreshold.value = String(state.params.promotion_threshold);
  el.valThreshold.textContent = state.params.promotion_threshold.toFixed(3);
  el.eabThresholdNote.classList.toggle("hidden", Boolean(pathogen.spread_step));

  el.sliderMaxDist.value = String(state.params.max_dispersal_distance_m);
  el.valMaxDist.textContent = `${Math.round(state.params.max_dispersal_distance_m)} m`;

  el.sliderDecay.value = String(state.params.decay_rate);
  el.valDecay.textContent = state.params.decay_rate.toFixed(4);

  el.chkWindEnabled.checked = state.params.windEnabled;
  el.sliderWindDir.value = String(Math.round(state.params.prevailing_direction_deg));
  el.valWindDir.textContent = `${Math.round(state.params.prevailing_direction_deg)}°`;
  el.sliderWindStrength.value = String(state.params.directionality_strength);
  el.valWindStrength.textContent = state.params.directionality_strength.toFixed(2);

  el.modePill.textContent = pathogen.transmission_mode;
  if (!isWindMode) {
    el.windModeBadge.textContent = "Not applied (soil)";
    el.windModeBadge.className = "pill pill-warn";
    el.windControls.classList.add("wind-controls-disabled");
  } else if (!state.params.windEnabled) {
    el.windModeBadge.textContent = "Disabled";
    el.windModeBadge.className = "pill";
    el.windControls.classList.add("wind-controls-disabled");
  } else {
    el.windModeBadge.textContent = "Applied";
    el.windModeBadge.className = "pill pill-accent";
    el.windControls.classList.remove("wind-controls-disabled");
  }

  const w = currentSite().wind;
  const hasRose = Boolean(w?.sector_frequencies && w.sector_frequencies.length === 36);
  const usingRose = state.params.windMode === "rose" && hasRose;

  if (el.btnWindRose) {
    el.btnWindRose.classList.toggle("active", usingRose);
    el.btnWindRose.disabled = !hasRose;
  }
  if (el.btnWindManual) {
    el.btnWindManual.classList.toggle("active", !usingRose);
  }
  if (el.windManualSliders) {
    el.windManualSliders.classList.toggle("hidden", usingRose);
  }

  if (usingRose && el.windRoseGroup) {
    const freqs = w.sector_frequencies;
    let maxF = 0;
    for (let i = 0; i < 36; i++) {
      if (freqs[i] > maxF) maxF = freqs[i];
    }
    const pts = [];
    for (let s = 0; s < 36; s++) {
      const downwindRad = (((s * 10 + 180) % 360) * Math.PI) / 180;
      const r = maxF > 0 ? 3 + (freqs[s] / maxF) * 12.5 : 3;
      const x = 20 + r * Math.sin(downwindRad);
      const y = 20 - r * Math.cos(downwindRad);
      pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    }
    el.windRoseGroup.innerHTML =
      `<polygon points="${pts.join(" ")}" fill="rgba(15, 118, 110, 0.35)" stroke="#0f766e" stroke-width="1.2" />` +
      `<circle cx="20" cy="20" r="1.8" fill="#0f766e" />`;
    el.windRoseGroup.style.display = "";
    el.windArrowGroup.style.display = "none";
    el.windStationInfo.innerHTML =
      `<strong>${w.station_name ?? w.station_id ?? "Wind"}</strong><br>` +
      `36-sector downwind rose · ${w.calm_percent ?? "—"}% calm`;
  } else {
    if (el.windRoseGroup) {
      el.windRoseGroup.style.display = "none";
    }
    el.windArrowGroup.style.display = "";
    const downwind = (state.params.prevailing_direction_deg + 180) % 360;
    el.windArrowGroup.setAttribute("transform", `rotate(${downwind} 20 20)`);
    el.windStationInfo.innerHTML =
      `<strong>${w.station_name ?? w.station_id ?? "Wind"}</strong><br>` +
      `Manual downwind (${Math.round(downwind)}°) · ${w.calm_percent ?? "—"}% calm`;
  }
}

function getBasemapStyle(key) {
  return BASEMAPS[key] ?? BASEMAPS.ofm_positron;
}

function setBasemap(key) {
  state.basemapKey = key;
  if (!map) return;
  styleReady = false;
  map.setStyle(getBasemapStyle(key));
}

function removeRasterOverlay() {
  if (!map || !styleReady) return;
  if (map.getLayer("site-raster-layer")) {
    map.removeLayer("site-raster-layer");
  }
  if (map.getSource("site-raster")) {
    map.removeSource("site-raster");
  }
}

function updateRasterOverlay() {
  const key = state.overlayKey;
  el.overlayOpacityField.classList.toggle("hidden", key === "none");
  el.valOpacity.textContent = `${Math.round(state.overlayOpacity * 100)}%`;

  if (!map || !styleReady || !state.siteData?.sites?.[state.siteName]) {
    if (state.siteData) renderLegend();
    return;
  }

  removeRasterOverlay();

  if (key === "none") {
    renderLegend();
    return;
  }

  const site = rawSite();
  const isPerPathogenLc = key === "land_cover" && Boolean(basePathogen().land_cover_scores);
  const cacheKey = isPerPathogenLc
    ? `${state.siteName}:${key}:${state.pathogenKey}`
    : `${state.siteName}:${key}`;
  let dataUrl = rasterUrlCache.get(cacheKey);
  if (!dataUrl) {
    const grids = getDecodedGrids(state.siteName);
    const gridData =
      isPerPathogenLc && grids.nlcd
        ? scoreNlcdGrid(grids.nlcd, basePathogen().land_cover_scores)
        : grids[key];
    dataUrl = renderGridToDataUrl(key, gridData, site.grid.n_rows, site.grid.n_cols);
    rasterUrlCache.set(cacheKey, dataUrl);
  }

  const coordinates = siteImageCornersLonLat(site.grid);
  map.addSource("site-raster", {
    type: "image",
    url: dataUrl,
    coordinates,
  });

  const beforeId = map.getLayer("aoi-box-layer") ? "aoi-box-layer" : undefined;
  map.addLayer(
    {
      id: "site-raster-layer",
      type: "raster",
      source: "site-raster",
      paint: {
        "raster-opacity": state.overlayOpacity,
        "raster-resampling": "nearest",
        "raster-fade-duration": 0,
      },
    },
    beforeId
  );

  renderLegend();
}

function rebuildSiteLayers() {
  stopPlayback();
  closeActivePopup();

  const site = currentSite();
  const bounds = siteBoundsLonLat(site.grid);
  const fitPad = isMobileViewport()
    ? { top: 24, right: 20, bottom: 130, left: 20 }
    : { top: 28, right: 24, bottom: 28, left: 24 };
  map.fitBounds(bounds, { padding: fitPad, duration: 350 });

  const wKm = ((site.grid.n_cols * site.grid.resolution_m) / 1000).toFixed(1).replace(/\.0$/, "");
  const hKm = ((site.grid.n_rows * site.grid.resolution_m) / 1000).toFixed(1).replace(/\.0$/, "");
  el.siteMetaBadge.textContent =
    `${site.trees.id.length.toLocaleString()} host trees · ${wKm}×${hKm} km · ${site.grid.resolution_m} m grid`;

  // Precompute lon/lats and base GeoJSON once per site
  getBaseTreesGeoJson(state.siteName);

  if (styleReady) {
    ensureCustomLayers();
    map.getSource("aoi-box").setData(buildAoiGeoJson(rawSite()));
    map.getSource("trees-base").setData(getBaseTreesGeoJson(state.siteName));
  }

  renderKnownCaseMarkers();
  renderAddedTreeSidebarList();
  recomputeAndRender(true);
  updateRasterOverlay();
}

function renderKnownCaseMarkers() {
  for (const m of knownCaseMarkers) {
    m.remove();
  }
  knownCaseMarkers = [];

  const site = currentSite();
  const kc = site.known_cases;
  for (let k = 0; k < kc.id.length; k++) {
    const [lon, lat] = localToLonLat(site.grid, kc.x[k], kc.y[k]);
    const wrapper = document.createElement("div");
    wrapper.className = "known-case-icon";
    wrapper.style.width = "16px";
    wrapper.style.height = "16px";
    wrapper.style.cursor = "pointer";
    wrapper.innerHTML = `<div class="known-case-diamond ${state.includeKnownCases ? "" : "inactive"}"></div>`;

    const popupHtml = `
      <div class="tree-popup">
        <div class="tree-popup-header">
          <span class="tree-popup-id">${kc.id[k]}</span>
          <span class="pill ${state.includeKnownCases ? "pill-accent" : ""}">
            ${state.includeKnownCases ? "Active Known Case" : "Muted Known Case"}
          </span>
        </div>
        <dl class="tree-popup-grid">
          <dt>Local X / Y</dt><dd>${kc.x[k].toFixed(1)} m, ${kc.y[k].toFixed(1)} m</dd>
          <dt>Role</dt><dd>Initial source point</dd>
        </dl>
      </div>
    `;

    wrapper.addEventListener("click", (ev) => {
      ev.stopPropagation();
      closeActivePopup();
      if (isMobileViewport()) {
        setMobileSheet(null);
      }
      activePopup = new maplibregl.Popup({ maxWidth: "260px", offset: 10 })
        .setLngLat([lon, lat])
        .setHTML(popupHtml)
        .addTo(map);
    });

    const marker = new maplibregl.Marker({ element: wrapper, anchor: "center" })
      .setLngLat([lon, lat])
      .addTo(map);
    knownCaseMarkers.push(marker);
  }
}

function renderAddedTreeSidebarList() {
  const count = state.addedTrees.length;
  el.addedTreeCount.textContent = String(count);
  el.addedTreesWrap.classList.toggle("hidden", count === 0);
  if (count === 0) {
    el.addedTreeList.innerHTML = "";
    return;
  }

  el.addedTreeList.innerHTML = state.addedTrees
    .map((t) => {
      const isInf = state.initialInfectedIds.has(t.id);
      const dbh = t.dbh_in != null ? `${t.dbh_in}"` : "—";
      return `<div class="added-tree-item">
        <span><strong>${t.id}</strong> · ${formatSpecies(t.species)} (${dbh})${isInf ? " · <em>source</em>" : ""}</span>
        <button type="button" data-delete-added="${t.id}" title="Remove tree">&times;</button>
      </div>`;
    })
    .join("");
}

function renderRangeRings() {
  if (!map || !styleReady) return;
  const src = map.getSource("range-rings");
  if (src) {
    src.setData(buildRangeRingsGeoJson());
  }
}

function recomputeAndRender(resetGenToEnd = false) {
  const site = currentSite();
  const config = effectivePathogenConfig();
  const wind = effectiveWind();
  const needsGrids = !site.trees.surfaces || state.addedTrees.length > 0;
  const decodedGrids = needsGrids ? getDecodedGrids(state.siteName) : null;

  const opts = {
    wind,
    includeKnownCases: state.includeKnownCases,
    initialInfectedIds: state.initialInfectedIds,
    addedTrees: state.addedTrees,
    decodedGrids,
    promotionThreshold: state.params.promotion_threshold,
  };

  state.lastRisk = computeRisk(site, config, state.siteData.species, opts);
  state.lastSim = simulateSpread(site, config, state.siteData.species, opts);

  const maxGen = state.lastSim.summary.generations_with_spread;
  el.sliderGen.max = String(maxGen);
  if (resetGenToEnd || state.currentGen > maxGen) {
    state.currentGen = maxGen;
  }
  el.sliderGen.value = String(state.currentGen);
  if (el.sliderMobileGen) {
    el.sliderMobileGen.max = String(maxGen);
    el.sliderMobileGen.value = String(state.currentGen);
  }
  if (el.mobileScrubberRow) {
    el.mobileScrubberRow.classList.toggle("hidden", state.viewMode !== "spread" || maxGen === 0);
  }

  updateSourceCountPill();
  updateScrubberText();
  updateBaseTreeFiltersAndStyle();
  updateActiveTreesSource();
  renderRangeRings();
  renderSummaryAndCurve();
  renderLegend();
  syncMobileDockHeight();
}

function updateSourceCountPill() {
  const n = state.lastSim ? state.lastSim.summary.n_initial_cases : 0;
  el.sourceCountPill.textContent = `${n} source${n === 1 ? "" : "s"}`;
}

function updateScrubberText() {
  const sim = state.lastSim;
  if (!sim) return;
  const maxGen = sim.summary.generations_with_spread;
  el.genStatusLabel.textContent = `Gen ${state.currentGen} / ${maxGen}`;
  if (el.mobileGenBadge) {
    const shownInfected =
      state.currentGen === 0
        ? 0
        : (sim.log[state.currentGen - 1]?.cumulative_infected ?? sim.summary.n_initial_cases) -
          sim.summary.n_initial_cases;
    el.mobileGenBadge.textContent = `Gen ${state.currentGen}/${maxGen} · +${Math.max(0, shownInfected)}`;
  }

  if (sim.summary.n_initial_cases === 0) {
    el.genDetailText.textContent = "No active sources. Enable known cases or click a tree to infect.";
  } else if (maxGen === 0) {
    el.genDetailText.textContent = "No spread beyond initial sources under current parameters.";
  } else if (state.currentGen === 0) {
    el.genDetailText.textContent = `Step 0: ${sim.summary.n_initial_cases} initial source(s) only.`;
  } else {
    const entry = sim.log[state.currentGen - 1];
    el.genDetailText.textContent = entry
      ? `Gen ${entry.step}: +${entry.n_new} newly infected (cumulative ${entry.cumulative_infected}).`
      : "";
  }
}

function getTreeInfo(idx, isAdded) {
  const site = rawSite();
  const lcScores = basePathogen().land_cover_scores;
  if (!isAdded) {
    const t = site.trees;
    let surfaces;
    let surfaceSource;
    if (t.surfaces) {
      surfaces = {};
      for (const sName of state.siteData.tree_surfaces) {
        surfaces[sName] = t.surfaces[sName][idx];
      }
      surfaceSource = "presampled";
    } else {
      const grids = getDecodedGrids(state.siteName);
      surfaces = sampleSurfacesAtPoint(grids, site.grid, t.x[idx], t.y[idx], state.siteData.tree_surfaces);
      surfaceSource = `${site.grid.resolution_m} m grid`;
    }
    if (lcScores) {
      const grids = getDecodedGrids(state.siteName);
      if (grids.nlcd) {
        surfaces.land_cover = scoreNlcdCode(
          sampleGridAtPoint(grids.nlcd, site.grid, t.x[idx], t.y[idx]),
          lcScores
        );
      }
    }
    return {
      id: t.id[idx],
      x: t.x[idx],
      y: t.y[idx],
      species: state.siteData.species[t.species[idx]],
      dbh_in: t.dbh_in[idx],
      surfaces,
      surfaceSource,
    };
  }
  const tree = state.addedTrees[idx - site.trees.id.length];
  const grids = getDecodedGrids(state.siteName);
  const surfaces = sampleSurfacesAtPoint(grids, site.grid, tree.x, tree.y, state.siteData.tree_surfaces);
  if (lcScores && grids.nlcd) {
    surfaces.land_cover = scoreNlcdCode(
      sampleGridAtPoint(grids.nlcd, site.grid, tree.x, tree.y),
      lcScores
    );
  }
  return {
    id: tree.id,
    x: tree.x,
    y: tree.y,
    species: tree.species,
    dbh_in: tree.dbh_in,
    surfaces,
    surfaceSource: `${site.grid.resolution_m} m grid`,
  };
}

function toggleTreeInfection(treeId) {
  if (state.initialInfectedIds.has(treeId)) {
    state.initialInfectedIds.delete(treeId);
  } else {
    state.initialInfectedIds.add(treeId);
  }
  renderAddedTreeSidebarList();
  recomputeAndRender(true);
}

function deleteAddedTree(treeId) {
  state.addedTrees = state.addedTrees.filter((t) => t.id !== treeId);
  state.initialInfectedIds.delete(treeId);
  closeActivePopup();
  renderAddedTreeSidebarList();
  recomputeAndRender(true);
}

function openTreePopup(idx, isAdded, lon, lat) {
  closeActivePopup();
  const info = getTreeInfo(idx, isAdded);
  const risk = state.lastRisk;
  const sim = state.lastSim;
  const isInitial = sim.is_initial_case[idx];
  const infStep = sim.infected_at_step[idx];
  const susc = risk.susceptibility[idx];
  const score = risk.risk_score[idx];

  let statusLabel = "Susceptible host";
  if (isInitial) statusLabel = "Initial source (gen 0)";
  else if (infStep !== null) statusLabel = `Infected at gen ${infStep}`;
  else if (susc <= 0) statusLabel = "Non-host for pathogen";

  const surfaceCells = [
    ["LC", info.surfaces.land_cover],
    ["Soil", info.surfaces.soil],
    ["Terr", info.surfaces.terrain],
    ["TWI", info.surfaces.wetness],
    ["TPI", info.surfaces.exposure],
  ]
    .map(([lbl, v]) => `<div><span>${lbl}</span>${v != null ? v.toFixed(2) : "—"}</div>`)
    .join("");

  const container = document.createElement("div");
  container.className = "tree-popup";
  container.innerHTML = `
    <div class="tree-popup-header">
      <span class="tree-popup-id">${info.id}</span>
      <span class="pill ${isAdded ? "pill-accent" : ""}">${isAdded ? "Session-only tree" : formatSpecies(info.species)}</span>
    </div>
    <dl class="tree-popup-grid">
      <dt>Species</dt><dd>${formatSpecies(info.species)}</dd>
      <dt>DBH</dt><dd>${info.dbh_in != null ? `${info.dbh_in} in` : "—"}</dd>
      <dt>Status</dt><dd>${statusLabel}</dd>
      <dt>Single-step risk</dt><dd>${score.toFixed(4)}</dd>
      <dt>Dispersal / Env</dt><dd>${risk.dispersal_score[idx].toFixed(3)} / ${risk.environmental_match[idx].toFixed(3)}</dd>
      <dt>Susceptibility</dt><dd>${susc.toFixed(2)}</dd>
    </dl>
    <div class="tree-popup-surfaces" title="Scored surfaces (${info.surfaceSource})">${surfaceCells}</div>
    <div class="tree-popup-actions">
      <button type="button" class="btn ${isInitial ? "btn-danger" : "btn-primary"} btn-sm" data-action="toggle-infect">
        ${isInitial ? "Remove as source" : "Infect as source"}
      </button>
      ${isAdded ? '<button type="button" class="btn btn-danger btn-sm" data-action="delete-added">Delete</button>' : ""}
    </div>
  `;

  container.querySelector('[data-action="toggle-infect"]').addEventListener("click", () => {
    toggleTreeInfection(info.id);
    closeActivePopup();
  });
  const delBtn = container.querySelector('[data-action="delete-added"]');
  if (delBtn) {
    delBtn.addEventListener("click", () => deleteAddedTree(info.id));
  }

  if (isMobileViewport()) {
    setMobileSheet(null);
  }
  const maxWidth = Math.min(270, Math.max(200, window.innerWidth - 48));
  activePopup = new maplibregl.Popup({ maxWidth: `${maxWidth}px`, offset: 10 })
    .setLngLat([lon, lat])
    .setDOMContent(container)
    .addTo(map);
}

function findHitTreeAtPoint(point) {
  if (!map || !styleReady) return null;
  const presentLayers = TREE_HIT_LAYERS.filter((id) => map.getLayer(id));
  if (presentLayers.length === 0) return null;

  const pad = isCoarsePointer() ? 22 : 10;
  const bbox = [
    [point.x - pad, point.y - pad],
    [point.x + pad, point.y + pad],
  ];
  const features = map.queryRenderedFeatures(bbox, { layers: presentLayers });
  if (!features || features.length === 0) return null;

  // Prefer higher-priority layers (added > sources > highlight > susceptible > nonhost),
  // breaking ties by screen-space distance to click point.
  const layerRank = new Map(TREE_HIT_LAYERS.map((id, rank) => [id, rank]));
  let bestFeature = null;
  let bestRank = Infinity;
  let bestDist2 = Infinity;

  for (let i = 0; i < features.length; i++) {
    const f = features[i];
    const rank = layerRank.get(f.layer.id) ?? 99;
    const coords = f.geometry.coordinates;
    const screenPt = map.project(coords);
    const dx = screenPt.x - point.x;
    const dy = screenPt.y - point.y;
    const d2 = dx * dx + dy * dy;

    if (rank < bestRank || (rank === bestRank && d2 < bestDist2)) {
      bestRank = rank;
      bestDist2 = d2;
      bestFeature = f;
    }
  }

  if (!bestFeature) return null;
  const [lon, lat] = bestFeature.geometry.coordinates;
  return {
    idx: Number(bestFeature.properties.idx),
    isAdded: Boolean(bestFeature.properties.isAdded),
    lon,
    lat,
  };
}

function handleMapClick(ev) {
  if (state.clickMode === "add") {
    const site = rawSite();
    const [x, y] = latLonToLocal(site.grid, ev.lngLat.lat, ev.lngLat.lng);
    const widthM = site.grid.n_cols * site.grid.resolution_m;
    const heightM = site.grid.n_rows * site.grid.resolution_m;

    if (x < 0 || x > widthM || y < 0 || y > heightM) {
      showHint("Click inside the dashed site boundary to add a tree.", 2400);
      return;
    }

    const id = `USER_${state.nextAddedId++}`;
    const species = el.selectAddSpecies.value;
    const rawDbh = parseFloat(el.inputAddDbh.value);
    const dbh_in = Number.isFinite(rawDbh) && rawDbh > 0 ? Math.round(rawDbh * 10) / 10 : null;

    state.addedTrees.push({
      id,
      x: Math.round(x * 1e6) / 1e6,
      y: Math.round(y * 1e6) / 1e6,
      species,
      dbh_in,
    });

    if (el.chkAddInfected.checked) {
      state.initialInfectedIds.add(id);
    }

    renderAddedTreeSidebarList();
    recomputeAndRender(true);
    return;
  }

  const hit = findHitTreeAtPoint(ev.point);
  if (!hit) return;

  if (state.clickMode === "infect") {
    const info = getTreeInfo(hit.idx, hit.isAdded);
    toggleTreeInfection(info.id);
  } else {
    openTreePopup(hit.idx, hit.isAdded, hit.lon, hit.lat);
  }
}

function renderSummaryAndCurve() {
  const sim = state.lastSim;
  if (!sim) return;
  const s = sim.summary;

  el.kpiInitial.textContent = String(s.n_initial_cases);
  el.kpiNew.textContent = `+${s.n_newly_infected}`;
  el.kpiTotal.textContent = String(s.n_cumulative_infected);
  el.kpiGens.textContent = String(s.generations_with_spread);

  const points = [{ step: 0, cum: s.n_initial_cases, nNew: 0 }];
  for (const entry of sim.log) {
    points.push({ step: entry.step, cum: entry.cumulative_infected, nNew: entry.n_new });
  }

  const W = 320;
  const H = 112;
  const padL = 38;
  const padR = 12;
  const padT = 12;
  const padB = 22;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const maxStep = Math.max(points[points.length - 1].step, 1);
  const maxCum = Math.max(...points.map((p) => p.cum), 1);

  const sx = (step) => padL + (step / maxStep) * plotW;
  const sy = (cum) => padT + plotH - (cum / maxCum) * plotH;

  let svg = "";
  for (const frac of [0, 0.5, 1]) {
    const val = Math.round(maxCum * frac);
    const y = sy(maxCum * frac);
    svg += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="#e2e8f0" stroke-width="1" />`;
    svg += `<text x="${padL - 5}" y="${y + 3}" text-anchor="end" font-size="9.5" fill="#64748b">${val}</text>`;
  }

  const tickStep = maxStep <= 6 ? 1 : Math.ceil(maxStep / 6);
  for (let st = 0; st <= maxStep; st += tickStep) {
    const x = sx(st);
    svg += `<text x="${x}" y="${H - 6}" text-anchor="middle" font-size="9.5" fill="#64748b">${st}</text>`;
  }
  svg += `<text x="${W - padR}" y="${H - 6}" text-anchor="end" font-size="9" fill="#94a3b8">gen</text>`;

  if (state.viewMode === "spread" && state.currentGen <= maxStep) {
    const gx = sx(state.currentGen);
    svg += `<line x1="${gx}" y1="${padT}" x2="${gx}" y2="${padT + plotH}" stroke="#0f766e" stroke-width="1.5" stroke-dasharray="3 2" />`;
  }

  const polyPts = points.map((p) => `${sx(p.step).toFixed(1)},${sy(p.cum).toFixed(1)}`).join(" ");
  const areaPts = `${sx(0).toFixed(1)},${(padT + plotH).toFixed(1)} ${polyPts} ${sx(points[points.length - 1].step).toFixed(1)},${(padT + plotH).toFixed(1)}`;
  svg += `<polygon points="${areaPts}" fill="rgba(15, 118, 110, 0.12)" />`;
  svg += `<polyline points="${polyPts}" fill="none" stroke="#0f766e" stroke-width="2" stroke-linejoin="round" />`;

  for (const p of points) {
    const cx = sx(p.step);
    const cy = sy(p.cum);
    const isCurrent = state.viewMode === "spread" && p.step === state.currentGen;
    const fill = isCurrent ? "#dc2626" : "#0f766e";
    svg += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${isCurrent ? 4 : 2.8}" fill="${fill}" stroke="#ffffff" stroke-width="1"><title>Gen ${p.step}: ${p.cum} cumulative (+${p.nNew})</title></circle>`;
  }

  el.epidemicSvg.innerHTML = svg;
}

function renderLegend() {
  const blocks = [];

  if (state.viewMode === "risk") {
    const grad = RISK_STOPS.map(
      ([v, [r, g, b]]) => `rgb(${r},${g},${b}) ${Math.round((v / 0.5) * 100)}%`
    ).join(", ");
    blocks.push(`
      <div class="legend-block">
        <div class="legend-title">Single-step risk</div>
        <div class="legend-gradient-bar" style="background: linear-gradient(to right, ${grad})"></div>
        <div class="legend-gradient-labels"><span>0.01</span><span>0.15</span><span>0.50+</span></div>
        <div class="legend-row"><span class="legend-diamond"></span>Known case source</div>
        <div class="legend-row"><span class="legend-dot" style="background:#9f1239;border-color:#fff;box-shadow:0 0 0 1px #9f1239"></span>Clicked source tree</div>
        <div class="legend-row"><span class="legend-dot" style="background:#94a3b8"></span>Zero-risk host</div>
        <div class="legend-row"><span class="legend-dot" style="background:#cbd5e1"></span>Non-host</div>
      </div>
    `);
  } else {
    const maxGen = state.lastSim ? state.lastSim.summary.generations_with_spread : 0;
    const genRows = [];
    const shownGens = Math.min(maxGen, GEN_PALETTE.length);
    for (let g = 1; g <= shownGens; g++) {
      const label = g === GEN_PALETTE.length && maxGen > GEN_PALETTE.length ? `Gen ${g}+` : `Gen ${g}`;
      genRows.push(
        `<div class="legend-row"><span class="legend-dot" style="background:${generationColor(g)}"></span>${label}</div>`
      );
    }
    blocks.push(`
      <div class="legend-block">
        <div class="legend-title">Spread generation</div>
        <div class="legend-row"><span class="legend-diamond"></span>Known case (gen 0)</div>
        <div class="legend-row"><span class="legend-dot" style="background:#9f1239;border-color:#fff;box-shadow:0 0 0 1px #9f1239"></span>Clicked source (gen 0)</div>
        ${genRows.join("")}
        <div class="legend-row"><span class="legend-dot" style="background:#64748b"></span>Susceptible host</div>
        <div class="legend-row"><span class="legend-dot" style="background:#cbd5e1"></span>Non-host</div>
        ${state.addedTrees.length > 0 ? '<div class="legend-row"><span class="legend-dot" style="background:#0f766e;border:2px solid #06b6d4"></span>Session-only added tree</div>' : ""}
      </div>
    `);
  }

  const rasterLegend = getRasterLegend(
    state.overlayKey,
    state.siteData.nlcd_legend,
    state.overlayKey === "nlcd" ? getPresentNlcdCodes(state.siteName) : null,
    basePathogen().land_cover_scores ?? null
  );
  if (rasterLegend) {
    if (rasterLegend.type === "gradient") {
      blocks.push(`
        <div class="legend-block">
          <div class="legend-title">${rasterLegend.label}</div>
          <div class="legend-gradient-bar" style="background:${rasterLegend.cssGradient}"></div>
          <div class="legend-gradient-labels"><span>${rasterLegend.lowLabel}</span><span>${rasterLegend.highLabel}</span></div>
        </div>
      `);
    } else {
      const items = rasterLegend.entries
        .map(
          (e) =>
            `<div class="legend-row"><span class="legend-swatch" style="background:${e.color}"></span><span>${e.name}</span></div>`
        )
        .join("");
      blocks.push(`
        <div class="legend-block">
          <div class="legend-title">${rasterLegend.label}</div>
          ${items}
        </div>
      `);
    }
  }

  el.legendCard.innerHTML = blocks.join("");
}

function setViewMode(mode) {
  state.viewMode = mode;
  stopPlayback();
  el.btnViewSpread.classList.toggle("active", mode === "spread");
  el.btnViewRisk.classList.toggle("active", mode === "risk");
  el.sectionScrubber.classList.toggle("hidden", mode !== "spread");
  if (el.mobileScrubberRow) {
    const maxGen = state.lastSim ? state.lastSim.summary.generations_with_spread : 0;
    el.mobileScrubberRow.classList.toggle("hidden", mode !== "spread" || maxGen === 0);
  }
  updateBaseTreeFiltersAndStyle();
  updateActiveTreesSource();
  renderSummaryAndCurve();
  renderLegend();
  syncMobileDockHeight();
}

function setClickMode(mode, { closeSidebarOnMobile = false } = {}) {
  state.clickMode = mode;
  el.btnModeInspect.classList.toggle("active", mode === "inspect");
  el.btnModeInfect.classList.toggle("active", mode === "infect");
  el.btnModeAdd.classList.toggle("active", mode === "add");
  if (el.btnMobileModeInspect) el.btnMobileModeInspect.classList.toggle("active", mode === "inspect");
  if (el.btnMobileModeInfect) el.btnMobileModeInfect.classList.toggle("active", mode === "infect");
  if (el.btnMobileModeAdd) el.btnMobileModeAdd.classList.toggle("active", mode === "add");
  el.addTreePanel.classList.toggle("hidden", mode !== "add");

  el.mapStage.classList.toggle("map-mode-add", mode === "add");
  el.mapStage.classList.toggle("map-mode-infect", mode === "infect");
  if (map) {
    map.getCanvas().style.cursor = "";
  }
  if (mode !== "inspect") {
    closeActivePopup();
    if (isMobileViewport()) {
      setMobileSheet(null);
    }
  }
  if (closeSidebarOnMobile && isMobileViewport() && mode !== "add") {
    setSidebarOpen(false);
  }
  updateModeHint();
}

function bindDomElements() {
  const ids = [
    "sidebar",
    "sidebar-backdrop",
    "btn-toggle-sidebar",
    "btn-close-sidebar",
    "btn-place-on-map",
    "caveat-banner",
    "site-meta-badge",
    "mode-pill",
    "select-site",
    "select-pathogen",
    "btn-view-spread",
    "btn-view-risk",
    "section-scrubber",
    "gen-status-label",
    "btn-play",
    "slider-gen",
    "gen-detail-text",
    "source-count-pill",
    "btn-mode-inspect",
    "btn-mode-infect",
    "btn-mode-add",
    "chk-known-cases",
    "btn-reset-sources",
    "add-tree-panel",
    "select-add-species",
    "input-add-dbh",
    "chk-add-infected",
    "added-trees-wrap",
    "added-tree-count",
    "added-tree-list",
    "btn-clear-added",
    "btn-reset-params",
    "slider-threshold",
    "val-threshold",
    "eab-threshold-note",
    "slider-max-dist",
    "val-max-dist",
    "slider-decay",
    "val-decay",
    "chk-wind-enabled",
    "wind-mode-badge",
    "wind-controls",
    "btn-wind-rose",
    "btn-wind-manual",
    "wind-rose-group",
    "wind-arrow-group",
    "wind-station-info",
    "wind-manual-sliders",
    "slider-wind-dir",
    "val-wind-dir",
    "slider-wind-strength",
    "val-wind-strength",
    "select-basemap",
    "select-overlay",
    "overlay-opacity-field",
    "slider-opacity",
    "val-opacity",
    "chk-range-rings",
    "map-stage",
    "floating-hint",
    "curve-card",
    "btn-close-curve",
    "kpi-initial",
    "kpi-new",
    "kpi-total",
    "kpi-gens",
    "epidemic-svg",
    "legend-sheet",
    "btn-close-legend",
    "legend-card",
    "mobile-dock",
    "mobile-scrubber-row",
    "btn-mobile-play",
    "slider-mobile-gen",
    "mobile-gen-badge",
    "btn-mobile-mode-inspect",
    "btn-mobile-mode-infect",
    "btn-mobile-mode-add",
    "btn-toggle-curve",
    "btn-toggle-legend",
    "loading-overlay",
  ];
  for (const id of ids) {
    const camel = id.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    el[camel] = document.getElementById(id);
  }
}

function togglePlayback() {
  if (state.playing) {
    stopPlayback();
    return;
  }
  const maxGen = state.lastSim ? state.lastSim.summary.generations_with_spread : 0;
  if (maxGen === 0) return;
  if (state.currentGen >= maxGen) {
    setGenerationStep(0);
  }
  state.playing = true;
  el.btnPlay.textContent = "Pause";
  if (el.btnMobilePlay) el.btnMobilePlay.textContent = "Pause";
  state.playTimer = setInterval(() => {
    if (state.currentGen >= maxGen) {
      stopPlayback();
      return;
    }
    setGenerationStep(state.currentGen + 1);
  }, 650);
}

function setGenerationStep(step) {
  state.currentGen = step;
  el.sliderGen.value = String(step);
  if (el.sliderMobileGen) el.sliderMobileGen.value = String(step);
  updateScrubberText();
  updateActiveTreesSource();
  renderSummaryAndCurve();
}

function wireEvents() {
  el.btnToggleSidebar.addEventListener("click", () => {
    setSidebarOpen(el.sidebar.classList.contains("collapsed"));
  });

  if (el.btnCloseSidebar) {
    el.btnCloseSidebar.addEventListener("click", () => setSidebarOpen(false));
  }
  if (el.sidebarBackdrop) {
    el.sidebarBackdrop.addEventListener("click", () => setSidebarOpen(false));
  }
  if (el.btnPlaceOnMap) {
    el.btnPlaceOnMap.addEventListener("click", () => setSidebarOpen(false));
  }
  if (el.btnToggleCurve) {
    el.btnToggleCurve.addEventListener("click", () => setMobileSheet("curve"));
  }
  if (el.btnToggleLegend) {
    el.btnToggleLegend.addEventListener("click", () => setMobileSheet("legend"));
  }
  if (el.btnCloseCurve) {
    el.btnCloseCurve.addEventListener("click", () => setMobileSheet(null));
  }
  if (el.btnCloseLegend) {
    el.btnCloseLegend.addEventListener("click", () => setMobileSheet(null));
  }

  window.addEventListener("resize", () => {
    if (!isMobileViewport()) {
      el.sidebar.classList.remove("collapsed");
      if (el.sidebarBackdrop) el.sidebarBackdrop.classList.add("hidden");
    } else if (el.sidebarBackdrop) {
      el.sidebarBackdrop.classList.toggle("hidden", el.sidebar.classList.contains("collapsed"));
    }
    syncMobileDockHeight();
    if (map) map.resize();
  });

  el.selectSite.addEventListener("change", async () => {
    const nextSite = el.selectSite.value;
    try {
      await ensureSiteLoaded(nextSite);
    } catch (err) {
      showHint(`Failed to load ${nextSite}: ${err.message}`, 4000);
      el.selectSite.value = state.siteName;
      return;
    }
    state.siteName = nextSite;
    state.pathogenKey = rawSite().default_pathogen;
    el.selectPathogen.value = state.pathogenKey;
    state.includeKnownCases = true;
    el.chkKnownCases.checked = true;
    state.initialInfectedIds.clear();
    state.addedTrees = [];
    loadDefaultParamsForCurrentSelection();
    rebuildSiteLayers();
    if (isMobileViewport()) {
      setSidebarOpen(false);
    }
  });

  el.selectPathogen.addEventListener("change", () => {
    state.pathogenKey = el.selectPathogen.value;
    loadDefaultParamsForCurrentSelection();
    renderKnownCaseMarkers();
    if (state.overlayKey === "land_cover" || state.overlayKey === "nlcd") {
      updateRasterOverlay();
    }
    recomputeAndRender(true);
  });

  el.btnViewSpread.addEventListener("click", () => setViewMode("spread"));
  el.btnViewRisk.addEventListener("click", () => setViewMode("risk"));

  el.btnModeInspect.addEventListener("click", () => setClickMode("inspect", { closeSidebarOnMobile: true }));
  el.btnModeInfect.addEventListener("click", () => setClickMode("infect", { closeSidebarOnMobile: true }));
  el.btnModeAdd.addEventListener("click", () => setClickMode("add"));

  if (el.btnMobileModeInspect) {
    el.btnMobileModeInspect.addEventListener("click", () => setClickMode("inspect"));
  }
  if (el.btnMobileModeInfect) {
    el.btnMobileModeInfect.addEventListener("click", () => setClickMode("infect"));
  }
  if (el.btnMobileModeAdd) {
    el.btnMobileModeAdd.addEventListener("click", () => setClickMode("add"));
  }

  el.selectAddSpecies.addEventListener("change", updateModeHint);

  el.chkKnownCases.addEventListener("change", () => {
    state.includeKnownCases = el.chkKnownCases.checked;
    renderKnownCaseMarkers();
    recomputeAndRender(true);
  });

  el.btnResetSources.addEventListener("click", () => {
    state.includeKnownCases = true;
    el.chkKnownCases.checked = true;
    state.initialInfectedIds.clear();
    renderKnownCaseMarkers();
    renderAddedTreeSidebarList();
    recomputeAndRender(true);
  });

  el.btnClearAdded.addEventListener("click", () => {
    for (const t of state.addedTrees) {
      state.initialInfectedIds.delete(t.id);
    }
    state.addedTrees = [];
    renderAddedTreeSidebarList();
    recomputeAndRender(true);
  });

  el.addedTreeList.addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-delete-added]");
    if (btn) {
      deleteAddedTree(btn.getAttribute("data-delete-added"));
    }
  });

  el.sliderGen.addEventListener("input", () => {
    stopPlayback();
    setGenerationStep(parseInt(el.sliderGen.value, 10));
  });
  if (el.sliderMobileGen) {
    el.sliderMobileGen.addEventListener("input", () => {
      stopPlayback();
      setGenerationStep(parseInt(el.sliderMobileGen.value, 10));
    });
  }

  el.btnPlay.addEventListener("click", togglePlayback);
  if (el.btnMobilePlay) {
    el.btnMobilePlay.addEventListener("click", togglePlayback);
  }

  const wireParamSlider = (sliderEl, prop) => {
    sliderEl.addEventListener("input", () => {
      state.params[prop] = parseFloat(sliderEl.value);
      syncParamControlsFromState();
      scheduleRecompute(true);
    });
    sliderEl.addEventListener("change", () => {
      state.params[prop] = parseFloat(sliderEl.value);
      syncParamControlsFromState();
      flushRecompute(true);
    });
  };

  wireParamSlider(el.sliderThreshold, "promotion_threshold");
  wireParamSlider(el.sliderMaxDist, "max_dispersal_distance_m");
  wireParamSlider(el.sliderDecay, "decay_rate");
  wireParamSlider(el.sliderWindDir, "prevailing_direction_deg");
  wireParamSlider(el.sliderWindStrength, "directionality_strength");

  el.chkWindEnabled.addEventListener("change", () => {
    state.params.windEnabled = el.chkWindEnabled.checked;
    syncParamControlsFromState();
    recomputeAndRender(true);
  });

  if (el.btnWindRose) {
    el.btnWindRose.addEventListener("click", () => {
      state.params.windMode = "rose";
      syncParamControlsFromState();
      recomputeAndRender(true);
    });
  }
  if (el.btnWindManual) {
    el.btnWindManual.addEventListener("click", () => {
      state.params.windMode = "manual";
      syncParamControlsFromState();
      recomputeAndRender(true);
    });
  }

  el.btnResetParams.addEventListener("click", () => {
    loadDefaultParamsForCurrentSelection();
    recomputeAndRender(true);
  });

  el.selectBasemap.addEventListener("change", () => setBasemap(el.selectBasemap.value));
  el.selectOverlay.addEventListener("change", () => {
    state.overlayKey = el.selectOverlay.value;
    updateRasterOverlay();
  });
  el.sliderOpacity.addEventListener("input", () => {
    state.overlayOpacity = parseFloat(el.sliderOpacity.value);
    el.valOpacity.textContent = `${Math.round(state.overlayOpacity * 100)}%`;
    if (map && styleReady && map.getLayer("site-raster-layer")) {
      map.setPaintProperty("site-raster-layer", "raster-opacity", state.overlayOpacity);
    }
  });
  el.chkRangeRings.addEventListener("change", () => {
    state.showRangeRings = el.chkRangeRings.checked;
    renderRangeRings();
  });
}

async function init() {
  bindDomElements();

  if (isMobileViewport()) {
    el.sidebar.classList.add("collapsed");
    el.btnToggleSidebar.setAttribute("aria-expanded", "false");
  }

  map = new maplibregl.Map({
    container: "map",
    style: getBasemapStyle(state.basemapKey),
    center: [-123.09, 44.05],
    zoom: 12,
    attributionControl: { compact: true },
  });

  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-right");
  map.addControl(new maplibregl.ScaleControl({ unit: "imperial" }), "top-right");

  map.on("style.load", () => {
    styleReady = true;
    syncAllMapLayers();
  });

  map.on("click", handleMapClick);

  map.on("mousemove", (ev) => {
    if (state.clickMode !== "inspect" || !styleReady) return;
    const presentLayers = TREE_HIT_LAYERS.filter((id) => map.getLayer(id));
    if (presentLayers.length === 0) return;
    const hits = map.queryRenderedFeatures(ev.point, { layers: presentLayers });
    map.getCanvas().style.cursor = hits.length > 0 ? "pointer" : "";
  });

  const preferredInitialSite = "site_eugene";

  try {
    const metaResp = await fetch("./meta.json");
    if (metaResp.ok) {
      const meta = await metaResp.json();
      state.siteFiles = meta.site_files ?? {};
      state.siteData = { ...meta, sites: {} };
      const available = Object.keys(state.siteFiles);
      state.siteName = state.siteFiles[preferredInitialSite]
        ? preferredInitialSite
        : available[0] ?? "site_anthracnose";
      const initialFile = state.siteFiles[state.siteName];
      el.loadingOverlay.textContent = `Loading ${SITE_LABELS[state.siteName] ?? state.siteName}…`;
      const initialResp = await fetch(`./${initialFile}`);
      if (!initialResp.ok) {
        throw new Error(`HTTP ${initialResp.status} loading ${initialFile}`);
      }
      state.siteData.sites[state.siteName] = await initialResp.json();
    } else {
      const [siteResp, eugeneResp] = await Promise.all([
        fetch("./site_data.json"),
        fetch("./site_eugene.json"),
      ]);
      if (!siteResp.ok) {
        throw new Error(`HTTP ${siteResp.status} loading site_data.json`);
      }
      state.siteData = await siteResp.json();
      if (eugeneResp.ok) {
        state.siteData.sites.site_eugene = await eugeneResp.json();
      }
      state.siteName = state.siteData.sites[preferredInitialSite]
        ? preferredInitialSite
        : "site_anthracnose";
    }
  } catch (err) {
    el.loadingOverlay.textContent = `Failed to load web map data: ${err.message}. Serve webmap/ over HTTP (e.g. python3 -m http.server).`;
    return;
  }

  el.caveatBanner.textContent = state.siteData.caveat;

  const knownKeys = Object.keys(state.siteFiles).length
    ? Object.keys(state.siteFiles)
    : Object.keys(state.siteData.sites);
  const siteKeys = [
    ...SITE_ORDER.filter((k) => knownKeys.includes(k)),
    ...knownKeys.filter((k) => !SITE_ORDER.includes(k)),
  ];
  for (const siteKey of siteKeys) {
    const opt = document.createElement("option");
    opt.value = siteKey;
    opt.textContent = SITE_LABELS[siteKey] ?? siteKey;
    el.selectSite.appendChild(opt);
  }
  el.selectSite.value = state.siteName;

  state.pathogenKey = rawSite().default_pathogen ?? state.pathogenKey;

  for (const [key, cfg] of Object.entries(state.siteData.pathogens)) {
    const opt = document.createElement("option");
    opt.value = key;
    opt.textContent = cfg.display_name;
    el.selectPathogen.appendChild(opt);
  }
  el.selectPathogen.value = state.pathogenKey;

  for (const sp of state.siteData.species) {
    const opt = document.createElement("option");
    opt.value = sp;
    opt.textContent = formatSpecies(sp);
    el.selectAddSpecies.appendChild(opt);
  }
  el.selectAddSpecies.value = "douglas_fir";

  wireEvents();
  loadDefaultParamsForCurrentSelection();
  rebuildSiteLayers();
  syncMobileDockHeight();

  el.loadingOverlay.classList.add("hidden");
}

init();
