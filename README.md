# My Travel Map

Cities and countries you have visited, with dates. No ads, no account. Data stays on your devices, plus your own private GitHub repository if you turn on sync.

## Put it online (GitHub Pages)
1. Create a public repository and upload all these files to its top level.
2. Settings > Pages > Deploy from a branch > `main`, `/ (root)`.
3. Open the address shown there in Chrome on Android, then menu > Add to Home screen > Install.

When a new version is published, the app offers an Update button.

## Use
- Tap **+** to add a city or country, then add the years you visited.
- The list button shows everything you visited. Open a place to change its years, show it on the map or delete it.
- Tap a coloured country to see what you visited there.
- The calendar button shows one year at a time.
- The chart button shows stats: totals, share of the world, continents and years.
- Village or landmark missing? Press **Search online** under the results (what you typed is sent to OpenStreetMap).
- Settings > Map colours to change the look of visited countries.
- Settings > Export backup after each trip, and keep the file off your phone.

## Full screen
The installed app opens full screen. Swipe from the edge to see the clock and battery.

## Sync between devices (optional)
These steps are also in the app: Settings, then **?** next to Sync between devices.

1. On GitHub, create a **private** repository called `travel-map-data`.
2. Settings > Developer settings > Personal access tokens > Fine-grained tokens. Give access to that repository only, with Contents: Read and write.
3. In the app, open Settings, enter `owner/travel-map-data` and the token, then Connect. Do this on each device.

The app syncs when opened and after each change, and shows a warning on the map if syncing fails. The token is stored only in that browser. If a device is lost, delete the token on GitHub.

## Credits
City data: GeoNames (CC BY 4.0). Country shapes: Natural Earth. Map tiles and online search: OpenStreetMap. Map library: Leaflet.
