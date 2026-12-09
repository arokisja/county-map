"""
build_map.py

Makes data/us-counties.json, the county outlines the website draws.

It uses the same Census boundary file as process_photos.py (downloading it the
first time), simplifies the shapes so the page loads quickly, and saves them in
TopoJSON format, a compact map format that stores each shared border once.

Run it once from this folder:
    python build_map.py

You only need to run it again if you move to a newer Census year
(see BOUNDARY_URL in process_photos.py) or change the settings below.
"""

import sys
import time

from process_photos import ROOT, load_counties

OUTPUT = ROOT / "data" / "us-counties.json"

# How much to smooth the outlines, in degrees (0.0003 is about 30 meters).
# Bigger = smaller file and rougher edges; smaller = sharper edges, bigger file.
SIMPLIFY = 0.0003

# How finely coordinates are stored. 1,000,000 keeps outlines accurate to about
# 30 meters, which matters when you zoom in to street level.
QUANTIZE = 1_000_000


def main():
    try:
        import topojson as tp
    except ImportError:
        sys.exit("The topojson package isn't installed. Run:  python -m pip install -r requirements.txt")

    print("Loading county boundaries...")
    counties = load_counties()

    # Keep only what the website needs: the 5-digit code and the full name
    if "NAMELSAD" in counties.columns:
        names = counties["NAMELSAD"]
    else:
        names = counties["NAME"] + " County"
    counties = counties.assign(fips=counties["GEOID"], name=names)[["fips", "name", "geometry"]]
    counties = counties.reset_index(drop=True)

    print(f"Building the map from {len(counties):,} counties. This can take several minutes...")
    start = time.time()
    topo = tp.Topology(
        counties,
        prequantize=False,       # keep exact coordinates so shared borders line up
        toposimplify=SIMPLIFY,
        topoquantize=QUANTIZE,
    )
    OUTPUT.parent.mkdir(exist_ok=True)
    OUTPUT.write_text(topo.to_json(), encoding="utf-8")

    size_mb = OUTPUT.stat().st_size / 1_000_000
    print(f"Saved {OUTPUT.relative_to(ROOT)} ({size_mb:.1f} MB) in {time.time() - start:.0f} seconds.")
    if size_mb > 8:
        print("  That's on the large side. Raise SIMPLIFY at the top of build_map.py "
              "(for example to 0.0006) and run this again.")


if __name__ == "__main__":
    main()