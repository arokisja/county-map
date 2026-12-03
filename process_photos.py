"""
process_photos.py

Turns the photos in photos_inbox/ into website-ready images and updates
data/photos.json, which the map reads.

For each photo it:
  1. reads the GPS location and date your phone saved inside the file (EXIF),
  2. works out which county that point is in,
  3. saves a small thumbnail (img/thumb/) and a larger web copy (img/full/),
  4. records everything in data/photos.json under the county's 5-digit FIPS code.

Run it from this folder:
    python process_photos.py              normal run
    python process_photos.py --replace    let a new photo replace a county's existing photo
    python process_photos.py --rebuild    redo every photo, even ones already processed

Fixing locations, dates or adding captions: edit manual_locations.csv (see README).
"""

import argparse
import csv
import json
import sys
import time
import urllib.request
import warnings
import zipfile
from datetime import datetime
from pathlib import Path

try:
    from PIL import Image, ImageOps
except ImportError:
    sys.exit("Pillow isn't installed. Run:  python -m pip install -r requirements.txt")

# iPhone photos are often .HEIC; this add-on lets Pillow open them.
try:
    from pillow_heif import register_heif_opener
    register_heif_opener()
    HEIC_SUPPORTED = True
except ImportError:
    HEIC_SUPPORTED = False


# ---------- Settings ----------
ROOT = Path(__file__).resolve().parent
INBOX = ROOT / "photos_inbox"
THUMB_DIR = ROOT / "img" / "thumb"
FULL_DIR = ROOT / "img" / "full"
DATA_FILE = ROOT / "data" / "photos.json"
MANUAL_CSV = ROOT / "manual_locations.csv"

# Census county boundaries (2018 vintage, which matches the county codes the map uses)
BOUNDARY_DIR = ROOT / "boundaries"
BOUNDARY_URL = "https://www2.census.gov/geo/tiger/GENZ2018/shp/cb_2018_us_county_500k.zip"
BOUNDARY_ZIP = BOUNDARY_DIR / "cb_2018_us_county_500k.zip"
BOUNDARY_SHP = BOUNDARY_DIR / "cb_2018_us_county_500k.shp"

THUMB_SIZE = 480     # longest side in pixels, used to fill the county on the map
FULL_SIZE = 1800     # longest side in pixels, shown in the side panel
JPEG_QUALITY = 82

# If a photo lands just outside every county (on a beach, a pier, a boat),
# use the nearest county as long as it's within this many kilometers.
NEAREST_KM = 5

PHOTO_EXTENSIONS = {".jpg", ".jpeg", ".png", ".heic", ".heif", ".webp", ".tif", ".tiff"}

STATES = {
    "01": ("AL", "Alabama"), "02": ("AK", "Alaska"), "04": ("AZ", "Arizona"),
    "05": ("AR", "Arkansas"), "06": ("CA", "California"), "08": ("CO", "Colorado"),
    "09": ("CT", "Connecticut"), "10": ("DE", "Delaware"), "11": ("DC", "District of Columbia"),
    "12": ("FL", "Florida"), "13": ("GA", "Georgia"), "15": ("HI", "Hawaii"),
    "16": ("ID", "Idaho"), "17": ("IL", "Illinois"), "18": ("IN", "Indiana"),
    "19": ("IA", "Iowa"), "20": ("KS", "Kansas"), "21": ("KY", "Kentucky"),
    "22": ("LA", "Louisiana"), "23": ("ME", "Maine"), "24": ("MD", "Maryland"),
    "25": ("MA", "Massachusetts"), "26": ("MI", "Michigan"), "27": ("MN", "Minnesota"),
    "28": ("MS", "Mississippi"), "29": ("MO", "Missouri"), "30": ("MT", "Montana"),
    "31": ("NE", "Nebraska"), "32": ("NV", "Nevada"), "33": ("NH", "New Hampshire"),
    "34": ("NJ", "New Jersey"), "35": ("NM", "New Mexico"), "36": ("NY", "New York"),
    "37": ("NC", "North Carolina"), "38": ("ND", "North Dakota"), "39": ("OH", "Ohio"),
    "40": ("OK", "Oklahoma"), "41": ("OR", "Oregon"), "42": ("PA", "Pennsylvania"),
    "44": ("RI", "Rhode Island"), "45": ("SC", "South Carolina"), "46": ("SD", "South Dakota"),
    "47": ("TN", "Tennessee"), "48": ("TX", "Texas"), "49": ("UT", "Utah"),
    "50": ("VT", "Vermont"), "51": ("VA", "Virginia"), "53": ("WA", "Washington"),
    "54": ("WV", "West Virginia"), "55": ("WI", "Wisconsin"), "56": ("WY", "Wyoming"),
}

