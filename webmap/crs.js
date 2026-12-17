/**
 * Closed-form WGS84 UTM Zone 10N (EPSG:32610) <-> geographic lat/lon transform.
 * Uses the same ellipsoid constants and Snyder Transverse Mercator series as
 * PathogenPy/crs_transform.py, with no external projection library.
 */

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

// GRS80 / WGS84 ellipsoid constants matching PathogenPy/crs_transform.py
const A = 6378137.0;
const INV_F = 298.257222101;
const F = 1.0 / INV_F;
const E2 = F * (2.0 - F);
const EP2 = E2 / (1.0 - E2);
const E1 = (1.0 - Math.sqrt(1.0 - E2)) / (1.0 + Math.sqrt(1.0 - E2));

// Transverse Mercator parameters for UTM Zone 10N
const UTM_K0 = 0.9996;
const UTM_LON0 = -123.0 * DEG_TO_RAD;
const UTM_FE_M = 500000.0;
const UTM_FN_M = 0.0;

const M_C0 = 1.0 - E2 / 4.0 - (3.0 * E2 * E2) / 64.0 - (5.0 * E2 * E2 * E2) / 256.0;
const M_C2 = (3.0 * E2) / 8.0 + (3.0 * E2 * E2) / 32.0 + (45.0 * E2 * E2 * E2) / 1024.0;
const M_C4 = (15.0 * E2 * E2) / 256.0 + (45.0 * E2 * E2 * E2) / 1024.0;
const M_C6 = (35.0 * E2 * E2 * E2) / 3072.0;

/**
 * Convert geographic [latDeg, lonDeg] to WGS84 UTM Zone 10N [xM, yM].
 */
export function latLonToUtm10n(latDeg, lonDeg) {
  const lat = latDeg * DEG_TO_RAD;
  const lon = lonDeg * DEG_TO_RAD;

  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const tanLat = Math.tan(lat);

  const nu = A / Math.sqrt(1.0 - E2 * sinLat * sinLat);
  const t = tanLat * tanLat;
  const c = EP2 * cosLat * cosLat;
  const a = (lon - UTM_LON0) * cosLat;
  const a2 = a * a;
  const a3 = a2 * a;
  const a4 = a2 * a2;
  const a5 = a4 * a;
  const a6 = a4 * a2;

  const m =
    A *
    (M_C0 * lat - M_C2 * Math.sin(2.0 * lat) + M_C4 * Math.sin(4.0 * lat) - M_C6 * Math.sin(6.0 * lat));

  const x =
    UTM_K0 *
      nu *
      (a +
        ((1.0 - t + c) * a3) / 6.0 +
        ((5.0 - 18.0 * t + t * t + 72.0 * c - 58.0 * EP2) * a5) / 120.0) +
    UTM_FE_M;

  const y =
    UTM_K0 *
      (m +
        nu *
          tanLat *
          (a2 / 2.0 +
            ((5.0 - t + 9.0 * c + 4.0 * c * c) * a4) / 24.0 +
            ((61.0 - 58.0 * t + t * t + 600.0 * c - 330.0 * EP2) * a6) / 720.0)) +
    UTM_FN_M;

  return [x, y];
}

/**
 * Convert WGS84 UTM Zone 10N (xM, yM) to geographic [latDeg, lonDeg].
 */
