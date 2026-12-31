'use strict';
const $ = id => document.getElementById(id);
const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];

// Storage: one IndexedDB record holding every place
const db = new Promise((ok, no) => {
  const r = indexedDB.open('travel-map', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
const tx = async (mode, fn) => {
  const d = await db;
  return new Promise((ok, no) => {
    const t = d.transaction('kv', mode), req = fn(t.objectStore('kv'));
    t.oncomplete = () => ok(req.result); t.onerror = t.onabort = () => no(t.error);
  });
};

// Resolved once saved places are in memory: syncing earlier would look like deleting them
let placesLoaded;
const loaded = new Promise(ok => { placesLoaded = ok; });
let places = [], cities = [], current = null, cameFromList = false;
// One copy of the world only: no panning past its edges
const WORLD = L.latLngBounds([-85.0511, -180], [85.0511, 180]);
const map = L.map('map', { preferCanvas: true, zoomControl: false, zoomSnap: L.Browser.mobile ? .25 : .5, wheelPxPerZoomLevel: 100, maxBounds: WORLD, maxBoundsViscosity: 1 }).setView([30, 5], 2);
// Never zoom out further than the world filling the screen's width
const limitZoom = () => map.setMinZoom(Math.log2(map.getSize().x / 256));
map.on('resize', limitZoom);
limitZoom();
L.control.zoom({ position: 'bottomright' }).addTo(map);
// A computer's trackpad, as in Google Maps: a two-finger scroll or a pinch zooms, following the fingers, and
// the map is dragged to move it. A mouse wheel zooms in steps, which is left to Leaflet. This uses the same
// steps of Leaflet's as its own pinching on a phone
function trackpad() {
  const box = map.getContainer();
  let pinch = null, last = 0, mouse = false;
  const startPinch = point => {
    map._stop();
    pinch = { point, at: map.containerPointToLatLng(point), zoom: map.getZoom(), center: map.getCenter() };
    map._moveStart(true, false);
  };
  // The place under the pointer stays under it
  const zoomTo = zoom => {
    pinch.zoom = Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), zoom));
    const off = pinch.point.subtract(map.getSize().divideBy(2));
    pinch.center = map._limitCenter(map.unproject(map.project(pinch.at, pinch.zoom).subtract(off), pinch.zoom), pinch.zoom, WORLD);
    pinch.frame ??= requestAnimationFrame(() => { pinch.frame = null; map._move(pinch.center, pinch.zoom, { pinch: true, round: false }); });
  };
  const endPinch = () => {
    if (!pinch) return;
    clearTimeout(pinch.idle); cancelAnimationFrame(pinch.frame);
    const { center, zoom } = pinch;
    pinch = null;
    // It stays where the fingers left it. Ended as Leaflet ends its own animation: resetting the view
    // instead would throw every map tile away and load them again
    map._move(center, zoom);
    map._moveEnd(true);
  };
  // A drag, a button or a key right after a zoom starts from where the zoom is, not to be undone by its end
  for (const type of ['pointerdown', 'keydown']) document.addEventListener(type, endPinch, true);

  // Ahead of Leaflet's own listener, which gets only what a mouse wheel does
  document.addEventListener('wheel', e => {
    if (!box.contains(e.target) || e.target.closest('.leaflet-control')) return;
    // A browser doesn't say what is scrolling. A mouse wheel goes straight up or down in notches, a trackpad
    // in small steps either way. Judged as a scroll starts, so its glide can't change the answer
    if (e.timeStamp - last > 200) mouse = e.deltaMode !== 0 || (!e.deltaX && !!e.wheelDeltaY && e.wheelDeltaY % 120 === 0);
    last = e.timeStamp;
    // A pinch arrives as scrolling with Ctrl held
    if (!e.ctrlKey && mouse) { endPinch(); return; }
    e.preventDefault(); e.stopPropagation();
    if (!pinch) startPinch(map.mouseEventToContainerPoint(e));
    // A pinch sends smaller numbers than a scroll, so each of them counts for more
    zoomTo(pinch.zoom - Math.max(-50, Math.min(50, e.deltaY * (e.deltaMode ? 20 : 1))) / (e.ctrlKey ? 100 : 150));
    clearTimeout(pinch.idle);
    pinch.idle = setTimeout(endPinch, 180);
  }, { capture: true, passive: false });

  // Safari tells a pinch its own way
  let from = 0;
  box.addEventListener('gesturestart', e => { e.preventDefault(); startPinch(map.mouseEventToContainerPoint(e)); from = pinch.zoom; });
  box.addEventListener('gesturechange', e => { e.preventDefault(); if (pinch) zoomTo(from + Math.log2(e.scale)); });
  box.addEventListener('gestureend', e => { e.preventDefault(); endPinch(); });
}
if (!matchMedia('(pointer: coarse)').matches) trackpad();
// On a phone Leaflet would ask for tiles only once the map stops, and a flick glides on for most of a second
const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { updateWhenIdle: false, maxZoom: 18, noWrap: true, bounds: WORLD, attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>' }).addTo(map);
// The country shapes are drawn twice: sharp for what is on screen, and at low resolution
// one screen beyond each edge, so dragging never shows blank areas and memory stays low
const SoftCanvas = L.Canvas.extend({
  // Leaflet's own _update, at one pixel per point even on high-density screens
  _update() {
    if (this._map._animatingZoom && this._bounds) return;
    L.Renderer.prototype._update.call(this);
    const b = this._bounds, size = b.getSize(), canvas = this._container;
    L.DomUtil.setPosition(canvas, b.min);
    canvas.width = size.x; canvas.height = size.y;
    canvas.style.width = `${size.x}px`; canvas.style.height = `${size.y}px`;
    this._ctx.translate(-b.min.x, -b.min.y);
    this.fire('update');
  }
});
map.createPane('soft').style.zIndex = 390;
map.createPane('pins').style.zIndex = 450;
const soft = new SoftCanvas({ pane: 'soft', padding: 1 }), sharp = L.canvas();
// Cut the sharp area out of the soft drawing, or the see-through colours would add up
function cutOut() {
  if (!soft._bounds || !sharp._bounds) return;
  const { x, y } = L.DomUtil.getPosition(sharp._container).subtract(L.DomUtil.getPosition(soft._container));
  const size = sharp._bounds.getSize(), r = x + size.x, b = y + size.y;
  soft._container.style.clipPath = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ` +
    `${x}px ${y}px, ${x}px ${b}px, ${r}px ${b}px, ${r}px ${y}px, ${x}px ${y}px)`;
}
soft.on('update', cutOut);
sharp.on('update', cutOut);
let shapes, outlines = [];
// Dots are vectors: sharp at any size, and cheap to draw far beyond the screen
const dots = L.svg({ pane: 'pins', padding: 1 });
const pins = L.layerGroup().addTo(map);
// Names are markers of their own, not Leaflet tooltips: each tooltip measures itself as it is added,
// which makes the browser lay the page out once per place, slower and slower as places are added
const names = L.layerGroup().addTo(map);

// Accents, hyphens, apostrophes and dots don't count in a search
const norm = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[\s\-'’.]+/g, ' ').trim();
const region = new Intl.DisplayNames(['en'], { type: 'region' });
const countryName = cc => { try { return region.of(cc) || cc; } catch { return cc; } };
const fmt = v => { const [y, m, d] = v.split('-'); return [d && +d, m && MONTHS[m - 1], y].filter(Boolean).join(' '); };

// Map colours, from calmer to heavier. Six each: countries that touch or nearly touch never share one.
const PALETTES = [
  { id: 'earth', name: 'Earth', colours: ['#c97b63', '#6f8f7a', '#d9a85c', '#7b93ad', '#a37a94', '#8a5f45'] },
  { id: 'mediterranean', name: 'Mediterranean', colours: ['#d96c4f', '#2a7fb8', '#f0c04a', '#7a9a4a', '#b5577a', '#3fb0ac'] },
  { id: 'bright', name: 'Bright', colours: ['#ef6f6c', '#4d96d9', '#f4c542', '#57b877', '#9b72cf', '#f28c3f'] }
];
// The choice is kept on this device only
let palette = PALETTES.find(p => p.id === localStorage.getItem('palette')) || PALETTES.find(p => p.id === 'earth');
const colours = new Map(); // country code -> position in the palette
const colourOf = cc => palette.colours[colours.get(cc)];

function pickColours(features) {
  // Walk every border in steps of one degree; countries landing in the same or adjacent grid cells are neighbours
  const cells = new Map(), near = new Map();
  for (const { properties: { cc }, geometry: g } of features) {
    if (!/^[A-Z]{2}$/.test(cc)) continue;
    if (!near.has(cc)) near.set(cc, new Set());
    for (const ring of (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).flat())
      for (let i = 1; i < ring.length; i++) {
        const [a, b] = ring[i - 1], [c, d] = ring[i], n = Math.ceil(Math.hypot(c - a, d - b)) || 1;
        for (let k = 0; k <= n; k++) {
          const x = Math.floor(a + (c - a) * k / n), y = Math.floor(b + (d - b) * k / n);
          const key = `${x},${y}`;
          // Borders pass through the same square again and again: once per country is enough
          if (cells.get(key)?.has(cc)) continue;
          for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++)
            for (const o of cells.get(`${x + dx},${y + dy}`) || [])
              if (o !== cc) { near.get(cc).add(o); near.get(o).add(cc); }
          if (!cells.has(key)) cells.set(key, new Set());
          cells.get(key).add(cc);
        }
      }
  }
  // Colour the most constrained country first
  const taken = new Map([...near.keys()].map(cc => [cc, new Set()]));
  while (taken.size) {
    let cc, best = -1;
    for (const [c, t] of taken) {
      const score = t.size * 1000 + near.get(c).size;
      if (score > best) { best = score; cc = c; }
    }
    const colour = [0, 1, 2, 3, 4, 5].find(i => !taken.get(cc).has(i)) ?? 0;
    colours.set(cc, colour);
    taken.delete(cc);
    for (const o of near.get(cc)) taken.get(o)?.add(colour);
  }
}

// The 195 countries that stats count against: UN members, Vatican City and Palestine
const CONTINENTS = Object.entries({
  Africa: 'DZ AO BJ BW BF BI CV CM CF TD KM CG CD CI DJ EG GQ ER SZ ET GA GM GH GN GW KE LS LR LY MG MW ML MR MU MA MZ NA NE NG RW ST SN SC SL SO ZA SS SD TZ TG TN UG ZM ZW',
  Asia: 'AF AM AZ BH BD BT BN KH CN CY GE IN ID IR IQ IL JP JO KZ KW KG LA LB MY MV MN MM NP KP OM PK PS PH QA SA SG KR LK SY TJ TH TL TR TM AE UZ VN YE',
  Europe: 'AL AD AT BY BE BA BG HR CZ DK EE FI FR DE GR HU IS IE IT LV LI LT LU MT MD MC ME NL MK NO PL PT RO RU SM RS SK SI ES SE CH UA GB VA',
  'North America': 'AG BS BB BZ CA CR CU DM DO SV GD GT HT HN JM MX NI PA KN LC VC TT US',
  'South America': 'AR BO BR CL CO EC GY PY PE SR UY VE',
  Oceania: 'AU FJ KI MH FM NR NZ PW PG WS SB TO TV VU'
}).map(([name, codes]) => ({ name, codes: codes.split(' ') }));

function el(tag, text, attrs = {}) {
  const e = Object.assign(document.createElement(tag), attrs);
  if (text) e.textContent = text;
  return e;
}

// The app's own pop-ups, in place of the browser's. Resolves to true for the main button,
// false when cancelled (Cancel, Esc or the phone's back button).
function popUp(title, { text = '', ok = 'OK', cancel, danger } = {}) {
  const box = el('dialog', '', { className: 'pop' }), form = el('form', '', { method: 'dialog' });
  const row = el('div', '', { className: 'row' });
  form.append(el('h2', title, { tabIndex: -1, autofocus: true }));
  if (text) form.append(el('p', text));
  if (cancel) {
    const no = el('button', cancel, { type: 'button' });
    no.onclick = () => box.close();
    row.append(no);
  }
  row.append(el('button', ok, { value: 'ok', className: danger ? 'destroy' : 'primary' }));
  form.append(row); box.append(form); document.body.append(box); box.showModal();
  return new Promise(done => box.onclose = () => {
    box.remove();
    done(box.returnValue === 'ok');
  });
}

async function save() {
  try { await tx('readwrite', s => s.put(places, 'places')); }
  catch { popUp('Could not save', { text: 'Export a backup now.' }); }
  navigator.storage?.persist?.();
  channel?.postMessage(0);
  syncSoon();
}

// The year being looked at, '' for all of them. Not saved: the app opens on everything
let year = '';
const inYear = (p, y) => p.visits.some(v => v.slice(0, 4) === y);
const shownPlaces = () => year ? places.filter(p => inYear(p, year)) : places;
let summary = '';
function drawYears() {
  const years = [...new Set(places.flatMap(p => p.visits.map(v => v.slice(0, 4))))].sort().reverse();
  // The last date of the chosen year was removed: back to everything
  if (!years.includes(year)) year = '';
  const button = $('yearNow');
  button.hidden = !years.length;
  button.classList.toggle('picked', !!year);
  button.ariaLabel = year ? `Showing ${year}. Choose a year` : 'Choose a year';
  // Oldest first, so the newest sit next to All, under the thumb
  const [all, ...chips] = ['', ...[...years].reverse()].map(y => {
    const b = el('button', y || 'All', { ariaPressed: String(y === year) });
    b.onclick = () => pickYear(y);
    return b;
  });
  // All stays put at the right end; only the years scroll
  const scroller = el('div'), was = $('yearChips').querySelector('div')?.scrollLeft;
  scroller.append(...chips);
  $('yearChips').replaceChildren(scroller, all);
  // A new row starts at its newest end
  scroller.scrollLeft = was ?? scroller.scrollWidth;
  scroller.onscroll = fadeEdges;
  // A mouse wheel turns up and down, and the years lie side by side
  scroller.onwheel = e => {
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    scroller.scrollLeft += e.deltaY * (e.deltaMode ? 20 : 1);
    e.preventDefault();
  };
  fadeEdges();
  if (!years.length) showChips(false);
  else drawPill();
}
// With the chips closed, the picked year sits above the calendar, so a filtered map never goes unsaid
function drawPill() {
  const pill = $('yearPill');
  pill.textContent = year;
  pill.ariaLabel = `Showing ${year}. Choose a year`;
  pill.hidden = !year || !$('yearChips').hidden;
}
function pickYear(y) { year = y; render(); }

// The chips stay open while years are tried and the map is moved: only the calendar button closes them,
// and the picked year stays picked
function showChips(open) {
  $('yearChips').hidden = !open;
  $('yearNow').ariaExpanded = String(open);
  drawPill();
  if (!open) return;
  // At the newest end, unless an older year is picked. The row could not be scrolled while it was hidden
  const row = $('yearChips').querySelector('div');
  if (row) row.scrollLeft = row.scrollWidth;
  row?.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  fadeEdges();
}
function fadeEdges() {
  const row = $('yearChips').querySelector('div');
  if (!row) return;
  row.style.setProperty('--before', row.scrollLeft > 1 ? '18px' : '0px');
  row.style.setProperty('--after', row.scrollLeft < row.scrollWidth - row.clientWidth - 1 ? '18px' : '0px');
}
// Developer mode: tap the "Vibecoded by" line in Settings five times to turn it on or off. A readout in the
// corner shows how smoothly this device runs the app. Nothing is measured while it is off, and nothing is sent
let devPanel = null, devFrame = 0, devRedraw, devTiles, devVersion = '';
function devStart() {
  const head = el('div'), graph = el('canvas', '', { width: 360, height: 72 }), rest = el('div');
  const panel = devPanel = el('div', '', { id: 'dev', popover: 'manual', ariaHidden: 'true' });
  panel.append(head, graph, rest);
  document.body.append(panel);
  panel.showPopover?.();
  // The worst frame of each tenth of a second, six seconds of them, so a stutter stays in sight long enough
  const bars = [], frames = [];
  let last = performance.now(), drawn = last, worst = 0;
  const tick = now => {
    const took = now - last;
    last = now;
    // Time spent in the background is not a slow frame
    if (took < 1000) { worst = Math.max(worst, took); frames.push(now); }
    while (frames[0] < now - 1000) frames.shift();
    if (now - drawn >= 100) {
      drawn = now;
      bars.push(worst); worst = 0;
      if (bars.length > 60) bars.shift();
      const g = graph.getContext('2d');
      g.clearRect(0, 0, graph.width, graph.height);
      bars.forEach((ms, i) => {
        g.fillStyle = ms > 25 ? '#ff8a65' : '#6fd6c8';
        const h = Math.min(graph.height, ms * 2);
        g.fillRect(i * 6, graph.height - h, 4, h);
      });
      const ms = v => v === undefined ? '–' : `${v} ms`;
      head.textContent = `${frames.length} fps · slowest ${Math.round(Math.max(...bars))} ms`;
      rest.textContent = `redraw ${ms(devRedraw)} · tiles ${ms(devTiles)}\n${count(places.length, 'place', 'places')} · ${devVersion || 'not installed'}`;
    }
    devFrame = requestAnimationFrame(tick);
  };
  devFrame = requestAnimationFrame(tick);
  // The lowest number is the version running: a higher one is still waiting for Update
  self.caches?.keys().then(keys => {
    const v = keys.map(k => +/^travel-map-v(\d+)$/.exec(k)?.[1]).filter(Boolean);
    devVersion = v.length ? `v${Math.min(...v)}` : '';
  });
  render();
}
function devStop() {
  cancelAnimationFrame(devFrame);
  devPanel.remove();
  devPanel = null;
}
let tilesAsked = 0, madeByTaps = 0, madeByLast = 0;
tiles.on('loading', () => { tilesAsked = performance.now(); });
tiles.on('load', () => { devTiles = Math.round(performance.now() - tilesAsked); });
$('madeBy').onclick = e => {
  madeByTaps = e.timeStamp - madeByLast < 800 ? madeByTaps + 1 : 1;
  madeByLast = e.timeStamp;
  if (madeByTaps < 5) return;
  madeByTaps = 0;
  if (devPanel) { devStop(); localStorage.removeItem('dev'); }
  else { devStart(); localStorage.setItem('dev', '1'); }
};
// A window opened later would cover the readout: showing it again puts it back on top
for (const box of document.querySelectorAll('dialog'))
  new MutationObserver(() => { if (box.open && devPanel?.hidePopover) { devPanel.hidePopover(); devPanel.showPopover(); } }).observe(box, { attributeFilter: ['open'] });

// Opening a menu or window puts the chips away. The picked year stays, shown above the calendar
for (const id of ['addBox', 'edit', 'list', 'statsScreen', 'settings', 'welcome'])
  new MutationObserver(() => { if ($(id).open) showChips(false); }).observe($(id), { attributeFilter: ['open'] });
$('yearNow').onclick = () => showChips($('yearChips').hidden);
$('yearPill').onclick = () => showChips(true);

function render() {
  const started = performance.now();
  drawYears();
  const shown = shownPlaces();
  const visited = new Set(shown.map(p => p.cc).filter(Boolean));
  const style = f => ({
    color: '#8d86a3', weight: .7, opacity: .8,
    fill: visited.has(f.properties.cc), fillColor: colourOf(f.properties.cc), fillOpacity: .7
  });
  shapes?.forEach(layer => layer.setStyle(style));
  pins.clearLayers();
  names.clearLayers();
  // Most visited first: it keeps its label when two would collide
  for (const p of shown.filter(p => p.type !== 'country').sort((a, b) => b.visits.length - a.visits.length)) {
    L.circleMarker([p.lat, p.lon], { renderer: dots, bubblingMouseEvents: false, radius: 5, color: '#fff', weight: 1.5, fillColor: '#0f5c63', fillOpacity: 1 })
      .on('click', () => open(p)).addTo(pins);
    // An element, not a string: Leaflet would read a string as HTML
    const icon = L.divIcon({ className: 'name', iconSize: [0, 0], html: el('span', p.name, { className: 'label' }) });
    L.marker([p.lat, p.lon], { icon, keyboard: false }).on('click', () => open(p)).addTo(names);
  }
  fitZoom();
  const n = shown.filter(p => p.type !== 'country').length;
  summary = `${count(n, 'city', 'cities')} · ${count(visited.size, 'country', 'countries')}`;
  if ($('list').open) drawList();
  if ($('statsScreen').open) drawStats();
  if (devPanel) {
    // Make the browser lay the page out now, so that it counts
    document.body.offsetHeight;
    devRedraw = Math.round(performance.now() - started);
  }
}

// Zoomed out, the map stays clean: small dots and no city names
function fitZoom() {
  const far = map.getZoom() < 4;
  map.getContainer().classList.toggle('far', far);
  pins.eachLayer(pin => pin.setRadius(far ? 3 : 5).setStyle({ weight: far ? 1 : 1.5 }));
  declutter();
}

// Hide a label that would cover one already shown; zooming in brings it back
function declutter() {
  const shown = [];
  names.eachLayer(name => {
    const label = name.getElement()?.firstChild;
    if (!label) return;
    const r = label.getBoundingClientRect();
    const hit = shown.some(o => r.left < o.right && r.right > o.left && r.top < o.bottom && r.bottom > o.top);
    label.style.visibility = hit ? 'hidden' : '';
    if (!hit) shown.push(r);
  });
}
map.on('zoomend', fitZoom);

// The entry on the map for a place picked in the search, if there is one
const saved = p => places.find(x => x.type === p.type && x.name === p.name && x.cc === p.cc &&
  (p.type === 'country' || (Math.abs(x.lat - p.lat) < .01 && Math.abs(x.lon - p.lon) < .01)));

// back: it was asked for from a country's window, which the city's window then leads back to
async function add(p, back = false) {
  // Show everything again, or a new place without a date would seem to vanish
  if (year) { year = ''; render(); }
  let found = saved(p);
  const isNew = !found;
  if (isNew) { places.push(found = { id: crypto.randomUUID(), visits: [], ...p }); save(); render(); }
  map.setView([found.lat, found.lon], 6);
  open(found, back, isNew ? 'Added to your map' : 'Already on your map');
}

// note: what to say about a place just picked in the search
// A window's heading is the flag, then the name. Before a city's name the flag says the country, to a
// screen reader and on hover
function flagged(heading, name, cc, says = false) {
  heading.textContent = name;
  const sign = cc ? flag(cc, says ? countryName(cc) : '') : '';
  if (!sign) return;
  if (says) sign.title = countryName(cc);
  heading.prepend(sign);
}

function open(p, fromList = false, note = '') {
  cameFromList = fromList;
  $('back').hidden = !fromList;
  settleNote();
  $('added').hidden = !note;
  $('added').firstChild.textContent = `✓ ${note}`;
  justAdded = note === 'Added to your map';
  // A list or search row may be older than the last sync
  current = p = match(places, p) || p;
  flagged($('editName'), p.name, p.cc, p.type !== 'country');
  $('showOnMap').hidden = p.type === 'country';
  $('back').parentElement.hidden = !fromList && p.type === 'country';
  removed = null;
  settle();
  editDate();
  drawVisits();
  if (!$('edit').open) $('edit').showModal();
  $('visits').scrollTop = 0;
  drawBar();
}

// The open place was only just added, so Undo can take it away again
let justAdded = false;
// The date just removed, which Undo brings back
let removed = null;
// A phone's keyboard shoves the window about, so a touch screen gets a year wheel. A computer gets a field to type in
const typing = () => !matchMedia('(pointer: coarse)').matches;
// Either stays folded away until it is asked for. The wheel is newest first and takes the list's place, so no ×
// is beside it. Years already added stay on it, ticked, and can't be added again
let wheelYears = [], takenYears = [];
const wheelIndex = () => {
  const w = $('yearWheel'), row = w.firstChild?.offsetHeight || 1;
  return Math.max(0, Math.min(wheelYears.length - 1, Math.round(w.scrollTop / row)));
};
function editDate(show = false) {
  const typed = typing();
  $('year').value = '';
  $('year').max = new Date().getFullYear();
  $('yearRow').hidden = !(show && typed);
  $('yearPick').hidden = !(show && !typed);
  $('showYear').hidden = show;
  $('visits').hidden = show && !typed;
  $('yearActs').hidden = !show || typed;
  $('err').textContent = '';
  if (!show || typed) return;
  takenYears = current.visits.map(x => x.slice(0, 4));
  const now = new Date().getFullYear();
  wheelYears = Array.from({ length: now - 1899 }, (_, i) => String(now - i));
  $('yearWheel').replaceChildren(...wheelYears.map((y, i) => el('li', y, { id: `y${y}`, role: 'option', onclick: () => turnWheel(i),
    ...takenYears.includes(y) && { className: 'taken', ariaDisabled: 'true', ariaLabel: `${y}, already added` } })));
  // It starts on the newest year that can still be added
  $('yearWheel').scrollTop = Math.max(0, wheelYears.findIndex(y => !takenYears.includes(y))) * $('yearWheel').firstChild.offsetHeight;
  markWheel();
}

// Opening, using or closing the wheel resizes the card in one movement, from the old height to the new one,
// so nothing below it is pushed twice. What goes fades out on top while what comes fades in
let settle = () => {};
function folding(change) {
  settle();
  const pick = $('yearPick'), card = pick.parentElement;
  if (typing() || matchMedia('(prefers-reduced-motion: reduce)').matches) return change();
  const from = card.offsetHeight, was = !pick.hidden, top = pick.offsetTop;
  change();
  const to = card.offsetHeight, is = !pick.hidden, timing = { duration: 340, easing: 'cubic-bezier(.32,.72,0,1)' };
  if (was === is) return;
  card.style.overflow = 'hidden';
  if (was) {
    pick.hidden = false; pick.inert = true; pick.classList.add('leaving'); pick.style.top = `${top}px`;
    pick.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, fill: 'forwards' });
  }
  for (const coming of is ? [pick, $('yearActs')] : [$('showYear'), $('visits'), $('placeRow')]) coming.animate([{ opacity: 0 }, { opacity: 1 }], timing);
  const resize = card.animate([{ height: `${from}px` }, { height: `${to}px` }], timing);
  settle = () => {
    settle = () => {};
    resize.cancel(); [pick, $('yearActs'), $('showYear'), $('visits'), $('placeRow')].forEach(e => e.getAnimations().forEach(x => x.cancel()));
    card.style.overflow = ''; pick.inert = false;
    if (was) { pick.hidden = true; pick.classList.remove('leaving'); pick.style.top = ''; }
    else pick.scrollIntoView({ block: 'nearest' });
  };
  resize.onfinish = settle;
}

// The year in the middle is the chosen one. Its neighbours fade, and the button says what it will do
function markWheel() {
  const at = wheelIndex(), y = wheelYears[at];
  [...$('yearWheel').children].forEach((li, i) => { li.dataset.far = Math.min(3, Math.abs(i - at)); li.setAttribute('aria-selected', i === at); });
  $('yearWheel').setAttribute('aria-activedescendant', `y${y}`);
  const taken = takenYears.includes(y);
  $('okYear').textContent = taken ? 'Already added' : `Add ${y}`;
  $('okYear').disabled = taken;
}

function turnWheel(i) {
  $('yearWheel').scrollTo({ top: i * $('yearWheel').firstChild.offsetHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

// A phone shows its scroll bar only while scrolling, so a long list of years has one that stays. It runs
// from the first × to the last, outside the card like the other windows' bars
function drawBar() {
  const list = $('visits'), bar = $('visitsBar'), long = list.clientHeight > 0 && list.scrollHeight > list.clientHeight + 1;
  bar.hidden = !long;
  if (!long) return;
  // 4px of padding at the top, then 5px of each row above and below its ×
  const height = list.clientHeight - 14, thumb = height * list.clientHeight / list.scrollHeight;
  bar.style.top = `${list.offsetTop + 9}px`;
  bar.style.height = `${height}px`;
  bar.firstElementChild.style.height = `${thumb}px`;
  bar.firstElementChild.style.translate = `0 ${(height - thumb) * list.scrollTop / (list.scrollHeight - list.clientHeight)}px`;
}
$('visits').onscroll = drawBar;
new ResizeObserver(drawBar).observe($('visits'));

function drawVisits() {
  // Newest first. Only on screen: they are stored oldest first
  const rows = [...current.visits].reverse().map(v => {
    const li = el('li'), b = el('button', '×', { className: 'danger', ariaLabel: `Remove ${fmt(v)}` });
    b.onclick = async () => { current.visits = current.visits.filter(x => x !== v); removed = v; drawVisits(); save(); render(); };
    li.append(el('span', fmt(v)), b); return li;
  });
  if (removed && !current.visits.includes(removed)) {
    const li = el('li', `${fmt(removed)} removed`, { className: 'undo' }), b = el('button', 'Undo', { className: 'plain' });
    b.onclick = async () => { current.visits = [...current.visits, removed].sort(); removed = null; drawVisits(); save(); render(); };
    li.append(b);
    // Where the year was, so that Undo is under the eye
    rows.splice(current.visits.filter(x => x > removed).length, 0, li);
  }
  $('visits').replaceChildren(...rows);
  drawBar();
  // Not once it has dates: undoing would lose them without asking
  $('undoAdd').hidden = !justAdded || current.visits.length > 0;
}

function validDate(v) {
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(v);
  if (!m || +m[1] < 1900 || +m[1] > 2100) return false;
  if (!m[2]) return true;
  if (+m[2] < 1 || +m[2] > 12) return false;
  return !m[3] || (+m[3] >= 1 && +m[3] <= new Date(+m[1], +m[2], 0).getDate());
}

// The banner has said its piece once a year is noted. It shrinks away, so the window moves only once
function dropNote() {
  const note = $('added');
  if (note.hidden) return;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { note.hidden = true; return; }
  note.style.overflow = 'hidden';
  note.animate([{ height: `${note.offsetHeight}px`, minHeight: 0, opacity: 1 }, { height: 0, minHeight: 0, paddingBlock: 0, marginBottom: 0, opacity: 0 }],
    { duration: 340, easing: 'cubic-bezier(.32,.72,0,1)', fill: 'forwards' }).onfinish = () => { note.hidden = true; settleNote(); };
}
const settleNote = () => { $('added').getAnimations().forEach(x => x.cancel()); $('added').style.overflow = ''; };

// Adds the year
function pickVisit(y) {
  // Enter on a ticked year does nothing, like the greyed button
  if (current.visits.some(v => v.slice(0, 4) === y)) return;
  current.visits = [...current.visits, y].sort();
  // The window answers at once, before saving and redrawing the map
  folding(() => { editDate(); drawVisits(); });
  dropNote();
  // A long list scrolls: show the year just picked
  [...$('visits').children].find(li => li.firstChild.textContent.includes(y))?.scrollIntoView({ block: 'nearest' });
  save(); render();
}
$('showYear').onclick = () => { folding(() => editDate(true)); $(typing() ? 'year' : 'yearWheel').focus({ preventScroll: true }); };
$('cancelYear').onclick = () => folding(() => editDate());
$('okYear').onclick = () => pickVisit(wheelYears[wheelIndex()]);
$('yearWheel').onscroll = markWheel;
$('yearWheel').onkeydown = e => {
  const step = { ArrowUp: -1, ArrowDown: 1, PageUp: -10, PageDown: 10 }[e.key];
  if (step) turnWheel(Math.max(0, Math.min(wheelYears.length - 1, wheelIndex() + step)));
  else if (e.key === 'Enter') pickVisit(wheelYears[wheelIndex()]);
  else return;
  e.preventDefault();
};
// Saves whatever is typed. An empty field means "no date", which is fine.
async function addTypedDate() {
  const y = $('year').value;
  if (!y && !$('year').validity.badInput) { editDate(); return true; }
  const now = new Date().getFullYear();
  if (!validDate(y) || y.length !== 4 || +y > now) { $('err').textContent = `Enter a year from 1900 to ${now}.`; $('year').focus(); $('err').scrollIntoView({ block: 'nearest' }); return false; }
  const changed = !current.visits.includes(y);
  if (changed) current.visits = [...current.visits, y].sort();
  // The window answers at once, before saving and redrawing the map
  $('err').textContent = ''; editDate();
  drawVisits();
  if (changed) dropNote();
  // A long list scrolls: show the year just entered
  [...$('visits').children].find(li => li.firstChild.textContent.startsWith(y))?.scrollIntoView({ block: 'nearest' });
  if (changed) { save(); render(); }
  return true;
}
$('addVisit').onclick = addTypedDate;
// Keep the keyboard open until the tap lands: closing it moves the window from under the finger
$('addVisit').onpointerdown = e => e.preventDefault();
$('year').onkeydown = e => { if (e.key === 'Enter') addTypedDate(); };
// The window closes first, so a slow or failing save or redraw can't leave it standing
const removeCurrent = () => {
  places = places.filter(p => p !== current);
  $('edit').close();
  if (cameFromList) showList(true);
  save(); render();
};
$('undoAdd').onclick = removeCurrent;
$('remove').onclick = async () => {
  if (!await popUp(`Delete ${current.name}?`, { text: 'Its dates will be deleted too.', ok: 'Delete', cancel: 'Cancel', danger: true })) return;
  removeCurrent();
};
// Back saves a typed date, then returns to the list or the map
$('back').onclick = async () => { if (await addTypedDate()) { $('edit').close(); if (cameFromList) showList(true); } };
$('showOnMap').onclick = async () => {
  if (!await addTypedDate()) return;
  $('edit').close();
  map.setView([current.lat, current.lon], Math.max(map.getZoom(), 6));
};
// Close saves it too
$('closeEdit').onclick = async () => { if (await addTypedDate()) $('edit').close(); };
// Android's back button and Esc act as Back
// With the year wheel or field out, it only puts that away
$('edit').oncancel = e => {
  e.preventDefault();
  if (!$('yearRow').hidden) editDate();
  else $($('yearActs').hidden ? 'back' : 'cancelYear').click();
};

// Every window also closes by a tap outside it. It acts as the Close button, so whatever that saves is saved
for (const box of document.querySelectorAll('dialog')) {
  const outside = e => { const r = box.getBoundingClientRect(); return e.target === box && (e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right); };
  let pressed = false;
  box.addEventListener('pointerdown', e => pressed = outside(e));
  box.addEventListener('click', e => { if (pressed && outside(e)) box.querySelector('.close').click(); });
}

// Search
let citiesFailed = false;
// Refresh results typed while data was still loading
const searchAgain = () => { if (!$('results').hidden) $('q').oninput(); };
// A country typed after the city narrows the search: "stanley falklands", "london, uk". Some go by other names
const ALSO_CALLED = { FK: 'malvinas', GB: 'uk great britain england scotland wales', US: 'usa america' };
const isCalled = (cc, words) => [words, words.replace(/s$/, '')].some(w => ` ${norm(countryName(cc))} ${ALSO_CALLED[cc] || ''} `.includes(w.length > 2 ? ` ${w}` : ` ${w} `));
// Every way of reading the end of what was typed as a country: the city's part, and the countries meant
function readings(q) {
  const words = q.split(' '), codes = [...new Set(cities.map(c => c.cc))];
  return words.slice(1).map((_, i) => ({ city: words.slice(0, i + 1).join(' '), in: new Set(codes.filter(cc => isCalled(cc, words.slice(i + 1).join(' ')))) })).filter(r => r.in.size);
}
$('q').oninput = () => {
  const q = norm($('q').value.replace(/,/g, ' ')), box = $('results');
  if (q.length < 2) { box.hidden = true; return; }
  // A later word of the name matches too: "york" finds New York
  // Exact names first, then the biggest of the others: the list is sorted by population
  const match = (name, within) => {
    const exact = [], others = [];
    for (const c of cities) {
      if (within && !within.has(c.cc)) continue;
      if (c.key === name) exact.push(c);
      else if (others.length < 20 && (c.key.startsWith(name) || c.key.includes(` ${name}`))) others.push(c);
    }
    return exact.concat(others);
  };
  const only = addCountry ? new Set([addCountry]) : null;
  let found = match(q, only);
  // Names that have the words as typed come first
  for (const r of readings(q)) found = found.concat(match(r.city, only ? new Set([...r.in].filter(cc => only.has(cc))) : r.in));
  const hits = [...new Set(found)].slice(0, 20);
  const rows = hits.map(h => {
    const { key, pop, ...p } = h;
    return resultRow(p, `${countryName(h.cc)} · ${pop.toLocaleString('en')} inhabitants`);
  });
  if (!cities.length) rows.push(el('li', citiesFailed ? 'Could not load cities. Check your connection and reload.' : 'Still loading cities…', { className: 'note' }));
  else if (!rows.length) rows.push(el('li', `No city by that name${addCountry ? ` in ${countryName(addCountry)}` : ''}. Try Search online.`, { className: 'note' }));
  rows.push(onlineRow());
  box.replaceChildren(...rows); box.hidden = false;
};

function resultRow(place, detail) {
  const li = el('li'), b = el('button', place.name + ' ');
  b.append(el('small', detail));
  if (saved(place)) {
    const mark = el('span', '✓', { className: 'been', title: 'Already on your map' });
    mark.setAttribute('role', 'img'); mark.setAttribute('aria-label', 'Already on your map');
    b.prepend(mark);
  }
  b.onclick = () => { $('addBox').close(); add(place, !!addCountry); };
  li.append(b); return li;
}

// Borders here follow the ISO 3166 list of countries, and OpenStreetMap may follow who holds the land: a place
// it gives to one of these is moved if the outlines show it in the other
const LISTED = { MA: 'EH', RU: 'UA', IL: 'SY' };
function listedCountry({ cc, lat, lon }) {
  const other = LISTED[cc];
  // The straight line decides Western Sahara, where the outline of the coast is too rough to
  if (cc === 'MA') return lat < 27.66 ? other : cc;
  // Russia also has land west of parts of Ukraine, so only Crimea and the shore around it are asked about
  if (!other || (cc === 'RU' && (lat > 46.3 || lon > 36.66))) return cc;
  return outlines.some(f => f.properties.cc === other && contains(f.geometry, lon, lat)) ? other : cc;
}

// Villages and landmarks missing from the list. Sends what was typed to OpenStreetMap,
// and only on a press: their server does not allow search-as-you-type
function onlineRow() {
  const li = el('li'), button = el('button', 'Search online', { className: 'online' });
  button.onclick = async () => {
    const typed = $('q').value, stale = () => $('q').value !== typed || !li.isConnected;
    button.disabled = true; button.textContent = 'Searching…';
    try {
      const query = new URLSearchParams({ q: typed.trim(), format: 'jsonv2', addressdetails: 1, limit: 8, 'accept-language': 'en', ...addCountry && { countrycodes: [addCountry, ...Object.keys(LISTED).filter(cc => LISTED[cc] === addCountry)].join().toLowerCase() } });
      const response = await fetch(`https://nominatim.openstreetmap.org/search?${query}`);
      if (!response.ok) throw new Error(response.status);
      const found = (await response.json()).filter(r => r.addresstype !== 'country').map(r => {
        const [first, ...rest] = r.display_name.split(', ');
        const place = { type: 'city', name: r.name || first, cc: (r.address?.country_code || '').toUpperCase(), lat: +r.lat, lon: +r.lon };
        const theirs = place.cc;
        place.cc = listedCountry(place);
        // In a country's window the search was limited to it, so a territory filed under another code, as
        // Hong Kong is under China's, belongs to it. Only a place these borders put elsewhere is left out
        if (addCountry && place.cc !== addCountry) {
          if (LISTED[theirs]) return null;
          place.cc = addCountry;
        }
        return resultRow(place, rest.join(', '));
      }).filter(Boolean);
      if (stale()) return;
      if (li.previousElementSibling?.className === 'note') li.previousElementSibling.remove();
      li.replaceWith(...found, el('li', found.length ? 'Online results © OpenStreetMap contributors' : 'Nothing found online. Check the spelling.', { className: 'note' }));
    } catch {
      if (stale()) return;
      button.disabled = false; button.textContent = 'Could not search. Try again';
    }
  };
  li.append(button); return li;
}

