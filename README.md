<p align="center">
  <img src="docs/logo.png" width="128" alt="Travel Atlas logo">
</p>

<h1 align="center">Travel Atlas</h1>

<p align="center"><b>Every place you've been, on one map.</b><br>
No account, no ads, no server of its own. Works offline and installs like an app.</p>

<p align="center"><a href="https://thiagofelicissimo.github.io/travel-atlas/">▶ Open the app</a> · <a href="#install">Install on your phone</a></p>

<p align="center">
  <img src="docs/map.png" width="250" alt="World map with visited countries coloured and dots on visited cities">
  <img src="docs/city.png" width="250" alt="A city window listing the years visited">
  <img src="docs/stats.png" width="250" alt="Totals of cities and countries, by continent and year">
</p>

## What it does
- Search 112,000 cities offline, or OpenStreetMap for villages and landmarks.
- Note the years you visited, and look at one year at a time with the calendar button.
- Tap a coloured country to see where you went.
- See everything in a list, sorted by name, with a filter, and totals by continent and year.
- Pick the map colours.
- Export and import backups, or sync devices through your own private GitHub repository.

<p align="center">
  <img src="docs/year.png" width="250" alt="The map showing only the places visited in one year">
  <img src="docs/list.png" width="250" alt="Visited places grouped by country, with a filter">
</p>

## Use
- On a computer, scroll or pinch to zoom, and drag to move the map.
- Tap **+**, or **+ Add a city** in a country's window, to add a city (its country is coloured too), then **+ Add a visit** for each year. On a phone, years already added are ticked on the year wheel.
- Open a place from the list to change its years, show it on the map, or delete it with the bin button.
- Close a window with the **×** where **+** was, or tap outside it. **‹ Back** goes one step back.
- Pick a year with the calendar button. **All** shows every year again.
- Village or landmark missing? Press **Search online** under the results.
- Without sync, use Settings > **Export backup** after each trip and keep the file off your phone. Your places live in the browser, and clearing its data deletes them.

## Install
Open the app in Chrome on Android, then menu > **Add to Home screen** > **Install**. It opens full screen: swipe from the edge to see the clock and battery. When a new version is published, the app offers an Update button. A welcome window explains all this on the first visit, and the **i** button in Settings opens it again.

## Privacy
| What | Where it goes |
| --- | --- |
| Your places and years | Stay in your browser |
| Map pictures | Downloaded from OpenStreetMap for the area you view |
| **Search online** | Sends what you typed to OpenStreetMap, only when pressed |
| Sync (optional) | Your private GitHub repository. The token stays in your browser |

The app itself is served by GitHub Pages, which sees ordinary web requests.

## Sync between devices (optional)
Sync involves two separate repositories:

| | App repository | Data repository |
| --- | --- | --- |
| Holds | The app's code | Your places and years |
| Example | `travel-atlas` (this one, or your fork) | `travel-atlas-data` |
| Visibility | Public | Private |

Forking this repository copies only the app. You create the data repository yourself, and your token gives the app access to it and nothing else.

Your own copy of the app is **recommended for sync, not required**. You can use [the published app](https://thiagofelicissimo.github.io/travel-atlas/) with your own data repository.

The reason for the recommendation: your token is saved only in your browser, but the app's code needs to read it, so whoever publishes the app could change what that code does with it. A token set up as below can only reach your data repository, so the most that is at risk is your travel data.

<details>
<summary>Setup steps (also in the app: Settings, then <b>Sync between devices</b>)</summary>

1. On GitHub, create the data repository: a **private**, separate one called `travel-atlas-data`.
2. GitHub Settings > Developer settings > Personal access tokens > Fine-grained tokens. Give access to the data repository only, with Contents: Read and write.
3. In the app, open Settings > **Sync between devices**, enter `owner/travel-atlas-data` and the token, then Connect. Do this on each device.

The app syncs when opened and after each change, and shows a warning on the map if syncing fails. If a device is lost, delete the token on GitHub.
</details>

To see how smoothly the app runs on a device, tap the "Vibecoded by" line in Settings five times: a small readout shows frame rate, stutters and load times. Five more taps turn it off.

## Run your own copy
Fork this repository, then Settings > Pages > Deploy from a branch > `main`, `/ (root)`. It is plain HTML, CSS and JavaScript, with no build step. To try it on a computer, serve the folder (for example `python3 -m http.server`) and open the address shown.

When you change an app file, also change `CACHE` in `sw.js`, or installed copies keep the old version. For a big file listed under `KEPT` there (cities, outlines, flags, Leaflet, icons), update its hash too.

## Credits and licence
- Code: [MIT](LICENSE).
- Cities: [GeoNames](https://www.geonames.org), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), trimmed to name, country, position and population.
- Country borders: [Natural Earth](https://www.naturalearthdata.com), public domain, changed to follow the ISO 3166 list of countries: Western Sahara is drawn whole, Crimea in Ukraine, the Golan Heights in Syria, Northern Cyprus in Cyprus and Somaliland in Somalia. Kosovo, which is not on the list, stays separate.
- Flags: [flag-icons](https://github.com/lipis/flag-icons), [MIT](flags-LICENSE.txt).
- Map and online search: © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).
- Map library: [Leaflet](https://leafletjs.com), [BSD 2-Clause](leaflet-LICENSE.txt).

<sub>Vibecoded by Thiago Felicissimo with Claude Sonnet 5.6.</sub>
