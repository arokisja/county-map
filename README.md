# County by County: setup guide

This folder is a complete website. It runs on your own computer for testing, and later goes online for free with GitHub Pages. Every step below is written for Windows with VS Code.

## What's in the folder

```
county-map/
├── index.html            the web page (structure: title, map area, side panel)
├── style.css             how it looks (colors, fonts, layout)
├── app.js                how it behaves (draws the map, zooming, clicking)
├── process_photos.py     Python script that adds your photos to the map
├── manual_locations.csv  where you add captions or fix a photo's location
├── requirements.txt      the Python packages the script needs
├── data/photos.json      the list of photographed counties (the script writes this)
├── img/thumb/            small photo copies used to fill counties on the map
├── img/full/             larger copies shown in the side panel
├── photos_inbox/         you drop your original photos here
├── .gitignore            tells GitHub which folders NOT to upload
└── .nojekyll             a blank file GitHub Pages needs; leave it alone
```

It comes with three sample photos (Onondaga, Manhattan, Tompkins) so you can test right away. They're removed automatically the first time you process a real photo.

You never edit `photos.json` or the `img` folders by hand. You put photos in `photos_inbox`, run the script, and it does the rest.

---

## Part 1: One-time setup (about 15 minutes)

**1. Unzip the folder.** Right-click the downloaded `county-map.zip`, choose **Extract All**, and extract it somewhere easy to find, such as `Documents`. Open the result and check that `index.html` sits directly inside a folder called `county-map`. If you see `county-map\county-map\index.html`, use the inner folder from here on.

**2. Open it in VS Code.** In VS Code, go to **File → Open Folder**, select the `county-map` folder, and click **Select Folder**. If VS Code asks whether you trust the authors, choose **Yes**. The file list on the left should now show `index.html`, `app.js`, and the rest.

