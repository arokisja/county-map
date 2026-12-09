// =============================================================
// app.js: draws the county map and handles all the clicking.
//
// The page has two views drawn in the same <svg>:
//   National view  Albers projection (the familiar US shape).
//                  Only whole states respond to the mouse.
//   State view     Mercator projection fitted to one state, so
//                  north is straight up and photos line up with
//                  their counties. Counties respond to the mouse,
//                  and a selected county shows a real street map.
//
// Reading order if you're new to JavaScript:
//   1. Settings (things you might change)
//   2. init()              runs once when the page loads
//   3. drawNational()      builds the US map
//   4. setUpStateView()    builds the (empty) state view and zooming
//   5. enterState() / showCountry()   switching between views
//   6. selectCounty()      highlight, star, panel, street map
//   7. Street-map tiles, panel, tooltip, counter, helpers
// =============================================================


// ---------- 1. Settings ----------

// Where your photo list lives (made by process_photos.py)
const PHOTOS_FILE = "data/photos.json";

// County outlines, made by build_map.py from the latest Census boundaries
const MAP_FILE = "data/us-counties.json";

// Street-map images. OpenStreetMap is free for light personal use, as long as
// the credit line in the corner stays visible.
const TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const MAX_TILES = 120;       // most map squares loaded at once
const MAX_TILE_ZOOM = 19;    // most detailed level OpenStreetMap offers

const ZOOM_MS = 750;         // how long the zoom animation takes, in milliseconds
const STAR_SIZE = 260;       // star area in screen pixels
const STATE_MAX_ZOOM = 512;  // how far you can zoom into a state (enough for street level)

// The map is drawn on a 975 x 610 "canvas"; the browser scales it to fit.
const WIDTH = 975;
const HEIGHT = 610;

// Where a state sits on that canvas: [[left, top], [right, bottom]].
// The top gap leaves room for the title.
const STATE_BOX = [[30, 90], [WIDTH - 30, HEIGHT - 24]];

// Alaska's Aleutian Islands cross the 180° line, which would make a Mercator
// map of the whole state tiny. Fit Alaska to this box instead.
const ALASKA_BOX = {
  type: "Feature",
  geometry: { type: "MultiPoint", coordinates: [[-179.5, 51.0], [-129.5, 71.5]] }
};

// The 50 states + DC, by FIPS code. Territories are left out because
// the national projection can't place them.
const STATE_NAMES = {
  "01": "Alabama", "02": "Alaska", "04": "Arizona", "05": "Arkansas", "06": "California",
  "08": "Colorado", "09": "Connecticut", "10": "Delaware", "11": "District of Columbia",
  "12": "Florida", "13": "Georgia", "15": "Hawaii", "16": "Idaho", "17": "Illinois",
  "18": "Indiana", "19": "Iowa", "20": "Kansas", "21": "Kentucky", "22": "Louisiana",
  "23": "Maine", "24": "Maryland", "25": "Massachusetts", "26": "Michigan", "27": "Minnesota",
  "28": "Mississippi", "29": "Missouri", "30": "Montana", "31": "Nebraska", "32": "Nevada",
  "33": "New Hampshire", "34": "New Jersey", "35": "New Mexico", "36": "New York",
  "37": "North Carolina", "38": "North Dakota", "39": "Ohio", "40": "Oklahoma", "41": "Oregon",
  "42": "Pennsylvania", "44": "Rhode Island", "45": "South Carolina", "46": "South Dakota",
  "47": "Tennessee", "48": "Texas", "49": "Utah", "50": "Vermont", "51": "Virginia",
  "53": "Washington", "54": "West Virginia", "55": "Wisconsin", "56": "Wyoming"
};
const STATE_FIPS = new Set(Object.keys(STATE_NAMES));


// ---------- Page elements we'll update ----------
const mapWrap    = document.getElementById("map-wrap");
const counterEl  = document.getElementById("counter");
const backBtn    = document.getElementById("back-btn");
const tooltip    = document.getElementById("tooltip");
const messageEl  = document.getElementById("message");
const mapCredit  = document.getElementById("map-credit");
const panel      = document.getElementById("panel");
const closeBtn   = document.getElementById("close-btn");
const photoLink  = document.getElementById("panel-photo-link");
const photoImg   = document.getElementById("panel-photo");
const panelTitle = document.getElementById("panel-title");
const panelState = document.getElementById("panel-state");
const panelCap   = document.getElementById("panel-caption");
const panelFacts = document.getElementById("panel-facts");


