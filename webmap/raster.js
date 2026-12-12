/**
 * Renders bottom-up site grids (uint8 nlcd/hillshade and float32 scored
 * surfaces) flipped north-up onto an offscreen canvas data URL for Leaflet
 * L.imageOverlay, and provides matching legends.
 */

export const NLCD_COLORS = {
  11: [71, 107, 160],   // Open water
  21: [221, 201, 201],  // Developed, open space
  22: [216, 147, 130],  // Developed, low intensity
  23: [237, 0, 0],      // Developed, medium intensity
  24: [170, 0, 0],      // Developed, high intensity
  31: [178, 173, 163],  // Barren land
  41: [104, 170, 99],   // Deciduous forest
  42: [28, 99, 48],     // Evergreen forest
  43: [181, 201, 142],  // Mixed forest
  52: [204, 186, 124],  // Shrub/scrub
  71: [226, 226, 193],  // Grassland/herbaceous
  81: [219, 216, 61],   // Pasture/hay
  82: [170, 112, 40],   // Cultivated crops
  90: [186, 216, 234],  // Woody wetlands
  95: [112, 163, 186],  // Emergent herbaceous wetlands
};

const SURFACE_RAMPS = {
  land_cover: {
    label: "Land cover suitability (0–1)",
    lowLabel: "0.0 (unsuitable)",
    highLabel: "1.0 (ideal host cover)",
    stops: [
      [0.0, [245, 240, 225]],
      [0.35, [202, 224, 180]],
      [0.7, [98, 168, 103]],
      [1.0, [20, 92, 48]],
    ],
  },
  soil: {
    label: "Soil moisture / drainage score (0–1)",
    lowLabel: "0.0 (dry / well-drained)",
    highLabel: "1.0 (wet / poorly drained)",
    stops: [
      [0.0, [244, 226, 193]],
      [0.4, [189, 215, 209]],
      [0.75, [65, 146, 168]],
      [1.0, [16, 66, 102]],
    ],
  },
  terrain: {
    label: "Terrain score — slope & aspect (0–1)",
    lowLabel: "0.0 (steep / south)",
    highLabel: "1.0 (moderate / north)",
    stops: [
      [0.0, [232, 193, 134]],
      [0.5, [237, 235, 204]],
      [1.0, [56, 134, 108]],
    ],
  },
  wetness: {
    label: "Topographic wetness index — TWI (0–1)",
    lowLabel: "0.0 (dry ridge)",
    highLabel: "1.0 (wet accumulation)",
    stops: [
      [0.0, [247, 245, 229]],
      [0.35, [164, 214, 211]],
      [0.7, [48, 140, 168]],
      [1.0, [12, 44, 102]],
    ],
  },
  exposure: {
    label: "Wind exposure index — TPI (0–1)",
    lowLabel: "0.0 (sheltered valley)",
    highLabel: "1.0 (exposed ridge)",
    stops: [
      [0.0, [49, 76, 128]],
      [0.5, [238, 238, 228]],
      [1.0, [217, 119, 36]],
    ],
  },
};

function interpolateRamp(stops, t) {
  const clamped = t <= 0 ? 0 : t >= 1 ? 1 : t;
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, c0] = stops[i];
    const [t1, c1] = stops[i + 1];
    if (clamped >= t0 && clamped <= t1) {
      const f = t1 === t0 ? 0 : (clamped - t0) / (t1 - t0);
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * f),
        Math.round(c0[1] + (c1[1] - c0[1]) * f),
        Math.round(c0[2] + (c1[2] - c0[2]) * f),
      ];
    }
  }
  return stops[stops.length - 1][1];
}

/**
 * Render a bottom-up grid (row 0 = south / origin_y) flipped north-up into a
 * PNG data URL suitable for Leaflet L.imageOverlay.
 */
