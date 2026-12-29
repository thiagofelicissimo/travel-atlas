'use strict';
// Sync with places.json in a private GitHub repository. Uses the globals of app.js.

const samePlace = (a, b) => a.type === b.type && a.name === b.name && a.cc === b.cc &&
  (a.type === 'country' || (Math.abs(a.lat - b.lat) < .01 && Math.abs(a.lon - b.lon) < .01));
const match = (list, p) => list.find(x => x.id === p.id) || list.find(x => samePlace(x, p));

// Three-way merge. base is what both sides last agreed on, so anything in base
// that one side no longer has was deleted there. Without a base, nothing is lost.
function merge(base, local, remote) {
  const out = [];
  for (const p of [...remote, ...local]) {
    if (match(out, p)) continue;
    const l = match(local, p), r = match(remote, p), b = match(base, p);
    const was = new Set(b?.visits);
    // Deleted on one side: gone, unless the other side has added a date since
    if (b && !(l && r) && !(l || r).visits.some(v => !was.has(v))) continue;
    const visits = [...new Set([...(l?.visits || []), ...(r?.visits || [])])]
      .filter(v => !was.has(v) || !(l && r) || (l.visits.includes(v) && r.visits.includes(v)));
    out.push({ ...(r || l), visits: visits.sort() });
  }
  return out;
}
const sameData = (a, b) => a.length === b.length &&
  a.every(p => { const q = match(b, p); return q && q.id === p.id && q.visits.join() === p.visits.join(); });

const config = () => { try { return JSON.parse(localStorage.getItem('sync')); } catch { return null; } };
// A quiet message is only for screen readers: something else on screen already says it
const status = (text, quiet = false) => {
  const line = $('syncStatus');
  line.textContent = text;
  line.parentElement.className = quiet ? 'quiet' : '';
  if (!quiet) line.scrollIntoView({ block: 'nearest' });
};
// The field to put right gets a mark; an empty one also says what to paste
let syncCount = 0;
function mark(id, placeholder) {
  $(id).parentElement.classList.add('bad');
  if (placeholder) $(id).placeholder = placeholder;
}
const unmark = id => $(id).parentElement.classList.remove('bad');
for (const id of ['repo', 'token']) $(id).addEventListener('input', () => unmark(id));
// Shown on the map, so a broken sync doesn't go unnoticed in Settings
const warn = on => { $('syncWarning').hidden = !on; drawSyncRow(); };
$('syncWarning').onclick = () => { $('settings').showModal(); $('sync').showModal(); };
// The row in Settings says Off or On, and shows a mark when something is wrong
function drawSyncRow() {
  const state = $('syncState'), problem = !$('syncWarning').hidden;
  state.textContent = problem ? '!' : config() ? 'On' : 'Off';
  state.className = problem ? 'alert' : '';
  if (problem) { state.role = 'img'; state.ariaLabel = 'Needs attention'; }
  else { state.removeAttribute('role'); state.removeAttribute('aria-label'); }
}