// ---------- Variables that change while you use the page ----------
let us;                       // the downloaded outlines
let countyObject;             // the county layer inside that file
let counties = [];            // every county shape
let states = [];              // every state shape
let stateMesh;                // lines between states
let photos = {};              // contents of photos.json

let svg, defs, stateDefs, zoom;
let nationalProjection, nationalPath, nationalG;
let stateProjection, statePath;
let stateG, stateZoomG, neighborLayer, stateCountyLayer, stateCountyPaths;
let tileBack, tileFront, outlinePath, stateBorderPath, neighborHitLayer, starLayer, clipShape;

let currentState = null;      // e.g. "36" in New York's view, null in the national view
let selected = null;          // the selected county, or null
let currentTransform = null;  // current zoom/pan inside the state view
let starPoint = null;         // [x, y] of the star, or null

let tileZ = null;             // street-map detail level currently shown
let tileFrame = null;
let tileRecompute = false;
let tileBackTimer = null;

const stateNames = new Map();        // "36" -> "New York"
const stateShapes = new Map();       // "36" -> outline of New York
const countiesPerState = new Map();  // "36" -> 62


// ---------- 2. Start everything ----------
init();

async function init() {
  if (location.protocol === "file:") {
    showMessage(
      "Open this page through the local server",
      "You opened the file directly, so the browser won't let it read the photo list. " +
      "In VS Code's terminal, run <code>python -m http.server 8000</code> in this folder, " +
      "then go to <code>http://localhost:8000</code>."
    );
    return;
  }

  if (typeof d3 === "undefined" || typeof topojson === "undefined") {
    showMessage(
      "The map libraries didn't load",
      "This page downloads its mapping code from the internet. Check your connection and refresh."
    );
    return;
  }

  try {
    us = await d3.json(MAP_FILE);
  } catch (err) {
    console.error(err);
    showMessage(
      "The county outlines didn't load",
      "data/us-counties.json is missing or unreadable. In VS Code's terminal, run " +
      "<code>python build_map.py</code> to make it, then refresh."
    );
    return;
  }

  try {
    const response = await fetch(PHOTOS_FILE, { cache: "no-store" });
    if (!response.ok) throw new Error("HTTP " + response.status);
    photos = await response.json();
  } catch (err) {
    console.error(err);
    showMessage(
      "data/photos.json couldn't be read",
      "Either the file is missing or it has a typo (a missing comma or quote is the usual cause). " +
      "If you edited it by hand, undo your last change or re-run <code>python process_photos.py</code>."
    );
    return;
  }

  currentTransform = d3.zoomIdentity;
  drawNational();
  setUpStateView();
  setUpControls();
  updateCounter();
}