**3. Open a terminal.** Go to **Terminal → New Terminal** (or press ``Ctrl+` ``). A panel opens at the bottom with a line ending in something like `...\county-map>`. That means anything you type runs inside this folder, which is exactly what you want.

**4. Check Python.** Type this and press Enter:

```
python --version
```

You want `Python 3.10` or newer. If you get "not recognized" or the Microsoft Store opens, try `py --version` instead. If that works, type `py` everywhere this guide says `python`.

**5. Install the Python packages.** In the same terminal:

```
python -m pip install -r requirements.txt
```

This installs Pillow (images), pillow-heif (iPhone .HEIC photos), and GeoPandas (finding which county a point is in). It takes a minute or two and ends with a line starting `Successfully installed`. You only do this once.

---

## Part 2: See the map with the sample photos

**1. Start the local web server.** In the terminal:

```
python -m http.server 8000
```

You'll see `Serving HTTP on :: port 8000`. This turns your computer into a tiny web server that only you can reach. Leave it running; that terminal is now busy until you stop it.

Why you need this: browsers refuse to let a page read data files when you just double-click `index.html`. If you ever do that by accident, the page tells you to use the server instead.

**2. Open the page.** In Chrome, Edge, or Firefox, go to:

```
http://localhost:8000
```

You need an internet connection, because the page downloads the mapping library and the county outlines.

**3. Try everything.** You should be able to:

1. See the whole US with three New York counties filled in by the sample pictures, and "3 of 3,1xx counties photographed" in the top left.
2. Hover over any county to see its name.
3. Click anywhere in New York to zoom into the state. Other states fade, and the counter switches to "3 of 62 counties in New York".
4. Click Onondaga County. The picture is replaced by the magenta highlight, a star appears where the photo was taken, and the side panel opens with the full photo, date, and coordinates.
5. Click a blank county to see "No photo yet".
6. Close the panel with the × or the Escape key, then click **Show whole country** (or click the water, or press Escape again) to zoom back out.
7. Use the scroll wheel or trackpad to zoom freely, and drag to pan.

**4. Stop the server** when you're done by clicking in that terminal and pressing `Ctrl+C`.

Tip: you can run two terminals at once. Click the **+** at the top right of the terminal panel to open a second one. Keep the server running in one and run the photo script in the other.

---

## Part 3: Adding your own photos

**1. Get the original photos onto your PC, with their location data.** Your phone saves the GPS location inside each photo, and the script depends on it.

- On an iPhone, make sure location is on for the camera: **Settings → Privacy & Security → Location Services → Camera → While Using the App**.
- Ways that usually keep the location: a USB cable with the Windows **Photos** app's Import button, the **iCloud for Windows** app, or downloading from iCloud.com or Google Photos.
- Ways that often strip it: texting, emailing, or messaging the photo to yourself, and screenshots.
- `.HEIC` files from an iPhone are fine; the script converts them.

**2. Copy the photos into `photos_inbox`.** Use File Explorer to drop the originals into the `photos_inbox` folder. Don't rename or resize them first.

**3. Run the script.** In a terminal in VS Code (not the one running the server):

```
python process_photos.py
```

The first run downloads Census county boundaries (about 11 MB, one time only). The output looks like this:

```
Removed 3 sample entries that came with the project.
Loading county boundaries...
Checking 2 photo(s)...

  added    Onondaga County, NY  <-  IMG_4821.HEIC
  added    Madison County, NY  <-  IMG_4830.HEIC

Done: 2 added, 0 updated, 0 already up to date. 2 counties photographed in total.
```

Any problems appear at the end, starting with `!`, along with what to do about each one.

**4. Refresh the browser.** If the server isn't running, start it again (Part 2, step 1). Then reload the page. If a new photo doesn't show, press `Ctrl+Shift+R` to force a full refresh.

**One photo per county.** If you add a second photo for a county that already has one, the script keeps the old one and tells you. To swap in the new one instead, run:

```
python process_photos.py --replace
```

Re-running the script is always safe. Photos it already handled are skipped, so runs stay fast. To redo everything from scratch (for example, after changing image sizes), use `--rebuild`.

---

## Part 4: Captions and fixing locations

Open `manual_locations.csv` in VS Code. It has one header line:

```
filename,lat,lon,date,caption
```

Add one line per photo you want to adjust. You only need to fill in the parts you want to change, and the filename must match the file in `photos_inbox`:

```
filename,lat,lon,date,caption
IMG_4821.HEIC,,,,"Sunset over Green Lakes"
IMG_4830.HEIC,42.9112,-75.6644,2026-12-20,"Chittenango Falls"
```

The first line only adds a caption. The second also gives the location and date, for a photo that lost its GPS data. Use plain decimal numbers for coordinates (west longitudes are negative). An easy way to find them: right-click a spot in Google Maps and click the numbers at the top of the menu to copy them. Put the caption in quotes if it contains a comma. Save the file, then run `python process_photos.py` again.

Photos listed in the CSV get re-processed on every run so your changes always apply. Seeing them listed as "updated" each time is normal.

You can also open the CSV in Excel. When saving, choose the **CSV UTF-8** format.

**A privacy note.** The star marks the exact spot each photo was taken, and once the site is online, anyone can see it. For a photo taken at your house or a friend's, put rounded or nearby coordinates in the CSV, or use a different photo. The web copies of your photos have their hidden metadata removed, and your originals in `photos_inbox` never get uploaded.

---

## Part 5: Putting it online for free (GitHub Pages)

**1. Make a GitHub account** at github.com if you don't already have one.

**2. Install GitHub Desktop** from desktop.github.com and sign in with your GitHub account. This app uploads your folder for you, so you don't need to learn Git commands.

**3. Turn the folder into a repository.** In GitHub Desktop, go to **File → Add local repository**, choose your `county-map` folder, and click **Add repository**. It will say the folder isn't a Git repository yet; click the **create a repository** link in that message. Keep the name `county-map` (it becomes part of your web address), leave Git ignore set to **None** (the folder already has one), and click **Create repository**.

**4. Upload it.** Click **Publish repository** at the top. **Uncheck "Keep this code private"**, because free accounts can only host public repositories with GitHub Pages. Click **Publish repository**.

**5. Turn on the website.** On github.com, open your `county-map` repository, then go to **Settings → Pages** (in the left sidebar). Under **Build and deployment**, set Source to **Deploy from a branch**, set the branch to **main** and the folder to **/ (root)**, and click **Save**. Wait a couple of minutes and refresh. The page will show your link:

```
https://YOUR-USERNAME.github.io/county-map/
```

**6. Updating the site later.** Every time you add photos:

1. Run `python process_photos.py`.
2. Open GitHub Desktop. It lists the changed files (new images and `photos.json`).
3. Type a short summary in the box at the bottom left, such as "Add Madison County", and click **Commit to main**.
4. Click **Push origin** at the top.

The live site updates within a minute or two.

**About size limits.** GitHub recommends keeping a Pages site under about 1 GB. Each county uses roughly half a megabyte with the default settings, so New York (62 counties) is tiny. The whole country would come to around 1.5 GB, so when you get to a few thousand counties, lower `FULL_SIZE` in `process_photos.py` and run `--rebuild`, or move the images to another free host.

---

## Part 6: Changing how it looks

- **Site name:** in `index.html`, change the text in `<title>` (the browser tab) and in `<h1>` (the heading on the map).
- **Colors and fonts:** in `style.css`, everything is set in the block at the top. The second block sets the colors for dark mode.
- **Star size and zoom speed:** the settings at the top of `app.js`.
- **Image sizes and quality:** the settings at the top of `process_photos.py`. Run with `--rebuild` afterward.

After editing a web file, save it and refresh the browser. The server doesn't need restarting.

---

## Part 7: Troubleshooting

**The page says "Open this page through the local server".** You opened `index.html` by double-clicking it. Start the server (Part 2) and go to `http://localhost:8000`.

**`python` is not recognized.** Try `py` instead. If neither works, Python isn't on your PATH. In VS Code, press `Ctrl+Shift+P`, run **Python: Select Interpreter**, choose your Python, and open a new terminal.

**The browser says "This site can't be reached" at localhost:8000.** The server isn't running, or it was started in a different folder. Make sure the terminal line ends in `county-map>` before running the server command.

**The server says the address is already in use.** Another server is already running. Use a different number, `python -m http.server 8001`, and go to `http://localhost:8001`.

**The page says the photo list couldn't be read.** You probably hand-edited `data/photos.json` and broke it, often with a missing comma or quote. Undo the edit (`Ctrl+Z` in VS Code), or delete the file and run the script again with `--rebuild`.

**"No GPS location in the file."** That photo lost its location data. Add a line for it to `manual_locations.csv` (Part 4).

**"Isn't in any US county."** The coordinates are wrong or point to open water. Check them in Google Maps and fix them in the CSV.

**`pip install` fails on GeoPandas.** Run `python -m pip install --upgrade pip` and try again. If it still fails, check that your Python is 3.10 or newer.

**Something else looks wrong on the page.** Press `F12` in the browser and click the **Console** tab. Errors show up there in red, and copying that text is the fastest way to get help.

**Connecticut looks different from current maps.** The map uses the county lines from before Connecticut replaced its 8 counties with planning regions in 2022. The script uses the same older boundaries so the two always agree.

---

## Part 8: How the pieces fit together

If you want to understand the code, read it in this order:

1. **`index.html`** is the skeleton: the title, an empty `<svg>` where the map is drawn, and the hidden side panel. At the bottom it loads two libraries from the internet (D3 and topojson-client) and then `app.js`.
2. **`style.css`** controls appearance only. The rule `.county.selected` is what swaps the photo for the highlight.
3. **`app.js`** does the work, and its comments walk through each part. In short, it downloads the county outlines, draws one SVG shape per county, and fills each photographed county with an image "pattern". Clicks either zoom to a state or select a county.

The connection between the map and your photos is the **FIPS code**: every county has a unique 5-digit number (Onondaga is `36067`; the first two digits, `36`, mean New York). The Python script figures out the code for each photo, and `photos.json` stores each photo under its code. The map then looks up every county's code in that file.