// The country whose window asked to add a city: only its cities are looked for. '' for anywhere
let addCountry = '';
function showAdd(cc) {
  addCountry = cc;
  if (cc) flagged($('addName'), `Add a city in ${countryName(cc)}`, cc);
  else $('addName').textContent = 'Add a city';
  $('addBackRow').hidden = !cc;
  $('q').value = ''; $('results').hidden = true;
  $('addBox').showModal(); $('q').focus();
}
$('openAdd').onclick = () => showAdd('');
$('addHere').onclick = () => { listScroll = $('places').scrollTop; $('list').close(); showAdd(listCountry); };
$('closeAdd').onclick = () => $('addBox').close();
$('backAdd').onclick = () => { $('addBox').close(); showList(true); };
// Android's back button and Esc act as Back, where there is one
$('addBox').oncancel = e => { if (addCountry) { e.preventDefault(); $('backAdd').click(); } };

// Visited places, grouped by country
// The flag emoji of a country code: its two letters as "regional indicator" symbols
// A country's flag as a picture, since devices draw the emoji differently and Windows not at all. It goes
// before a name; it has no words of its own, as the name beside it usually says the country
let flagArt = {};
const flag = (cc, alt = '') => flagArt[cc] ? el('img', '', { className: 'flag', alt, src: `data:image/svg+xml,${encodeURIComponent(flagArt[cc])}` }) : '';
let listScroll = 0;
// The country tapped on the map, to list only its places; '' for all of them
let listCountry = '';
function drawList() {
  const q = norm($('filter').value.trim());
  const byName = (a, b) => a.name.localeCompare(b.name);
  const groups = new Map();
  const listed = shownPlaces().filter(p => !listCountry || p.cc === listCountry);
  $('list').classList.toggle('one', !!listCountry);
  if (listCountry) flagged($('listName'), countryName(listCountry), listCountry);
  else $('listName').textContent = 'Visited places';
  for (const p of listed) {
    const country = p.cc ? countryName(p.cc) : 'Other';
    if (q && !norm(p.name).includes(q) && !norm(country).includes(q)) continue;
    if (!groups.has(p.cc)) groups.set(p.cc, { cc: p.cc, name: country, items: [] });
    groups.get(p.cc).items.push(p);
  }
  const sorted = [...groups.values()].sort(byName);
  const rows = sorted.map(g => {
    const group = el('li'), inner = el('ul');
    // The country's own entry stays on top of its cities
    g.items.sort((a, b) => (b.type === 'country') - (a.type === 'country') || byName(a, b));
    inner.append(...g.items.map(p => {
      const li = el('li'), b = el('button'), text = el('span', p.name);
      b.append(text);
      const about = [p.type === 'country' && 'country', ...p.visits.map(fmt)].filter(Boolean).join(' · ');
      if (about) text.append(el('small', about));
      b.onclick = () => { listScroll = $('places').scrollTop; $('list').close(); open(p, true); };
      li.append(b); return li;
    }));
    // A card per country, headed by how many cities it has, whatever the filter leaves in sight
    const title = el('h3'), towns = listed.filter(p => p.cc === g.cc && p.type !== 'country').length;
    title.append(flag(g.cc), el('span', g.name), el('small', towns ? count(towns, 'city', 'cities') : ''));
    group.append(title, inner); return group;
  });
  if (!rows.length) rows.push(el('li', places.length ? 'Nothing matches.' : 'Nothing yet. Tap + to add a city.', { className: 'empty' }));
  // With no places at all there is nothing to filter
  $('list').classList.toggle('bare', !places.length);
  $('places').replaceChildren(...rows);
  $('listCount').textContent = (year ? `${year}: ` : '') + (listCountry ? count(listed.filter(p => p.type !== 'country').length, 'city', 'cities') : summary);
}
// Coming back from an entry keeps the filter and the place in the list
function showList(back = false) {
  if (!back) { $('filter').value = ''; listScroll = 0; listCountry = ''; }
  // The last place of the tapped country is gone: nothing left to go back to
  else if (listCountry && !shownPlaces().some(p => p.cc === listCountry)) return;
  if (listCountry) $('filter').value = '';
  drawList();
  $('list').showModal();
  $('places').scrollTop = listScroll;
}
const relist = () => { drawList(); $('places').scrollTop = 0; };
$('filter').oninput = relist;
for (const clear of document.querySelectorAll('.search .clear')) {
  // Enter puts the phone's keyboard away, to show what was found
  clear.previousElementSibling.onkeydown = e => { if (e.key === 'Enter') e.target.blur(); };
  // Clearing leaves the cursor where it was, so the keyboard neither closes nor pops up
  clear.onpointerdown = e => e.preventDefault();
  clear.onclick = () => { const field = clear.previousElementSibling; field.value = ''; field.dispatchEvent(new Event('input')); };
}
$('openList').onclick = () => showList();
$('closeList').onclick = () => $('list').close();
function openCountry({ lat, lng }) {
  if (document.querySelector('dialog[open]')) return;
  const hit = outlines.find(f => contains(f.geometry, lng, lat));
  const cc = hit?.properties.cc;
  if (!cc || !shownPlaces().some(p => p.cc === cc)) return;
  listCountry = cc; listScroll = 0; $('filter').value = '';
  drawList();
  $('list').showModal();
  return true;
}
// It opens at once. A second tap straight after was a double tap: close it and zoom instead
let tapped = { time: 0 };
map.on('click', e => { if (openCountry(e.latlng)) tapped = { time: Date.now(), at: e.latlng }; });
$('list').addEventListener('click', e => {
  if (Date.now() - tapped.time > 300) return;
  e.stopPropagation(); e.preventDefault();
  $('list').close();
  map.setZoomAround(tapped.at, map.getZoom() + 1);
  tapped = { time: 0 };
}, true);
function contains(g, x, y) {
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
  return polys.some(rings => rings.reduce((inside, ring) => {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }, false));
}