# Census "LSAD" codes -> the word that follows the name ("Onondaga County", "Orleans Parish")
LSAD_SUFFIX = {
    "06": "County", "15": "Parish", "04": "Borough", "03": "City and Borough",
    "05": "Census Area", "12": "Municipality", "25": "city", "00": "",
}


# ---------- Reading location and date from the photo ----------
GPS_IFD = 0x8825
EXIF_IFD = 0x8769
TAG_DATETIME_ORIGINAL = 36867
TAG_DATETIME_DIGITIZED = 36868
TAG_DATETIME = 306


def _number(value):
    """EXIF stores numbers as fractions; turn one into a float."""
    if isinstance(value, tuple) and len(value) == 2:
        return value[0] / value[1]
    return float(value)


def _degrees(dms, ref):
    """Convert (degrees, minutes, seconds) + 'N'/'S'/'E'/'W' to a signed decimal."""
    d, m, s = (_number(x) for x in dms)
    result = d + m / 60 + s / 3600
    if isinstance(ref, bytes):
        ref = ref.decode(errors="ignore")
    return -result if str(ref).strip().upper() in ("S", "W") else result


def read_exif(img):
    """Return (lat, lon, date, time) from a photo. Any of them can be None."""
    lat = lon = date = taken_time = None
    try:
        exif = img.getexif()
    except Exception:
        return None, None, None, None

    gps = exif.get_ifd(GPS_IFD)
    if gps:
        try:
            lat = _degrees(gps[2], gps[1])
            lon = _degrees(gps[4], gps[3])
            if lat == 0 and lon == 0:      # some apps write 0,0 when there's no fix
                lat = lon = None
        except (KeyError, TypeError, ValueError, ZeroDivisionError):
            lat = lon = None

    sub = exif.get_ifd(EXIF_IFD)
    raw = sub.get(TAG_DATETIME_ORIGINAL) or sub.get(TAG_DATETIME_DIGITIZED) or exif.get(TAG_DATETIME)
    if raw:
        try:
            taken = datetime.strptime(str(raw).strip()[:19], "%Y:%m:%d %H:%M:%S")
            date = taken.date().isoformat()
            taken_time = taken.strftime("%H:%M")
        except ValueError:
            pass

    return lat, lon, date, taken_time


# ---------- Working out the county ----------
def load_counties():
    """Load Census county shapes (downloads them the first time, about 11 MB)."""
    try:
        import geopandas as gpd
    except ImportError:
        sys.exit("geopandas isn't installed. Run:  python -m pip install -r requirements.txt")

    if not BOUNDARY_SHP.exists():
        BOUNDARY_DIR.mkdir(exist_ok=True)
        if not BOUNDARY_ZIP.exists():
            print("Downloading Census county boundaries (one time only)...")
            try:
                urllib.request.urlretrieve(BOUNDARY_URL, BOUNDARY_ZIP)
            except Exception as err:
                sys.exit(
                    f"Couldn't download the county boundaries ({err}).\n"
                    f"Download this file in your browser:\n  {BOUNDARY_URL}\n"
                    f"and put it (still zipped) in:\n  {BOUNDARY_DIR}"
                )
        with zipfile.ZipFile(BOUNDARY_ZIP) as z:
            z.extractall(BOUNDARY_DIR)

    counties = gpd.read_file(BOUNDARY_SHP).to_crs(epsg=4326)
    counties = counties[counties["STATEFP"].isin(STATES.keys())].reset_index(drop=True)
    return counties


