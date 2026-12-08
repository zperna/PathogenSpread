"""
Fetches public elevation (USGS 3DEP), land cover (MRLC NLCD 2016), and soil
(USDA NRCS Soil Data Access / SSURGO) data for all of Eugene, Oregon at 30 m
resolution, and derives the same flat .npy layers as
PathogenPy/arcpy_export/export_site_layers.py without requiring arcpy.

Outputs under data/site_eugene/:
- landcover.npy, soil_drain_code.npy, hydro_group_code.npy,
  water_table_depth_in.npy, slope_degrees.npy, aspect_degrees.npy,
  wetness_index.npy, exposure_index.npy (all bottom-up, row 0 = origin_y)
- grid_meta.json, drainage_classes.json, hydro_groups.json, wind_rose.json

Usage:
    .venv/bin/python PathogenPy/fetch_eugene_layers.py [--fetch-only | --process-only]
"""

import argparse
import heapq
import io
import json
import math
import re
import shutil
import sys
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import convolve

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT / "PathogenPy"))

from crs_transform import latlon_to_utm10n  # noqa: E402

DATA_ROOT = PROJECT_ROOT / "data"
OUT_DIR = DATA_ROOT / "site_eugene"
RAW_DIR = OUT_DIR / "raw"

# Eugene-wide 30 m grid in WGS84 UTM Zone 10N (EPSG:32610).
# Covers all 45,570 mapped POS host trees (UTM X 483238..497223, Y 4869521..4886563)
# with ~200 m padding snapped cleanly to 30 m multiples.
ORIGIN_X = 483000.0
ORIGIN_Y = 4869300.0
CELL_SIZE_M = 30
N_COLS = 482  # 14,460 m east-west (483,000 .. 497,460)
N_ROWS = 582  # 17,460 m north-south (4,869,300 .. 4,886,760)
X_MAX = ORIGIN_X + N_COLS * CELL_SIZE_M
Y_MAX = ORIGIN_Y + N_ROWS * CELL_SIZE_M

# Conservative WGS84 bounding box enclosing the UTM rectangle for USDA SDA queries.
WGS84_BBOX = (-123.22, 43.97, -123.02, 44.14)  # (min_lon, min_lat, max_lon, max_lat)

# Same categorical code tables and physical constants as export_site_layers.py
DRAINAGE_CLASS_CODES = {
    "Excessively drained": 1,
    "Somewhat excessively drained": 2,
    "Well drained": 3,
    "Moderately well drained": 4,
    "Somewhat poorly drained": 5,
    "Poorly drained": 6,
    "Very poorly drained": 7,
}

HYDRO_GROUP_CODES = {
    "A": 1,
    "B": 2,
    "C": 3,
    "D": 4,
}

WATER_TABLE_DEPTH_NODATA_SENTINEL_IN = 200.0
TWI_MIN_SLOPE_DEG = 0.1
EXPOSURE_RADIUS_M = 150.0  # matches 15 cells at 10 m = 5 cells at 30 m

USGS_3DEP_URL = (
    "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage"
)
MRLC_NLCD_URL = (
    "https://www.mrlc.gov/geoserver/mrlc_display/NLCD_2016_Land_Cover_L48/wcs"
)
USDA_SDA_URL = "https://sdmdataaccess.sc.egov.usda.gov/Tabular/post.rest"