// ---------- 3. The national view ----------
function drawNational() {
  svg = d3.select("#map").attr("viewBox", `0 0 ${WIDTH} ${HEIGHT}`);

  nationalProjection = d3.geoAlbersUsa().scale(1300).translate([WIDTH / 2, HEIGHT / 2]);
  nationalPath = d3.geoPath(nationalProjection);

  // The map file holds one layer, the counties. States and borders are built from it.
  countyObject = Object.values(us.objects)[0];
  const countyGeoms = countyObject.geometries.filter(g => STATE_FIPS.has(fipsOf(g).slice(0, 2)));
  counties = countyGeoms.map(g => fixWinding(topojson.feature(us, g)));

  // Each state's outline = its counties merged together
  d3.group(countyGeoms, g => fipsOf(g).slice(0, 2)).forEach((geoms, st) => {
    states.push({
      type: "Feature",
      id: st,
      properties: { name: STATE_NAMES[st] },
      geometry: fixWinding(topojson.merge(us, geoms))
    });
  });

  // Borders between counties in different states
  stateMesh = topojson.mesh(us, countyObject,
    (a, b) => a !== b && fipsOf(a).slice(0, 2) !== fipsOf(b).slice(0, 2));

  states.forEach(s => {
    stateNames.set(pad(s.id, 2), s.properties.name);
    stateShapes.set(pad(s.id, 2), s);
  });
  counties.forEach(c => {
    const st = fipsOf(c).slice(0, 2);
    countiesPerState.set(st, (countiesPerState.get(st) || 0) + 1);
  });

  const knownFips = new Set(counties.map(fipsOf));
  Object.keys(photos).forEach(f => {
    if (!knownFips.has(f)) console.warn(`photos.json has an entry for ${f}, but no county has that code.`);
  });

  defs = svg.append("defs");

  // Background: clicking it goes back to the whole country
  svg.append("rect")
    .attr("class", "ocean")
    .attr("width", WIDTH)
    .attr("height", HEIGHT)
    .on("click", () => { if (currentState) showCountry(); });

  nationalG = svg.append("g").attr("class", "national");

  // Counties with photos get an image pattern as their fill
  counties.forEach(c => {
    const f = fipsOf(c);
    if (photos[f]) addPhotoPattern(defs, `np-${f}`, nationalPath.bounds(c), photos[f]);
  });

  // Counties are just for looks here: they ignore the mouse
  nationalG.append("g")
      .attr("pointer-events", "none")
    .selectAll("path")
    .data(counties)
    .join("path")
      .attr("class", "county")
      .attr("d", nationalPath)
      .attr("vector-effect", "non-scaling-stroke")
      .style("fill", d => photos[fipsOf(d)] ? `url(#np-${fipsOf(d)})` : null);

  nationalG.append("path")
    .datum(stateMesh)
    .attr("class", "state-borders")
    .attr("d", nationalPath)
    .attr("vector-effect", "non-scaling-stroke");

  nationalG.append("path")
    .datum(topojson.mesh(us, countyObject, (a, b) => a === b))   // the outer edge of the country
    .attr("class", "nation-border")
    .attr("d", nationalPath)
    .attr("vector-effect", "non-scaling-stroke");

  // Invisible state shapes on top: these are what you hover and click
  nationalG.append("g")
    .selectAll("path")
    .data(states)
    .join("path")
      .attr("class", "state-hit")
      .attr("d", nationalPath)
      .attr("vector-effect", "non-scaling-stroke")
      .on("click", (event, d) => { event.stopPropagation(); enterState(pad(d.id, 2)); })
      .on("pointerenter", function () { d3.select(this).raise(); })
      .on("pointermove", (event, d) => showTooltip(event, d.properties.name, stateProgress(pad(d.id, 2))))
      .on("pointerleave", hideTooltip);
}

// A "pattern" is an image that SVG can use as a fill color.
// It's sized to the county's bounding box so the photo covers the county.
function addPhotoPattern(container, id, bounds, photo) {
  const [[x0, y0], [x1, y1]] = bounds;
  const w = x1 - x0;
  const h = y1 - y0;
  if (!(w > 0 && h > 0)) return;

  container.append("pattern")
      .attr("id", id)
      .attr("patternUnits", "userSpaceOnUse")
      .attr("x", x0).attr("y", y0)
      .attr("width", w).attr("height", h)
    .append("image")
      .attr("href", photo.thumb)
      .attr("width", w).attr("height", h)
      .attr("preserveAspectRatio", "xMidYMid slice");
}


// ---------- 4. The state view (filled in when you pick a state) ----------
function setUpStateView() {
  stateDefs = svg.append("defs");   // photo patterns for the current state

  // The selected county's outline, used to trim the street map to its shape
  clipShape = defs.append("clipPath").attr("id", "county-clip").append("path");

  stateG = svg.append("g").attr("class", "state-view").style("display", "none");
  stateZoomG = stateG.append("g");    // everything in here zooms and pans together

  neighborLayer    = stateZoomG.append("g").attr("class", "neighbors");
  stateCountyLayer = stateZoomG.append("g");
  const tileLayer  = stateZoomG.append("g")
    .attr("clip-path", "url(#county-clip)")
    .attr("pointer-events", "none");
  tileBack  = tileLayer.append("g");  // previous detail level, shown while new squares load
  tileFront = tileLayer.append("g");
  outlinePath      = stateZoomG.append("path").attr("class", "selected-outline").attr("vector-effect", "non-scaling-stroke");
  stateBorderPath  = stateZoomG.append("path").attr("class", "state-borders").attr("vector-effect", "non-scaling-stroke");
  neighborHitLayer = stateZoomG.append("g");
  starLayer        = stateZoomG.append("g");

  // Zooming (scroll wheel, pinch, drag) only works inside a state
  zoom = d3.zoom()
    .scaleExtent([1, STATE_MAX_ZOOM])
    .translateExtent([[0, 0], [WIDTH, HEIGHT]])
    .filter(event => currentState !== null && (!event.ctrlKey || event.type === "wheel") && !event.button)
    .on("zoom", event => {
      currentTransform = event.transform;
      stateZoomG.attr("transform", event.transform);
      positionStar();
      scheduleTiles(false);           // fill in newly visible map squares
    })
    .on("end", () => scheduleTiles(true));  // pick a sharper/coarser detail level
  svg.call(zoom).on("dblclick.zoom", null);

  // When the panel opens or the window resizes, the map changes size
  new ResizeObserver(() => scheduleTiles(true)).observe(svg.node());
}