def find_county(counties, lat, lon):
    """Return info about the county containing (lat, lon), or None."""
    from shapely.geometry import Point
    point = Point(lon, lat)

    matches = counties.sindex.query(point, predicate="intersects")
    note = ""
    if len(matches) > 0:
        row = counties.iloc[matches[0]]
    else:
        # Not inside any county: try the nearest one (coastline photos)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            distances = counties.distance(point)       # in degrees
        nearest = distances.idxmin()
        km = distances[nearest] * 111                   # ~111 km per degree
        if km > NEAREST_KM:
            return None
        row = counties.loc[nearest]
        note = f" (just offshore; using nearest county, {km:.1f} km away)"

    state_abbr, state_name = STATES[row["STATEFP"]]
    suffix = LSAD_SUFFIX.get(str(row.get("LSAD", "06")), "County")
    name = f"{row['NAME']} {suffix}".strip()
    return {
        "fips": row["GEOID"],
        "county": name,
        "state": state_abbr,
        "state_name": state_name,
        "note": note,
    }


# ---------- Manual fixes (manual_locations.csv) ----------
def parse_time(text):
    """'14:30', '2:30 PM' or '2:30pm' -> '14:30'. Returns None if it can't tell."""
    text = text.strip().upper().replace(".", "")
    for fmt in ("%H:%M", "%I:%M %p", "%I:%M%p", "%H:%M:%S"):
        try:
            return datetime.strptime(text, fmt).strftime("%H:%M")
        except ValueError:
            pass
    return None

def load_manual():
    """Read manual_locations.csv into {filename: {lat, lon, date, caption}}."""
    fixes = {}
    if not MANUAL_CSV.exists():
        return fixes
    with open(MANUAL_CSV, newline="", encoding="utf-8-sig") as f:
        for i, row in enumerate(csv.DictReader(f), start=2):
            name = (row.get("filename") or "").strip()
            if not name:
                continue
            fix = {}
            try:
                if (row.get("lat") or "").strip():
                    fix["lat"] = float(row["lat"])
                if (row.get("lon") or "").strip():
                    fix["lon"] = float(row["lon"])
            except ValueError:
                print(f"  ! manual_locations.csv line {i}: lat/lon must be plain numbers like 42.98 and -76.02")
                continue
            if (row.get("date") or "").strip():
                fix["date"] = row["date"].strip()
            if (row.get("time") or "").strip():
                parsed = parse_time(row["time"])
                if parsed is None:
                    print(f"  ! manual_locations.csv line {i}: time should look like 14:30 or 2:30 PM")
                else:
                    fix["time"] = parsed                
            if (row.get("caption") or "").strip():
                fix["caption"] = row["caption"].strip()
            fixes[name.lower()] = fix
    return fixes


# ---------- Saving images ----------
def save_web_images(img, fips):
    img = ImageOps.exif_transpose(img)      # rotate phone photos the right way up
    img = img.convert("RGB")
    THUMB_DIR.mkdir(parents=True, exist_ok=True)
    FULL_DIR.mkdir(parents=True, exist_ok=True)

    for folder, size in ((FULL_DIR, FULL_SIZE), (THUMB_DIR, THUMB_SIZE)):
        copy = img.copy()
        copy.thumbnail((size, size), Image.LANCZOS)
        # Saved without EXIF, so the web copies don't carry your phone's metadata
        copy.save(folder / f"{fips}.jpg", "JPEG", quality=JPEG_QUALITY, optimize=True, progressive=True)

    # "?v=..." makes browsers fetch the new image if you replace a photo
    version = int(time.time())
    return f"img/thumb/{fips}.jpg?v={version}", f"img/full/{fips}.jpg?v={version}"


def delete_web_images(fips):
    for folder in (THUMB_DIR, FULL_DIR):
        (folder / f"{fips}.jpg").unlink(missing_ok=True)


