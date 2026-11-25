"""
Converts the engine's computed risk rasters into real georeferenced
GeoTIFFs. The inputs are plain numpy arrays plus <basename>_grid_meta.json.
run_real_site_risk_raster.py writes them in the arcpy-free venv. The
GeoTIFFs can then be loaded into PathogenProject.aprx.

Run this with ArcGIS Pro's Python. Run it after run_real_site_risk_raster.py
has produced the outputs/*.npy files:

    "C:\\Program Files\\ArcGIS\\Pro\\bin\\Python\\envs\\arcgispro-py3\\python.exe" ^
        import_risk_raster.py
"""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import arcpy
import numpy as np

import site_registry

OUTPUTS_DIR = Path(__file__).resolve().parent.parent.parent / "outputs"
TARGET_SR = arcpy.SpatialReference(32610)  # must match export_site_layers.py

# output basenames written by run_real_site_risk_raster.py
OUTPUT_BASENAMES = [f"{e['prefix']}_risk" for e in site_registry.load_sites()]


def import_one(output_basename):
    risk_path = OUTPUTS_DIR / f"{output_basename}.npy"
    meta_path = OUTPUTS_DIR / f"{output_basename}_grid_meta.json"
    out_raster_path = str(OUTPUTS_DIR / f"{output_basename}.tif")

    if not risk_path.exists():
        print(f"SKIP (missing): {risk_path}")
        return

    with open(meta_path) as f:
        meta = json.load(f)

    risk = np.load(risk_path).astype(np.float32)
    # Engine arrays are bottom-up (row 0 = origin_y). NumPyArrayToRaster
    # expects top-down (row 0 = north). RasterToNumPyArray also uses
    # top-down order.
    risk_top_down = np.flipud(risk)

    lower_left = arcpy.Point(meta["origin_x"], meta["origin_y"])
    raster = arcpy.NumPyArrayToRaster(
        risk_top_down, lower_left,
        x_cell_size=meta["resolution_m"], y_cell_size=meta["resolution_m"],
        value_to_nodata=-1,
    )
    arcpy.management.DefineProjection(raster, TARGET_SR)
    arcpy.management.CopyRaster(raster, out_raster_path)

    print(f"Wrote {out_raster_path}")


def main():
    arcpy.env.overwriteOutput = True
    for output_basename in OUTPUT_BASENAMES:
        import_one(output_basename)


if __name__ == "__main__":
    main()