def _http_get(url, timeout=90):
    req = urllib.request.Request(url, headers={"User-Agent": "PathogenSpread/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def _http_post_form(url, params, timeout=120):
    data = urllib.parse.urlencode(params).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers={"User-Agent": "PathogenSpread/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def fetch_raw_layers():
    """Download raw 30 m DEM GeoTIFF, NLCD 2016 GeoTIFF, and SSURGO polygons."""
    RAW_DIR.mkdir(parents=True, exist_ok=True)

    # 1. USGS 3DEP Elevation (float32 GeoTIFF, exact UTM 10N extent and dimensions)
    dem_url = USGS_3DEP_URL + "?" + urllib.parse.urlencode({
        "bbox": f"{ORIGIN_X},{ORIGIN_Y},{X_MAX},{Y_MAX}",
        "bboxSR": "32610",
        "imageSR": "32610",
        "size": f"{N_COLS},{N_ROWS}",
        "format": "tiff",
        "pixelType": "F32",
        "interpolation": "RSP_BilinearInterpolation",
        "f": "image",
    })
    print(f"Fetching USGS 3DEP elevation ({N_COLS}x{N_ROWS} at {CELL_SIZE_M}m)...")
    dem_bytes = _http_get(dem_url)
    (RAW_DIR / "dem_3dep.tif").write_bytes(dem_bytes)
    print(f"  Saved raw/dem_3dep.tif ({len(dem_bytes) / 1e6:.2f} MB)")

    # 2. MRLC NLCD 2016 Land Cover (uint8 GeoTIFF, exact UTM 10N extent and dimensions)
    nlcd_url = MRLC_NLCD_URL + "?" + urllib.parse.urlencode({
        "SERVICE": "WCS",
        "VERSION": "1.0.0",
        "REQUEST": "GetCoverage",
        "COVERAGE": "NLCD_2016_Land_Cover_L48",
        "CRS": "EPSG:32610",
        "RESPONSE_CRS": "EPSG:32610",
        "BBOX": f"{ORIGIN_X},{ORIGIN_Y},{X_MAX},{Y_MAX}",
        "WIDTH": str(N_COLS),
        "HEIGHT": str(N_ROWS),
        "FORMAT": "GeoTIFF",
    })
    print(f"Fetching MRLC NLCD 2016 ({N_COLS}x{N_ROWS} at {CELL_SIZE_M}m)...")
    nlcd_bytes = _http_get(nlcd_url)
    (RAW_DIR / "nlcd_2016.tif").write_bytes(nlcd_bytes)
    print(f"  Saved raw/nlcd_2016.tif ({len(nlcd_bytes) / 1e6:.2f} MB)")

    # 3. USDA NRCS Soil Data Access (SSURGO polygons + muaggatt), split into 2x2 tiles
    #    so each response stays small and fast, then deduplicated by mupolygonkey.
    min_lon, min_lat, max_lon, max_lat = WGS84_BBOX
    mid_lon = (min_lon + max_lon) / 2.0
    mid_lat = (min_lat + max_lat) / 2.0
    sub_boxes = [
        (min_lon, min_lat, mid_lon, mid_lat),
        (mid_lon, min_lat, max_lon, mid_lat),
        (min_lon, mid_lat, mid_lon, max_lat),
        (mid_lon, mid_lat, max_lon, max_lat),
    ]

    by_poly_key = {}
    for idx, (x0, y0, x1, y1) in enumerate(sub_boxes, 1):
        wkt = f"POLYGON(({x0} {y0}, {x1} {y0}, {x1} {y1}, {x0} {y1}, {x0} {y0}))"
        sql = f"""
        SELECT p.mupolygonkey, p.mukey, mu.drclassdcd, mu.hydgrpdcd, mu.wtdepannmin,
               p.mupolygongeo.STAsText() AS wkt
        FROM mupolygon p
        INNER JOIN muaggatt mu ON p.mukey = mu.mukey
        WHERE p.mupolygongeo.STIntersects(geometry::STGeomFromText('{wkt}', 4326)) = 1
        """
        print(f"Fetching USDA SDA soil polygons tile {idx}/4...")
        resp_bytes = _http_post_form(USDA_SDA_URL, {"query": sql, "format": "JSON"})
        payload = json.loads(resp_bytes.decode("utf-8"))
        rows = payload.get("Table", [])
        for row in rows:
            by_poly_key[row[0]] = {
                "mupolygonkey": row[0],
                "mukey": row[1],
                "drclassdcd": row[2],
                "hydgrpdcd": row[3],
                "wtdepannmin_cm": None if row[4] in (None, "") else float(row[4]),
                "wkt": row[5],
            }
        print(f"  Tile {idx}/4 returned {len(rows)} polygons (unique total: {len(by_poly_key)})")

    soil_records = list(by_poly_key.values())
    with open(RAW_DIR / "ssurgo_polygons.json", "w") as f:
        json.dump(soil_records, f)
    size_mb = (RAW_DIR / "ssurgo_polygons.json").stat().st_size / 1e6
    print(f"  Saved raw/ssurgo_polygons.json ({len(soil_records)} polygons, {size_mb:.2f} MB)")


def _parse_wkt_polygons(wkt):
    """Parse WKT POLYGON or MULTIPOLYGON into list of polygons, each a list of rings
    [(lon, lat), ...], where ring 0 is exterior and rings 1..k are holes."""
    if not wkt:
        return []
    wkt = wkt.strip()

    def parse_ring(text):
        pts = []
        for pair in text.split(","):
            parts = pair.strip().split()
            if len(parts) >= 2:
                pts.append((float(parts[0]), float(parts[1])))
        return pts

    def parse_poly_body(body):
        ring_texts = re.findall(r"\(([^()]+)\)", body)
        return [parse_ring(rt) for rt in ring_texts if rt.strip()]

    upper = wkt.upper()
    if upper.startswith("POLYGON"):
        start = wkt.find("(")
        return [parse_poly_body(wkt[start + 1 : -1])]
    if upper.startswith("MULTIPOLYGON"):
        start = wkt.find("(")
        inner = wkt[start + 1 : -1]
        # Split top-level polygon groups ((...))
        polys = []
        depth = 0
        group_start = None
        for i, ch in enumerate(inner):
            if ch == "(":
                if depth == 0:
                    group_start = i
                depth += 1
            elif ch == ")":
                depth -= 1
                if depth == 0 and group_start is not None:
                    polys.append(parse_poly_body(inner[group_start + 1 : i]))
                    group_start = None
        return polys
    return []


def _ring_to_pixel_coords(ring):
    """Convert [(lon, lat), ...] to bottom-up pixel coordinates [(col, row), ...]."""
    pts = []
    for lon, lat in ring:
        x_m, y_m = latlon_to_utm10n(lat, lon)
        col = (x_m - ORIGIN_X) / CELL_SIZE_M
        row = (y_m - ORIGIN_Y) / CELL_SIZE_M
        pts.append((col, row))
    return pts


def rasterize_soils(soil_records):
    """Rasterize SSURGO polygons onto bottom-up (N_ROWS, N_COLS) arrays."""
    drain_arr = np.zeros((N_ROWS, N_COLS), dtype=np.int16)
    hydro_arr = np.zeros((N_ROWS, N_COLS), dtype=np.int16)
    wtdepth_arr = np.full((N_ROWS, N_COLS), WATER_TABLE_DEPTH_NODATA_SENTINEL_IN, dtype=np.float32)

    for rec in soil_records:
        drain_code = DRAINAGE_CLASS_CODES.get(rec["drclassdcd"] or "", 0)
        raw_hydro = rec["hydgrpdcd"] or ""
        natural_hydro = raw_hydro.split("/")[-1].strip() if raw_hydro else ""
        hydro_code = HYDRO_GROUP_CODES.get(natural_hydro, 0)
        wt_cm = rec["wtdepannmin_cm"]
        # SDA muaggatt.wtdepannmin is in centimeters; export_site_layers uses inches.
        wt_in = WATER_TABLE_DEPTH_NODATA_SENTINEL_IN if wt_cm is None else (wt_cm / 2.54)

        for poly_rings in _parse_wkt_polygons(rec["wkt"]):
            if not poly_rings or len(poly_rings[0]) < 3:
                continue
            pix_rings = [_ring_to_pixel_coords(r) for r in poly_rings]
            ext = pix_rings[0]
            xs = [p[0] for p in ext]
            ys = [p[1] for p in ext]
            c0 = max(0, int(math.floor(min(xs))))
            c1 = min(N_COLS, int(math.ceil(max(xs))) + 1)
            r0 = max(0, int(math.floor(min(ys))))
            r1 = min(N_ROWS, int(math.ceil(max(ys))) + 1)
            if c1 <= c0 or r1 <= r0:
                continue

            mask_img = Image.new("L", (c1 - c0, r1 - r0), 0)
            draw = ImageDraw.Draw(mask_img)
            shifted_ext = [(x - c0, y - r0) for x, y in ext]
            draw.polygon(shifted_ext, fill=1)
            for hole in pix_rings[1:]:
                if len(hole) >= 3:
                    shifted_hole = [(x - c0, y - r0) for x, y in hole]
                    draw.polygon(shifted_hole, fill=0)

            mask = np.asarray(mask_img, dtype=bool)
            if drain_code:
                drain_arr[r0:r1, c0:c1][mask] = drain_code
            if hydro_code:
                hydro_arr[r0:r1, c0:c1][mask] = hydro_code
            wtdepth_arr[r0:r1, c0:c1][mask] = wt_in

    return drain_arr, hydro_arr, wtdepth_arr


def compute_slope_and_aspect(dem_bottom_up, cell_size_m):
    """
    Horn's 3x3 weighted gradient (matches arcpy.sa.Slope & arcpy.sa.Aspect).
    dem_bottom_up has row 0 = south, row n-1 = north.
    Returns (slope_degrees, aspect_degrees) in bottom-up orientation, with
    flat cells (slope == 0) given aspect = -1.0.
    """
    # Pad edges by replicating boundary elevation so edge cells remain valid.
    z = np.pad(dem_bottom_up.astype(np.float64), 1, mode="edge")
    # In bottom-up layout: row+1 is NORTH, row-1 is SOUTH, col+1 is EAST, col-1 is WEST.
    a = z[2:, :-2]   # NW
    b = z[2:, 1:-1]  # N
    c = z[2:, 2:]    # NE
    d = z[1:-1, :-2] # W
    f = z[1:-1, 2:]  # E
    g = z[:-2, :-2]  # SW
    h = z[:-2, 1:-1] # S
    i = z[:-2, 2:]   # SE

    dz_dx = ((c + 2.0 * f + i) - (a + 2.0 * d + g)) / (8.0 * cell_size_m)
    dz_dy = ((a + 2.0 * b + c) - (g + 2.0 * h + i)) / (8.0 * cell_size_m)  # positive north

    slope_rad = np.arctan(np.hypot(dz_dx, dz_dy))
    slope_deg = np.degrees(slope_rad)

    # Downslope direction vector is (-dz_dx, -dz_dy).
    # Compass bearing clockwise from north: atan2(east, north) = atan2(-dz_dx, -dz_dy).
    aspect_deg = np.degrees(np.arctan2(-dz_dx, -dz_dy)) % 360.0
    aspect_deg = np.where(slope_deg == 0.0, -1.0, aspect_deg)
    return slope_deg.astype(np.float32), aspect_deg.astype(np.float32)


def compute_twi_d8(dem_bottom_up, slope_deg, cell_size_m):
    """
    Priority-Flood depression filling (Barnes et al. 2014) with tiny epsilon
    gradient so flats drain cleanly, followed by D8 flow direction and
    accumulation, then TWI = ln((flow_accum + 1) * cell_size_m / tan(slope)).
    """
    n_rows, n_cols = dem_bottom_up.shape
    dem = dem_bottom_up.astype(np.float64)
    filled = np.empty_like(dem)
    visited = np.zeros((n_rows, n_cols), dtype=bool)
    heap = []

    # Seed priority queue with all perimeter cells.
    for r in range(n_rows):
        for c in (0, n_cols - 1):
            visited[r, c] = True
            filled[r, c] = dem[r, c]
            heapq.heappush(heap, (dem[r, c], r, c))
    for c in range(1, n_cols - 1):
        for r in (0, n_rows - 1):
            visited[r, c] = True
            filled[r, c] = dem[r, c]
            heapq.heappush(heap, (dem[r, c], r, c))

    eps = 1e-5
    neighbors = [
        (-1, -1), (-1, 0), (-1, 1),
        (0, -1),           (0, 1),
        (1, -1),  (1, 0),  (1, 1),
    ]
    # Record drainage order (inverse of flood pop order guarantees uphill -> downhill)
    pop_order = []
    # Also record parent cell for flat drainage fallback
    parent_r = np.full((n_rows, n_cols), -1, dtype=np.int32)
    parent_c = np.full((n_rows, n_cols), -1, dtype=np.int32)

    while heap:
        elev, r, c = heapq.heappop(heap)
        pop_order.append((r, c))
        for dr, dc in neighbors:
            nr, nc = r + dr, c + dc
            if 0 <= nr < n_rows and 0 <= nc < n_cols and not visited[nr, nc]:
                visited[nr, nc] = True
                ne = dem[nr, nc]
                if ne <= elev:
                    ne = elev + eps
                filled[nr, nc] = ne
                parent_r[nr, nc] = r
                parent_c[nr, nc] = c
                heapq.heappush(heap, (ne, nr, nc))

    # D8 steepest-descent routing over filled DEM (vectorized)
    n_cells = n_rows * n_cols
    down_idx = np.full(n_cells, -1, dtype=np.int32)
    best_drop = np.zeros((n_rows, n_cols), dtype=np.float64)
    best_dr = np.zeros((n_rows, n_cols), dtype=np.int8)
    best_dc = np.zeros((n_rows, n_cols), dtype=np.int8)
    has_down = np.zeros((n_rows, n_cols), dtype=bool)

    sqrt2 = math.sqrt(2.0)
    for dr, dc in neighbors:
        dist = sqrt2 if (dr != 0 and dc != 0) else 1.0
        r_src_start = max(0, -dr)
        r_src_end = n_rows - max(0, dr)
        c_src_start = max(0, -dc)
        c_src_end = n_cols - max(0, dc)

        r_dst_start = r_src_start + dr
        r_dst_end = r_src_end + dr
        c_dst_start = c_src_start + dc
        c_dst_end = c_src_end + dc

        drop = (
            filled[r_src_start:r_src_end, c_src_start:c_src_end]
            - filled[r_dst_start:r_dst_end, c_dst_start:c_dst_end]
        ) / dist

        better = drop > best_drop[r_src_start:r_src_end, c_src_start:c_src_end]
        best_drop[r_src_start:r_src_end, c_src_start:c_src_end] = np.where(
            better, drop, best_drop[r_src_start:r_src_end, c_src_start:c_src_end]
        )
        best_dr[r_src_start:r_src_end, c_src_start:c_src_end] = np.where(
            better, dr, best_dr[r_src_start:r_src_end, c_src_start:c_src_end]
        )
        best_dc[r_src_start:r_src_end, c_src_start:c_src_end] = np.where(
            better, dc, best_dc[r_src_start:r_src_end, c_src_start:c_src_end]
        )
        has_down[r_src_start:r_src_end, c_src_start:c_src_end] |= better

    rr, cc = np.indices((n_rows, n_cols))
    dst_r = np.where(has_down, rr + best_dr, parent_r)
    dst_c = np.where(has_down, cc + best_dc, parent_c)
    valid_dst = dst_r >= 0
    down_idx_2d = np.where(valid_dst, dst_r * n_cols + dst_c, -1)
    down_idx = down_idx_2d.ravel()

    # Accumulate in descending filled-elevation order (guaranteed DAG)
    order = np.argsort(filled.ravel())[::-1]
    accum = np.zeros(n_cells, dtype=np.float64)
    for idx in order:
        d = down_idx[idx]
        if d >= 0:
            accum[d] += accum[idx] + 1.0

    flow_accum = accum.reshape(n_rows, n_cols)
    sca = (flow_accum + 1.0) * cell_size_m
    slope_clamped = np.maximum(slope_deg.astype(np.float64), TWI_MIN_SLOPE_DEG)
    twi = np.log(sca / np.tan(np.radians(slope_clamped)))
    return twi.astype(np.float32)


def compute_tpi(dem_bottom_up, radius_m, cell_size_m):
    """Topographic position index: elevation minus circular neighborhood mean."""
    rad_cells = max(1, int(round(radius_m / cell_size_m)))
    yy, xx = np.ogrid[-rad_cells : rad_cells + 1, -rad_cells : rad_cells + 1]
    kernel = (xx * xx + yy * yy <= rad_cells * rad_cells).astype(np.float64)

    dem = dem_bottom_up.astype(np.float64)
    valid = np.isfinite(dem).astype(np.float64)
    dem_zero = np.where(np.isfinite(dem), dem, 0.0)

    sum_elev = convolve(dem_zero, kernel, mode="constant", cval=0.0)
    sum_cnt = convolve(valid, kernel, mode="constant", cval=0.0)
    focal_mean = np.where(sum_cnt > 0, sum_elev / sum_cnt, dem)
    tpi = dem - focal_mean
    return tpi.astype(np.float32)


def process_raw_layers():
    """Derive the 8 bottom-up .npy layers and metadata from RAW_DIR."""
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    # Load DEM (top-down TIFF -> bottom-up float32)
    dem_top_down = np.asarray(Image.open(RAW_DIR / "dem_3dep.tif"), dtype=np.float32)
    if dem_top_down.shape != (N_ROWS, N_COLS):
        raise RuntimeError(f"Expected DEM shape {(N_ROWS, N_COLS)}, got {dem_top_down.shape}")
    dem = np.flipud(dem_top_down)
    print(f"DEM loaded: min={np.nanmin(dem):.1f}m, max={np.nanmax(dem):.1f}m, nan={int(np.isnan(dem).sum())}")

    # Load NLCD and resample by nearest-neighbor using its GeoTIFF affine transform
    # (MRLC WCS 1.0.0 snaps the extent to native grid corners and records the true
    # affine matrix in ModelTransformationTag 34264).
    nlcd_img = Image.open(RAW_DIR / "nlcd_2016.tif")
    nlcd_top_down = np.asarray(nlcd_img, dtype=np.uint8)
    if 34264 in nlcd_img.tag_v2:
        m = nlcd_img.tag_v2[34264]
        sx, ox, sy, oy = float(m[0]), float(m[3]), float(m[5]), float(m[7])
    elif 33550 in nlcd_img.tag_v2 and 33922 in nlcd_img.tag_v2:
        sc = nlcd_img.tag_v2[33550]
        tp = nlcd_img.tag_v2[33922]
        sx, ox, sy, oy = float(sc[0]), float(tp[3]), -float(sc[1]), float(tp[4])
    else:
        sx, ox, sy, oy = float(CELL_SIZE_M), ORIGIN_X, -float(CELL_SIZE_M), Y_MAX

    cell_x = ORIGIN_X + (np.arange(N_COLS) + 0.5) * CELL_SIZE_M
    cell_y = ORIGIN_Y + (np.arange(N_ROWS) + 0.5) * CELL_SIZE_M
    src_col = np.clip(np.floor((cell_x - ox) / sx).astype(int), 0, nlcd_top_down.shape[1] - 1)
    src_row = np.clip(np.floor((cell_y - oy) / sy).astype(int), 0, nlcd_top_down.shape[0] - 1)
    landcover = nlcd_top_down[np.ix_(src_row, src_col)]
    print(f"NLCD loaded & affine-aligned: unique codes = {sorted(int(v) for v in np.unique(landcover))}")

    # Rasterize SSURGO soils
    with open(RAW_DIR / "ssurgo_polygons.json") as f:
        soil_records = json.load(f)
    drain_arr, hydro_arr, wtdepth_arr = rasterize_soils(soil_records)
    cov_pct = 100.0 * np.mean(drain_arr > 0)
    print(
        f"Soils rasterized ({len(soil_records)} polygons): "
        f"drainage coverage={cov_pct:.1f}%, wtdepth min={wtdepth_arr.min():.1f}in max={wtdepth_arr.max():.1f}in"
    )

    # Derive slope, aspect, TWI, TPI
    slope_arr, aspect_arr = compute_slope_and_aspect(dem, CELL_SIZE_M)
    print(f"Slope/aspect derived: slope max={slope_arr.max():.1f} deg, flat cells={int((aspect_arr < 0).sum())}")

    wetness_arr = compute_twi_d8(dem, slope_arr, CELL_SIZE_M)
    print(f"TWI derived: min={wetness_arr.min():.2f}, max={wetness_arr.max():.2f}")

    exposure_arr = compute_tpi(dem, EXPOSURE_RADIUS_M, CELL_SIZE_M)
    print(f"TPI derived: min={exposure_arr.min():.2f}m, max={exposure_arr.max():.2f}m")

    # Save bottom-up arrays matching data/site*/ convention
    np.save(OUT_DIR / "landcover.npy", landcover)
    np.save(OUT_DIR / "soil_drain_code.npy", drain_arr)
    np.save(OUT_DIR / "hydro_group_code.npy", hydro_arr)
    np.save(OUT_DIR / "water_table_depth_in.npy", wtdepth_arr)
    np.save(OUT_DIR / "slope_degrees.npy", slope_arr)
    np.save(OUT_DIR / "aspect_degrees.npy", aspect_arr)
    np.save(OUT_DIR / "wetness_index.npy", wetness_arr)
    np.save(OUT_DIR / "exposure_index.npy", exposure_arr)

    with open(OUT_DIR / "drainage_classes.json", "w") as f:
        json.dump({str(code): name for name, code in DRAINAGE_CLASS_CODES.items()}, f, indent=2)
    with open(OUT_DIR / "hydro_groups.json", "w") as f:
        json.dump({str(code): name for name, code in HYDRO_GROUP_CODES.items()}, f, indent=2)

    # Copy Eugene Airport (EUG) wind rose from site_phytophthora (already Eugene's primary station)
    shutil.copyfile(DATA_ROOT / "site_phytophthora" / "wind_rose.json", OUT_DIR / "wind_rose.json")

    # Approximate centroid lat/lon via simple inverse around Eugene center
    cx = (ORIGIN_X + X_MAX) / 2.0
    cy = (ORIGIN_Y + Y_MAX) / 2.0
    # Compute exact centroid lat/lon using iterative inversion of latlon_to_utm10n
    lat_c, lon_c = 44.05, -123.10
    for _ in range(10):
        tx, ty = latlon_to_utm10n(lat_c, lon_c)
        # Local finite-difference Jacobian
        dlat = 1e-5
        dlon = 1e-5
        tx_lat, ty_lat = latlon_to_utm10n(lat_c + dlat, lon_c)
        tx_lon, ty_lon = latlon_to_utm10n(lat_c, lon_c + dlon)
        j = np.array([
            [(tx_lat - tx) / dlat, (tx_lon - tx) / dlon],
            [(ty_lat - ty) / dlat, (ty_lon - ty) / dlon],
        ])
        delta = np.linalg.solve(j, np.array([cx - tx, cy - ty]))
        lat_c += float(delta[0])
        lon_c += float(delta[1])

    grid_meta = {
        "origin_x": ORIGIN_X,
        "origin_y": ORIGIN_Y,
        "resolution_m": CELL_SIZE_M,
        "n_rows": N_ROWS,
        "n_cols": N_COLS,
        "area_size_m": max(N_ROWS, N_COLS) * CELL_SIZE_M,
        "crs": "EPSG:32610",
        "array_row_convention": "bottom-up (row 0 = origin_y)",
        "centroid_lat": lat_c,
        "centroid_lon": lon_c,
        "sources": {
            "dem": "USGS 3DEP Elevation ImageServer (30m)",
            "landcover": "MRLC NLCD 2016 WCS (30m)",
            "soil": "USDA NRCS Soil Data Access SSURGO muaggatt",
        },
    }
    with open(OUT_DIR / "grid_meta.json", "w") as f:
        json.dump(grid_meta, f, indent=2)

    print(f"Wrote Eugene-wide 30m grid ({N_ROWS}x{N_COLS}) to {OUT_DIR.relative_to(PROJECT_ROOT)}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--fetch-only", action="store_true")
    parser.add_argument("--process-only", action="store_true")
    args = parser.parse_args()

    if not args.process_only:
        fetch_raw_layers()
    if not args.fetch_only:
        process_raw_layers()


if __name__ == "__main__":
    main()