# ---------- Main ----------
def main():
    parser = argparse.ArgumentParser(description="Add photos from photos_inbox/ to the county map.")
    parser.add_argument("--replace", action="store_true",
                        help="let a new photo replace a county's existing photo")
    parser.add_argument("--rebuild", action="store_true",
                        help="reprocess every photo, even ones already done")
    args = parser.parse_args()

    INBOX.mkdir(exist_ok=True)
    DATA_FILE.parent.mkdir(exist_ok=True)

    data = {}
    if DATA_FILE.exists():
        try:
            data = json.loads(DATA_FILE.read_text(encoding="utf-8") or "{}")
        except json.JSONDecodeError as err:
            sys.exit(f"data/photos.json has a typo near line {err.lineno}. Fix it, then run this again.")

    files = sorted(p for p in INBOX.iterdir() if p.suffix.lower() in PHOTO_EXTENSIONS)
    if not files:
        print(f"No photos found in {INBOX}\nCopy your photos into that folder and run this again.")
        return

    if not HEIC_SUPPORTED and any(p.suffix.lower() in (".heic", ".heif") for p in files):
        print("  ! Found .HEIC photos but pillow-heif isn't installed; they'll be skipped.\n"
              "    Fix: python -m pip install pillow-heif")

    # Clear out the sample photos that came with the project
    demo = [f for f, entry in data.items() if entry.get("demo")]
    if demo:
        for f in demo:
            data.pop(f)
            delete_web_images(f)
        print(f"Removed {len(demo)} sample entries that came with the project.")

    manual = load_manual()
    counties = None   # loaded the first time a photo needs it

    source_to_fips = {entry.get("source", "").lower(): f for f, entry in data.items()}
    added = updated = unchanged = 0
    problems = []

    print(f"Checking {len(files)} photo(s)...\n")
    for photo_path in files:
        key = photo_path.name.lower()
        fix = manual.get(key, {})
        previous_fips = source_to_fips.get(key)

        # Already done, and nothing new to apply? Skip it (fast re-runs).
        if previous_fips and not fix and not args.rebuild:
            unchanged += 1
            continue

        try:
            img = Image.open(photo_path)
        except Exception as err:
            problems.append(f"{photo_path.name}: couldn't open it ({err})")
            continue

        lat, lon, date, taken_time = read_exif(img)
        lat = fix.get("lat", lat)
        lon = fix.get("lon", lon)
        date = fix.get("date", date)
        taken_time = fix.get("time", taken_time)

        if lat is None or lon is None:
            problems.append(f"{photo_path.name}: no GPS location in the file. "
                            f"Add a row for it in manual_locations.csv.")
            continue

        if counties is None:
            print("Loading county boundaries...")
            counties = load_counties()
        county = find_county(counties, lat, lon)
        if county is None:
            problems.append(f"{photo_path.name}: {lat:.4f}, {lon:.4f} isn't in any US county. "
                            f"Check the location in manual_locations.csv.")
            continue

        fips = county["fips"]
        existing = data.get(fips)
        if existing and existing.get("source", "").lower() != key and not args.replace:
            problems.append(f"{photo_path.name}: {county['county']}, {county['state']} already has "
                            f"{existing.get('source')}. Kept the old one (use --replace to swap).")
            continue

        # This photo used to be assigned to a different county (location was corrected)
        if previous_fips and previous_fips != fips:
            data.pop(previous_fips, None)
            delete_web_images(previous_fips)

        thumb, full = save_web_images(img, fips)

        # Keep a caption you typed into photos.json earlier, unless the CSV has one
        old_caption = existing.get("caption", "") if existing and existing.get("source", "").lower() == key else ""
        data[fips] = {
            "county": county["county"],
            "state": county["state"],
            "state_name": county["state_name"],
            "lat": round(lat, 6),
            "lon": round(lon, 6),
            "date": date or "",
            "time": taken_time or "",
            "caption": fix.get("caption", old_caption),
            "thumb": thumb,
            "full": full,
            "source": photo_path.name,
        }

        if existing or previous_fips:
            updated += 1
            print(f"  updated  {county['county']}, {county['state']}  <-  {photo_path.name}{county['note']}")
        else:
            added += 1
            print(f"  added    {county['county']}, {county['state']}  <-  {photo_path.name}{county['note']}")

    DATA_FILE.write_text(json.dumps(dict(sorted(data.items())), indent=2) + "\n", encoding="utf-8")

    print(f"\nDone: {added} added, {updated} updated, {unchanged} already up to date. "
          f"{len(data)} counties photographed in total.")
    if problems:
        print(f"\n{len(problems)} photo(s) need attention:")
        for p in problems:
            print("  ! " + p)


if __name__ == "__main__":
    main()