function buildStateView(st) {
  // A Mercator map fitted to this state
  stateProjection = d3.geoMercator().fitExtent(STATE_BOX, st === "02" ? ALASKA_BOX : stateShapes.get(st));
  statePath = d3.geoPath(stateProjection);

  // Only draw neighbors that could be on screen
  const nearby = b => b[1][0] > -WIDTH && b[0][0] < 2 * WIDTH && b[1][1] > -HEIGHT && b[0][1] < 2 * HEIGHT;
  const mine = [];
  const others = [];
  counties.forEach(c => {
    if (fipsOf(c).startsWith(st)) mine.push(c);
    else if (nearby(statePath.bounds(c))) others.push(c);
  });

  stateDefs.selectAll("*").remove();
  mine.concat(others).forEach(c => {
    const f = fipsOf(c);
    if (photos[f]) addPhotoPattern(stateDefs, `sp-${f}`, statePath.bounds(c), photos[f]);
  });
  const photoFill = d => photos[fipsOf(d)] ? `url(#sp-${fipsOf(d)})` : null;

  // Neighboring states' counties: faded, just for context
  neighborLayer.selectAll("path")
    .data(others, fipsOf)
    .join("path")
      .attr("class", "county")
      .attr("d", statePath)
      .attr("vector-effect", "non-scaling-stroke")
      .style("fill", photoFill);

  // This state's counties: these respond to the mouse
  stateCountyPaths = stateCountyLayer.selectAll("path")
    .data(mine, fipsOf)
    .join("path")
      .attr("class", "county")
      .attr("d", statePath)
      .attr("vector-effect", "non-scaling-stroke")
      .style("fill", photoFill)
      .on("click", (event, d) => { event.stopPropagation(); selectCounty(d); })
      .on("pointerenter", function () { d3.select(this).raise(); })
      .on("pointermove", (event, d) =>
        showTooltip(event, countyName(d), photos[fipsOf(d)] ? "Photographed" : "No photo yet"))
      .on("pointerleave", hideTooltip);

  stateBorderPath.attr("d", statePath(stateMesh));

  // Neighboring states act as buttons: click one to jump to it
  neighborHitLayer.selectAll("path")
    .data(states.filter(s => pad(s.id, 2) !== st && nearby(statePath.bounds(s))), s => s.id)
    .join("path")
      .attr("class", "state-hit")
      .attr("d", statePath)
      .attr("vector-effect", "non-scaling-stroke")
      .on("click", (event, d) => { event.stopPropagation(); enterState(pad(d.id, 2)); })
      .on("pointerenter", function () { d3.select(this).raise(); })
      .on("pointermove", (event, d) => showTooltip(event, d.properties.name, stateProgress(pad(d.id, 2))))
      .on("pointerleave", hideTooltip);
}


// ---------- 5. Switching views ----------
function enterState(st) {
  const fromNational = currentState === null;
  currentState = st;
  clearSelection();
  closePanel();
  hideTooltip();

  buildStateView(st);
  svg.call(zoom.transform, d3.zoomIdentity);   // start the state view un-zoomed

  stateG.interrupt().style("display", null).style("opacity", 0);

  if (fromNational) {
    // Zoom the US map toward the state while the state view fades in on top,
    // so the switch of projections looks like one smooth zoom
    nationalG.attr("pointer-events", "none")
      .interrupt()
      .transition().duration(motionMs())
      .attr("transform", nationalTransformFor(st))
      .style("opacity", 0);
    stateG.transition().duration(motionMs()).style("opacity", 1);
  } else {
    stateG.transition().duration(motionMs() / 2).style("opacity", 1);
  }

  backBtn.hidden = false;
  updateCounter();
}