async function github(cfg, path, options = {}) {
  return fetch(`https://api.github.com/repos/${cfg.repo}${path}`, {
    ...options, cache: 'no-store',
    headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${cfg.token}` }
  });
}
function fail(response) {
  const why = { 401: 'The token was refused. It may have expired.', 403: 'GitHub refused access. Check the token’s permissions.',
    404: 'Repository not found, or the token cannot access it.' };
  const field = { 401: 'token', 403: 'token', 404: 'repo' }[response.status];
  const hint = { 401: 'Token expired? Paste a new one', 403: 'No access. Paste a new token' }[response.status];
  throw Object.assign(new Error(why[response.status] || `GitHub error ${response.status}.`), { field, hint });
}
const toBase64 = text => btoa(Array.from(new TextEncoder().encode(text), c => String.fromCharCode(c)).join(''));
const fromBase64 = data => new TextDecoder().decode(Uint8Array.from(atob(data.replace(/\s/g, '')), c => c.charCodeAt(0)));

async function readRemote(cfg) {
  const r = await github(cfg, '/contents/places.json');
  if (r.status === 404) return { places: null, sha: undefined };
  if (!r.ok) fail(r);
  const file = await r.json();
  const data = JSON.parse(fromBase64(file.content));
  if (!Array.isArray(data.places) || !data.places.every(validPlace)) throw new Error('places.json in the repository is not valid.');
  return { places: data.places, sha: file.sha };
}

async function syncOnce() {
  await loaded;
  const cfg = config();
  if (!cfg) return;
  status('Syncing…', true);
  const repo = await github(cfg, '');
  if (!repo.ok) fail(repo);
  if (!(await repo.json()).private) throw Object.assign(new Error('That repository is public. Use a private one.'), { field: 'repo' });

  for (let attempt = 0; ; attempt++) {
    const start = structuredClone(places);
    const base = (await tx('readonly', s => s.get('base'))) || [];
    const remote = await readRemote(cfg);
    // A missing file is not a deletion of everything
    const merged = merge(remote.places ? base : [], start, remote.places || []);
    if (!remote.places || !sameData(merged, remote.places)) {
      const r = await github(cfg, '/contents/places.json', { method: 'PUT', body: JSON.stringify({
        message: 'Sync places', content: toBase64(JSON.stringify({ places: merged }, null, 1)), sha: remote.sha }) });
      // The other device saved in between: read again
      if ((r.status === 409 || r.status === 422) && attempt < 3) continue;
      if (!r.ok) fail(r);
    }
    // Disconnected or reconnected while waiting: leave the data alone
    if (JSON.stringify(config()) !== JSON.stringify(cfg)) return;
    // Keep anything edited here while the request was running
    const next = merge(start, places, merged);
    const changed = !sameData(next, places);
    places = next;
    // The list holds new objects now: an open place must follow, or its next date is lost
    if (current) current = match(places, current) || current;
    await tx('readwrite', s => { s.put(merged, 'base'); return s.put(places, 'places'); });
    if (changed) { channel?.postMessage(0); refresh(); }
    if (!sameData(places, merged)) syncSoon();
    warn(false);
    unmark('repo'); unmark('token');
    syncCount++;
    status(`Synced at ${new Date().toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit' })}.`, true);
    return;
  }
}

// One sync at a time, also across open tabs
let syncTimer;
function sync() {
  if (!config()) return Promise.resolve();
  const run = () => syncOnce().catch(e => {
    // Being offline sorts itself out: no warning for that
    if (e instanceof TypeError) return status('Offline. Changes will sync later.');
    if (e.field) mark(e.field, e.hint);
    status(`Not synced. ${e.message}`, !!e.hint);
    warn(true);
  });
  return navigator.locks ? navigator.locks.request('travel-map-sync', run) : run();
}
function syncSoon() { clearTimeout(syncTimer); syncTimer = setTimeout(sync, 1500); }

// Redraw after data changed underneath, keeping an open place in step
function refresh() {
  render();
  if (!current || !$('edit').open) return;
  const found = match(places, current);
  if (found) { current = found; drawVisits(); }
  else $('edit').close();
}

// Another tab of the app saved: load its data so this one never overwrites it
const channel = window.BroadcastChannel && new BroadcastChannel('travel-map');
if (channel) channel.onmessage = async () => {
  places = (await tx('readonly', s => s.get('places'))) || [];
  refresh();
};

function drawSyncForm() {
  const cfg = config();
  // Empty until connected, so only the placeholder shows
  $('repo').value = cfg?.repo || '';
  $('token').value = '';
  $('token').placeholder = cfg ? 'Token saved on this device' : 'Access token';
  $('connect').textContent = cfg ? 'Sync now' : 'Connect';
  $('disconnect').hidden = !cfg;
  unmark('repo'); unmark('token');
  drawSyncRow();
}

$('connect').onclick = async () => {
  const old = config(), token = $('token').value.trim() || old?.token;
  // The address copied from the browser or from git will do
  const repo = $('repo').value.trim().replace(/^(https?:\/\/(www\.)?github\.com\/|git@github\.com:)/i, '').replace(/(\.git)?\/*$/, '');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !token) { status('Enter the repository as owner/name, and the token.'); return; }
  // A different repository has no shared history with this device
  if (old?.repo !== repo) await tx('readwrite', s => s.delete('base'));
  localStorage.setItem('sync', JSON.stringify({ repo, token }));
  drawSyncForm();
  const button = $('connect'), before = syncCount;
  button.textContent = 'Syncing…';
  await sync();
  button.textContent = syncCount > before ? 'Synced ✓' : 'Sync now';
  if (syncCount > before) setTimeout(() => { if (button.textContent === 'Synced ✓') button.textContent = config() ? 'Sync now' : 'Connect'; }, 2000);
};
$('disconnect').onclick = async () => {
  if (!await popUp('Disconnect sync?', { text: 'Your places stay on this device. The token is erased, and GitHub shows a token only once.', ok: 'Disconnect', cancel: 'Cancel', danger: true })) return;
  localStorage.removeItem('sync');
  await tx('readwrite', s => s.delete('base'));
  drawSyncForm(); warn(false); status('Disconnected. Your places stay on this device.');
};

drawSyncForm();
sync();
window.addEventListener('online', sync);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync(); });