export function utm10nToLatLon(xM, yM) {
  const x = xM - UTM_FE_M;
  const y = yM - UTM_FN_M;

  const m = y / UTM_K0;
  const mu = m / (A * M_C0);

  const e1_2 = E1 * E1;
  const e1_3 = e1_2 * E1;
  const e1_4 = e1_2 * e1_2;

  let phi1 =
    mu +
    ((3.0 * E1) / 2.0 - (27.0 * e1_3) / 32.0) * Math.sin(2.0 * mu) +
    ((21.0 * e1_2) / 16.0 - (55.0 * e1_4) / 32.0) * Math.sin(4.0 * mu) +
    ((151.0 * e1_3) / 96.0) * Math.sin(6.0 * mu) +
    ((1097.0 * e1_4) / 512.0) * Math.sin(8.0 * mu);

  // One Newton step against the exact forward meridional arc series for sub-micron round-trip.
  const mAtPhi1 =
    A *
    (M_C0 * phi1 - M_C2 * Math.sin(2.0 * phi1) + M_C4 * Math.sin(4.0 * phi1) - M_C6 * Math.sin(6.0 * phi1));
  const dmDphi =
    A *
    (M_C0 - 2.0 * M_C2 * Math.cos(2.0 * phi1) + 4.0 * M_C4 * Math.cos(4.0 * phi1) - 6.0 * M_C6 * Math.cos(6.0 * phi1));
  phi1 += (m - mAtPhi1) / dmDphi;

  const sinPhi1 = Math.sin(phi1);
  const cosPhi1 = Math.cos(phi1);
  const tanPhi1 = Math.tan(phi1);

  const denom = 1.0 - E2 * sinPhi1 * sinPhi1;
  const n1 = A / Math.sqrt(denom);
  const r1 = (A * (1.0 - E2)) / (denom * Math.sqrt(denom));
  const t1 = tanPhi1 * tanPhi1;
  const c1 = EP2 * cosPhi1 * cosPhi1;

  const d = x / (n1 * UTM_K0);
  const d2 = d * d;
  const d3 = d2 * d;
  const d4 = d2 * d2;
  const d5 = d4 * d;
  const d6 = d4 * d2;

  const lat =
    phi1 -
    ((n1 * tanPhi1) / r1) *
      (d2 / 2.0 -
        ((5.0 + 3.0 * t1 + 10.0 * c1 - 4.0 * c1 * c1 - 9.0 * EP2) * d4) / 24.0 +
        ((61.0 + 90.0 * t1 + 298.0 * c1 + 45.0 * t1 * t1 - 252.0 * EP2 - 3.0 * c1 * c1) * d6) /
          720.0);

  const lon =
    UTM_LON0 +
    (d -
      ((1.0 + 2.0 * t1 + c1) * d3) / 6.0 +
      ((5.0 - 2.0 * c1 + 28.0 * t1 - 3.0 * c1 * c1 + 8.0 * EP2 + 24.0 * t1 * t1) * d5) / 120.0) /
      cosPhi1;

  return [lat * RAD_TO_DEG, lon * RAD_TO_DEG];
}

/**
 * Convert site-local metres (x, y) relative to gridMeta origin to [latDeg, lonDeg].
 */
export function localToLatLon(gridMeta, x, y) {
  return utm10nToLatLon(gridMeta.origin_x + x, gridMeta.origin_y + y);
}

/**
 * Convert geographic (latDeg, lonDeg) to site-local metres [x, y].
 */
export function latLonToLocal(gridMeta, latDeg, lonDeg) {
  const [utmX, utmY] = latLonToUtm10n(latDeg, lonDeg);
  return [utmX - gridMeta.origin_x, utmY - gridMeta.origin_y];
}

/**
 * Return [[swLat, swLon], [neLat, neLon]] bounds for a site's grid AOI.
 */
export function siteBoundsLatLon(gridMeta) {
  const widthM = gridMeta.n_cols * gridMeta.resolution_m;
  const heightM = gridMeta.n_rows * gridMeta.resolution_m;
  const sw = localToLatLon(gridMeta, 0, 0);
  const ne = localToLatLon(gridMeta, widthM, heightM);
  return [sw, ne];
}

/**
 * Convert site-local metres (x, y) to MapLibre / GeoJSON [lonDeg, latDeg].
 */
export function localToLonLat(gridMeta, x, y) {
  const [lat, lon] = localToLatLon(gridMeta, x, y);
  return [lon, lat];
}

/**
 * Return [[swLon, swLat], [neLon, neLat]] MapLibre fitBounds box for a site AOI.
 */
export function siteBoundsLonLat(gridMeta) {
  const widthM = gridMeta.n_cols * gridMeta.resolution_m;
  const heightM = gridMeta.n_rows * gridMeta.resolution_m;
  const sw = localToLonLat(gridMeta, 0, 0);
  const ne = localToLonLat(gridMeta, widthM, heightM);
  return [sw, ne];
}

/**
 * Return the 4 exact AOI corners in MapLibre image-source order:
 * [topLeft(NW), topRight(NE), bottomRight(SE), bottomLeft(SW)] as [lon, lat].
 */
export function siteImageCornersLonLat(gridMeta) {
  const widthM = gridMeta.n_cols * gridMeta.resolution_m;
  const heightM = gridMeta.n_rows * gridMeta.resolution_m;
  return [
    localToLonLat(gridMeta, 0, heightM),
    localToLonLat(gridMeta, widthM, heightM),
    localToLonLat(gridMeta, widthM, 0),
    localToLonLat(gridMeta, 0, 0),
  ];
}

/**
 * Generate a closed GeoJSON [lon, lat] ring approximating a circle of radiusM
 * in local UTM metres centered at (cx, cy).
 */
export function utmCircleRingLonLat(gridMeta, cx, cy, radiusM, segments = 64) {
  const ring = new Array(segments + 1);
  for (let i = 0; i < segments; i++) {
    const theta = (i / segments) * Math.PI * 2;
    ring[i] = localToLonLat(
      gridMeta,
      cx + radiusM * Math.cos(theta),
      cy + radiusM * Math.sin(theta)
    );
  }
  ring[segments] = ring[0];
  return ring;
}