export function renderGridToDataUrl(layerKey, gridArray, nRows, nCols) {
  const canvas = document.createElement("canvas");
  canvas.width = nCols;
  canvas.height = nRows;
  const ctx = canvas.getContext("2d");
  const img = ctx.createImageData(nCols, nRows);
  const data = img.data;

  if (layerKey === "hillshade") {
    for (let cy = 0; cy < nRows; cy++) {
      const srcRow = nRows - 1 - cy;
      const srcOffset = srcRow * nCols;
      const dstOffset = cy * nCols * 4;
      for (let cx = 0; cx < nCols; cx++) {
        const v = gridArray[srcOffset + cx];
        const p = dstOffset + cx * 4;
        data[p] = v;
        data[p + 1] = v;
        data[p + 2] = v;
        data[p + 3] = 255;
      }
    }
  } else if (layerKey === "nlcd") {
    for (let cy = 0; cy < nRows; cy++) {
      const srcRow = nRows - 1 - cy;
      const srcOffset = srcRow * nCols;
      const dstOffset = cy * nCols * 4;
      for (let cx = 0; cx < nCols; cx++) {
        const code = gridArray[srcOffset + cx];
        const rgb = NLCD_COLORS[code] ?? [160, 160, 160];
        const p = dstOffset + cx * 4;
        data[p] = rgb[0];
        data[p + 1] = rgb[1];
        data[p + 2] = rgb[2];
        data[p + 3] = 255;
      }
    }
  } else {
    const ramp = SURFACE_RAMPS[layerKey];
    if (!ramp) {
      throw new Error(`Unknown raster layer: ${layerKey}`);
    }
    const stops = ramp.stops;
    for (let cy = 0; cy < nRows; cy++) {
      const srcRow = nRows - 1 - cy;
      const srcOffset = srcRow * nCols;
      const dstOffset = cy * nCols * 4;
      for (let cx = 0; cx < nCols; cx++) {
        const v = gridArray[srcOffset + cx];
        const p = dstOffset + cx * 4;
        if (!Number.isFinite(v)) {
          data[p] = 128;
          data[p + 1] = 128;
          data[p + 2] = 128;
          data[p + 3] = 0;
        } else {
          const rgb = interpolateRamp(stops, v);
          data[p] = rgb[0];
          data[p + 1] = rgb[1];
          data[p + 2] = rgb[2];
          data[p + 3] = 255;
        }
      }
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL("image/png");
}

/**
 * Describe a legend for the currently active raster overlay.
 */
export function getRasterLegend(layerKey, nlcdLegend, presentNlcdCodes = null, landCoverScores = null) {
  if (!layerKey || layerKey === "none") return null;
  if (layerKey === "hillshade") {
    return {
      type: "gradient",
      label: "Terrain hillshade (315° azimuth, 45° alt)",
      lowLabel: "Shadow",
      highLabel: "Sunlit",
      cssGradient: "linear-gradient(to right, rgb(30,30,30), rgb(140,140,140), rgb(245,245,245))",
    };
  }
  if (layerKey === "nlcd") {
    const codes = presentNlcdCodes
      ? [...presentNlcdCodes].sort((a, b) => a - b)
      : Object.keys(NLCD_COLORS).map(Number);
    return {
      type: "categorical",
      label: "NLCD 2016 land cover",
      entries: codes.map((code) => {
        const rgb = NLCD_COLORS[code] ?? [160, 160, 160];
        const info = nlcdLegend?.[String(code)];
        const score =
          landCoverScores?.[code] ?? landCoverScores?.[String(code)] ?? info?.score;
        return {
          color: `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`,
          name: info ? `${info.name} (${score})` : `Class ${code}`,
        };
      }),
    };
  }
  const ramp = SURFACE_RAMPS[layerKey];
  if (!ramp) return null;
  const cssStops = ramp.stops
    .map(([t, [r, g, b]]) => `rgb(${r},${g},${b}) ${Math.round(t * 100)}%`)
    .join(", ");
  return {
    type: "gradient",
    label: ramp.label,
    lowLabel: ramp.lowLabel,
    highLabel: ramp.highLabel,
    cssGradient: `linear-gradient(to right, ${cssStops})`,
  };
}