function showCountry() {
  if (currentState === null) return;
  currentState = null;
  clearSelection();
  closePanel();
  hideTooltip();

  stateG.interrupt()
    .transition().duration(motionMs())
    .style("opacity", 0)
    .on("end", () => stateG.style("display", "none"));

  nationalG.attr("pointer-events", null)
    .interrupt()
    .transition().duration(motionMs())
    .attr("transform", "translate(0,0) scale(1)")
    .style("opacity", 1);

  backBtn.hidden = true;
  updateCounter();
}

// The zoom on the US map that puts a state where the state view draws it
function nationalTransformFor(st) {
  const [[x0, y0], [x1, y1]] = nationalPath.bounds(stateShapes.get(st));
  const [[bx0, by0], [bx1, by1]] = STATE_BOX;
  const k = Math.min((bx1 - bx0) / (x1 - x0), (by1 - by0) / (y1 - y0));
  const tx = (bx0 + bx1) / 2 - k * (x0 + x1) / 2;
  const ty = (by0 + by1) / 2 - k * (y0 + y1) / 2;
  return `translate(${tx},${ty}) scale(${k})`;
}


// ---------- 6. Selecting a county ----------
function selectCounty(d) {
  clearSelection();
  selected = d;
  const fips = fipsOf(d);
  const photo = photos[fips];

  stateCountyPaths.filter(c => fipsOf(c) === fips).classed("selected", true);

  // Magenta border around the selected county
  const outline = statePath(d);
  outlinePath.attr("d", outline);

  if (photo) {
    // Street map, trimmed to the county's shape (photographed counties only)
    clipShape.attr("d", outline);
    if (mapCredit) mapCredit.hidden = false;
    scheduleTiles(true);

    // Star where the photo was taken
    if (Number.isFinite(photo.lat) && Number.isFinite(photo.lon)) {
      starPoint = stateProjection([photo.lon, photo.lat]);
      starLayer.append("path")
        .attr("class", "star")
        .attr("d", d3.symbol(d3.symbolStar, STAR_SIZE)())
        .attr("vector-effect", "non-scaling-stroke");
      positionStar();
    }
  }

  openPanel(d, photo);
}

function clearSelection() {
  selected = null;
  starPoint = null;
  if (stateCountyPaths) stateCountyPaths.classed("selected", false);
  if (outlinePath) outlinePath.attr("d", null);
  if (clipShape) clipShape.attr("d", null);
  if (tileFront) tileFront.selectAll("*").remove();
  if (tileBack) tileBack.selectAll("*").remove();
  if (starLayer) starLayer.selectAll("*").remove();
  tileZ = null;
  if (mapCredit) mapCredit.hidden = true;
}

// Keep the star the same size on screen no matter how far you've zoomed
function positionStar() {
  if (!starPoint) return;
  starLayer.select(".star")
    .attr("transform", `translate(${starPoint[0]},${starPoint[1]}) scale(${1 / currentTransform.k})`);
}

function setUpControls() {
  backBtn.addEventListener("click", showCountry);
  closeBtn.addEventListener("click", () => { clearSelection(); closePanel(); });

  document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    if (!panel.hidden) { clearSelection(); closePanel(); }
    else if (currentState) showCountry();
  });
}


// ---------- 7. Street-map tiles ----------
// Web maps are made of 256-pixel squares ("tiles"). At detail level z the whole
// world is 2^z squares wide. We work out which squares cover the part of the
// selected county that's on screen, and draw them as images.

function scheduleTiles(recompute) {
  tileRecompute = tileRecompute || recompute;
  if (tileFrame) return;
  tileFrame = requestAnimationFrame(() => {
    tileFrame = null;
    const r = tileRecompute;
    tileRecompute = false;
    updateTiles(r);
  });
}