// Liquid glass also bends what is behind it near the rim, like a lens. Only Chromium can
// run a filter on the backdrop; elsewhere the plain frosted glass of the style sheet stays
function bendGlass() {
  const ns = 'http://www.w3.org/2000/svg';
  const make = (tag, attrs) => {
    const node = document.createElementNS(ns, tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    return node;
  };
  const defs = make('svg', { width: 0, height: 0, 'aria-hidden': 'true' });
  defs.style.position = 'absolute';
  document.body.append(defs);
  // A picture telling each pixel how far to look inwards: red is sideways, green is up and down
  const map = (w, h) => {
    const canvas = el('canvas', '', { width: w, height: h }), ctx = canvas.getContext('2d'), image = ctx.createImageData(w, h);
    const radius = Math.min(w, h) / 2, rim = 13;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const dx = x + .5 - Math.min(Math.max(x + .5, radius), w - radius), dy = y + .5 - Math.min(Math.max(y + .5, radius), h - radius);
      const far = Math.hypot(dx, dy) || 1, bend = Math.max(0, 1 - Math.max(0, radius - far) / rim) ** 2;
      image.data.set([128 - 127 * bend * dx / far, 128 - 127 * bend * dy / far, 128, 255], (y * w + x) * 4);
    }
    ctx.putImageData(image, 0, 0);
    return canvas.toDataURL();
  };
  const filters = new Map();
  const resized = new ResizeObserver(entries => {
    for (const { target } of entries) {
      const w = target.offsetWidth, h = target.offsetHeight;
      if (!w || !h) continue; // hidden
      let filter = filters.get(target);
      if (!filter) {
        filter = make('filter', { id: `lens${filters.size}`, x: 0, y: 0, filterUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' });
        defs.append(filter);
        filters.set(target, filter);
      }
      filter.setAttribute('width', w); filter.setAttribute('height', h);
      filter.replaceChildren(make('feImage', { href: map(w, h), x: 0, y: 0, width: w, height: h, result: 'map' }),
        make('feDisplacementMap', { in: 'SourceGraphic', in2: 'map', scale: 22, xChannelSelector: 'R', yChannelSelector: 'G' }));
      target.style.backdropFilter = `url(#${filter.id}) blur(4px) saturate(140%) brightness(1.08)`;
    }
  });
  document.querySelectorAll('.glass').forEach(glass => resized.observe(glass, { box: 'border-box' }));
}
document.querySelector('.leaflet-control-zoom').classList.add('glass');
if (/Chrome\//.test(navigator.userAgent) && !matchMedia('(prefers-reduced-transparency: reduce)').matches) bendGlass();

// A card cut off where a list scrolls ends in round corners, like a whole one. Only a card is ever rounded,
// and no further than it shows, so the headings and notes between cards never lose a letter to a corner
const CARDS = '#totals,#continents,#years,#palettes,#places>li:not(.empty),#results,.card';
// Each also has its own scroll bar, outside the cards, stopping short of the window's round corners. The
// browser's runs right into them
for (const box of document.querySelectorAll('.scroll,#places')) {
  const dialog = box.closest('dialog'), bar = el('div', '', { className: 'edgeBar', hidden: true });
  bar.ariaHidden = 'true';
  bar.append(el('i'));
  dialog.append(bar);
  const drawBar = () => {
    const height = box.clientHeight - 48, long = height > 0 && box.scrollHeight > box.clientHeight + 1;
    bar.hidden = !long;
    if (!long) return;
    // Offsets, not rectangles, which are off while a window is still growing into place
    let top = 24;
    for (let e = box; e && e !== dialog; e = e.offsetParent) top += e.offsetTop;
    const thumb = Math.max(24, height * box.clientHeight / box.scrollHeight);
    bar.style.top = `${top}px`;
    bar.style.height = `${height}px`;
    bar.firstChild.style.height = `${thumb}px`;
    bar.firstChild.style.translate = `0 ${(height - thumb) * Math.min(1, box.scrollTop / (box.scrollHeight - box.clientHeight))}px`;
  };
  const round = () => {
    drawBar();
    const { top, bottom } = box.getBoundingClientRect();
    let above = 0, below = 0;
    for (const card of box.querySelectorAll(CARDS)) {
      const r = card.getBoundingClientRect();
      if (r.top < top - .5 && r.bottom > top) above = Math.min(20, r.bottom - top);
      if (r.bottom > bottom + .5 && r.top < bottom) below = Math.min(20, bottom - r.top);
    }
    const style = getComputedStyle(box);
    box.classList.toggle('rounded', above > 0 || below > 0);
    for (const [name, value] of [['--above', `${above}px`], ['--below', `${below}px`], ['--left', style.paddingLeft], ['--right', style.paddingRight]])
      box.style.setProperty(name, value);
  };
  box.addEventListener('scroll', round, { passive: true });
  new ResizeObserver(round).observe(box);
  new MutationObserver(round).observe(box, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] });
}

// Stats, always over every place, whatever year the map shows
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
// The continents whose countries are on show
const openContinents = new Set();
function continent({ name, codes }, visited) {
  const li = el('li'), b = el('button'), line = el('span', '', { className: 'line' }), flags = el('p', '', { className: 'flags' });
  const there = codes.filter(cc => visited.has(cc)).sort((a, b) => countryName(a).localeCompare(countryName(b)));
  line.append(el('span', name, { className: 'name' }), el('small', `${there.length} of ${codes.length}`));
  b.append(line, el('progress', '', { max: codes.length, value: there.length, ariaLabel: name }));
  flags.append(...there.map(cc => { const chip = el('span', countryName(cc)); chip.prepend(flag(cc)); return chip; }));
  const show = open => { flags.hidden = !open; b.ariaExpanded = String(open); };
  show(openContinents.has(name));
  b.onclick = () => { openContinents[flags.hidden ? 'add' : 'delete'](name); show(flags.hidden); };
  li.append(b, flags); return li;
}
function tile(value, label) {
  const div = el('div');
  div.append(el('b', String(value)), el('small', label));
  return div;
}
function drawStats() {
  const visited = new Set(places.map(p => p.cc).filter(Boolean));
  const world = CONTINENTS.flatMap(c => c.codes), counted = world.filter(cc => visited.has(cc)).length;
  const cities = places.filter(p => p.type !== 'country').length;
  $('totals').replaceChildren(tile(cities, cities === 1 ? 'city' : 'cities'), tile(counted, counted === 1 ? 'country' : 'countries'),
    tile(`${Math.round(counted * 100 / world.length)}%`, 'of the world'));
  // Most visited first; the ones not visited share a line
  const been = c => c.codes.filter(cc => visited.has(cc)).length;
  $('continents').replaceChildren(...CONTINENTS.filter(been).sort((a, b) => been(b) - been(a)).map(c => continent(c, visited)));
  const notYet = CONTINENTS.filter(c => !been(c)).map(c => c.name);
  $('notYet').textContent = notYet.length ? `Not yet: ${notYet.join(', ')}` : '';

  const years = [...new Set(places.flatMap(p => p.visits.map(v => v.slice(0, 4))))].sort();
  const seen = new Set();
  // Oldest first, to know which countries were new each year
  const rows = years.map(y => {
    const there = places.filter(p => inYear(p, y));
    const ccs = new Set(there.map(p => p.cc).filter(Boolean));
    const fresh = [...ccs].filter(cc => !seen.has(cc)).length;
    ccs.forEach(cc => seen.add(cc));
    return { y, cities: there.filter(p => p.type !== 'country').length, countries: ccs.size, fresh };
  });
  const most = Math.max(1, ...rows.map(r => r.cities));
  $('years').replaceChildren(...rows.reverse().map(r => {
    const li = el('li'), b = el('button'), track = el('span', '', { className: 'track' }), bar = el('i');
    bar.style.width = `${r.cities * 100 / most}%`;
    track.append(bar);
    b.append(el('b', r.y), track, el('small', [r.cities ? count(r.cities, 'city', 'cities') : count(r.countries, 'country', 'countries'), r.fresh && `${r.fresh} new`].filter(Boolean).join(' · ')));
    b.onclick = () => { $('statsScreen').close(); pickYear(r.y); showChips(true); };
    li.append(b); return li;
  }));
  // Places with no year are in none of the rows above, so they have one of their own
  const undated = places.filter(p => !p.visits.length);
  if (!rows.length) $('years').append(el('li', 'No years added yet.', { className: 'none' }));
  else if (undated.length) {
    const li = el('li', '', { className: 'undated' }), towns = undated.every(p => p.type !== 'country');
    li.append(el('b', 'No year'), el('small', towns ? count(undated.length, 'city', 'cities') : count(undated.length, 'place', 'places')));
    $('years').append(li);
  }
  const others = [...visited].filter(cc => !world.includes(cc)).map(countryName).sort();
  $('statsNotes').textContent = others.length ? `Not counted among the ${world.length} countries: ${others.join(', ')}.` : '';
}
$('openStats').onclick = () => { drawStats(); $('statsScreen').showModal(); $('statsBody').scrollTop = 0; };
$('closeStats').onclick = () => $('statsScreen').close();

// Settings: colours, backup and sync
$('palettes').append(...PALETTES.map(p => {
  const label = el('label', '', { className: 'palette' });
  const radio = el('input', '', { type: 'radio', name: 'palette', checked: p === palette });
  radio.onchange = () => { palette = p; localStorage.setItem('palette', p.id); render(); };
  const swatches = el('span', '', { className: 'swatches' });
  swatches.append(...p.colours.map(c => { const s = el('i'); s.style.background = c; return s; }));
  label.append(radio, el('span', p.name), swatches);
  return label;
}));
// Windows open on top of one another. Back returns to the one below; × closes them all, like everywhere else
const closeMenus = () => { for (const id of ['sync', 'welcome', 'settings']) $(id).close(); };
for (const id of ['closeSettings', 'closeSync', 'closeWelcome']) $(id).onclick = closeMenus;
$('openSettings').onclick = () => $('settings').showModal();
$('openSync').onclick = $('welcomeSync').onclick = () => $('sync').showModal();
$('backSync').onclick = () => $('sync').close();

// What the app is, and on a phone how to install it: shown on the first visit, and from the "i" in Settings after that
function showBrowser(name) {
  for (const b of $('browsers').children) b.ariaPressed = String(b.dataset.browser === name);
  for (const steps of $('welcome').querySelectorAll('[data-steps]')) steps.hidden = steps.dataset.steps !== name;
}
function showWelcome(first) {
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const phone = apple || matchMedia('(pointer: coarse)').matches;
  $('install').hidden = !phone;
  showBrowser(apple ? 'iphone' : /Firefox/.test(navigator.userAgent) ? 'firefox' : 'chrome');
  $('welcomeDone').textContent = first ? 'Start exploring' : '‹ Back';
  $('welcomeDone').className = first ? 'primary' : '';
  // On the first visit the blue button is the way out, so there is no × under it
  $('closeWelcome').hidden = first;
  $('welcome').showModal();
}
for (const b of $('browsers').children) b.onclick = () => showBrowser(b.dataset.browser);
$('welcomeDone').onclick = () => $('welcome').close();
$('openAbout').onclick = () => showWelcome(false);

// Chrome on Android can bring back an empty strip at the top of a full screen app, after switching
// to another app and back among other things. Setting viewport-fit again makes it lay the page out over it.
const viewport = document.querySelector('meta[name=viewport]'), fullViewport = viewport.content;
const fullScreen = () => document.visibilityState === 'visible' && matchMedia('(display-mode: fullscreen)').matches;
// Is the strip there now? It is about as tall as a status bar, while a keyboard is far taller
const stripped = () => { const d = screen.height - innerHeight; return fullScreen() && d > 8 && d < 120; };
let refitting, rechecking, triesLeft = 4;
function nudge() {
  // Twice in quick succession must not leave the changed value behind
  clearTimeout(refitting);
  viewport.content = fullViewport.replace('viewport-fit=cover', 'viewport-fit=auto');
  refitting = setTimeout(() => { viewport.content = fullViewport; }, 300);
}
// One try can come too early, while Android is still bringing full screen back, so look again afterwards.
// The tries are counted, so a device this measures wrongly is not nudged for ever
function recheck(delay = 800) {
  clearTimeout(rechecking);
  rechecking = setTimeout(() => {
    if (!stripped()) { if (fullScreen()) triesLeft = 4; return; }
    if (!triesLeft) return;
    triesLeft--;
    nudge();
    recheck(1200);
  }, delay);
}
function refit() {
  triesLeft = 4;
  if (fullScreen()) nudge();
  recheck();
}
document.addEventListener('visibilitychange', refit);
// The notification shade or split screen can take the focus without ever hiding the app
window.addEventListener('focus', refit);
window.addEventListener('pageshow', refit);
// A closed keyboard or a turned screen can leave the strip too
window.addEventListener('resize', () => recheck());
$('export').onclick = () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify({ places }, null, 1)], { type: 'application/json' }));
  el('a', '', { href: url, download: `travel-atlas-${new Date().toISOString().slice(0, 10)}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
};
$('import').onclick = () => $('file').click();
const validPlace = p => p && typeof p.id === 'string' && typeof p.name === 'string' && typeof p.cc === 'string' &&
  Array.isArray(p.visits) && p.visits.every(v => typeof v === 'string' && validDate(v)) &&
  (p.type === 'country' || (p.type === 'city' && Number.isFinite(p.lat) && Number.isFinite(p.lon)));
$('file').onchange = async () => {
  try {
    const data = JSON.parse(await $('file').files[0].text());
    if (!Array.isArray(data.places) || !data.places.every(validPlace)) throw 0;
    // Merge: nothing already on the phone is lost
    for (const p of data.places) {
      const old = places.find(x => x.id === p.id || (x.type === p.type && x.name === p.name && x.cc === p.cc &&
        (p.type === 'country' || (Math.abs(x.lat - p.lat) < .01 && Math.abs(x.lon - p.lon) < .01))));
      if (old) old.visits = [...new Set([...old.visits, ...p.visits])].sort();
      else places.push(p);
    }
    await save(); render(); $('settings').close(); popUp('Backup imported', { text: 'Your places are on the map.' });
  } catch { popUp('Import failed', { text: 'This file is not a valid backup.' }); }
  $('file').value = '';
};

if (localStorage.getItem('dev')) queueMicrotask(devStart);
(async () => {
  places = (await tx('readonly', s => s.get('places'))) || [];
  render();
  placesLoaded();
  // Someone who already has places, or sync set up, has been here before
  if (!localStorage.getItem('welcomed')) {
    if (!places.length && !localStorage.getItem('sync') && !document.querySelector('dialog[open]')) showWelcome(true);
    localStorage.setItem('welcomed', '1');
  }
  const load = url => fetch(url).then(r => { if (!r.ok) throw new Error(url); return r.json(); });
  // Without them the names stand alone
  load('flags.json').then(f => flagArt = f, () => {});
  // Colours only need the shapes, so they don't wait for the much bigger city list
  const geo = await load('countries.json');
  pickColours(geo.features);
  outlines = geo.features.filter(f => f.geometry);
  shapes = [soft, sharp].map(renderer => L.geoJSON(geo, { renderer, interactive: false, smoothFactor: .5 }).addTo(map));
  render();
  try {
    cities = (await load('cities.json')).map(([name, cc, lat, lon, pop]) => ({ type: 'city', name, cc, lat, lon, pop, key: norm(name) }));
  } catch { citiesFailed = true; }
  searchAgain();
})().catch(() => { $('loadError').hidden = false; });

if ('serviceWorker' in navigator) {
  const sw = navigator.serviceWorker, updating = !!sw.controller; // false on the very first visit
  sw.addEventListener('controllerchange', () => { if (updating) location.reload(); });
  sw.register('sw.js').then(registration => {
    // A new version waits until asked, so files of two versions never mix
    const offer = worker => {
      if (!sw.controller) return;
      $('update').hidden = false;
      $('update').onclick = () => worker.postMessage('update');
    };
    const watch = worker => worker?.addEventListener('statechange', () => { if (worker.state === 'installed') offer(worker); });
    if (registration.waiting) offer(registration.waiting);
    watch(registration.installing);
    registration.addEventListener('updatefound', () => watch(registration.installing));
    // An installed app can stay open for days: look again each time it comes back
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') registration.update().catch(() => {}); });
  });
}