function updateTiles(recompute) {
  if (!selected || !photos[fipsOf(selected)] || !stateProjection) return;

  const rect = svg.node().getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const unitPx = Math.min(rect.width / WIDTH, rect.height / HEIGHT);  // screen pixels per map unit
  const t = currentTransform;
  const s = stateProjection.scale();
  const [tx, ty] = stateProjection.translate();

  // Pick the detail level that makes squares about 256 pixels on screen
  let z = tileZ;
  if (recompute || z === null) {
    z = Math.round(Math.log2((2 * Math.PI * s * t.k * unitPx) / 256));
    z = Math.max(0, Math.min(MAX_TILE_ZOOM, z));
  }

  // The visible area, in map units (the svg can show a bit beyond the 975x610 box)
  const visW = rect.width / unitPx;
  const visH = rect.height / unitPx;
  const [ax0, ay0] = t.invert([(WIDTH - visW) / 2, (HEIGHT - visH) / 2]);
  const [ax1, ay1] = t.invert([(WIDTH + visW) / 2, (HEIGHT + visH) / 2]);

  // ...overlapped with the selected county
  const [[bx0, by0], [bx1, by1]] = statePath.bounds(selected);
  const x0 = Math.max(ax0, bx0), x1 = Math.min(ax1, bx1);
  const y0 = Math.max(ay0, by0), y1 = Math.min(ay1, by1);
  if (x0 >= x1 || y0 >= y1) return;   // county is off screen

  // Find the squares, dropping to a coarser level if there would be too many
  let tiles;
  for (;;) {
    const n = 2 ** z;
    const size = (2 * Math.PI * s) / n;        // one square, in map units
    const originX = tx - Math.PI * s;          // top-left corner of the world
    const originY = ty - Math.PI * s;
    const c0 = Math.floor((x0 - originX) / size);
    const c1 = Math.floor((x1 - originX) / size);
    const r0 = Math.max(0, Math.floor((y0 - originY) / size));
    const r1 = Math.min(n - 1, Math.floor((y1 - originY) / size));

    if ((c1 - c0 + 1) * (r1 - r0 + 1) <= MAX_TILES || z === 0) {
      tiles = [];
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const wrappedC = ((c % n) + n) % n;
          tiles.push({
            key: `${z}/${c}/${r}`,
            url: TILE_URL.replace("{z}", z).replace("{x}", wrappedC).replace("{y}", r),
            x: originX + c * size,
            y: originY + r * size,
            size
          });
        }
      }
      break;
    }
    z--;
  }

  // Changing detail level: keep the old squares underneath until the new ones load
  if (tileZ !== null && z !== tileZ) {
    tileBack.selectAll("*").remove();
    tileFront.selectAll("image").each(function () { tileBack.node().appendChild(this); });
    clearTimeout(tileBackTimer);
    tileBackTimer = setTimeout(() => tileBack.selectAll("*").remove(), 1500);
  }
  tileZ = z;

  const overlap = 0.5 / (t.k * unitPx);   // half a pixel, hides hairline gaps between squares
  tileFront.selectAll("image")
    .data(tiles, d => d.key)
    .join(enter => enter.append("image").attr("href", d => d.url))
      .attr("x", d => d.x)
      .attr("y", d => d.y)
      .attr("width", d => d.size + overlap)
      .attr("height", d => d.size + overlap);
}


// ---------- Side panel ----------
function openPanel(d, photo) {
  const st = fipsOf(d).slice(0, 2);
  panelFacts.replaceChildren();
  panel.classList.toggle("empty", !photo);

  if (photo) {
    photoImg.src = photo.full;
    photoImg.alt = photo.caption || `Photo taken in ${photo.county || countyName(d)}`;
    photoLink.href = photo.full;
    photoLink.hidden = false;

    panelTitle.textContent = photo.county || countyName(d);
    panelCap.textContent = photo.caption || "";

    if (photo.date) {
      const when = photo.time ? `${formatDate(photo.date)} at ${formatTime(photo.time)}` : formatDate(photo.date);
      addFact("Taken", when);
    }
    if (Number.isFinite(photo.lat) && Number.isFinite(photo.lon)) {
      const link = document.createElement("a");
      link.href = `https://www.google.com/maps?q=${photo.lat},${photo.lon}`;
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = `${photo.lat.toFixed(4)}, ${photo.lon.toFixed(4)}`;
      addFact("Location", link);
    }
  } else {
    photoLink.hidden = true;
    photoImg.removeAttribute("src");
    panelTitle.textContent = countyName(d);
    panelCap.textContent = "No photo yet.";

    // Link to the county in Google Maps, for planning a visit
    const place = `${countyName(d)}, ${stateNames.get(st) || ""}`;
    const link = document.createElement("a");
    link.href = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = "View on Google Maps";
    addFact("Map", link);
  }

  panelState.textContent = stateNames.get(st) || "";
  panel.hidden = false;
  panel.scrollTop = 0;
}

function closePanel() {
  panel.hidden = true;
}

function addFact(label, value) {
  const dt = document.createElement("dt");
  dt.textContent = label;
  const dd = document.createElement("dd");
  if (typeof value === "string") dd.textContent = value;
  else dd.appendChild(value);
  panelFacts.append(dt, dd);
}


// ---------- Tooltip ----------
function showTooltip(event, title, subtitle) {
  if (event.pointerType === "touch") return;   // no hover labels on phones
  const [x, y] = d3.pointer(event, mapWrap);

  tooltip.replaceChildren();
  const main = document.createElement("div");
  main.textContent = title;
  const sub = document.createElement("div");
  sub.className = "tip-sub";
  sub.textContent = subtitle;
  tooltip.append(main, sub);

  tooltip.style.left = x + "px";
  tooltip.style.top = y + "px";
  tooltip.style.transform = x > mapWrap.clientWidth - 240
    ? "translate(calc(-100% - 12px), -50%)"
    : "translate(12px, -50%)";
  tooltip.hidden = false;
}

function hideTooltip() {
  tooltip.hidden = true;
}


// ---------- Counter in the title block ----------
function photographedIn(st) {
  return Object.keys(photos).filter(f => f.startsWith(st)).length;
}

function stateProgress(st) {
  return `${photographedIn(st)} of ${countiesPerState.get(st) || 0} counties photographed`;
}

function updateCounter() {
  if (currentState) {
    const total = countiesPerState.get(currentState) || 0;
    counterEl.innerHTML =
      `<strong>${photographedIn(currentState)}</strong> of ${total} counties in ${escapeHtml(stateNames.get(currentState))}`;
  } else {
    const done = Object.keys(photos).filter(f => STATE_FIPS.has(f.slice(0, 2))).length;
    let total = 0;
    countiesPerState.forEach(v => { total += v; });
    counterEl.innerHTML =
      `<strong>${done.toLocaleString()}</strong> of ${total.toLocaleString()} counties photographed`;
  }
}


// ---------- Small helpers ----------
// A county's 5-digit code, e.g. "36067". Works for features and for the raw
// shapes inside the map file.
function fipsOf(item) {
  const p = item.properties || {};
  return pad(p.fips ?? p.GEOID ?? item.id ?? "", 5);
}

// A county's full name, e.g. "Onondaga County" or "Capitol Planning Region"
function countyName(d) {
  const p = d.properties || {};
  return p.name ?? p.NAMELSAD ?? p.NAME ?? fipsOf(d);
}

// D3 reads a shape's outline by the direction it runs: an outer edge has to go
// one way and a hole the other. If an outer edge runs backwards, D3 thinks the
// shape is the whole world minus that county and paints over the entire map.
// This flips any outline that runs the wrong way.
function fixWinding(item) {
  const geometry = item.type === "Feature" ? item.geometry : item;
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates]
                 : geometry.type === "MultiPolygon" ? geometry.coordinates
                 : [];
  polygons.forEach(rings => {
    rings.forEach((ring, i) => {
      const area = d3.geoArea({ type: "Polygon", coordinates: [ring] });
      const isOuterEdge = i === 0;
      // An outer edge should enclose a small area; a hole, nearly the whole globe
      if (isOuterEdge ? area > 2 * Math.PI : area < 2 * Math.PI) ring.reverse();
    });
  });
  return item;
}

function pad(value, length) {
  return String(value).padStart(length, "0");
}

// "2026-12-20" -> "December 20, 2026"
function formatDate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString("en-US", {
    year: "numeric", month: "long", day: "numeric"
  });
}

// "14:33" -> "2:33 PM"
function formatTime(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  if (!Number.isInteger(h) || !Number.isInteger(m)) return hhmm;
  const suffix = h < 12 ? "AM" : "PM";
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${hour12}:${String(m).padStart(2, "0")} ${suffix}`;
}

function motionMs() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : ZOOM_MS;
}

function showMessage(title, htmlBody) {
  messageEl.innerHTML = `<div><h2>${escapeHtml(title)}</h2><p>${htmlBody}</p></div>`;
  messageEl.hidden = false;
  counterEl.textContent = "";
}

function escapeHtml(text) {
  return String(text ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[c]);
}