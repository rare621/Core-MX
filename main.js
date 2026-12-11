const { app, BrowserWindow, ipcMain, protocol, shell, dialog, session, net, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');
const { pathToFileURL } = require('url');
// The built-in browser's page cache (mxb-mods.com, shops) stays under 256 MB on the drive with CoreMX's data.
app.commandLine.appendSwitch('disk-cache-size', String(256 * 1024 * 1024));
const { execFile } = require('child_process');

const { Store } = require('./src/lib/store');
const paths = require('./src/lib/paths');
const scanner = require('./src/lib/scanner');
const { Thumbs } = require('./src/lib/thumbs');
const { BikePreviewCache, fingerprint: bikePreviewFingerprint } = require('./src/lib/bike-preview-cache');
const { GearThumbCache } = require('./src/lib/gear-thumb-cache');
const site = require('./src/lib/site');
const coremx = require('./src/lib/coremx');
const { mergeBrowsePosts } = require('./src/lib/browse-sort');
const hosts = require('./src/lib/hosts');
const archive = require('./src/lib/archive');
const installer = require('./src/lib/installer');
const { detectKind } = require('./src/lib/detect');
const profile = require('./src/lib/profile');
const shops = require('./src/lib/shops');
const steam = require('./src/lib/steam');
const packs = require('./src/lib/packs');
const game = require('./src/lib/game');
const health = require('./src/lib/health');
const ranked = require('./src/lib/ranked');
const graphics = require('./src/lib/graphics');
const graphicsPackages = require('./src/lib/graphics-packages');
const pluginFiles = require('./src/lib/plugin-files');
const pluginState = require('./src/lib/plugin-state');
const animationInstall = require('./src/lib/animation-install');
const animationState = require('./src/lib/animation-state');
const recentInstalls = require('./src/lib/recent-installs');
const equipInstalled = require('./src/lib/equip-installed');
const serverPing = require('./src/lib/server-ping');
const serverList = require('./src/lib/serverlist');
const host = require('./src/lib/host');
const rider3d = require('./src/lib/rider3d');
const bike3d = require('./src/lib/bike3d');
const imageMatch = require('./src/lib/image-match');
const { filesMatch } = require('./src/lib/file-verify');
const onlineSvc = require('./src/lib/online');
const paintsync = require('./src/lib/paintsync');
const gameSettings = require('./src/lib/game-settings');
const syncedGear = require('./src/lib/synced-gear');
const gearAssets = require('./src/lib/gear-assets');
const riderPaints = require('./src/lib/rider-paints');
const installSummary = require('./src/lib/install-summary');
const { mergeMove } = require('./src/lib/merge-move');
const riderLayout = require('./src/lib/rider-layout');
const appUpdates = require('./src/lib/app-updates');
const { currentSteamId } = require('./src/lib/assetread');
const modelWorkers = require('./src/lib/model-workers').create({ steamId: currentSteamId });
const paintCompat = require('./src/lib/paint-compat');
const { chainOf, readChain } = require('./src/lib/asset-sources');
let online = null;
let updates = null;
let riderWatch = null;
function watchRiderProfiles() {
  if (riderWatch) return;
  let previous = '';
  riderWatch = setInterval(async () => {
    try {
      const list = await profile.listProfiles(profUserDir());
      const stat = list.last && await fsp.stat(path.join(profUserDir(), 'profiles', list.last, 'profile.ini'));
      const key = JSON.stringify([list.last, list.profiles, stat?.mtimeMs, stat?.size]);
      if (previous && key !== previous) send('rider:changed', { active: list.last }); previous = key;
    } catch {}
  }, 2000); riderWatch.unref();
}
// online.config.json next to the app: { "serviceUrl": "http://<server PC>:8787" } — the service
// everyone's app connects to without asking.
function stockRiderPkz() { const inst = store.get('settings').gameInstallDir; return inst ? path.join(inst, 'rider.pkz') : null; }
const { dependencyKey, dependencyModelKind, matchingModel, dependencySearchScore, isModelRequirement } = require('./src/lib/dependency-match');
async function dependencyStatus(dependency, records, catalog) {
  if (dependency.kind === 'bikeSwap') {
    const known = bikeSwaps.status(dependency.url);
    if (known.installed) return { ...known, kind: 'bikeSwap' };
    const previous = records.find((r) => dependencyKey(r.link) === dependencyKey(dependency.url) && r.files.some((f) => /^bikes\/.*\.edf$/i.test(f)) && r.files.filter((f) => /^bikes\/.*\.(edf|hrc|cfg)$/i.test(f)).every((f) => fs.existsSync(path.join(modsDir(), f))));
    return { installed: !!previous, kind: 'bikeSwap', active: !!previous, matchedName: previous?.title };
  }
  if (dependency.unidentified) return { installed: null };
  const key = dependencyKey(dependency.url);
  const recorded = key && records.some((record) => dependencyKey(record.link) === key && record.files.some((file) => /\.(pkz|edf)$/i.test(file) && !/^(game|user):/.test(file) && fs.existsSync(path.join(modsDir(), file))));
  const kind = dependency.kind || dependencyModelKind(dependency);
  if (recorded) return { installed: true, kind };
  if (!kind || !catalog) return { installed: null, kind };
  const name = matchingModel(catalog[({ helmets: 'helmet', protections: 'protection' })[kind] || kind] || [], dependency);
  // A model folder named differently from the listing can still be the right one when this app installed it.
  if (!name) { const byTitle = records.find((r) => r.title && matchingModel([r.title], dependency) && r.files.some((f) => /\.(pkz|edf)$/i.test(f) && !/^(game|user):/.test(f) && fs.existsSync(path.join(modsDir(), f)))); if (byTitle) return { installed: true, kind, matchedName: byTitle.title }; }
  return { installed: name ? true : false, kind, matchedName: name || '' };
}
function onlineConfig() {
  try {
    const root = app.isPackaged ? process.resourcesPath : __dirname;
    const config = JSON.parse(fs.readFileSync(path.join(root, 'online.config.json'), 'utf8'));
    const origin = (value) => {
      const u = String(value || '').trim().replace(/\/+$/, '');
      return /^https?:\/\/[^\s/]+(:\d+)?$/i.test(u) ? u : '';
    };
    const ids = Array.isArray(config.previousServiceIds) ? config.previousServiceIds.filter((x) => /^[0-9a-f]{64}$/.test(String(x))) : [];
    return { defaultUrl: origin(config.serviceUrl), previousServiceIds: ids,
      previousServiceUrls: Array.isArray(config.previousServiceUrls) ? config.previousServiceUrls.map(origin).filter(Boolean) : [] };
  } catch { return { defaultUrl: '', previousServiceIds: [], previousServiceUrls: [] }; }
}
// ---- Missing track: the game plugin writes mxbm_missing.json when MX Bikes shows its
// "Missing Track" window, and mxbm_hook.json with the detector's state.
function trackQueries(id) {
  const full = String(id || '').trim(), head = full.split(' - ')[0].trim();
  // "2021 - Millville": the whole name, and the part after a leading year or round number.
  // A year or round number alone ("2021", "Rnd 7") finds nothing useful.
  const numberOnly = /^(?:(?:19|20)\d{2}|r(?:ou)?n?d?\s*\d+)$/i.test(head);
  const tail = numberOnly ? full.slice(head.length).replace(/^\s*-\s*/, '') : '';
  return [...new Set([...wordQueries(full), ...(head !== full && head.length >= 3 && !numberOnly ? wordQueries(head) : []), ...(tail ? wordQueries(tail) : [])])];
}
function wordQueries(id) {
  const words = String(id || '').replace(/\.[a-z0-9]{2,4}$/i, '').replace(/([a-z])([A-Z])/g, '$1 $2').split(/[\s_\-.]+/).filter(Boolean);
  const out = [words.join(' ')];
  // Track ids often start with the creator's handle ("eraaks212_MNSR_Raceway").
  if (words.length > 2 && /\d/.test(words[0])) out.push(words.slice(1).join(' '));
  if (words.length > 3) out.push(words.slice(-2).join(' '));
  return [...new Set(out.filter((q) => q.length >= 3))];
}
// The MXB Mods downloads other CoreMX riders installed this track from (service v31), best first:
// the track id is the track's file name, which is what the game and server lists use.
async function exactTrackSources(...ids) {
  const keys = [...new Set(ids.map(gearKeys.trackKey).filter(Boolean))];
  if (!online || !keys.length || !await online.serviceHas('catalog-tracks')) return [];
  const matches = await online.catalogLookup(keys).catch(() => ({}));
  const seen = new Set(), out = [];
  for (const key of keys) for (const e of matches[key] || []) {
    if (seen.has(e.postId + '|' + e.download)) continue;
    seen.add(e.postId + '|' + e.download);
    out.push({ postId: e.postId, link: e.link, title: e.title, download: e.download, votes: e.votes, background: !!e.background });
  }
  return out.sort((a, b) => (b.background - a.background) || (b.votes - a.votes)).slice(0, 3);
}
async function searchMissingTrack(id, ...more) {
  const queries = [...new Set([id, ...more].filter(Boolean).flatMap(trackQueries))], found = new Map();
  await Promise.all(queries.flatMap((q) => [
    site.search({ query: q, tab: 'tracks', perPage: 12, orderby: 'relevance' }).then((r) => r.posts.map((p) => ({ ...p, source: 'mxb-mods' }))).catch(() => []),
    shops.search(ses, { shop: 'hub', query: q, page: 1 }).then((r) => r.products.map((p) => ({ ...p, source: 'hub' }))).catch(() => []),
    shops.search(ses, { shop: 'mxbs', query: q, cat: 248, page: 1 }).then((r) => r.products.map((p) => ({ ...p, source: 'mxbs' }))).catch(() => []),
  ].map((pr) => pr.then((items) => { for (const item of items) {
    const score = Math.max(...queries.map((label) => dependencySearchScore(item, { label })));
    const key = item.link || `${item.source}:${item.id}`;
    if (score > 0 && (!found.has(key) || found.get(key).score < score)) found.set(key, { ...item, score });
  } }))));
  return [...found.values()].sort((a, b) => b.score - a.score).slice(0, 5);
}
let missingSeen = { track: '', at: 0 };
async function onMissingTrackFile(file) {
  let info; try { info = JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return; }
  // The whole name: "2021 - Millville" is a track id, not "2021" (searches try both).
  const track = String(info.track || '').trim().slice(0, 120);
  if (!track || !info.at || Date.now() - info.at > 10 * 60 * 1000) return;
  if (missingSeen.track === track && info.at - missingSeen.at < 30000) return;
  missingSeen = { track, at: info.at };
  const [results, exact] = await Promise.all([searchMissingTrack(track).catch(() => []), exactTrackSources(track, track.split(' - ')[0]).catch(() => [])]);
  const address = game.validAddress(String(info.address || '')) || null;
  send('missing:track', { track, results, exact, at: info.at, address, server: String(info.server || '').slice(0, 64) });
  // Get the app in front: over a borderless/windowed game it appears right away; with exclusive
  // full screen Windows keeps it behind the game, so it flashes in the taskbar until you Alt+Tab.
  if (mainWin && !mainWin.isDestroyed() && !mainWin.isFocused()) {
    if (mainWin.isMinimized()) mainWin.restore();
    mainWin.showInactive();
    mainWin.setAlwaysOnTop(true, 'screen-saver'); mainWin.moveTop();
    setTimeout(() => { if (mainWin && !mainWin.isDestroyed()) mainWin.setAlwaysOnTop(false); }, 1500);
    mainWin.flashFrame(true);
  }
}
// mxbm_features.json (plugin build 8+): which parts of the CoreMX plugin are on in this MX Bikes build,
// and why one is off: 'update' (the game updated and that part's code moved; it waits for a CoreMX
// update) or 'crashed' (MX Bikes crashed inside the plugin; off until the rider turns it back on).
const PLUGIN_PARTS = ['hook', 'looks', 'rebuild'];
async function readPluginFeatures() {
  const dir = gameDataDir(); if (!dir) return null;
  try {
    const f = JSON.parse(await fsp.readFile(path.join(dir, 'mxbm_features.json'), 'utf8'));
    const parts = Object.fromEntries(PLUGIN_PARTS.map((k) => [k, ['on', 'update', 'crashed'].includes(f[k]) ? f[k] : 'on']));
    const off = PLUGIN_PARTS.filter((k) => parts[k] !== 'on');
    const out = { ...parts, plugin: Number(f.plugin) || 0, game: String(f.game || '').slice(0, 16), at: Number(f.at) || 0,
      crashed: off.some((k) => parts[k] === 'crashed'), off, pending: !!f.pending };
    return { ...out, dismissed: store.get('settings').featuresNotice === featuresKey(out) };
  } catch { return null; }
}
const featuresKey = (f) => `${f.game}:${f.plugin}:${PLUGIN_PARTS.map((k) => f[k]).join(',')}`;
async function onFeaturesFile() {
  const f = await readPluginFeatures();
  if (!f) return;
  send('plugin:features', f);
  // A pop-up once per game build and plugin state: a game update, a crash, or turned back on.
  if (!f.off.length || f.dismissed) return;
  store.update('settings', (s) => ({ ...s, featuresNotice: featuresKey(f) }));
  send('plugin:featuresNotice', f);
}
async function onHookStateFile(file) {
  // Plugins that report each part (mxbm_features.json) get that pop-up instead.
  if (fs.existsSync(path.join(path.dirname(file), 'mxbm_features.json'))) return;
  let info; try { info = JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return; }
  if (!['paused', 'disabled'].includes(info.state) || /not running inside MX Bikes/i.test(info.detail || '')) return;
  const key = `${info.state}:${info.build}`;
  if (store.get('settings').hookNotice === key) return;
  store.update('settings', (s) => ({ ...s, hookNotice: key }));
  send('plugin:hook', info);
}
let pluginWatch = null;
function watchPluginFiles() {
  const dir = gameDataDir(); if (!dir || pluginWatch === dir) return;
  pluginWatch = dir;
  const missing = path.join(dir, 'mxbm_missing.json'), hook = path.join(dir, 'mxbm_hook.json');
  fs.watchFile(missing, { interval: 1000 }, (cur, prev) => { if (cur.mtimeMs && cur.mtimeMs !== prev.mtimeMs) onMissingTrackFile(missing); });
  fs.watchFile(hook, { interval: 3000 }, (cur, prev) => { if (cur.mtimeMs && cur.mtimeMs !== prev.mtimeMs) onHookStateFile(hook); });
  if (fs.existsSync(hook)) onHookStateFile(hook);
  const features = path.join(dir, 'mxbm_features.json');
  fs.watchFile(features, { interval: 2000 }, (cur, prev) => { if (cur.mtimeMs && cur.mtimeMs !== prev.mtimeMs) onFeaturesFile(); });
  // At start-up the window asks for it (plugin:features) and shows the pop-up itself once it's ready.
  writeOverlayKey();
  writeSyncedList();
  const overlay = path.join(dir, 'mxbm_overlay_save.json');
  fs.watchFile(overlay, { interval: 1000 }, (cur, prev) => { if (cur.mtimeMs && cur.mtimeMs !== prev.mtimeMs) onOverlaySave(overlay).catch((e) => console.warn('Overlay save:', e.message)); });
}
// The in-game overlay's key (Settings > Plugins; F8 by default). The plugin reads it from
// mxbm_overlay_key.txt and picks up a change within a second, even while the game runs.
const OVERLAY_KEYS = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11'];
function overlayKey() { const k = store.get('settings').overlayKey; return OVERLAY_KEYS.includes(k) ? k : 'F8'; }
function writeOverlayKey() {
  const dir = gameDataDir(); if (!dir) return;
  const file = path.join(dir, 'mxbm_overlay_key.txt');
  try { if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8').trim() !== overlayKey()) fs.writeFileSync(file, overlayKey()); }
  catch (e) { console.warn('Overlay key:', e.message); }
}
// Gear synced from friends is not offered in the overlay either: the plugin skips what
// mxbm_synced.txt lists (src/lib/synced-gear.js), re-read each time the overlay opens.
function writeSyncedList() {
  const dir = gameDataDir(); if (!dir) return;
  try {
    const synced = syncedOnly();
    const text = syncedGear.overlayList(synced, (kind, model) => syncedGear.modelInstalledElsewhere(modsDir(), synced, kind, model));
    const file = path.join(dir, 'mxbm_synced.txt');
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) fs.writeFileSync(file, text);
  } catch (e) { console.warn('Synced list:', e.message); }
}
// The in-game overlay (F8) saves your paints: queue them like Apply does while the game runs, so
// they are written to the profile when MX Bikes closes and shared with other riders right away.
const OVERLAY_SLOTS = ['bikePaint', 'suitPaint', 'glovesPaint', 'bootsPaint', 'helmetPaint', 'gogglesPaint', 'helmet', 'boots', 'protection', 'protectionPaint'];
let queueRiderApply = null, lastOverlaySave = 0;
async function onOverlaySave(file) {
  const saved = JSON.parse(await fsp.readFile(file, 'utf8'));
  if (!saved || saved.v !== 1 || !(saved.at > lastOverlaySave) || !gearAssets.validName(saved.bike) || !queueRiderApply) return;
  lastOverlaySave = saved.at;
  const changes = {};
  for (const slot of OVERLAY_SLOTS) {
    const value = saved.changes?.[slot];
    if (typeof value === 'string' && value.length <= 100 && !/[\\/\r\n]|^\.+$/.test(value)) changes[slot] = value;
  }
  if (!Object.keys(changes).length) return;
  const name = (await profile.listProfiles(profUserDir())).last;
  if (!name) return;
  await queueRiderApply(name, saved.bike, changes);
  send('rider:changed', { active: name, fromGame: true });
}
function insideGame(p) {
  const g = store.get('settings').gameInstallDir;
  return !!g && path.resolve(p).toLowerCase().startsWith(path.resolve(g).toLowerCase() + path.sep);
}

// Keep the existing data directory when upgrading to CoreMX.
app.setPath('userData', path.join(app.getPath('appData'), 'MX Bikes Manager'));
app.setName('CoreMX');
// Test-only overrides: isolated app data and a fake game folder.
if (process.env.MXB_USERDATA) app.setPath('userData', process.env.MXB_USERDATA);
protocol.registerSchemesAsPrivileged([{ scheme: 'mxb', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);

let mainWin = null;
let store, thumbs, bikePreviews, ses;
const bikeSwaps = require('./src/lib/bike-swaps').create({
  root: () => path.join(app.getPath('userData'), 'bike-swaps'), modsDir,
  isGameRunning: () => profile.isGameRunning(), trash: (file) => shell.trashItem(file),
});
const graphicsManager = graphicsPackages.create({
  gameDir: () => store.get('settings').gameInstallDir,
  cacheDir: () => path.join(app.getPath('userData'), 'graphics-packages'),
  records: () => store.get('installs') || {}, save: (records) => store.set('installs', records),
  trash: (file) => shell.trashItem(file), isGameRunning: () => profile.isGameRunning(),
});
let lastScan = { items: [] };
let gearThumbCache = null;
const jobs = new Map();
const browserJobs = new Map(); // webContents id -> job id
const shopDownloads = new Map(); // product page behind a shop popup's downloads

// ---------- paths ----------
function userDir() { return store.get('settings').gameUserDir; }
// Test-only: read/write profiles from a copy instead of the real game folder.
// The folder MX Bikes itself uses for profiles, global.ini and plugin files. This is usually the
// same as the folder chosen in Settings, but people who move their mods to another drive point
// CoreMX at that drive, while the game keeps its profiles in DocumentsPiBoSoMX Bikes.
let gameDataCache = { key: '', dir: '' };
function gameDataDir() {
  const chosen = userDir();
  const key = chosen + '|' + Math.floor(Date.now() / 15000);
  if (gameDataCache.key === key) return gameDataCache.dir;
  let dir = chosen;
  if (paths.userDirScore(chosen) < 8) {
    const found = paths.detectGameUserDir(app.getPath('documents'));
    if (paths.userDirScore(found) >= 8) dir = found;
  }
  gameDataCache = { key, dir };
  return dir;
}
function profUserDir() { return process.env.MXB_PROFILES_ROOT || gameDataDir(); }
// The mods folder MX Bikes really reads: its own global.ini [mods] folder= when set (and present),
// else the mods folder next to the folder chosen in Settings. Installs, friend and server sync and
// the library all use it, so CoreMX and the game can't look at two different folders.
let gameModsCache = { key: '', dir: '' };
function gameModsFolder() {
  const data = gameDataDir();
  const key = data + '|' + Math.floor(Date.now() / 15000);
  if (gameModsCache.key === key) return gameModsCache.dir;
  let dir = '';
  if (!process.env.MXB_USER_DIR) {
    try {
      const folder = paths.modsFolderFromGlobalIni(fs.readFileSync(path.join(data, 'global.ini'), 'latin1'), data);
      if (folder && fs.statSync(folder).isDirectory()) dir = folder;
    } catch {}
  }
  gameModsCache = { key, dir };
  return dir;
}
function modsDir() { return gameModsFolder() || path.join(userDir(), 'mods'); }
// Disabled mods sit next to the mods folder (same drive, so moving them is a rename).
function disabledDir() { const game = gameModsFolder(); return game ? path.join(path.dirname(game), 'mods_disabled (MX Bikes Manager)') : path.join(userDir(), 'mods_disabled (MX Bikes Manager)'); }
// What uninstalling CoreMX removes from the game folder (build/installer.nsh reads this list): the
// CoreMX plugin and its font copy, and a steam_appid.txt only when it holds exactly what CoreMX
// writes (src/lib/game.js). Updates keep them.
function writeUninstallList() {
  try {
    const game = store.get('settings').gameInstallDir, lines = [];
    if (game) {
      lines.push(path.join(game, 'plugins', 'mxbm_presence.dlo'), path.join(game, 'plugins', 'mxbm_data', 'main.fnt'));
      const appid = path.join(game, 'steam_appid.txt');
      try { if (fs.readFileSync(appid, 'utf8') === '655500') lines.push(appid); } catch {}
    }
    const file = path.join(app.getPath('userData'), 'uninstall-cleanup.txt'), text = lines.map((l) => l + '\r\n').join('');
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) fs.writeFileSync(file, text);
  } catch (e) { console.warn('Uninstall list:', e.message); }
}
// FrostMod is never removed (another tool, MXB App, installs it). When it is in the game's plugins
// folder, the player is told once, ever, that it can interfere with the CoreMX plugin.
let frostmodTold = false;
function checkFrostmod() {
  if (frostmodTold || store.get('settings').frostmodWarningOff) return;
  if (!mainWin || mainWin.isDestroyed() || mainWin.webContents.isLoading()) return;
  if (!serverList.frostmodInstalled(store.get('settings').gameInstallDir)) return;
  frostmodTold = true;
  store.update('settings', (st) => ({ ...st, frostmodWarningOff: true }));   // shown once, never again
  send('frostmod:found', {});
}
const serverNameKey = (name) => String(name || '').replace(/\s+/g, ' ').trim().toLowerCase();
// The official game plugin does not receive an IP:port. Enrich live server
// names from addresses the player saved or the plugin read from the game's server list, never by guessing.
async function knownServerAddresses() {
  const known = [...(store.get('servers') || [])];
  const latest = await serverList.read(gameDataDir());
  if (latest) known.push(...latest.servers);
  const out = new Map();
  for (const server of known) {
    const key = serverNameKey(server.name), address = String(server.address || '');
    if (!key || !game.validAddress(address)) continue;
    if (!out.has(key)) out.set(key, new Set());
    out.get(key).add(address);
  }
  return out;
}
async function addKnownServerAddresses(rows) {
  const addresses = await knownServerAddresses();
  return rows.map((row) => {
    if (row.address || !row.name) return row;
    // Rows can share a name (different servers): then a name says nothing about which address.
    if (rows.filter((other) => other.name && serverNameKey(other.name) === serverNameKey(row.name)).length > 1) return row;
    const matches = [...(addresses.get(serverNameKey(row.name)) || [])];
    return matches.length === 1 ? { ...row, address: matches[0] } : row;
  });
}
// ---- Restoring your last gear on a new or reset PC ----
// The service keeps the outfit your CoreMX last shared. A PC whose rider has no profile yet or wears
// only stock gear (nothing paint sync would share) is offered it once: download every item and equip
// it on the Rider tab (Apply writes it to the game). A PC with gear of its own is never offered it,
// so nothing is copied between PCs that are in use. store 'gearRestore': { state: 'offer' | 'done' |
// 'dismissed', loadout (while offered) }. Until it's checked or decided, this PC's outfit isn't shared.
let gearRestoreRun = null;
// The service is older than v33 (no saved outfit to ask for): nothing is held, and nothing is decided,
// so the offer still comes once the service is updated. Asked again when CoreMX next starts.
let gearRestoreUnsupported = false;
// The check failed 3 times for a reason other than being signed out (an unreadable profile, a service
// error): sharing isn't held any longer this session, so this PC's gear isn't kept back forever.
let gearRestoreFailures = 0;
function gearRestoreState() { return (store.get('gearRestore') || {}).state || null; }
function gearRestoreHolds() {
  const state = gearRestoreState();
  if (state === 'done' || state === 'dismissed' || gearRestoreUnsupported || gearRestoreFailures >= 3) return false;
  if (!state) checkGearRestore();
  // Still offered but you've put gear of your own on this PC since (Rider tab, or the game): the offer
  // ends and your outfit is shared. Checked at most once a minute.
  else if (state === 'offer' && Date.now() - (gearRestoreHolds.checked || 0) > 60 * 1000) {
    gearRestoreHolds.checked = Date.now();
    localGearIsStock().then((stock) => { if (!stock && gearRestoreState() === 'offer') setGearRestore('done'); }).catch(() => {});
  }
  return true;
}
function setGearRestore(state, loadout = null) {
  store.set('gearRestore', { state, at: Date.now(), ...(loadout ? { loadout } : {}) });
  if (state === 'offer') send('gearRestore:offer', {});
  else online?.syncPaints().catch(() => {});   // shares this PC's outfit now (it was held)
}
// Gear of your own on this PC: the outfit for the profile's current bike has anything paint sync shares.
async function localGearIsStock() {
  const list = await profile.listProfiles(profUserDir()).catch(() => null);
  if (!list || !list.last) return true;
  const prof = await profile.readProfile(profUserDir(), list.last);
  const bike = profile.currentBike(prof);
  if (!bike) return true;
  const o = await paintsync.outfitFiles(modsDir(), prof, bike, [], stockRiderPkz());
  return !o.items.length && !o.unavailable.some((u) => u.included !== 'bike');
}
const restorable = (lo) => !!lo && !!lo.bike && ((lo.items || []).length > 0 || (lo.unavailable || []).some((u) => u.included !== 'bike'));
function checkGearRestore() {
  if (gearRestoreRun) return gearRestoreRun;
  gearRestoreRun = (async () => {
    if (gearRestoreState() || !online) return;
    const lo = await online.myLoadout();   // throws while offline: checked again on the next sync
    if (lo && lo.unsupported) { gearRestoreUnsupported = true; online.syncPaints().catch(() => {}); return; }
    const stock = await localGearIsStock();
    // Your saved game settings, offered in the same window on a new or reset PC (decided before the gear,
    // because deciding the gear lets this PC share and save again).
    if (!settingsRestoreState()) {
      const st = stock ? await online.mySettings() : null;
      store.set('settingsRestore', st && st.settings ? { state: 'offer', at: Date.now(), settings: st.settings } : { state: 'done', at: Date.now() });
    }
    if (!stock || !restorable(lo)) setGearRestore('done');
    else setGearRestore('offer', lo);
    if (settingsRestoreState() === 'offer' && gearRestoreState() !== 'offer') send('gearRestore:offer', {});
  })().catch((err) => { if (!/not signed in/i.test(err?.message || '')) gearRestoreFailures++; }).finally(() => { gearRestoreRun = null; });
  return gearRestoreRun;
}
// The restore window: your gear (gear: true) and/or your saved game settings (settings), or null.
async function gearRestoreView() {
  const g = store.get('gearRestore') || {}, sr = store.get('settingsRestore') || {};
  const settings = sr.state === 'offer' && sr.settings ? { ...gameSettings.summary(sr.settings), at: sr.settings.at || 0, pc: sr.settings.pc || '', appliedAt: sr.appliedAt || 0 } : null;
  const gear = g.state === 'offer' && !!g.loadout;
  if (!gear && !settings) return null;
  const list = await profile.listProfiles(profUserDir()).catch(() => null);
  if (!gear) return { gear: false, settings, profile: list?.last || null, name: online?.status()?.service?.name || '' };
  const lo = g.loadout;
  const stock = new Set((lo.equipped || []).filter((e) => e.state === 'default').map((e) => e.slot));
  return {
    gear: true, settings,
    name: lo.name || '', bike: lo.bike, bikeName: lo.bikeName || lo.bike, at: lo.at || 0, profile: list?.last || null,
    haveBike: !!(gearAssets.validName(lo.bike) && await profile.findBikeDir(modsDir(), lo.bike)),
    equipped: (lo.equipped || []).map((e) => ({ slot: e.slot, label: e.label, value: e.value, stock: stock.has(e.slot) })),
  };
}
// ---- Your game settings on a new or reset PC ----
// store 'settingsRestore': { state: 'offer' (with settings) | 'done' | 'dismissed' }. While offered,
// this PC doesn't save its own (default) settings over yours. A PC from before (no state) isn't new.
function settingsRestoreState() { return (store.get('settingsRestore') || {}).state || null; }
function settingsHolds() {
  const s = settingsRestoreState();
  if (s === 'offer') return true;
  if (s) return false;
  return gearRestoreHolds();   // not checked yet: held like the gear (this starts the check)
}
function setSettingsRestore(state) {
  const sr = store.get('settingsRestore') || {};
  if (sr.state !== 'offer') return;
  store.set('settingsRestore', { state, at: Date.now() });
}
async function currentGameSettings() {
  const list = await profile.listProfiles(profUserDir()).catch(() => null);
  return list && list.last ? gameSettings.read(profUserDir(), list.last) : null;
}
function rootFor(disabled) { return disabled ? disabledDir() : modsDir(); }
function insideRoots(p) {
  const n = path.resolve(p).toLowerCase();
  return [modsDir(), disabledDir()].some((r) => n === path.resolve(r).toLowerCase() || n.startsWith(path.resolve(r).toLowerCase() + path.sep));
}
// Where a plan installs: 'mods' (default), 'game' (MX Bikes install folder, recorded as game:...) or
// 'user' (the MX Bikes documents folder: profile setups, plugin textures; recorded as user:...).
function planPrefix(plan) { return plan?.root === 'game' ? 'game:' : plan?.root === 'user' ? 'user:' : ''; }
function planRootDir(plan) { return plan?.root === 'game' ? store.get('settings').gameInstallDir : plan?.root === 'user' ? profUserDir() : modsDir(); }
function recordedPath(file) {
  if (file.startsWith('game:')) return path.resolve(store.get('settings').gameInstallDir || '', file.slice(5));
  if (file.startsWith('user:')) return path.resolve(profUserDir() || '', file.slice(5));
  return path.resolve(modsDir(), file);
}
// Strictly inside the documents-folder places CoreMX installs to (never the folders themselves).
function insideUser(p) {
  const n = path.resolve(p).toLowerCase(), base = profUserDir();
  return !!base && ['profiles', 'mxbmrp3'].some((d) => n.startsWith(path.resolve(base, d).toLowerCase() + path.sep));
}
// Strictly below a root: never the mods or disabled folder itself (used before deleting).
function insideRootsStrict(p) {
  const n = path.resolve(p).toLowerCase();
  return [modsDir(), disabledDir()].some((r) => n.startsWith(path.resolve(r).toLowerCase() + path.sep));
}
let saveProblem = null;
// A full drive anywhere else in CoreMX (a write in a timer) shows the same notice instead of the
// "JavaScript error in the main process" box; anything else is reported the way Electron would.
process.on('uncaughtException', (e) => {
  if (e && (e.code === 'ENOSPC' || e.code === 'EDQUOT')) { if (!saveProblem) { saveProblem = storeProblem(e); send('app:saveProblem', saveProblem); } return; }
  console.error(e);
  try { dialog.showErrorBox('A JavaScript error occurred in the main process', 'Uncaught Exception:\n' + ((e && e.stack) || e)); } catch {}
});
function storeProblem(e) {
  // The drive the failed write was on (e.path), else CoreMX's own data folder's.
  const dir = e && typeof e.path === 'string' && path.isAbsolute(e.path) ? e.path : app.getPath('userData');
  const drive = path.parse(dir).root.replace(/[\\/]+$/, '') || dir;
  return { full: !!e && (e.code === 'ENOSPC' || e.code === 'EDQUOT'), drive, folder: dir, code: (e && e.code) || '', message: String((e && e.message) || e).slice(0, 200) };
}
function send(ch, payload) { if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send(ch, payload); }

function initSettings() {
  const s = store.get('settings') || {};
  if (process.env.MXB_USER_DIR) s.gameUserDir = process.env.MXB_USER_DIR;
  else if (!s.gameUserDir || !fs.existsSync(s.gameUserDir)) s.gameUserDir = paths.detectGameUserDir(app.getPath('documents'));
  if (!s.gameInstallDir || !fs.existsSync(s.gameInstallDir)) s.gameInstallDir = paths.detectGameInstallDir();
  if (s.autoInstall === undefined) s.autoInstall = true;
  store.set('settings', s);
}

function environment() {
  const s = store.get('settings');
  const t = archive.tools(s);
  return {
    settings: s,
    modsDir: modsDir(),
    profilesDir: path.join(profUserDir(), 'profiles'),
    disabledDir: disabledDir(),
    modsFound: fs.existsSync(modsDir()),
    gameExe: paths.findGameExe(s.gameInstallDir),
    tools: { sevenZip: t.sevenZip, unrar: t.unrar, tar: t.tar },
    version: app.getVersion(),
  };
}

// ---------- library ----------
function installedFileIndex() {
  const idx = [];
  for (const rec of Object.values(store.get('installs')).sort((a, b) => (b.installedAt || 0) - (a.installedAt || 0))) for (const f of rec.files || []) idx.push([f.toLowerCase(), rec]);
  return idx;
}

// Gear synced from other riders that the player hasn't installed themselves (src/lib/synced-gear.js).
function syncedOnly() { return syncedGear.syncedOnly((store.get('online') || {}).received, store.get('installs')); }

function decorate(items) {
  const synced = syncedOnly();
  const images = store.get('images');
  const favs = new Set(store.get('favorites'));
  const idx = installedFileIndex();
  for (const it of items) {
    it.customImage = !!images[it.key.toLowerCase()];
    it.favorite = favs.has(it.key.toLowerCase());
    for (const part of it.parts) {
      const p = part.toLowerCase();
      const hit = idx.find(([f]) => require('./src/lib/install-image').ownsInstallFile(p, f));
      if (hit) { it.post = { id: hit[1].postId, title: hit[1].title, link: hit[1].link, image: hit[1].image, installedAt: hit[1].installedAt }; break; }
    }
    // Synced from friends: shown only under My gear > Synced from friends.
    const from = it.parts.length && it.parts.every((p) => synced.has(syncedGear.norm(p))) && synced.get(syncedGear.norm(it.parts[0]));
    it.synced = from ? { from: from.from || '', at: from.at || 0 } : null;
    it.hasImage = it.customImage || !!it.bikePreview || !!(it.post && it.post.image) || !!(it.info && it.info.pic);
  }
  return items;
}

async function scan() {
  const r = await scanner.scanAll(modsDir(), disabledDir(), store.get('settings').gameInstallDir);
  const previews = await bikePreviews.reconcile(r.items);
  lastScan = { items: decorate(r.items), ms: r.ms, at: Date.now(), bikePreviewsInitialized: previews.initialized };
  return lastScan;
}

let gearRepair = null;
async function repairGearFolders() {
  if (gearRepair) return gearRepair;
  gearRepair = (async () => {
    if (await profile.isGameRunning()) throw new Error('Close MX Bikes before repairing gear folders');
    const result = await riderLayout.repair(modsDir(), (file) => shell.trashItem(file));
    const changed = (key) => result.changes.get(key) || key;
    if (result.changes.size) {
      store.update('installs', (all) => Object.fromEntries(Object.entries(all || {}).map(([key, rec]) => [key, { ...rec, files: (rec.files || []).map(changed) }])));
      const cfg = store.get('online') || {};
      store.set('online', { ...cfg, received: Object.fromEntries(Object.entries(cfg.received || {}).map(([key, value]) => [changed(key), value])) });
      const movedKey = (key) => { const dest = riderLayout.canonical(key); return dest !== key && !fs.existsSync(path.join(modsDir(), key)) && fs.existsSync(path.join(modsDir(), dest)) ? dest : key; };
      store.update('images', (all) => Object.fromEntries(Object.entries(all || {}).map(([key, value]) => [movedKey(key), value])));
      store.update('favorites', (all) => (all || []).map(movedKey));
      for (const j of jobs.values()) if (j.installed) j.installed = j.installed.map(changed);
      store.flush();
    }
    return { moved: result.changes.size, conflicts: result.conflicts };
  })();
  try { return await gearRepair; } finally { gearRepair = null; }
}

// Fix & clean: gloves paints installed with the kits (rider/riders/<body>/paints) go to gloves/. An
// identical copy already there: the extra one goes to the Recycle Bin. A different one: both are kept.
async function moveGlovesFromKits() {
  if (await profile.isGameRunning()) throw new Error('Close MX Bikes before moving gloves');
  const changes = new Map(), kept = [];
  const sha = async (file) => crypto.createHash('sha256').update(await fsp.readFile(file)).digest('hex');
  for (const g of await health.glovesInKits(modsDir())) {
    const from = path.join(modsDir(), g.from), to = path.join(modsDir(), g.to);
    if (!insideRootsStrict(from) || !insideRootsStrict(to)) continue;
    if (fs.existsSync(to)) {
      if (await sha(from) === await sha(to)) { await shell.trashItem(from); changes.set(g.from, g.to); }
      else kept.push(g.name);
      continue;
    }
    await fsp.mkdir(path.dirname(to), { recursive: true });
    await fsp.rename(from, to);
    changes.set(g.from, g.to);
  }
  if (changes.size) {
    const changed = (rel) => changes.get(String(rel).replace(/\\/g, '/')) || rel;
    store.update('installs', (all) => Object.fromEntries(Object.entries(all || {}).map(([key, rec]) => [key, { ...rec, files: [...new Set((rec.files || []).map(changed))],
      ...(rec.downloads ? { downloads: Object.fromEntries(Object.entries(rec.downloads).map(([url, files]) => [url, Array.isArray(files) ? [...new Set(files.map(changed))] : files])) } : {}) }])));
    const cfg = store.get('online') || {};
    store.set('online', { ...cfg, received: Object.fromEntries(Object.entries(cfg.received || {}).map(([key, value]) => [changed(key), value])) });
    store.flush();
  }
  return { moved: changes.size, kept };
}

function findItem(id) { return lastScan.items.find((i) => i.id === id); }

async function moveSafe(from, to) {
  await fsp.mkdir(path.dirname(to), { recursive: true });
  if (fs.existsSync(to)) {
    const result = await mergeMove(from, to, (file) => shell.trashItem(file));
    if (result.conflicts.length) throw new Error(`Kept different existing files: ${result.conflicts.slice(0, 2).join(', ')}`);
    return;
  }
  try { await fsp.rename(from, to); }
  catch (e) {
    if (e.code !== 'EXDEV') throw e;
    await fsp.cp(from, to, { recursive: true });
    await fsp.rm(from, { recursive: true, force: true });
  }
}

async function setEnabled(ids, enable) {
  const errors = [];
  for (const id of ids) {
    const it = findItem(id);
    if (!it || it.disabled !== enable) continue;
    for (const part of it.parts) {
      try { await moveSafe(path.join(rootFor(it.disabled), part), path.join(rootFor(!enable), part)); }
      catch (e) { errors.push(`${it.title}: ${e.message}`); }
    }
  }
  await pruneEmptyDirs(disabledDir());
  return { errors };
}

async function pruneEmptyDirs(dir) {
  let ents;
  try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) if (e.isDirectory()) await pruneEmptyDirs(path.join(dir, e.name));
  try { if (!(await fsp.readdir(dir)).length && dir !== disabledDir()) await fsp.rmdir(dir); } catch {}
}

async function trash(ids) {
  const errors = [], trashed = new Set(), recordsLib = require('./src/lib/install-records');
  for (const id of ids) {
    const it = findItem(id);
    if (!it) continue;
    if (it.group === 'rider' && it.sub === 'riders') {
      try { await deleteRiderModel(it.name, it.disabled); trashed.add(recordsLib.key(`rider/riders/${it.name}`)); } catch (e) { errors.push(`${it.title}: ${e.message}`); }
      continue;
    }
    for (const part of it.parts) {
      const abs = path.join(rootFor(it.disabled), part);
      if (!part || !insideRootsStrict(abs)) { errors.push(`${it.title}: unsafe path skipped`); continue; }
      try { await shell.trashItem(abs); trashed.add(recordsLib.key(part)); } catch (e) { errors.push(`${it.title}: ${e.message}`); }
    }
  }
  // Deleted here on purpose: those files leave their install records, so the install isn't "partly removed".
  const gone = (f) => { const k = recordsLib.key(f); return [...trashed].some((t) => k === t || k.startsWith(t + '/')); };
  if (trashed.size) store.update('installs', (all) => Object.fromEntries(Object.entries(all || {}).flatMap(([id, r]) => {
    if (bikeSwaps.hasRecord(id) || !(r.files || []).some(gone)) return [[id, r]];
    const files = r.files.filter((f) => !gone(f));
    return files.length ? [[id, { ...r, files }]] : [];
  })));
  await reconcileInstallRecords();
  send('library:changed', {});
  return { errors };
}

// ---------- hand-installed mods, recognised by fingerprint ----------
// Gear and tracks with no CoreMX install record are fingerprinted once (SHA-256, remembered by size and
// modified time) and looked up in the shared catalog by key; the fingerprint is matched here, on this PC.
// An exact match gets an install record for that MXB Mods download: update checks, friend sync links and
// Reinstall then work as if CoreMX had installed it. No match: left alone, looked at again after a day.
// Recognised records never report to the catalog (catalogReports skips them): only real installs teach it.
const RECOGNIZE_AGAIN = 24 * 3600 * 1000, RECOGNIZE_HASH_PER_RUN = 300;
let recognizing = false;
async function recognizeHandInstalled() {
  if (recognizing || !online || !lastScan || !online.status().service.connected) return;
  recognizing = true;
  try {
    const lower = (f) => String(f).replace(/\\/g, '/').toLowerCase();
    const installs = store.get('installs') || {};
    const covered = new Set(Object.values(installs).flatMap((r) => r.files || []).map(lower));
    const received = new Set(Object.keys((store.get('online') || {}).received || {}).map(lower));
    const tracks = await online.serviceHas('catalog-tracks');
    const state = { ...(store.get('recognized') || {}) };
    const now = Date.now(), due = [];
    let hashed = 0;
    for (const it of lastScan.items) {
      if (it.disabled) continue;
      for (const part of it.parts || []) {
        const rel = String(part).replace(/\\/g, '/');
        if (!/\.(pkz|pnt)$/i.test(rel) || covered.has(lower(rel)) || received.has(lower(rel))) continue;
        const key = gearKeys.keysForFile(rel)[0] || (tracks ? gearKeys.trackKeys([rel])[0] : null);
        if (!key) continue;
        const abs = path.resolve(modsDir(), rel);
        if (!insideRoots(abs)) continue;
        const st = await fsp.stat(abs).catch(() => null);
        if (!st || !st.isFile() || st.size > 2048 * 1048576) continue;
        const stamp = st.size + ':' + Math.round(st.mtimeMs);
        let rec = state[lower(rel)];
        if (!rec || rec.stamp !== stamp) {
          if (hashed >= RECOGNIZE_HASH_PER_RUN) continue;   // the rest on the next run
          rec = state[lower(rel)] = { stamp, sha: await fileSha256(abs), key, checkedAt: 0 };
          hashed++;
        }
        if (now - (rec.checkedAt || 0) > RECOGNIZE_AGAIN) due.push({ rel, key: rec.key || key, sha: rec.sha, mtime: st.mtimeMs });
      }
    }
    // Forget files that are gone.
    const present = new Set(lastScan.items.flatMap((i) => (i.parts || []).map(lower)));
    for (const k of Object.keys(state)) if (!present.has(k)) delete state[k];
    const found = [];
    for (let i = 0; i < due.length; i += 40) {
      const batch = due.slice(i, i + 40);
      const matches = await online.catalogLookup([...new Set(batch.map((d) => d.key))]).catch(() => null);
      if (!matches) break;   // signed out or the service is down: try again later
      for (const d of batch) {
        state[lower(d.rel)].checkedAt = Date.now();
        const hit = (matches[d.key] || []).filter((e) => (e.shas || []).includes(d.sha)).sort((a, b) => (b.background - a.background) || (b.votes - a.votes))[0];
        if (hit && /^https:\/\/mxb-mods\.com\//i.test(String(hit.link || ''))) found.push({ ...d, hit });
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    store.set('recognized', state);
    if (!found.length) return;
    const posts = new Map((await site.postsByIds([...new Set(found.map((f) => Number(f.hit.postId)).filter((n) => n > 0))]).catch(() => [])).map((p) => [p.id, p]));
    store.update('installs', (all) => {
      const next = { ...(all || {}) };
      for (const f of found) {
        const id = `found:${f.hit.postId}:${crypto.createHash('sha1').update(String(f.hit.download || '')).digest('hex').slice(0, 10)}`;
        const post = posts.get(Number(f.hit.postId));
        const rec = next[id] || { title: f.hit.title || post?.title || 'MXB Mods download', postId: Number(f.hit.postId), link: f.hit.link, image: post?.image || '', source: f.hit.download || '', files: [], downloads: {}, gearShas: {}, installedAt: Math.round(f.mtime) || Date.now(), recognized: true };
        if (!rec.files.includes(f.rel)) rec.files = [...rec.files, f.rel];
        if (rec.source) rec.downloads = { [rec.source]: rec.files };
        rec.gearShas = { ...(rec.gearShas || {}), [f.key]: f.sha };
        // The newest file the download gives: up to date. An older one: Updates offers the new version.
        const old = f.hit.latest && f.hit.latest !== f.sha;
        rec.siteModified = old || rec.outdated ? '1970-01-01T00:00:00' : post?.modified || rec.siteModified || '';
        if (old) rec.outdated = true;
        next[id] = rec;
      }
      return next;
    });
    console.log(`Recognised ${found.length} hand-installed file${found.length === 1 ? '' : 's'} by fingerprint`);
    send('library:changed', { background: true });
  } finally { recognizing = false; }
}
async function reconcileInstallRecords() {
  const records = require('./src/lib/install-records');
  const before = store.get('installs');
  const missing = await records.missingFiles(Object.fromEntries(Object.entries(before).filter(([key]) => !bikeSwaps.hasRecord(key))), { modsDir: modsDir(), disabledDir: disabledDir() });
  if (!missing.size) return;
  store.update('installs', (current) => {
    const eligible = Object.fromEntries(Object.entries(current).filter(([id, record]) => record === before[id] && !bikeSwaps.hasRecord(id)));
    const kept = records.prune(eligible, missing);
    return Object.fromEntries(Object.entries(current).flatMap(([id, record]) => record !== before[id] || bikeSwaps.hasRecord(id) ? [[id, record]] : kept[id] ? [[id, kept[id]]] : []));
  });
  for (const job of jobs.values()) if (job.status === 'done' && job.installed?.length) {
    if (bikeSwaps.hasRecord(installKey(job, job.installed))) continue;
    const remaining = job.installed.filter((file) => !missing.has(records.key(file)));
    if (remaining.length === job.installed.length) continue;
    job.installed = remaining;
    if (!remaining.length) { job.filesDeleted = true; job.status = 'error'; job.error = null; job.note = 'Installed files removed'; }
    emitJob(job);
  }
}

async function deleteRiderModel(model, disabled = false) {
  if (!model || /[\\/]|^\.+$/.test(model) || /^(default|default_mx|default_sm)$/i.test(model)) throw new Error('Built-in rider models cannot be deleted');
  if (await profile.isGameRunning()) throw new Error('Close MX Bikes before deleting a rider model');
  const base = path.join(rootFor(disabled), 'rider', 'riders', model);
  const files = [base, base + '.pkz'].filter((p) => fs.existsSync(p));
  if (!files.length) throw new Error('Custom rider model not found');
  for (const name of (await profile.listProfiles(profUserDir())).profiles) {
    const prof = await profile.readProfile(profUserDir(), name);
    const values = Object.entries((prof.sections.rider || {}).values || {}).filter(([, v]) => v === model)
      .flatMap(([bike]) => [['rider', bike, 'default_mx'], ['suit_paint', bike, ''], ['gloves_paint', bike, '']]);
    if (values.length) await profile.writeValues(profUserDir(), name, values);
  }
  for (const file of files) await shell.trashItem(file);
  return { ok: true };
}

// ---------- image protocol ----------
function placeholder404() { return new Response('', { status: 404 }); }

async function handleImage(request) {
  const u = new URL(request.url);
  try {
    if (u.hostname === 'bike-preview') {
      const token = u.pathname.slice(1);
      if (!/^[a-f0-9]{24}$/.test(token)) return placeholder404();
      const bytes = await bikePreviews.image(token);
      return bytes ? new Response(bytes, { headers: { 'content-type': 'image/webp', 'cache-control': 'no-store' } }) : placeholder404();
    }
    if (u.hostname === 'item') {
      const key = (u.searchParams.get('key') || '').toLowerCase();
      const custom = store.get('images')[key];
      if (custom && fs.existsSync(custom)) return net.fetch(pathToFileURL(custom).toString());
      const postImg = u.searchParams.get('post');
      if (postImg) {
        const f = await thumbs.fromUrl(postImg).catch(() => null);
        if (f) return net.fetch(pathToFileURL(f).toString());
      }
      const abs = u.searchParams.get('p');
      const pic = u.searchParams.get('pic');
      if (abs && pic && (insideRoots(abs) || insideGame(abs))) {
        const f = await thumbs.fromMod(abs, pic);
        return net.fetch(pathToFileURL(f).toString());
      }
    }
  } catch { /* fall through */ }
  return placeholder404();
}

// ---------- jobs: download -> stage -> plan -> install ----------
function jobView(j) {
  const p = j.plan;
  return {
    id: j.id, title: j.title, postId: j.postId, appId: j.appId || null, appFiles: !!(j.appId && (store.get('apps') || []).find((a) => a.id === j.appId)?.files), url: j.url, link: j.link, image: j.image, status: j.status, error: j.error,
    received: j.received, total: j.total, note: j.note, fileName: j.file ? path.basename(j.file) : null,
    createdAt: j.createdAt, completedAt: j.completedAt, relocateKey: j.relocateKey, equipCandidates: j.friendGear || j.forOthers ? null : j.equipCandidates, friendGear: !!j.friendGear, forOthers: !!j.forOthers, friendName: j.friendName || null, installed: j.installed, filesDeleted: !!j.filesDeleted, modelWarningAccepted: !!j.modelWarningAccepted,
    plan: p && {
      kind: p.kind, kindLabel: p.kindLabel, base: p.base, root: p.root, variants: p.variants || [], needsVariant: !!p.needsVariant, askType: p.askType, kindHint: p.kindHint, detectReason: p.detectReason, options: p.options, paintModels: p.paintModels,
      paintModelsBase: p.paintModelsBase, paintGuess: p.paintGuess, counts: p.counts, installable: p.installable, bikeCompatibility: p.bikeCompatibility,
      needsSoundBike: p.needsSoundBike, soundBikes: p.soundBikes,
      paintModelInfo: p.paintModelsBase === 'bikes' ? p.paintModels.map((name) => ({ name, brand: scanner.detectBrand(name), cc: scanner.detectCC(name), bikeClass: scanner.detectClass(name) })) : [],
      warnings: p.warnings, confident: p.confident, kinds: p.kinds, trackTypes: p.trackTypes,
      requiredModels: p.requiredModels, dependencies: p.dependencies, needsPaintTarget: p.needsPaintTarget, riderModels: p.riderModels, needsRiderTarget: p.needsRiderTarget, requiresModelWarning: p.requiresModelWarning,
      entries: p.entries.slice(0, 500).map((e) => ({ rel: e.rel, dest: e.dest, status: e.status, size: e.size, how: e.how, bikeMatch: e.bikeMatch })),
      totalEntries: p.entries.length,
    },
  };
}
function emitJob(j) {
  if (['done', 'error'].includes(j.status)) { j.completedAt = j.completedAt || Date.now(); recentInstalls.pruneHistory(jobs); }
  // Friend gear installed: sync again so the game is told to load it (see online.js noteUnavailable).
  if (j.status === 'done' && j.postId && !j.catalogQueued) { j.catalogQueued = true; setTimeout(() => reportCatalog(), 3000); }
  if (j.friendGear && j.status === 'done' && !j.friendSynced) { j.friendSynced = true; setTimeout(() => online?.syncPaints().catch(() => {}), 1500); }
  if (['done', 'error'].includes(j.status) && !j.siteFilesCleared) { j.siteFilesCleared = true; setTimeout(clearSiteFiles, 5000); }
  // A friend gear install changed state (downloading, waiting in a browser, done...): the overlay's
  // rider list says so (online.js waitLines). Not on every progress update.
  if (j.friendGear && j.lastOverlayState !== j.status) { j.lastOverlayState = j.status; online?.refreshGearStatus(); }
  if (j.friendGear && j.status === 'error' && !j.friendSynced) { j.friendSynced = true; friendGear.jobFailed(j.id); online?.refreshGearStatus(); }
  send('jobs:update', jobView(j));
}

// Downloads and unpacked files wait in a staging folder on the same drive as the mods folder (next to
// it, never inside it), so an install never needs room on C: when the mods are on another drive, and
// moving the files in is a rename. Same drive (or none other usable): CoreMX's own data folder.
const appStaging = () => path.join(app.getPath('userData'), 'staging');
function stagingRoot() {
  const mods = path.resolve(modsDir()), parent = path.dirname(mods);
  const root = (p) => path.parse(path.resolve(p)).root.toLowerCase();
  if (parent === mods || root(mods) === root(app.getPath('userData'))) return appStaging();
  const dir = path.join(parent, 'CoreMX staging');
  try { fs.mkdirSync(dir, { recursive: true }); return dir; } catch { return appStaging(); }
}
function newJob(fields) {
  const id = crypto.randomUUID();
  const stageRoot = stagingRoot(), stageDir = path.join(stageRoot, id);
  const j = { id, status: 'queued', received: 0, total: 0, createdAt: Date.now(), stageRoot, stageDir, abort: new AbortController(), ...fields };
  jobs.set(id, j);
  emitJob(j);
  return j;
}

// Synced gear nobody has needed for a while (Settings: syncedKeepDays, default 30; 0 = keep) goes to
// the Recycle Bin, each file on its own timer (see paintsync.pruneReceived). Never while MX Bikes runs.
// Files an install owns, and paints or models the player has equipped, are kept.
let syncedPruneAt = 0;
// Synced files that are also yours are never removed: a file one of your installs owns, or gear named
// in any of your profiles (equipped on some bike). keep(rel) -> true to keep.
async function syncedKeep() {
  const owned = new Set(Object.values(store.get('installs') || {}).flatMap((r) => (r && r.files) || []).map((f) => String(f).toLowerCase()));
  const equipped = new Set();
  try {
    for (const name of (await profile.listProfiles(profUserDir())).profiles || []) {
      const ini = await fsp.readFile(path.join(profUserDir(), 'profiles', name, 'profile.ini'), 'latin1').catch(() => '');
      for (const m of ini.matchAll(/^[^=\r\n[]+=([^\r\n]+)$/gm)) equipped.add(m[1].trim().toLowerCase());
    }
  } catch {}
  return (rel) => owned.has(String(rel).toLowerCase()) || equipped.has(path.posix.basename(String(rel)).replace(/\.(pnt|pkz)$/i, '').toLowerCase());
}
async function pruneSyncedGear(force = false) {
  const days = Number(store.get('settings').syncedKeepDays ?? 30);
  if (!(days > 0) || (!force && Date.now() - syncedPruneAt < 20 * 3600 * 1000)) return 0;
  if (await profile.isGameRunning()) return 0;
  // A sync in progress writes its own copy of the received list; try again later.
  if (online?.status?.()?.paintSync?.busy) return 0;
  syncedPruneAt = Date.now();
  const keep = await syncedKeep();
  const received = { ...((store.get('online') || {}).received || {}) };
  // Files synced before CoreMX kept a "last needed" time start their timer now, so gear a friend
  // still wears is not removed for being downloaded long ago.
  if (!store.get('settings').syncedPruneSince) {
    for (const [rel, info] of Object.entries(received)) if (info && !info.used) received[rel] = { ...info, used: Date.now() };
    store.set('online', { ...(store.get('online') || {}), received });
    store.update('settings', (s) => ({ ...s, syncedPruneSince: Date.now() }));
    return 0;
  }
  const removed = await paintsync.pruneReceived(modsDir(), received, { days, keep, trash: (p) => shell.trashItem(p) });
  store.set('online', { ...(store.get('online') || {}), received });
  if (removed) { await scan(); writeSyncedList(); send('library:changed', {}); send('synced:pruned', { removed, days }); }
  return removed;
}

// Installing a mod yourself takes over files synced from friends: they become ordinary gear, and a
// synced package of a model just installed as a folder (or the other way round) goes to the Recycle Bin.
async function releaseSynced(written) {
  const received = { ...((store.get('online') || {}).received || {}) };
  const { forget, trash } = syncedGear.releaseAfterInstall(received, written);
  if (!forget.length) return;
  for (const p of trash) { const abs = path.resolve(modsDir(), ...p.split('/')); if (insideRoots(abs)) await shell.trashItem(abs).catch(() => {}); }
  for (const p of forget) delete received[p];
  store.set('online', { ...(store.get('online') || {}), received });
  await scan(); writeSyncedList(); send('library:changed', {});
}

async function runDownload(j) {
  j.completedAt = null;
  j.status = 'downloading'; emitJob(j);
  try {
    const file = await hosts.download(j.url, path.join(j.stageDir, 'dl'), ses, (r, t) => { j.received = r; j.total = t; emitJob(j); }, j.abort.signal);
    j.background = true;   // straight from its link, no browser window: other CoreMX can fetch it the same way
    await afterDownload(j, file);
  } catch (e) {
    // A friend's gear CoreMX fetched by itself never opens a window (the player may be in the game).
    if (e.needsBrowser && j.friendGear && !j.allowBrowser) return fail(j, new Error('This download only works in a browser. Click "Open in browser" for it in your friend\'s gear.'));
    if (e.needsBrowser) return openBrowserFor(j, e.url, e.message);
    fail(j, e);
  }
}

// ---------- gear catalog ----------
// Every install from an MXB Mods page tells the service which gear files that download really put on
// this PC (keys from src/lib/gear-keys.js), so other riders' CoreMX can fetch gear that couldn't be
// sent. Only the files an install wrote count, never a player's say-so. Paid installs are never sent.
const gearKeys = require('./src/lib/gear-keys');
// v28: with each one-file gear item's SHA-256 (a .pkz model or a .pnt paint, the exact bytes gear sync
// sends) and whether the download worked in the background. Hashes are kept per file (size and time)
// so a file is read once, not on every report.
// tracks: the service keeps tracks too (v31 'catalog-tracks'); an older one would drop them while
// the install still counted as reported.
async function catalogReports(rec, cache, changed = {}, tracks = false) {
  // Recognised by fingerprint (not installed through CoreMX): never reported, only real installs teach the catalog.
  if (!rec || rec.recognized || rec.shopKey || !Number(rec.postId) || !/^https:\/\/mxb-mods\.com\//i.test(String(rec.link || ''))) return [];
  const per = rec.downloads && Object.keys(rec.downloads).length ? Object.entries(rec.downloads) : rec.source ? [[rec.source, rec.files]] : [];
  const out = [];
  for (const [download, files] of per) {
    if (!/^https?:\/\//i.test(download) || download.length > 300 || !Array.isArray(files)) continue;
    const keys = [...gearKeys.keysForFiles(files), ...(tracks ? gearKeys.trackKeys(files) : [])].slice(0, 250);
    if (!keys.length) continue;
    const shas = {};
    // v30: the fingerprints this install recorded (what the download really gave), when it has them.
    for (const key of keys) if (/^[a-f0-9]{64}$/.test(String(rec.gearShas?.[key] || ''))) shas[key] = rec.gearShas[key];
    for (const rel of files) {
      if (!/\.(pkz|pnt)$/i.test(rel) || /^(game|user):/.test(rel)) continue;
      // Recorded at install: a file changed since then isn't what the download gives. Older records may
      // lack a key (gear in a rider's own folder was filed under the rider): then the file as it is now.
      if (rec.gearShas && rec.gearShas[gearKeys.keysForFile(rel)[0]]) continue;
      const [key] = gearKeys.keysForFile(rel);
      if (!key || !keys.includes(key)) continue;
      const abs = path.resolve(modsDir(), rel);
      if (!insideRoots(abs)) continue;
      const st = await fsp.stat(abs).catch(() => null);
      if (!st || !st.isFile() || st.size > 600 * 1048576) continue;
      const stamp = st.size + ':' + Math.round(st.mtimeMs);
      if (!cache[rel] || cache[rel].stamp !== stamp) { cache[rel] = { stamp, sha: await fileSha256(abs) }; changed.hashed = true; }
      shas[key] = cache[rel].sha;
    }
    out.push({ postId: Number(rec.postId), link: rec.link, title: rec.title, download, keys, shas, background: !!(rec.backgroundDownloads && rec.backgroundDownloads[download]), ...(Number(rec.installedAt) > 0 ? { installedAt: Number(rec.installedAt) } : {}) });
  }
  return out;
}
// v30: fingerprints of the gear items an install wrote, by catalog key: a .pkz model or .pnt paint's
// SHA-256, or a model installed as a folder packed the way gear sync packs it (gear-sync modelBundle).
const MODEL_KIND = { helmets: 'helmet', boots: 'boots', protections: 'protection', riders: 'rider' };
async function installGearShas(written) {
  const out = {}, folders = new Map();
  for (const rel of written || []) {
    if (/^(game|user):/.test(rel)) continue;
    // A rider's own helmets/boots/protections folder is the same gear as rider/helmets etc. (gear-keys).
    const p = rel.replace(/\\/g, '/').replace(/^rider\/riders\/[^/]+\/(helmets|boots|protections)\//i, 'rider/$1/'), s = p.split('/');
    const onDisk = rel.replace(/\\/g, '/').split('/');
    const [key] = gearKeys.keysForFile(p);
    if (!key) continue;
    const oneFile = /\.pnt$/i.test(p) || /\.pkz$/i.test(p) && (s[0] === 'rider' && s.length === 3 || s[0] === 'rider' && s[1] === 'riders' && s.length === 3 || s[0] === 'tyres' && s.length === 2);
    if (oneFile) {
      const abs = path.resolve(modsDir(), ...onDisk);
      if (!insideRoots(abs)) continue;
      const st = await fsp.stat(abs).catch(() => null);
      if (st && st.isFile() && st.size <= 600 * 1048576) out[key] = await fileSha256(abs);
      continue;
    }
    if (s[0] === 'rider' && MODEL_KIND[s[1]] && s.length > 3 && !/\.pkz$/i.test(s[2])) folders.set(key, { kind: MODEL_KIND[s[1]], name: s[2] });
    else if (s[0] === 'tyres' && s.length > 2) folders.set(key, { kind: 'tyres', name: s[1] });
  }
  for (const [key, m] of folders) {
    if (out[key]) continue;
    const buf = await require('./src/lib/gear-sync').modelBundle({ modsDir: modsDir(), kind: m.kind, name: m.name }).catch(() => null);
    if (buf) out[key] = crypto.createHash('sha256').update(buf).digest('hex');
  }
  return out;
}
const fileSha256 = (file) => new Promise((resolve, reject) => {
  const h = crypto.createHash('sha256');
  fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
});
let catalogBusy = false;
async function reportCatalog() {
  if (catalogBusy || !online) return;
  catalogBusy = true;
  try {
    const cache = { ...(store.get('catalogShas') || {}) }, changed = {};
    const tracks = await online.serviceHas('catalog-tracks');
    for (const [key, rec] of Object.entries(store.get('installs') || {})) {
      const reports = await catalogReports(rec, cache, changed, tracks);
      if (changed.hashed) { store.set('catalogShas', cache); changed.hashed = false; }
      const sig = reports.length ? crypto.createHash('sha1').update(JSON.stringify(reports)).digest('hex').slice(0, 16) : null;
      if (!sig || rec.catalogSig === sig) continue;
      let sent = true;
      for (const r of reports) { if (!await online.reportCatalog(r)) { sent = false; break; } await new Promise((done) => setTimeout(done, 250)); }
      if (!sent) break;   // signed out, not verified or an older service: try again later
      store.update('installs', (all) => { if (all[key]) all[key].catalogSig = sig; return all; });
    }
  } catch (e) { console.warn('Gear catalog:', e.message); }
  finally { catalogBusy = false; }
}

// Gear other riders wear that their CoreMX couldn't send: fetched from MXB Mods (see src/lib/friend-gear.js).
const friendGear = require('./src/lib/friend-gear').create({
  site,
  startJob: (post, dl, who, opts = {}) => {
    const j = newJob({
      title: post.title || 'Friend gear', postId: post.id, url: dl.url, image: post.image, link: post.link, modified: post.modified,
      categories: post.categories, categoryNames: post.categoryNames, dependencies: post.dependencies, friendGear: true, friendName: String(who || '').slice(0, 40),
      // The player clicked "Open in browser" for it: a browser window may open.
      allowBrowser: !!opts.browser,
    });
    // A bike livery goes on the bike the friend uses it on (when you have that bike).
    if (opts.bike) j.opts = { ...(j.opts || {}), knownBike: opts.bike };
    runDownload(j);
    return j.id;
  },
  jobStatus: (id) => { const j = jobs.get(id); return j ? { status: j.status, error: j.error, received: j.received, total: j.total } : null; },
  lookup: (keys) => online ? online.catalogLookup(keys) : {},
  reportBad: (key, postId) => online?.catalogBad(key, postId),
  isInstalled: (postId) => Object.values(store.get('installs') || {}).some((r) => Number(r.postId) === Number(postId))
    || [...jobs.values()].some((j) => Number(j.postId) === Number(postId) && !['done', 'error'].includes(j.status)),
  enabled: () => store.get('settings').friendGearInstall !== false,
  // No page for a file that can come through the service: sync now, so it does without waiting.
  onChange: (item) => { online?.refreshGearStatus(); if (item && item.pageOnly && item.state === 'nopage') online?.syncPaints().catch(() => {}); },
});

function fail(j, e) {
  if (e.rollbackFailed) j.rollbackRecovery = true;
  j.status = 'error'; j.error = e.message || String(e); emitJob(j);
  cleanupStage(j);
}

// Programs in an archive and files for making mods (fonts, paint templates, 3D models) are not
// game files: they are saved to Downloads/CoreMX/<title> and listed in My Mods → Apps. CoreMX never
// runs a program itself; the player starts it from Apps.
async function saveToDownloads(j, pkg) {
  const parent = path.join(app.getPath('downloads'), 'CoreMX');
  const base = String(j.title || path.basename(j.file, path.extname(j.file))).replace(/<[^>]*>/g, '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').trim().slice(0, 100) || 'Download';
  let target = path.join(parent, base), n = 2;
  while (fs.existsSync(target)) target = path.join(parent, `${base} (${n++})`);
  const tops = new Set(j.files.map((f) => f.rel.split('/')[0].toLowerCase()));
  const strip = tops.size === 1 && j.files.every((f) => f.rel.includes('/')) ? 1 : 0;
  const placed = [];
  for (const f of j.files) {
    if (j.abort.signal.aborted) throw new Error('Cancelled');
    const to = path.join(target, ...f.rel.split('/').slice(strip));
    if (!path.resolve(to).toLowerCase().startsWith(path.resolve(target).toLowerCase() + path.sep)) continue;
    await fsp.mkdir(path.dirname(to), { recursive: true });
    await fsp.copyFile(f.abs, to);
    placed.push({ to, size: f.size, rel: f.rel });
  }
  if (!placed.length) throw new Error('The download had no files to save.');
  const exes = placed.filter((p) => /\.exe$/i.test(p.to) && !/unins|uninstall/i.test(path.basename(p.to)));
  const exe = pkg === 'app' ? (exes.sort((a, b) => b.size - a.size)[0] || placed.find((p) => /\.exe$/i.test(p.to)))?.to : null;
  const appId = crypto.randomUUID();
  store.update('apps', (all) => [{ id: appId, title: j.title, path: exe || target, folder: target, files: pkg === 'files', link: j.link, downloadedAt: Date.now() }, ...(all || [])].slice(0, 100));
  const where = `Downloads\\CoreMX\\${path.basename(target)}`;
  const fonts = placed.some((p) => /\.(ttf|otf)$/i.test(p.to));
  j.status = 'done'; j.appId = appId; j.installed = [];
  j.note = pkg === 'app' ? `Program saved to ${where}. Open My Mods → Apps to run it.`
    : `These are files for making mods (${fonts ? 'fonts for paint designs' : 'templates, textures or 3D models'}), not files the game loads. Saved to ${where}${fonts ? '; double-click a font to install it in Windows' : ''}. Find it in My Mods → Apps.`;
  emitJob(j); cleanupStage(j); send('library:changed', {});
}

async function afterDownload(j, file) {
  if (j.abort.signal.aborted) { fail(j, new Error('Cancelled')); return; }
  j.file = file;
  j.status = 'extracting'; emitJob(j);
  try {
    if (/\.exe$/i.test(file)) {
      const downloads = app.getPath('downloads');
      await fsp.mkdir(downloads, { recursive: true });
      const ext = path.extname(file), base = path.basename(file, ext);
      let target = path.join(downloads, path.basename(file)), n = 2;
      while (fs.existsSync(target)) target = path.join(downloads, `${base} (${n++})${ext}`);
      await fsp.copyFile(file, target);
      const appId = crypto.randomUUID();
      store.update('apps', (all) => [{ id: appId, title: j.title, path: target, link: j.link, downloadedAt: Date.now() }, ...(all || [])].slice(0, 100));
      j.status = 'done'; j.note = `Application saved to Downloads: ${path.basename(target)}. Open My Mods → Apps to run it.`;
      j.appId = appId; j.installed = []; emitJob(j); cleanupStage(j); send('library:changed', {});
      return;
    }
    j.files = await archive.stage(file, j.stageDir, store.get('settings'));
    const pkg = !j.serverVersion && !j.relocateKey && !j.opts?.kind ? installer.packageKind(j.files, j.categories || []) : null;
    if (pkg) { await saveToDownloads(j, pkg); return; }
    j.ctx = {
      modsDir: modsDir(), installDir: store.get('settings').gameInstallDir, categories: j.categories || [], categoryNames: j.categoryNames || [], title: j.title,
      // A track's server version never counts as a reinstall: it must not replace the player track.
      reinstall: !j.serverVersion && !!(j.postId && store.get('installs')[j.postId]), dependencies: j.dependencies || [], animationLocation: j.animationLocation,
      serverVersion: !!j.serverVersion,
      userDir: profUserDir(), profile: await profile.listProfiles(profUserDir()).then((p) => p.last).catch(() => null),
    };
    if (!j.ctx.categories.length || installer.kindFromCategories(j.ctx.categories) === 'custom') {
      // Uploaded from the computer: no site category, so look inside the files.
      const d = await detectKind(j.files);
      j.ctx.local = !j.postId && !j.ctx.categories.length;
      // A post in a category without a type (Other, Modpacks, Bikelife...) can hold several kinds of
      // mod: only kinds with one clear place are taken from its files.
      j.ctx.kindHint = j.ctx.local || !j.ctx.categories.length || ['setup', 'translation', 'bikeFont', 'riderFont', 'stand', 'pitboard', 'tyre', 'sound'].includes(d.kind) ? d.kind : null;
      j.ctx.detectReason = d.reason;
    }
    const inspected = await paintCompat.inspect(j.files, modsDir(), stockRiderPkz(), j.opts?.kind || j.ctx.kindHint || installer.kindFromCategories(j.ctx.categories));
    Object.assign(j.ctx, inspected, { dependencies: [...(j.dependencies || []), ...inspected.dependencies] });
    if (!j.ctx.categories.length && !j.ctx.kindHint && inspected.knownBodyPaintFiles.length && inspected.knownBodyPaintFiles.length === j.files.filter((f) => /\.pnt$/i.test(f.rel)).length) { j.ctx.kindHint = 'riderKit'; j.ctx.detectReason = 'paint-textures'; }
    // Loose paints in a category without a type (Modpacks, Other...) or uploaded: what they paint says
    // what they are (rider kit, gloves, bike livery), when every paint agrees. Paints in folders that
    // already say where they go are left to the folder structure.
    else if (!j.ctx.kindHint && (!j.ctx.categories.length || installer.kindFromCategories(j.ctx.categories) === 'custom')) {
      const content = j.files.filter((f) => !/\.(txt|md|url|pdf|html?|docx?|rtf|jpe?g|png|webp|gif|psd)$/i.test(f.rel));
      const kinds = content.every((f) => /\.pnt$/i.test(f.rel) && !/(?:^|\/)(?:bikes|rider|mods)\//i.test(f.rel)) ? content.map((f) => paintCompat.paintKind(inspected.paintTextures[f.rel] || [])) : [];
      if (kinds.length && kinds.every((k) => k && k === kinds[0])) { j.ctx.kindHint = kinds[0]; j.ctx.detectReason = 'paint-textures'; }
    }
    if (j.abort.signal.aborted) throw new Error('Cancelled');
    j.plan = installer.plan(j.files, j.ctx, j.opts || {});
    if (j.plan.requiresModelWarning) j.requireReview = true;
    // Already have exactly these files? Don't install a second copy.
    const placed = j.plan.entries.filter((e) => e.dest);
    const targetRoot = planRootDir(j.plan);
    if (j.plan.kind !== 'bikeSwap' && j.plan.root !== 'game' && !j.plan.counts.unresolved && await filesMatch(placed, targetRoot)) {
      if (j.abort.signal.aborted) throw new Error('Cancelled');
      await recordInstall(j, placed.map((e) => planPrefix(j.plan) + e.dest));
      j.status = 'done'; j.installed = []; j.note = 'Already installed — you have these exact files, nothing was changed.';
      await recycleSourceArchive(j);
      emitJob(j); cleanupStage(j); send('library:changed', {});
      return;
    }
    if (store.get('settings').autoInstall && j.plan.confident && !j.requireReview) return doInstall(j, j.opts || {});
    j.status = 'review'; emitJob(j);
    send('jobs:review', j.id);
  } catch (e) { fail(j, e); }
}

async function doInstall(j, opts) {
  try {
    j.status = 'installing'; emitJob(j);
    j.plan = installer.plan(j.files, j.ctx, opts);
    if (j.plan.needsSoundBike) throw new Error('Choose a compatible installed bike for every sound file before installing.');
    if ((j.plan.root === 'game' || j.plan.entries.some((e) => e.dest && e.fromGame)) && !store.get('settings').gameInstallDir) throw new Error('Set your MX Bikes install folder in Settings first.');
    if (j.plan.root === 'user' && !profUserDir()) throw new Error('Set your MX Bikes documents folder in Settings first.');
    if (j.plan.needsVariant) throw new Error('Choose which version to install first.');
    if (['plugin', 'animation', 'animationGame'].includes(j.plan.kind) && await profile.isGameRunning()) throw new Error('Close MX Bikes before installing or changing animations and plugins.');
    if (j.plan.kind === 'bikeSwap') {
      if (j.plan.counts.unresolved || !j.plan.installable) throw new Error('Choose the exact base bike for this model swap first.');
      const visualEntries = [...require('./src/lib/bike-swaps').groups(j.plan).values()].flat();
      if (!visualEntries.some((e) => /\.edf$/i.test(e.dest))) throw new Error('No unpacked bike model was found. This package needs creator-specific installation instructions.');
      const written = visualEntries.map((e) => e.dest), key = installKey(j, written);
      await require('./src/lib/assetread').withLocalPreview(() => require('./src/lib/bike-swaps').validateReferences(j.plan, modsDir()));
      await bikeSwaps.install(j.plan, { title: j.title, link: j.link, recordKey: key }, j.abort.signal);
      const paintPlan = { ...j.plan, entries: j.plan.entries.filter((e) => e.dest && /\.pnt$/i.test(e.dest)) };
      if (paintPlan.entries.length) written.push(...await installer.apply(paintPlan, modsDir(), { signal: j.abort.signal, rollbackDir: path.join(j.stageDir, 'rollback') }));
      await recordInstall(j, written);
      j.installed = written; j.status = 'done'; j.note = 'Model swap installed. Select it under Rider → Bike → Appearance, then Apply.';
      emitJob(j); cleanupStage(j); send('library:changed', {}); return;
    }
    if (j.relocateKey) {
      if (await profile.isGameRunning()) throw new Error('Close MX Bikes before moving installed files');
      if (j.plan.root === 'game') throw new Error('Graphics packages stay in the game folder; manage them in Graphics');
      if (j.plan.root === 'user') throw new Error('Setups and plugin textures stay where they are installed; uninstall and install again to change them.');
      if (!j.plan.installable || j.plan.needsPaintTarget || j.plan.needsRiderTarget || j.plan.bikeCompatibility?.blocked) throw new Error('Choose a compatible destination first');
      const changes = await recentInstalls.relocatePlan(j.plan, modsDir(), j.abort.signal);
      store.update('installs', (all) => Object.fromEntries(Object.entries(all).map(([key, rec]) => [key, { ...rec, ...(key === j.relocateKey ? { kind: j.plan.kind, installOptions: j.plan.options } : {}), files: rec.files.map((rel) => changes.get(rel) || rel) }])));
      for (const other of jobs.values()) if (other.installed) other.installed = other.installed.map((rel) => changes.get(rel) || rel);
      j.status = 'done'; j.note = `Moved ${changes.size} installed files`; j.installed = []; emitJob(j); cleanupStage(j); await scan(); send('library:changed', {}); return;
    }
    const applyAndRecord = async () => {
      const written = (await installer.apply(j.plan, planRootDir(j.plan), { signal: j.abort.signal, rollbackDir: path.join(j.stageDir, 'rollback') })).map((w) => planPrefix(j.plan) + w);
      if (!written.length) throw new Error('Nothing was installed: no file had a destination.');
      await recordInstall(j, written);
      j.installed = written; j.equipCandidates = await equipInstalled.choicesFromFiles(written, modsDir());
      j.status = 'done'; j.note = `Installed ${installSummary.summary(written)}`; emitJob(j);
      return written;
    };
    const written = j.plan.kind === 'graphics' ? await graphicsManager.install(j.plan, installKey(j, j.plan.entries.filter((e) => e.dest).map((e) => 'game:' + e.dest)), applyAndRecord) : await applyAndRecord();
    j.installed = written;
    if (j.sourceArchive) {
      const entries = j.plan.entries.filter((e) => written.includes(planPrefix(j.plan) + e.dest));
      j.sourceVerified = !j.plan.counts.unresolved && await filesMatch(entries, planRootDir(j.plan));
    }
    const dirs = [...new Set(written.map((w) => path.posix.dirname(w)))];
    j.status = 'done'; j.note = `Installed ${installSummary.summary(written)}${dirs.length === 1 ? ` to ${j.plan.root === 'game' ? 'game' : j.plan.root === 'user' ? 'documents' : 'mods'}/${dirs[0]}` : ` across ${dirs.length} folders`}`;
    await recycleSourceArchive(j);
    emitJob(j);
    cleanupStage(j);
    send('library:changed', {});
    releaseSynced(written).catch(() => {});
  } catch (e) { fail(j, e); }
}

function installKey(j, written) { return j.postId ? String(j.postId) : j.shopKey || 'local:' + crypto.createHash('sha1').update(j.title + written[0]).digest('hex').slice(0, 12); }
async function recordInstall(j, written) {
  const key = installKey(j, written);
  const hashes = {};
  const gearShas = j.plan?.root === 'game' || j.plan?.root === 'user' ? {} : await installGearShas(written).catch(() => ({}));
  if (['plugin', 'animation', 'animationGame'].includes(j.plan?.kind)) for (const entry of j.plan.entries.filter((e) => e.dest && written.includes(planPrefix(j.plan) + e.dest))) {
    hashes[planPrefix(j.plan) + entry.dest] = await pluginFiles.digest(entry.abs);
  }
  store.update('installs', (all) => {
    // A real install of a mod that was recognised by fingerprint takes over from that record (otherwise
    // the old "outdated" record would keep offering the update).
    if (j.postId) for (const id of Object.keys(all)) if (all[id]?.recognized && Number(all[id].postId) === Number(j.postId)) delete all[id];
    const prev = all[key];
    all[key] = {
      postId: j.postId || null, shopKey: j.shopKey || null, title: j.title, link: j.link || null, image: j.image || null,
      categories: j.categories || [], siteModified: j.modified || null, installedAt: Date.now(),
      downloads: {
        ...Object.fromEntries(Object.entries(prev?.downloads || {}).filter(([url, files]) =>
          url === (j.url || j.source) || !Array.isArray(files) || !files.some((file) => written.includes(file)))),
        ...((j.url || j.source) ? { [j.url || j.source]: written } : {}),
      },
      // Installed so another rider's gear shows (fetched automatically, or picked from Missing gear):
      // treated like synced gear, not offered as yours, until you install the same mod yourself.
      forOthers: !!(j.friendGear || j.forOthers) || undefined, forRider: (j.friendGear || j.forOthers) ? j.friendName || undefined : undefined,
      // Downloads that worked straight from their link (no browser window), for the shared gear list.
      backgroundDownloads: { ...(prev?.backgroundDownloads || {}), ...(j.url && j.background ? { [j.url]: true } : {}) },
      source: j.url || j.file, kind: j.plan && j.plan.kind, installOptions: j.plan?.options, graphicsActive: j.plan?.kind === 'graphics' ? true : undefined,
      hashes: { ...(prev?.hashes || {}), ...hashes }, files: Array.from(new Set([...(prev && (j.plan?.root !== 'game' || j.plan?.kind === 'animationGame') ? prev.files : []), ...written])),
      // v30: each gear item's fingerprint as this download placed it (by gear catalog key), so friends
      // can get the exact same file from the same MXB Mods download. Never sent anywhere but as a hash.
      gearShas: { ...(prev?.gearShas || {}), ...gearShas },
    };
    return all;
  });
}

async function uninstallPluginRecord(key) {
  const records = store.get('installs'), rec = records[key];
  if (!rec || rec.kind !== 'plugin') return null;
  if (await profile.isGameRunning()) throw new Error('Close MX Bikes before removing a game plugin.');
  const result = await pluginFiles.removeOwned({ key, record: rec, records, gameDir: store.get('settings').gameInstallDir, trash: (file) => shell.trashItem(file) });
  store.update('installs', (all) => {
    const next = { ...all };
    if (result.kept.length) next[key] = { ...next[key], postId: result.kept.some((file) => /\.dlo$/i.test(file)) ? next[key].postId : null, files: result.kept, hashes: Object.fromEntries(Object.entries(next[key].hashes || {}).filter(([file]) => result.kept.includes(file))) };
    else delete next[key];
    return next;
  });
  send('library:changed', {});
  return { removed: result.removed.length, kept: result.kept.length };
}

function cleanupStage(j) {
  if (j.rollbackRecovery) return;
  const staging = path.resolve(j.stageRoot || appStaging());
  const target = path.resolve(j.stageDir);
  if (target.startsWith(staging + path.sep)) j.cleaning = fsp.rm(target, { recursive: true, force: true }).catch(() => {});
  j.files = null;
}

async function recycleSourceArchive(j) {
  const source = j.sourceArchive;
  if (!source || !insideRoots(source) || !/\.(zip|rar|7z)$/i.test(source) || !fs.existsSync(source)) return;
  if (j.installed?.length && !j.sourceVerified) { j.note += ' Original archive retained because not all its contents were verified.'; return; }
  try { await shell.trashItem(source); j.sourceArchive = null; j.note += ' Original archive moved to the Recycle Bin.'; }
  catch { j.note += ' The original archive could not be moved to the Recycle Bin.'; }
}

function openBrowserFor(j, url, reason) {
  j.status = 'browser';
  j.note = `${reason} A browser window opened — click the download button there and it will install automatically.`;
  emitJob(j);
  const win = new BrowserWindow({
    width: 1150, height: 820, parent: mainWin, autoHideMenuBar: true, backgroundColor: '#111',
    title: `Download: ${j.title} — the file will install automatically`,
    webPreferences: { partition: 'persist:mxb', contextIsolation: true, sandbox: true },
  });
  win.on('page-title-updated', (e) => e.preventDefault());
  const browserContentsId = win.webContents.id;
  browserJobs.set(browserContentsId, j.id);
  j.browserWin = win;
  win.webContents.setWindowOpenHandler(({ url: next }) => {
    // Hosts often open the real file in a popup; keep it in this window if it looks like a file/host.
    if (/\.(pkz|zip|rar|7z|pnt)(\?|$)|mega\.nz|mediafire\.com|drive\.google|googleusercontent|dropbox|github\.com|mxb-mods\.com/i.test(next)) win.loadURL(next);
    return { action: 'deny' };
  });
  win.on('closed', () => {
    browserJobs.delete(browserContentsId);
    if (j.browserWin === win) j.browserWin = null;
    if (['browser', 'downloading'].includes(j.status)) { j.abort.abort(); j.browserDownload?.cancel(); fail(j, new Error('Cancelled')); }
  });
  win.loadURL(url);
}

// Tell the window when the plugin writes a new server list (as the in-game browser loads).
let serverListWatched = null;
function watchServerList() {
  const p = serverList.listPath(gameDataDir());
  if (!p || p === serverListWatched) return;
  if (serverListWatched) fs.unwatchFile(serverListWatched);
  serverListWatched = p;
  fs.watchFile(p, { interval: 3000 }, (cur, prev) => {
    if (cur.mtimeMs !== prev.mtimeMs) {
      send('servers:discovered', {});
      online?.refresh().catch(() => {});
    }
  });
}

// mxb-ranked server details only appear after clicking the site's interactive "Details" button.
// Load the page in a hidden window, click it for the user, and read the dialog that opens.
let rankedWin = null;
async function rankedServerDetails(name) {
  if (!rankedWin || rankedWin.isDestroyed()) {
    rankedWin = new BrowserWindow({ show: false, width: 1400, height: 1000, webPreferences: { partition: 'persist:mxb', contextIsolation: true, sandbox: true } });
  }
  const wc = rankedWin.webContents;
  await rankedWin.loadURL('https://mxb-ranked.com/Multiplayer');
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const run = (js) => wc.executeJavaScript(js, true);
  // wait for the interactive page to come alive and the cards to render
  for (let i = 0; i < 40; i++) {
    const ok = await run(`[...document.querySelectorAll('h5')].some(h => h.textContent.trim() === ${JSON.stringify(name)}) && !!window.Blazor`);
    if (ok) break;
    await wait(250);
  }
  await wait(800);
  const before = await run(`document.body.innerText`);
  const beforeImgs = await run(`[...document.images].map(i => i.src)`);
  const clicked = await run(`(() => {
    const h = [...document.querySelectorAll('h5')].find(h => h.textContent.trim() === ${JSON.stringify(name)});
    if (!h) return false;
    const card = h.closest('.mud-paper');
    const btn = [...card.querySelectorAll('button')].find(b => /Details/i.test(b.textContent));
    if (!btn) return false; btn.click(); return true; })()`);
  if (!clicked) throw new Error("Couldn't find that server on mxb-ranked");
  let after = before;
  for (let i = 0; i < 40; i++) {
    after = await run(`document.body.innerText`);
    if (after !== before) break;
    await wait(250);
  }
  await wait(1500);
  const raw = await run(`(() => {
    const main = document.querySelector('.mud-main-content') || document.body;
    const beforeImgs = new Set(${JSON.stringify(beforeImgs)});
    return {
      lines: main.innerText.split(String.fromCharCode(10)).map(l => l.trim()).filter(Boolean),
      imgs: [...main.querySelectorAll('img')].map(i => i.src).filter(s => !beforeImgs.has(s)),
    }; })()`);
  // The details view starts after the site's BACK button
  const start = raw.lines.findIndex((l) => l === 'BACK');
  const lines = start >= 0 ? raw.lines.slice(start + 1) : raw.lines;
  const details = ranked.parseDetails(lines, raw.imgs);
  const addresses = await knownServerAddresses();
  for (const lobby of details.lobbies) {
    if (lobby.address) continue;
    const fullName = `MXB-Ranked.com | ${name} | ${lobby.region} | #${lobby.id}`;
    const matches = [...(addresses.get(serverNameKey(fullName)) || [])];
    if (matches.length === 1) lobby.address = matches[0];
  }
  return { name, ...details, lines: lines.slice(0, 200) };
}

// Opens the shop's own login page in an app window; resolves once the site sets its signed-in cookie.
function signInWindow(id) {
  const shop = shops.SHOPS[id];
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      width: 1000, height: 820, parent: mainWin, modal: false, autoHideMenuBar: true, backgroundColor: '#111',
      title: `Sign in to ${shop.name}`, webPreferences: { partition: 'persist:mxb', contextIsolation: true, sandbox: true },
    });
    win.on('page-title-updated', (e) => e.preventDefault());
    let done = false;
    const finish = async () => {
      if (done) return;
      done = true;
      ses.cookies.removeListener('changed', onCookie);
      const acct = await shops.account(ses, id);
      if (!win.isDestroyed()) win.close();
      send('shops:changed', { id });
      resolve(acct);
    };
    const onCookie = (_e, cookie, _cause, removed) => {
      if (!removed && cookie.name.startsWith('wordpress_logged_in_') && cookie.domain.includes(shop.domain)) setTimeout(finish, 900);
    };
    ses.cookies.on('changed', onCookie);
    win.on('closed', finish);
    win.webContents.setWindowOpenHandler(({ url }) => { win.loadURL(url); return { action: 'deny' }; });
    win.loadURL(shop.loginUrl);
  });
}

// Sites' own file storage in CoreMX's browser: mega.nz's page keeps a full copy of every file it
// downloads there and never removes it (hundreds of MB each, on the drive with CoreMX's data, usually
// C:). The finished download is already CoreMX's own copy, so clear that storage at start and once no
// download is running. Sign-ins (cookies, local storage) are kept.
function clearSiteFiles() {
  if (!ses || [...jobs.values()].some((j) => ['queued', 'browser', 'downloading'].includes(j.status))) return;
  ses.clearStorageData({ storages: ['filesystem'] }).catch(() => {});
}
function setupDownloadsSession() {
  ses = session.fromPartition('persist:mxb');
  ses.setUserAgent(site.UA.replace(' MXBikesManager/1.0', ''));
  clearSiteFiles();
  ses.on('will-download', (event, item, wc) => {
    const jobId = wc && browserJobs.get(wc.id);
    let j = jobId && jobs.get(jobId);
    if (!j) {
      // A download started in a shop/sign-in window (e.g. right after buying): install it too.
      const product = wc && shopDownloads.get(wc.id);
      j = newJob({ title: item.getFilename().replace(/\.[^.]+$/, ''), url: null, ...(product ? { link: product.link, shopKey: product.link } : {}) });
      // The shop window it came from: hidden while the file downloads, closed when it's done.
      const from = wc && BrowserWindow.fromWebContents(wc);
      if (from && from !== mainWin) j.browserWin = from;
      send('jobs:started', j.id);
    }
    const dir = path.join(j.stageDir, 'dl');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, hosts.safeName(item.getFilename()));
    j.file = file;
    j.browserDownload = item;
    item.setSavePath(file);
    j.status = 'downloading'; j.note = 'Downloading from browser…'; emitJob(j);
    // Out of the way while it downloads (hidden, not closed, so the download can't be cut off);
    // CoreMX shows the progress. Closed when the download is done.
    if (j.browserWin && !j.browserWin.isDestroyed()) { j.browserWin.hide(); if (mainWin && !mainWin.isDestroyed()) mainWin.focus(); }
    item.on('updated', () => { j.received = item.getReceivedBytes(); j.total = item.getTotalBytes(); emitJob(j); });
    item.once('done', (_e, state) => {
      if (j.browserWin && !j.browserWin.isDestroyed()) { j.status = 'extracting'; j.browserWin.close(); }
      if (state === 'completed' && !j.abort.signal.aborted) afterDownload(j, file);
      else fail(j, new Error(j.abort.signal.aborted ? 'Cancelled' : `Browser download ${state}`));
    });
  });
}

// ---------- IPC ----------
function handle(ch, fn) { ipcMain.handle(ch, async (_e, ...args) => fn(...args)); }

// A profile with gear changes applied in memory (the real profile is changed only by Apply).
function draftProfile(prof, bike, changes) {
  const next = structuredClone(prof);
  // Match MX Bikes: an absent per-bike protection inherits [info] protection.
  const protection = changes.protection ?? (prof.sections.protection?.values[bike] || prof.sections.info?.values.protection || '');
  for (const [slot, value] of Object.entries(changes || {})) {
    if (slot === 'bikeAppearance' || slot === 'nickname' || slot === 'riderNumber') continue;
    const desc = profile.SLOTS.find((s) => s.id === slot);
    if (!desc || typeof value !== 'string' || value.length > 200 || /[\\/\r\n]|^\.+$/.test(value)) throw new Error('Invalid gear selection');
    next.sections[desc.section] ||= { values: {} }; next.sections[desc.section].values[desc.key === 'protectionModel' ? protection : bike] = value;
  }
  // A draft of None must also clear the global fallback in this in-memory
  // profile. The real profile is changed only by Apply.
  if (Object.hasOwn(changes, 'protection')) {
    next.sections.info ||= { values: {} };
    next.sections.info.values.protection = changes.protection;
  }
  return next;
}

// Queued changes (Apply while the game runs, or the in-game overlay) remember the models they were
// made for. If the game's own menus change a helmet, boots, protector or rider model meanwhile, a
// queued paint for that model is dropped, so it is never written onto a model it doesn't belong to.
const PAINT_MODEL = { helmetPaint: 'helmet', gogglesPaint: 'helmet', bootsPaint: 'boots', protectionPaint: 'protection', suitPaint: 'rider', glovesPaint: 'rider' };
async function pendingModels(name, bike) {
  const lo = await profile.loadout(modsDir(), await profile.readProfile(profUserDir(), name), bike, stockRiderPkz());
  return Object.fromEntries(['helmet', 'boots', 'protection', 'rider'].map((m) => [m, lo.current[m] || '']));
}
async function pendingStillValid(p) {
  const changes = { ...(p.changes || {}) };
  if (!p.models) return pendingPaintsExist(p.name, p.bike, changes);
  const now = await pendingModels(p.name, p.bike).catch(() => null);
  if (!now) return pendingPaintsExist(p.name, p.bike, changes);
  for (const [slot, model] of Object.entries(PAINT_MODEL)) {
    if (Object.hasOwn(changes, slot) && !Object.hasOwn(changes, model) && now[model] !== (p.models[model] || '')) delete changes[slot];
  }
  return pendingPaintsExist(p.name, p.bike, changes);
}
// Also for older queued changes without models: keep a queued paint only if it exists for the model
// it would end up on (installed or stock).
async function pendingPaintsExist(name, bike, changes) {
  const out = { ...changes };
  try {
    const lo = await profile.loadout(modsDir(), draftProfile(await profile.readProfile(profUserDir(), name), bike, out), bike, stockRiderPkz());
    for (const slot of Object.keys(PAINT_MODEL)) {
      if (!Object.hasOwn(out, slot) || !out[slot]) continue;
      const found = await gearAssets.paintSource({ modsDir: modsDir(), rider: lo.current.rider || 'default_mx', stockPkz: stockRiderPkz() }, slot, lo.current).catch(() => null);
      if (!found) delete out[slot];
    }
  } catch {}
  return out;
}

function registerIpc() {
  handle('app:env', () => environment());
  // Open-source licences (Settings > Creator & Tester > Credited work).
  handle('app:notices', () => fsp.readFile(path.join(__dirname, 'THIRD_PARTY_NOTICES.md'), 'utf8').catch(() => ''));
  handle('app:updates', () => updates?.status() || { phase: 'idle', current: app.getVersion() });
  handle('app:checkUpdates', () => updates?.check());
  handle('app:downloadUpdate', () => updates?.download());
  handle('app:installUpdate', () => {
    if ([...jobs.values()].some((j) => !['done', 'error'].includes(j.status))) throw new Error('Finish or cancel your mod downloads and installs before restarting to update.');
    store.flush(); updates?.install();
  });
  handle('settings:set', (patch) => {
    if (Object.hasOwn(patch || {}, 'overlayKey') && !OVERLAY_KEYS.includes(patch.overlayKey)) throw new Error('Pick a key from F1 to F11');
    if (Object.hasOwn(patch || {}, 'appBackground') && !['ember', 'slate', 'black'].includes(patch.appBackground)) throw new Error('Pick an app background');
    store.update('settings', (s) => ({ ...s, ...patch }));
    if (Object.hasOwn(patch || {}, 'overlayKey')) writeOverlayKey();
    return environment();
  });
  handle('settings:pickFolder', async (which) => {
    const r = await dialog.showOpenDialog(mainWin, { properties: ['openDirectory'], title: which === 'install' ? 'Select the MX Bikes game folder (contains mxbikes.exe)' : 'Select the "MX Bikes" folder in Documents\\PiBoSo' });
    if (r.canceled || !r.filePaths[0]) return environment();
    let dir = r.filePaths[0];
    if (which === 'user' && path.basename(dir).toLowerCase() === 'mods') dir = path.dirname(dir);
    store.update('settings', (s) => ({ ...s, [which === 'install' ? 'gameInstallDir' : 'gameUserDir']: dir, ...(which === 'install' ? {} : { gameUserDirManual: true }) }));
    return environment();
  });
  handle('settings:redetect', () => {
    store.update('settings', (s) => ({ ...s, gameUserDir: paths.detectGameUserDir(app.getPath('documents')), gameUserDirManual: false, gameInstallDir: paths.detectGameInstallDir() }));
    return environment();
  });

  handle('library:scan', () => scan());
  handle('library:bikeThumbnailModel', async (key) => {
    const item = lastScan?.items.find((i) => i.key === key && i.group === 'bikes' && !i.disabled && i.kind !== 'archive');
    if (!item) throw new Error('Bike is no longer installed');
    return modelWorkers.build('bike', { modsDir: modsDir(), installDir: store.get('settings').gameInstallDir,
      bike: item.name, bikeDir: await profile.findBikeDir(modsDir(), item.name), texMax: 384 }, true);
  });
  handle('library:saveBikeThumbnail', async (key, stamp, dataUrl) => {
    const item = lastScan?.items.find((i) => i.key === key && i.group === 'bikes' && !i.disabled && bikePreviewFingerprint(i) === stamp);
    if (!item) throw new Error('Bike changed while its image was rendering');
    const url = await bikePreviews.save(item, dataUrl);
    item.bikePreview = url;
    return url;
  });
  handle('library:bikeThumbnailUnavailable', async (key, stamp) => {
    const item = lastScan?.items.find((i) => i.key === key && i.group === 'bikes' && !i.disabled && bikePreviewFingerprint(i) === stamp);
    if (item) { await bikePreviews.unavailable(item); item.bikePreviewFailed = true; }
  });
  handle('library:finishBikeThumbnails', async () => { await bikePreviews.finishSetup(); if (lastScan) lastScan.bikePreviewsInitialized = true; });
  handle('library:retryBikeThumbnails', () => bikePreviews.retryUnavailable());
  handle('library:enable', async (ids, enable) => { const r = await setEnabled(ids, enable); await scan(); return r; });
  handle('library:trash', async (ids) => { const r = await trash(ids); await scan(); return r; });
  handle('library:reveal', (id) => { const it = findItem(id); if (it) shell.showItemInFolder(path.join(rootFor(it.disabled), it.parts[0])); });
  handle('library:favorite', (key, on) => {
    store.update('favorites', (f) => { const s = new Set(f); on ? s.add(key.toLowerCase()) : s.delete(key.toLowerCase()); return [...s]; });
  });
  handle('library:pickImage', async (key) => {
    const r = await dialog.showOpenDialog(mainWin, { title: 'Choose an image', properties: ['openFile'], filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'tga', 'bmp', 'gif'] }] });
    if (r.canceled || !r.filePaths[0]) return false;
    const out = await thumbs.fromFile(r.filePaths[0], key);
    store.update('images', (m) => ({ ...m, [key.toLowerCase()]: out }));
    return true;
  });
  handle('library:setImageUrl', async (key, url) => {
    const out = await thumbs.fromUrl(url, 960);
    store.update('images', (m) => ({ ...m, [key.toLowerCase()]: out }));
    return true;
  });
  handle('library:clearImage', (key) => store.update('images', (m) => { const n = { ...m }; delete n[key.toLowerCase()]; return n; }));
  handle('library:paints', async (id) => {
    const it = findItem(id);
    if (!it) return [];
    const dirPart = it.parts.find((p) => !/\.(pkz|pnt|zip|rar|7z)$/i.test(p));
    if (!dirPart) return [];
    const out = [];
    for (const sub of ['paints', 'goggles']) {
      const d = path.join(rootFor(it.disabled), dirPart, sub);
      try {
        for (const n of await fsp.readdir(d)) {
          if (!/\.pnt$/i.test(n)) continue;
          const st = await fsp.stat(path.join(d, n));
          out.push({ name: n.slice(0, -4), sub, size: st.size, path: path.join(d, n) });
        }
      } catch {}
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  });
  handle('library:trashFile', async (p) => {
    if (typeof p !== 'string' || !insideRootsStrict(p)) throw new Error('Not in the mods folder');
    await shell.trashItem(p);
    await reconcileInstallRecords(); await scan(); send('library:changed', {});
  });
  handle('library:showFile', (p) => { if (insideRoots(p)) shell.showItemInFolder(p); });
  handle('library:installLocal', async (id) => {
    const it = findItem(id);
    if (!it) return null;
    const file = path.join(rootFor(it.disabled), it.parts[0]);
    const j = newJob({ title: it.name, file, sourceArchive: file, categories: it.group === 'tracks' ? [22] : [], opts: it.group === 'tracks' && it.sub !== '(loose)' ? { kind: 'track', trackType: it.sub } : {} });
    afterDownload(j, file);
    return j.id;
  });

  handle('site:tabs', () => site.BROWSE_TABS.map(({ id, label }) => ({ id, label })));
  handle('site:search', async (q) => {
    if (!['free', 'addons'].includes(q?.scope)) return site.search(q);
    if (q?.scope === 'free' && q.tab === 'liveries' && q.brand) return site.search(q);
    // The website supplies model/paint/add-on subcategories. CoreMX uploads
    // currently have only a parent gear category, so keep them in All rather
    // than guessing which child filter they belong to.
    const [legacy, community] = await Promise.allSettled([site.search(q), q.kind && q.kind !== 'all' ? Promise.resolve({ posts: [], total: 0, totalPages: 1 }) : coremx.search(q)]);
    if (q.orderby?.startsWith('popular') && legacy.status === 'rejected') throw legacy.reason;
    if (legacy.status === 'rejected' && (community.status === 'rejected' || !community.value.posts.length)) throw legacy.reason;
    const a = legacy.status === 'fulfilled' ? legacy.value : { posts: [], total: 0, page: q.page || 1, totalPages: 1 };
    const b = community.status === 'fulfilled' ? community.value : { posts: [], total: 0, totalPages: 1 };
    return { ...a, posts: mergeBrowsePosts(a.posts, b.posts, q.orderby, q.query), total: a.total + b.total, totalPages: Math.max(a.totalPages, b.totalPages), communityError: community.status === 'rejected' ? community.reason.message : null };
  });
  handle('site:findDependency', async (dependency) => {
    const label = String(dependency?.label || '').trim().slice(0, 120);
    if (!label) return [];
    const kind = dependencyModelKind(dependency);
    const tab = ({ boots: 'boots', helmets: 'helmets', protections: 'protection' })[kind] || 'all';
    const requests = [
      site.search({ query: label, tab, perPage: 12, orderby: 'relevance' }).then((r) => r.posts.map((p) => ({ ...p, source: 'mxb-mods' }))).catch(() => []),
      shops.search(ses, { shop: 'hub', query: label, page: 1 }).then((r) => r.products.filter((p) => !p.creatorFiles).map((p) => ({ ...p, source: 'hub' }))).catch(() => []),
      shops.search(ses, { shop: 'mxbs', query: label, page: 1 }).then((r) => r.products.map((p) => ({ ...p, source: 'mxbs' }))).catch(() => []),
    ];
    const sets = await Promise.all(requests);
    return sets.flat().map((item) => ({ ...item, dependencyScore: dependencySearchScore(item, dependency) }))
      .filter((item) => item.dependencyScore > 0).sort((a, b) => b.dependencyScore - a.dependencyScore).slice(0, 6);
  });
  handle('library:imageCandidates', async ({ query, tab = 'all', source = 'all' }) => {
    query = String(query || '').trim().slice(0, 200);
    if (!query) return { posts: [] };
    const search = async (term) => {
    const requests = [];
    if (source === 'all' || source === 'free') requests.push(site.search({ query: term, tab, perPage: 24, orderby: 'relevance' }).then((r) => r.posts.map((p) => ({ ...p, source: 'mxb-mods' }))));
    for (const id of ['mxbs', 'hub']) if (source === 'all' || source === id) {
      requests.push(shops.search(ses, { shop: id, query: term, cat: id === 'mxbs' && tab === 'tracks' ? 248 : 0 }).then((r) => r.products.filter((p) => !p.creatorFiles).map((p) => ({ ...p, categories: p.categories || [], source: shops.SHOPS[id].name }))));
    }
    const results = await Promise.allSettled(requests);
    const posts = results.flatMap((r) => r.status === 'fulfilled' ? r.value : []);
    if (!posts.length && results.every((r) => r.status === 'rejected')) throw new Error('Image sources could not be reached. Try again later.');
    return posts;
    };
    let posts = imageMatch.rankImages(query, await search(query));
    const broad = imageMatch.broadQuery(query);
    if (!posts.some((p) => p.matchReliable) && broad.length >= 4 && broad.toLowerCase() !== query.toLowerCase()) {
      posts = imageMatch.rankImages(query, [...posts, ...await search(broad).catch(() => [])]);
    }
    const seen = new Set();
    return { posts: posts.filter((p) => !seen.has(p.image) && seen.add(p.image)) };
  });
  handle('site:resolvePost', async (address) => {
    const url = new URL(address);
    if (!/^https?:$/.test(url.protocol) || !/^(www\.)?mxb-mods\.com$/i.test(url.hostname) || !/^\/[^/]+\/?$/.test(url.pathname)) throw new Error('This is not an MXB Mods listing.');
    const post = await site.postBySlug(url.pathname.replace(/^\/|\/$/g, ''));
    if (!post) throw new Error('That model listing could not be found.');
    return post;
  });
  handle('site:post', async (id) => {
    const post = typeof id === 'string' && id.startsWith('coremx:') ? await coremx.post(id) : id < 0 ? await coremx.post(-id) : await site.post(id), rec = store.get('installs')[id];
    post.installKind = installer.kindFromCategories(post.categories);
    if (post.installKind === 'animation') post.animationLocation = animationInstall.destination(post.instructions, post.description);
    if (post.installKind === 'bikePaint') post.needsModelNotice = false;
    // Tracks, whole bikes and other standalone mods only keep requirements the creator declared explicitly.
    if (site.standalone(post.categories)) post.dependencies = (post.dependencies || []).filter((d) => d.declared || d.kind === 'bikeSwap');
    if (rec) {
      const files = [];
      for (const rel of rec.files.filter((f) => /\.pnt$/i.test(f) && !/^(game|user):/.test(f))) {
        const abs = path.resolve(modsDir(), rel);
        if (!insideRoots(abs)) continue;
        try { files.push({ rel, abs, size: (await fsp.stat(abs)).size }); } catch {}
      }
      const info = await paintCompat.inspect(files, modsDir(), stockRiderPkz(), rec.kind || 'custom');
      if (info.dependencies.length) post.dependencies = [...post.dependencies.filter((d) => !d.unidentified && !info.dependencies.some((x) => dependencyKey(x.url) === dependencyKey(d.url))), ...info.dependencies];
      if (info.bodyPaintTextures.length && !info.riderModels.some((m) => info.bodyPaintTextures.every((t) => m.textures.includes(t)))) {
        post.missingModelTextures = info.bodyPaintTextures.filter((t) => !['rider', 'gloves', 'skin'].includes(t));
      }
    }
    const records = Object.values(store.get('installs'));
    const paintListing = post.categories.some((c) => [127, 126, 135, 35, 309].includes(c)) && !post.categories.some((c) => [313, 343, 344, 365].includes(c));
    const dependencyCandidates = post.dependencies.filter(isModelRequirement)
      .map((d) => d.declared && !dependencyModelKind(d) ? { ...d, kind: ({ helmetPaint: 'helmets', bootPaint: 'boots', protectionPaint: 'protections' })[post.installKind] } : d);
    if (paintListing || post.needsModelNotice || dependencyCandidates.length) {
      const catalog = await gearAssets.catalog({ modsDir: modsDir(), rider: 'default_mx', stockPkz: stockRiderPkz() }, {}).catch(() => null);
      if (catalog) catalog.riders = (await fsp.readdir(path.join(modsDir(), 'rider', 'riders'), { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory() || /\.pkz$/i.test(e.name)).map((e) => e.name.replace(/\.pkz$/i, ''));
      post.modelDependencies = await Promise.all(dependencyCandidates.map(async (d) => ({ ...d, ...await dependencyStatus(d, records, catalog) })));
    }
    const hoodie = post.dependencies.find((d) => /\/rider-hoodie-abdesigns\/?(?:[?#].*)?$/.test(d.url));
    if (hoodie) {
      const models = await paintCompat.riderModels(modsDir(), stockRiderPkz());
      const matching = models.find((m) => m.textures.includes('abhoodie'));
      const unverified = models.some((m) => m.unverified && /^(?:ab[ _-]?hoodie|rider[ _-]+hoodie[ _-]+abdesigns)$/i.test(m.name));
      post.modelDependencies = [...(post.modelDependencies || []).filter((d) => d.url !== hoodie.url), { label: 'AB-HOODIE rider model', url: hoodie.url, installed: matching ? true : unverified ? null : false, matchedName: matching?.name }];
    }
    for (const download of post.downloads) if (download.shop) {
      download.modelInstalled = post.modelDependencies?.some((d) => dependencyKey(d.url) === dependencyKey(download.url) && d.installed === true) || false;
    }
    for (const download of post.downloads) {
      download.modelDependencies = require('./src/lib/download-dependencies').forDownload(download, post.modelDependencies || [], post.downloads);
      const ownFiles = rec?.downloads?.[download.url] || (rec?.source === download.url ? rec.files : []);
      download.installed = !!ownFiles?.length && ownFiles.every((f) => rec.files.includes(f));
    }
    return post;
  });
  handle('coremx:login', (name, password) => coremx.websiteLogin(name, password));
  handle('coremx:session', () => coremx.websiteSession());
  handle('coremx:report', (id, details) => coremx.reportMod(id, details));
  handle('coremx:notifications', () => coremx.websiteNotifications());
  handle('site:installedIds', () => Object.values(store.get('installs')).filter((r) => r.postId).map((r) => r.postId));
  handle('installs:keys', () => Object.values(store.get('installs')).map((r) => ({ postId: r.postId, shopKey: r.shopKey, title: r.title, siteModified: r.siteModified, forOthers: !!r.forOthers || undefined, forRider: r.forRider || undefined })));

  handle('jobs:start', (d) => {
    const j = newJob({
      title: d.title, postId: d.postId, shopKey: d.shopKey, url: d.url, image: d.image, link: d.link, modified: d.modified,
      categories: d.categories, categoryNames: d.categoryNames, dependencies: d.dependencies, forOthers: !!d.forOthers, friendName: d.friendName ? String(d.friendName).slice(0, 40) : undefined, requireReview: !!d.requireReview || !!d.serverVersion, modelWarningAccepted: !!d.modelWarningAccepted, serverVersion: !!d.serverVersion,
      ...(Array.isArray(d.categories) && d.categories.some((id) => Number(id) === 519) ? { opts: { kind: d.animationLocation === 'game' ? 'animationGame' : 'animation' } } : {}),
      animationLocation: d.animationLocation ?? null,
    });
    runDownload(j);
    return j.id;
  });
  // A server's track you don't have (Join from a server list): the same lookup as the game's
  // Missing Track window.
  handle('track:find', async ({ track, trackId } = {}) => {
    const name = String(track || '').slice(0, 120), id = String(trackId || '').slice(0, 120);
    const [results, exact] = await Promise.all([searchMissingTrack(name || id, id).catch(() => []), exactTrackSources(id, name).catch(() => [])]);
    return { results, exact };
  });
  // Install the exact download other riders installed the track from (only if its page still has it).
  handle('track:installExact', async ({ postId, download } = {}) => {
    const post = await site.post(Number(postId));
    const dl = (post && post.downloads || []).find((d) => d && d.url === download && !d.shop);
    if (!dl) throw new Error('That download is no longer on the track’s MXB Mods page. Open the page to pick one.');
    const j = newJob({ title: post.title, postId: post.id, url: dl.url, image: post.image, link: post.link, modified: post.modified, categories: post.categories, categoryNames: post.categoryNames, dependencies: post.dependencies });
    runDownload(j);
    return { id: j.id, postId: post.id, title: post.title };
  });
  handle('jobs:startFiles', (files) => {
    const ids = [];
    for (const f of files) {
      if (!f || !fs.existsSync(f)) continue;
      const j = newJob({ title: path.basename(f).replace(/\.[^.]+$/, ''), url: null, sourceArchive: insideRoots(f) && /\.(zip|rar|7z)$/i.test(f) ? f : null });
      const copyDir = path.join(j.stageDir, 'dl');
      fs.mkdirSync(copyDir, { recursive: true });
      const dest = path.join(copyDir, path.basename(f));
      fs.copyFileSync(f, dest);
      afterDownload(j, dest);
      ids.push(j.id);
    }
    return ids;
  });
  handle('jobs:list', () => [...jobs.values()].map(jobView).sort((a, b) => b.createdAt - a.createdAt));
  handle('jobs:clearHistory', () => { for (const [id, j] of jobs) if (['done', 'error'].includes(j.status)) jobs.delete(id); return [...jobs.values()].map(jobView); });
  handle('jobs:reveal', (id) => {
    const j = jobs.get(id);
    if (!j) throw new Error('Download not found');
    if (j.appId) {
      const item = (store.get('apps') || []).find((entry) => entry.id === j.appId);
      if (!item || !fs.existsSync(item.path)) throw new Error('Application file is missing from Downloads.');
      shell.showItemInFolder(item.path);
      return;
    }
    const installed = (j.installed && j.installed[0]) || (j.status === 'done' && j.plan?.entries.find((e) => e.dest)?.dest);
    const candidates = j.status === 'done' ? [installed && (/^(game|user):/.test(installed) ? recordedPath(installed) : path.resolve(planRootDir(j.plan), installed))] : [j.file, j.sourceArchive];
    const file = candidates.filter(Boolean).find((p) => fs.existsSync(p));
    if (file) shell.showItemInFolder(file);
    else if (j.stageDir && fs.existsSync(j.stageDir)) shell.openPath(j.stageDir);
    else throw new Error('This download has no file on disk yet');
  });
  handle('jobs:deleteFiles', async (id) => {
    const j = jobs.get(id);
    if (!j) throw new Error('Download not found');
    if (j.appId) {
      const item = (store.get('apps') || []).find((entry) => entry.id === j.appId);
      if (item) {
        const root = path.resolve(app.getPath('downloads')).toLowerCase() + path.sep;
        const target = item.folder && path.resolve(item.folder).toLowerCase().startsWith(root) ? item.folder : item.path;
        if (!path.resolve(target).toLowerCase().startsWith(root)) throw new Error('Application is outside Downloads.');
        if (fs.existsSync(target)) await shell.trashItem(target);
        store.update('apps', (all) => (all || []).filter((entry) => entry.id !== j.appId));
      }
      j.status = 'error'; j.filesDeleted = true; j.note = 'Application moved to the Recycle Bin'; emitJob(j); send('library:changed', {});
      return { removed: item ? 1 : 0 };
    }
    if (['downloading', 'queued', 'extracting', 'installing'].includes(j.status)) throw new Error('Cancel the download before deleting its files');
    if (j.status !== 'done') { if (j.file && fs.existsSync(j.file)) await shell.trashItem(j.file); cleanupStage(j); j.status = 'error'; j.error = 'Downloaded files deleted'; emitJob(j); return; }
    if (await profile.isGameRunning()) throw new Error('Close MX Bikes before deleting installed files');
    const swapKey = installKey(j, j.installed || []);
    if (j.plan?.kind === 'plugin') {
      const result = await uninstallPluginRecord(swapKey);
      if (!result) throw new Error('Plugin install record was not found.');
      j.installed = store.get('installs')[swapKey]?.files || [];
      j.filesDeleted = !j.installed.length;
      j.note = result.kept ? `Removed ${result.removed} verified plugin file(s); kept ${result.kept} edited or shared file(s).` : `Removed ${result.removed} plugin file(s) to the Recycle Bin.`;
      if (j.filesDeleted) j.status = 'error';
      emitJob(j);
      return result;
    }
    if (bikeSwaps.hasRecord(swapKey)) {
      await bikeSwaps.removeRecord(swapKey);
      const record = store.get('installs')[swapKey];
      for (const rel of record?.files || []) if (/\.pnt$/i.test(rel) && insideRootsStrict(path.resolve(modsDir(), rel)) && fs.existsSync(path.resolve(modsDir(), rel))) await shell.trashItem(path.resolve(modsDir(), rel));
      store.update('installs', (all) => { const n = { ...all }; delete n[swapKey]; return n; });
      j.status = 'error'; j.error = null; j.installed = []; j.filesDeleted = true; j.note = 'Model swap removed; original bike restored'; emitJob(j); send('library:changed', {}); return;
    }
    if (j.plan?.kind === 'graphics') {
      await graphicsManager.uninstall(installKey(j, j.installed || []));
      j.status = 'error'; j.error = null; j.installed = []; j.filesDeleted = true; j.note = 'Graphics package removed; original game files restored'; emitJob(j); send('library:changed', {}); return;
    }
    const installed = j.installed?.length ? j.installed : (j.plan?.entries || []).filter((e) => e.dest).map((e) => planPrefix(j.plan) + e.dest);
    const removed = new Set();
    for (const file of installed) {
      const abs = recordedPath(file);
      if (!insideRootsStrict(abs) && !insideGame(abs) && !insideUser(abs)) throw new Error('File is outside the mod install folders');
      if (fs.existsSync(abs)) await shell.trashItem(abs);
      if (file.startsWith('game:') && fs.existsSync(abs + '.mxbm-bak')) await fsp.rename(abs + '.mxbm-bak', abs);
      removed.add(file);
    }
    store.update('installs', (all) => Object.fromEntries(Object.entries(all).map(([key, rec]) => [key, { ...rec, files: rec.files.filter((file) => !removed.has(file)) }]).filter(([, rec]) => rec.files.length)));
    j.status = 'error'; j.error = null; j.note = `Removed ${removed.size} installed files to the Recycle Bin`; j.installed = []; j.filesDeleted = true;
    emitJob(j); await scan(); send('library:changed', {});
    return { removed: removed.size };
  });
  handle('jobs:plan', async (id, opts) => {
    const j = jobs.get(id);
    if (!j || !j.files) return null;
    const kind = opts?.kind || j.opts?.kind || j.plan?.kind || installer.kindFromCategories(j.ctx.categories);
    if (Object.entries(j.ctx.paintTextures || {}).some(([rel, names]) => paintCompat.isBodyPaint(rel, names, kind))) j.ctx.riderModels = await paintCompat.riderModels(modsDir(), stockRiderPkz());
    j.opts = opts;
    j.plan = installer.plan(j.files, j.ctx, opts);
    emitJob(j);
    return jobView(j);
  });
  handle('jobs:install', (id, opts) => { const j = jobs.get(id); if (j && j.files) doInstall(j, opts || j.opts || {}); });
  async function equipContext(id, index, target = {}) {
    const j = jobs.get(id), choice = j?.equipCandidates?.[index];
    if (!choice || j.status !== 'done') throw new Error('This installed item is no longer available');
    const name = target.profile || (await profile.listProfiles(profUserDir())).last; if (!name) throw new Error('Create an MX Bikes rider profile first');
    const prof = await profile.readProfile(profUserDir(), name), bike = choice.bike || target.bike || profile.currentBike(prof);
    if (!bike) throw new Error('Choose your current bike in the Rider page first');
    if (!gearAssets.validName(bike)) throw new Error('Invalid bike');
    const base = draftProfile(prof, bike, target.changes || {});
    const lo = await profile.loadout(modsDir(), base, bike, stockRiderPkz());
    const changes = equipInstalled.changesFor(choice, lo.current);
    const preview = draftProfile(base, bike, changes);
    const next = await profile.loadout(modsDir(), preview, bike, stockRiderPkz());
    if (choice.slot === 'bikePaint') {
      const bikeDir = await profile.findBikeDir(modsDir(), bike);
      const packed = await bike3d.paints({ modsDir: modsDir(), installDir: store.get('settings').gameInstallDir, bike, bikeDir }).catch(() => []);
      next.options.bikePaint = [...new Set([...next.options.bikePaint, ...packed])];
    }
    const preferred = equipInstalled.availablePaints(choice, next.options[choice.slot] || []);
    if (choice.paints.length && !preferred.length) throw new Error('The installed paints could not be found for this model. Refresh your Rider library and check the install location.');
    next.current[choice.slot] = preferred[0] || '';
    return { name, bike, choice, lo: next, current: lo.current, preferred };
  }
  handle('jobs:equipContext', async (id, index, target) => { const ctx = await equipContext(id, index, target); return { profile: ctx.name, bike: ctx.bike, slot: ctx.choice.slot, lo: ctx.lo, preferred: ctx.preferred }; });
  handle('jobs:equip', async (id, index, paint = '', target) => {
    const ctx = await equipContext(id, index, target);
    if (paint !== '' && !(ctx.lo.options[ctx.choice.slot] || []).includes(paint)) throw new Error('Choose an installed paint for this item');
    if (paint !== '' && !ctx.preferred.includes(paint)) throw new Error('Choose a paint from this download');
    const changes = equipInstalled.changesFor(ctx.choice, ctx.current, paint);
    const next = { ...ctx.current, ...changes };
    if (changes.suitPaint) await paintCompat.validateRiderPaint({ modsDir: modsDir(), stockPkz: stockRiderPkz(), current: next });
    // Equipping from Get Mods edits the same preview as the Rider page.
    // Only Rider's Apply action writes/activates a game profile.
    return { profile: ctx.name, bike: ctx.bike, changes };
  });
  handle('jobs:cancel', (id) => {
    const j = jobs.get(id);
    if (!j) return;
    j.abort.abort();
    j.browserDownload?.cancel();
    if (j.status === 'installing') { j.note = 'Cancelling and restoring previous files…'; emitJob(j); return; }
    if (j.browserWin && !j.browserWin.isDestroyed()) j.browserWin.close();
    j.status = 'error'; j.error = 'Cancelled'; emitJob(j);
    cleanupStage(j);
  });
  handle('jobs:dismiss', (id) => { const j = jobs.get(id); if (j && ['done', 'error'].includes(j.status)) jobs.delete(id); });
  handle('jobs:retry', async (id) => { const j = jobs.get(id); if (j && j.url) { await j.cleaning; j.abort = new AbortController(); j.error = null; runDownload(j); } });
  handle('jobs:openBrowser', (id) => { const j = jobs.get(id); if (j && j.url) openBrowserFor(j, j.url, 'Opened manually.'); });

  // ---- accounts: Steam (read locally) + shops (sign in on the shop's own page) ----
  handle('steam:detect', () => {
    const s = steam.detect(paths.steamRoot());
    if (s.avatar) { try { s.avatarData = 'data:image/png;base64,' + fs.readFileSync(s.avatar).toString('base64'); } catch {} }
    delete s.avatar;
    return s;
  });
  handle('shops:list', async () => Promise.all(Object.values(shops.SHOPS).map(async (s) => ({
    id: s.id, name: s.name, url: s.url, account: await shops.account(ses, s.id),
  }))));
  // Website install links: turn a source + id into what the renderer needs to open it.
  handle('deeplink:target', async (l) => {
    if (!l || l.type !== 'install') return null;
    if (l.source === 'local') {
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(String(l.id))) return null;
      const post = await coremx.post(l.id);
      return { source: 'local', addon: post.addon, post };
    }
    if (!Number.isSafeInteger(l.id) || l.id <= 0 || l.id > 999999999999) return null;
    if (l.source === 'mxbmods') { const [post] = await site.postsByIds([l.id]); return post ? { source: 'mxbmods', addon: site.isAddonPost(post), post } : null; }
    if (l.source !== 'hub' && l.source !== 'mxbs') return null;
    const link = await shops.productLink(ses, l.source, l.id);
    return link ? { source: l.source, link } : null;
  });
  handle('shops:cats', (id) => shops.categories(ses, id));
  handle('shops:search', (q) => shops.search(ses, q));
  handle('shops:details', (id, link) => shops.details(ses, id, link));
  handle('shops:owned', (id, force) => shops.owned(ses, id, !!force));
  handle('shops:lookup', (id, items) => shops.lookup(ses, id, items));
  handle('shops:signOut', async (id) => { await shops.signOut(ses, id); return shops.account(ses, id); });
  handle('shops:signIn', (id) => signInWindow(id));
  handle('shops:open', (id, url) => {
    const shop = shops.SHOPS[id];
    let address; try { address = new URL(url); } catch { return; }
    if (!shop || !/^https?:$/.test(address.protocol) || address.hostname.replace(/^www\./, '') !== new URL(shop.url).hostname) return;
    address.hostname = new URL(shop.url).hostname; address.protocol = 'https:';
    const win = new BrowserWindow({ width: 1200, height: 860, parent: mainWin, autoHideMenuBar: true, backgroundColor: '#111', title: shop.name, webPreferences: { partition: 'persist:mxb', contextIsolation: true, sandbox: true } });
    const contentsId = win.webContents.id;
    const rememberProduct = (page) => { const product = site.shopProduct(page); if (product?.shop === id) shopDownloads.set(contentsId, product); };
    rememberProduct(address.href);
    win.webContents.on('did-navigate', (_event, page) => rememberProduct(page));
    win.webContents.setWindowOpenHandler(({ url: u }) => { win.loadURL(u); return { action: 'deny' }; });
    win.on('closed', () => { shopDownloads.delete(contentsId); send('shops:changed', { id }); });
    win.loadURL(address.href);
  });

  // ---- game settings, quick start, launching / joining ----
  const profName = async () => (await profile.listProfiles(profUserDir())).last;
  handle('game:settings', async () => { const n = await profName(); if (!n) return null; return { profile: n, values: await game.readSettings(profUserDir(), n) }; });
  handle('game:setValues', async (values) => profile.writeValues(profUserDir(), await profName(), values));
  handle('game:quickStart', async (opts) => game.quickStart(profUserDir(), await profName(), opts));
  handle('game:running', () => profile.isGameRunning());
  // Whether Steam has an MX Bikes update waiting (Steam's own install record; see paths.gameUpdateState).
  handle('game:updateState', () => paths.gameUpdateState());
  handle('game:openSteamDownloads', () => shell.openExternal('steam://open/downloads'));
  handle('game:join', async (address, name) => {
    const addr = game.validAddress(address);
    if (!addr) throw new Error('That address should look like 123.45.67.89:54210');
    if (await profile.isGameRunning()) throw new Error('Close MX Bikes, then click Join again to connect directly to this server.');
    const exe = paths.findGameExe(store.get('settings').gameInstallDir);
    if (!exe) throw new Error("Couldn't find mxbikes.exe — set the game install folder in Settings.");
    game.launch(exe, ['-directconnect', addr]);
    if (online) online.noteJoin(addr, typeof name === 'string' ? name : '');
    return true;
  });
  // After a missing track is installed: close MX Bikes the normal way (a window close request,
  // like clicking X; never a forced kill, so it saves its profile), wait for it to exit, then
  // launch it straight into the server.
  handle('game:restartAndJoin', async (address, name) => {
    const addr = game.validAddress(address);
    if (!addr) throw new Error('That server address is not valid');
    const exe = paths.findGameExe(store.get('settings').gameInstallDir);
    if (!exe) throw new Error("Couldn't find mxbikes.exe — set the game install folder in Settings.");
    if (await profile.isGameRunning()) {
      await require('./src/lib/platform').closeGame();
      const until = Date.now() + 25000;
      while (await profile.isGameRunning()) {
        if (Date.now() > until) throw new Error('MX Bikes did not close. Close it yourself, then click Join again.');
        await new Promise((r) => setTimeout(r, 1000));
      }
      await new Promise((r) => setTimeout(r, 2500)); // let it finish writing its profile
    }
    game.launch(exe, ['-directconnect', addr]);
    if (online) online.noteJoin(addr, typeof name === 'string' ? name : '');
    return true;
  });
  // ---- graphics mods in the game folder ----
  handle('graphics:scan', async () => {
    const dir = store.get('settings').gameInstallDir;
    const r = await graphics.scan(dir);
    const recs = Object.entries(store.get('installs')).filter(([, x]) => graphicsPackages.isGraphics(x));
    return { ...r, installDir: dir, installed: recs.map(([key, x]) => ({ title: x.title, image: x.image, link: x.link, files: x.files.length, active: x.graphicsActive !== false, installedAt: x.installedAt, key })) };
  });
  handle('graphics:setActive', async (key, enabled) => { await graphicsManager.setActive(key, !!enabled); send('library:changed', {}); return true; });
  handle('graphics:toggle', async (p, on) => { await graphics.toggle(store.get('settings').gameInstallDir, p, on); return true; });
  handle('graphics:trash', async (p) => { if (!insideGame(p)) throw new Error('Not in the game folder'); await shell.trashItem(p); return true; });
  handle('graphics:reveal', (p) => { if (insideGame(p)) shell.showItemInFolder(p); });

  // ---- mxb-ranked (public pages) ----
  const myGuid = () => {
    let guid = store.get('settings').rankedGuid;
    if (!guid) { const st = steam.detect(paths.steamRoot()); if (st.found) guid = ranked.guidFromSteam(st.steamId); }
    return guid;
  };
  // Last good profile, shown instantly while a fresh one loads (the site can be slow).
  handle('ranked:cached', () => { const c = store.get('rankedCache'); return c && c.me && c.me.guid === myGuid() ? { ...c.me, cachedAt: c.at } : null; });
  handle('ranked:me', async () => {
    const guid = myGuid();
    if (!guid) return { found: false, noGuid: true };
    const me = await ranked.profile(guid);
    if (me.found) store.set('rankedCache', { at: Date.now(), me });
    return me;
  });
  handle('ranked:setGuid', (g) => { const guid = g ? ranked.normaliseGuid(g) : null; if (g && !guid) throw new Error("That doesn't look like an MX Bikes GUID"); store.update('settings', (s) => ({ ...s, rankedGuid: guid })); return guid; });
  handle('ranked:servers', () => ranked.servers());
  handle('ranked:details', (name) => rankedServerDetails(name));
  handle('ranked:results', () => ranked.results());
  handle('ranked:records', () => ranked.records());
  handle('ranked:tracks', () => ranked.tracks());
  handle('ranked:news', () => ranked.announcements());
  handle('ranked:season', () => ranked.seasonRanks());
  handle('official:servers', () => ranked.officialServers());
  handle('ranked:open', (url) => {
    if (!/^https:\/\/(www\.)?mxb-ranked\.com\//.test(url)) return;
    const win = new BrowserWindow({ width: 1200, height: 860, parent: mainWin, autoHideMenuBar: true, backgroundColor: '#111', title: 'MXB Ranked', webPreferences: { partition: 'persist:mxb', contextIsolation: true, sandbox: true } });
    win.webContents.setWindowOpenHandler(({ url: u }) => { win.loadURL(u); return { action: 'deny' }; });
    win.loadURL(url);
  });

  // ---- host your own dedicated server ----
  handle('host:get', () => store.get('hostConfig') || null);
  handle('host:save', (cfg) => { store.set('hostConfig', cfg); return true; });
  handle('host:preview', (cfg) => host.toIni(cfg));
  handle('host:start', async (cfg) => {
    store.set('hostConfig', cfg);
    return host.start(store.get('settings').gameInstallDir, cfg, (code) => send('host:status', { exited: true, code }));
  });
  handle('host:stop', () => host.stop());
  handle('host:status', () => host.status(store.get('settings').gameInstallDir));

  // ---- server addresses read from the game's own server list by the CoreMX plugin ----
  handle('servers:discovery', async () => {
    watchServerList();
    return { list: await serverList.read(gameDataDir()) };
  });

  // ---- online service (plugin presence, live servers, friends) ----
  handle('online:status', () => online.status());
  handle('online:refresh', async () => { await online.refresh(); return online.status(); });
  handle('online:pluginInstall', () => online.installPlugin());
  handle('online:pluginRemove', () => online.removePlugin());
  handle('plugin:features', () => readPluginFeatures());
  handle('app:saveProblem', () => saveProblem);
  // Turn the plugin back on after it switched itself off following a crash: it tries again the next
  // time MX Bikes starts (and switches itself off again if it crashes again).
  handle('plugin:enable', async () => {
    const dir = gameDataDir(); if (!dir) throw new Error('MX Bikes user folder not found');
    await fsp.rm(path.join(dir, 'mxbm_hook_disabled.json'), { force: true });
    const file = path.join(dir, 'mxbm_features.json');
    try {
      const f = JSON.parse(await fsp.readFile(file, 'utf8'));
      // Shown as waiting for the next game start until the plugin reports again.
      await fsp.writeFile(file, JSON.stringify({ ...f, hook: 'on', looks: 'on', rebuild: 'on', pending: true, at: Date.now() }));
    } catch {}
    store.update('settings', (s) => ({ ...s, featuresNotice: null }));
    return readPluginFeatures();
  });
  handle('plugin:featuresSeen', async () => {
    const f = await readPluginFeatures();
    if (f) store.update('settings', (s) => ({ ...s, featuresNotice: featuresKey(f) }));
  });
  handle('online:connect', (url, name) => online.connect(url, name));
  // Opens Steam's own sign-in page in the browser (only that address) and waits for it.
  handle('online:signIn', () => online.signIn((url) => {
    if (!/^https:\/\/steamcommunity\.com\/openid\/login\?/.test(url)) throw new Error('Unexpected sign-in address from the online service.');
    return shell.openExternal(url);
  }));
  handle('online:cancelSignIn', () => online.cancelSignIn());
  handle('online:leaderboard', () => online.leaderboard());
  handle('online:disconnect', () => online.disconnect());
  handle('online:signOut', (opts) => online.signOut({ deleteAccount: !!(opts && opts.deleteAccount === true) }));
  handle('online:account', () => online.account());
  handle('online:signOutDevice', (id) => online.signOutDevice(String(id || '').slice(0, 20)));
  handle('online:setBio', (bio) => online.setBio(String(bio || '')));
  // The rider is using CoreMX on this PC ('use'), or chose "Use this PC" ('claim').
  handle('online:useDevice', (reason) => online.useDevice(reason === 'claim' ? 'claim' : 'use'));
  handle('online:share', (on) => online.setShare(on));
  // Restoring your last gear on this PC (see checkGearRestore).
  handle('gearRestore:get', async () => { if (!gearRestoreState()) await checkGearRestore(); return gearRestoreView(); });
  handle('gearRestore:sync', async () => {
    const g = store.get('gearRestore') || {};
    if (g.state !== 'offer' || !g.loadout) return [];
    return online.syncOwnLoadout(g.loadout);
  });
  handle('gearRestore:haveBike', async () => !!(await gearRestoreView())?.haveBike);
  // equipped: the Rider tab has it (Apply writes it); dismissed: No thanks. Either way, sharing resumes.
  handle('gearRestore:finish', (choice) => {
    // No thanks: neither the gear nor the settings. equipped: the gear only (settings have their own button).
    if (choice !== 'equipped') setSettingsRestore('dismissed');
    if (gearRestoreState() === 'offer') setGearRestore(choice === 'equipped' ? 'done' : 'dismissed');
    return true;
  });
  // Puts your saved game settings in this PC's MX Bikes profile (its files as they were are kept as
  // *.mxbm-settings-backup). kept: controller bindings left as they were (that controller isn't known
  // here yet); then the offer stays, so you can apply again after MX Bikes has seen it.
  handle('gameSettings:apply', async () => {
    const sr = store.get('settingsRestore') || {};
    if (sr.state !== 'offer' || !sr.settings) throw new Error('Nothing to apply');
    if (await profile.isGameRunning()) throw new Error('Close MX Bikes first. It saves its own settings when it closes.');
    const list = await profile.listProfiles(profUserDir()).catch(() => null);
    if (!list || !list.last) throw new Error('Start MX Bikes once to make your rider, close it, then apply your settings.');
    const r = await gameSettings.apply(profUserDir(), list.last, sr.settings);
    const noController = r.controllers > 0 && r.matched === 0;
    if (noController) store.set('settingsRestore', { ...sr, appliedAt: Date.now() });
    else { store.set('settingsRestore', { state: 'done', at: Date.now() }); online?.syncPaints().catch(() => {}); }
    return { ...r, profile: list.last, again: noController };
  });
  handle('gameSettings:skip', () => { setSettingsRestore('dismissed'); online?.syncPaints().catch(() => {}); return true; });
  // Whether to ask this Steam account if CoreMX may keep its game settings: never answered, nothing
  // stored, and not a PC that is about to restore yours.
  handle('gameSettings:shouldAsk', async () => {
    const st = online?.status();
    if (!st?.service?.connected || st.service.verified === false) return false;
    if (settingsHolds() || gearRestoreState() === 'offer') return false;
    try { const r = await online.mySettings(); return !r.unsupported && !r.settings && !r.off && !r.wanted; } catch { return false; }
  });
  handle('gameSettings:consent', async (on) => online.setSettingsBackup(!!on));
  // Settings: save what this PC has now (after changing controls, say). false: another PC is the active one.
  handle('gameSettings:saveNow', async () => {
    if (settingsHolds()) throw new Error('Decide on restoring your saved settings first (the Welcome back window).');
    if (!(await currentGameSettings())) throw new Error('No MX Bikes profile on this PC yet. Start MX Bikes once.');
    return online.uploadSettings(true);
  });
  handle('online:servers', async (force = false) => {
    const result = await online.servers();
    // Private (needs a password): another CoreMX rider's game said so (the service's row), or your own
    // game's server list does.
    const latest = await serverList.read(gameDataDir());
    const servers = (await addKnownServerAddresses(result.servers)).map((s) => (s.private || serverList.isPrivate(latest, s) === true ? { ...s, private: true } : s));
    return { ...result, servers: await serverPing.measure(servers, undefined, !!force) };
  });
  handle('online:friends', async (force = false) => {
    // Each friend's Steam profile photo (CoreMX friend ids are Steam IDs).
    const me = steam.detect(paths.steamRoot());
    const raw = await online.syncFriends();
    const photos = me.found ? steam.avatars(paths.steamRoot(), me.steamId, raw.map((f) => f.id)) : {};
    const friends = raw.map((f) => (photos[f.id] ? { ...f, avatar: photos[f.id] } : f));
    await online.refreshFriendGear(!!force);
    if (!friends.some((f) => f.online && f.server && !f.address)) return friends;
    const addresses = await knownServerAddresses();
    return friends.map((f) => {
      if (!f.online || !f.server || f.address) return f;
      const matches = [...(addresses.get(serverNameKey(f.server)) || [])];
      return matches.length === 1 ? { ...f, address: matches[0] } : f;
    });
  });
  handle('online:notifications', () => online.notifications());
  handle('online:shareMod', (to, postId, title) => online.shareMod(to, postId, title));
  handle('online:readNotification', (id) => online.readNotification(id));
  handle('online:seenAnnouncements', (ids) => online.seenAnnouncements(ids));
  handle('online:deleteNotification', (id) => online.deleteNotification(id));
  handle('online:adminUnlock', (key) => online.unlockAdmin(key));
  handle('online:adminStatus', () => online.adminStatus());
  handle('online:adminRole', (force) => online.adminRole(!!force));
  handle('online:adminList', () => online.adminList());
  handle('online:adminAdd', (id) => online.adminAdd(String(id || '').trim().slice(0, 17)));
  handle('online:adminRemove', (id) => online.adminRemove(String(id || '').trim().slice(0, 17)));
  handle('online:adminActivity', (days) => online.adminActivity(Math.max(1, Math.min(90, Number(days) || 30))));
  handle('online:createAnnouncement', (title, message) => online.createAnnouncement(title, message));
  handle('online:paintSync', (on) => online.setPaintSync(on));
  // A sync you start yourself asks the server again for every gear link (none remembered).
  handle('online:paintSyncNow', (friendId) => { online.forgetCatalog(); return online.syncPaints(friendId); });
  // where: { id, address } of the server row clicked (servers can share a name).
  const serverWhere = (w) => ({ id: typeof w?.id === 'string' ? w.id.slice(0, 160) : undefined, address: typeof w?.address === 'string' ? w.address.slice(0, 64) : undefined });
  handle('online:serverRiders', (server, where) => online.serverRiders(String(server || '').slice(0, 64), serverWhere(where)));
  handle('online:syncServerRiders', (server, ids, where) => online.syncServerRiders(String(server || '').slice(0, 64), Array.isArray(ids) ? ids.map(String).slice(0, 32) : [], serverWhere(where)));
  handle('online:serverShare', (on) => online.setServerShare(on));
  handle('online:upnp', (on) => online.setUpnp(!!on));
  handle('online:firewallCheck', async () => { await online.checkFirewall(); return online.status(); });
  handle('online:firewallAllow', () => online.allowFirewall());
  const friendPreviewLoadouts = new Map();
  handle('online:friendLoadout', async (friendId) => {
    const outfit = await online.friendLoadout(friendId);
    friendPreviewLoadouts.set(friendId, { outfit, at: Date.now() });
    while (friendPreviewLoadouts.size > 50) friendPreviewLoadouts.delete(friendPreviewLoadouts.keys().next().value);
    return outfit;
  });
  handle('online:friendPreview', async (friendId) => {
    if (!(store.get('friends') || []).some((friend) => friend.code === friendId)) throw new Error('Add this rider as a friend first');
    const cached = friendPreviewLoadouts.get(friendId);
    const outfit = cached && Date.now() - cached.at < 60000 ? cached.outfit : await online.friendLoadout(friendId);
    return require('./src/lib/friend-preview').build(outfit, { modsDir: modsDir(), installDir: store.get('settings').gameInstallDir, resolveAppearance: (bike, entry) => bikeSwaps.sharedPreview(bike, entry), buildModel: (type, options) => modelWorkers.build(type, options) });
  });
  handle('online:removeReceived', async () => {
    const r = await online.removeReceived({ keep: await syncedKeep(), trash: (p) => shell.trashItem(p) });
    await scan(); writeSyncedList(); send('library:changed', {});
    return r;
  });
  handle('online:steamFriends', async () => {
    const me = steam.detect(paths.steamRoot());
    const list = me.found ? steam.friends(paths.steamRoot(), me.steamId) : [];
    let known = [];
    try { known = (await online.known(list.map((f) => f.steamId))).known.map((k) => k.id); } catch {}
    return list.map((f) => ({ ...f, onService: known.includes(f.steamId) }));
  });
  handle('servers:list', () => store.get('servers') || []);
  handle('servers:recent', async () => addKnownServerAddresses(store.get('recentServers') || []));
  handle('servers:save', (list) => { store.set('servers', list); return list; });
  handle('friends:list', () => store.get('friends') || []);
  // "Move to my gear": gear synced from a friend (or installed for their gear) becomes the player's own.
  // It leaves the synced list (so it shows in the Rider tab and is never cleaned up as synced).
  handle('synced:adopt', (parts) => ipcAdopt(parts));
  function ipcAdopt(parts) {
    const want = new Set((Array.isArray(parts) ? parts : []).map((p) => syncedGear.norm(p)));
    if (!want.size) return false;
    store.update('online', (c) => {
      const received = { ...((c || {}).received || {}) };
      for (const k of Object.keys(received)) if (want.has(syncedGear.norm(k))) delete received[k];
      return { ...(c || {}), received };
    });
    store.update('installs', (all) => {
      for (const r of Object.values(all || {})) {
        if (r && r.forOthers && (r.files || []).some((f) => want.has(syncedGear.norm(f)))) { delete r.forOthers; delete r.forRider; }
      }
      return all;
    });
    return true;
  }
  // The same for an MXB Mods install made for a friend's gear (Get Mods page: "Move to my gear").
  handle('synced:adoptPost', (postId) => {
    const files = Object.values(store.get('installs') || {}).filter((r) => r && r.forOthers && Number(r.postId) === Number(postId)).flatMap((r) => r.files || []);
    return files.length ? ipcAdopt(files) : false;
  });
  handle('friendGear:browser', (slot, name) => friendGear.openInBrowser(String(slot || ''), String(name || '')));
  // The join window's items: each one's MXB Mods install state (friend-gear status), at most 64.
  handle('friendGear:statuses', (list) => (Array.isArray(list) ? list.slice(0, 64) : []).map((it) => friendGear.status(String((it && it.slot) || ''), String((it && it.name) || ''))));
  handle('plugins:scan', async () => {
    return pluginState.list(store.get('settings').gameInstallDir, store.get('installs') || {});
  });
  handle('plugins:reveal', (name) => {
    const file = pluginState.revealPath(store.get('settings').gameInstallDir, name);
    if (!insideGame(file) || !fs.existsSync(file)) throw new Error('Game plugin is missing');
    shell.showItemInFolder(file);
  });
  handle('plugins:setEnabled', async (name, enabled) => {
    if (await profile.isGameRunning()) throw new Error('Close MX Bikes before changing a loaded plugin.');
    const gameDir = store.get('settings').gameInstallDir;
    const result = await pluginState.setEnabled(gameDir, name, enabled);
    return result;
  });
  handle('animations:scan', () => animationState.list(store.get('settings').gameInstallDir, modsDir(), disabledDir(), store.get('installs') || {}));
  handle('animations:setEnabled', async (id, enabled) => {
    if (await profile.isGameRunning()) throw new Error('Close MX Bikes before changing a loaded animation.');
    const result = await animationState.setEnabled(store.get('settings').gameInstallDir, modsDir(), disabledDir(), id, enabled);
    send('library:changed', {});
    return result;
  });
  handle('animations:reveal', (id) => {
    const args = [store.get('settings').gameInstallDir, modsDir(), disabledDir(), id];
    const active = animationState.filePath(...args, true).file;
    const file = fs.existsSync(active) ? active : animationState.filePath(...args, false).file;
    if (!fs.existsSync(file)) throw new Error('Animation file is missing.');
    shell.showItemInFolder(file);
  });
  const appInDownloads = (p) => path.resolve(p).toLowerCase().startsWith(path.resolve(app.getPath('downloads')).toLowerCase() + path.sep);
  handle('apps:list', () => (store.get('apps') || []).filter((item) => (/\.exe$/i.test(item.path) || item.files) && fs.existsSync(item.path)));
  handle('apps:run', async (id) => {
    const item = (store.get('apps') || []).find((entry) => entry.id === id);
    if (!item || !(/\.exe$/i.test(item.path) || item.files) || !fs.existsSync(item.path)) throw new Error('Application file is missing from Downloads.');
    if (!appInDownloads(item.path)) throw new Error('Application is outside Downloads.');
    const error = await shell.openPath(item.path);
    if (error) throw new Error(error);
    return true;
  });
  handle('apps:remove', async (id) => {
    const item = (store.get('apps') || []).find((entry) => entry.id === id);
    if (!item) return false;
    const target = item.folder && appInDownloads(item.folder) ? item.folder : item.path;
    if (!appInDownloads(target)) throw new Error('Application is outside Downloads.');
    if (fs.existsSync(target)) await shell.trashItem(target);
    store.update('apps', (all) => (all || []).filter((entry) => entry.id !== id));
    for (const job of jobs.values()) if (job.appId === id) { job.status = 'error'; job.filesDeleted = true; job.note = 'Application moved to the Recycle Bin'; emitJob(job); }
    send('library:changed', {});
    return true;
  });
  handle('friends:save', (list) => { store.set('friends', list); return list; });

  // ---- fix & clean ----
  handle('health:scan', async () => {
    await scan();
    return { issues: await health.scan({ installDir: store.get('settings').gameInstallDir, modsDir: modsDir(), items: lastScan.items }), storage: health.storage(lastScan.items) };
  });
  handle('health:fix', async (issue) => {
    if (issue.fixId === 'disable-file') {
      const p = issue.path;
      if (!p || !insideGame(p)) throw new Error('Not in the game folder');
      await fsp.rename(p, p + '.off');
    } else if (issue.fixId === 'trash') {
      if (!issue.path || !insideRootsStrict(issue.path)) throw new Error('Not in the mods folder');
      await shell.trashItem(issue.path);
    } else if (issue.fixId === 'disable-items') {
      const r = await setEnabled(issue.itemIds || [], false);
      if (r.errors.length) throw new Error(r.errors.slice(0, 3).join('\n'));
    } else if (issue.fixId === 'repair-gear') {
      const result = await repairGearFolders();
      await scan(); send('library:changed', {});
      return { repaired: result.moved, conflicts: result.conflicts };
    } else if (issue.fixId === 'move-gloves') {
      const result = await moveGlovesFromKits();
      await scan(); send('library:changed', {});
      return { repaired: result.moved, conflicts: result.kept };
    } else if (issue.fixId === 'trash-items') {
      throw new Error('This old cleanup action is no longer valid. Check again to repair gear folders without deleting valid accessories.');
    } else if (issue.fixId === 'trash-item') {
      await trash([issue.itemId]);
    } else if (issue.fixId === 'move-track') {
      const it = findItem(issue.itemId);
      for (const part of it.parts) await moveSafe(path.join(modsDir(), part), path.join(modsDir(), 'tracks', 'motocross', path.basename(part)));
    } else if (issue.fixId === 'install-archive') {
      const it = findItem(issue.itemId);
      const file = path.join(rootFor(it.disabled), it.parts[0]);
      const j = newJob({ title: it.name, file, sourceArchive: file, categories: it.group === 'tracks' ? [22] : [], opts: it.group === 'tracks' && it.sub !== '(loose)' ? { kind: 'track', trackType: it.sub } : {} });
      afterDownload(j, file);
      return { job: j.id };
    }
    await scan();
    send('library:changed', {});
    return { ok: true };
  });

  // ---- OEM packs ----
  handle('packs:list', async (force) => Promise.all(packs.PACKS.map(async (p) => {
    try {
      const data = await packs.info(ses, p.id, force);
      const cmp = await packs.compare(modsDir(), data);
      return { id: p.id, name: p.name, blurb: p.blurb, version: data.version, post: data.post, listError: data.listError, hasDownload: !!data.download, downloadUrl: data.download && data.download.url,
        summary: cmp && { total: cmp.total, have: cmp.have, needCount: cmp.needCount, needBytes: cmp.needBytes, packBytes: cmp.packBytes, old: cmp.old.length } };
    } catch (e) { return { id: p.id, name: p.name, blurb: p.blurb, error: e.message }; }
  })));
  handle('packs:detail', async (id) => {
    const data = await packs.info(ses, id);
    return { id, name: data.name, version: data.version, post: data.post, listError: data.listError, compare: await packs.compare(modsDir(), data) };
  });
  handle('packs:update', async (id) => {
    const data = await packs.info(ses, id);
    const cmp = await packs.compare(modsDir(), data);
    const need = cmp.rows.filter((r) => r.status !== 'ok').map((r) => r.rel);
    if (!need.length) return null;
    const j = newJob({ title: `${data.name} ${data.version ? 'v' + data.version : ''} — ${need.length} file${need.length > 1 ? 's' : ''}`, image: data.post.image, url: null });
    j.status = 'downloading'; j.note = `Downloading only what you need (${need.length} of ${cmp.total} files)`; emitJob(j);
    packs.downloadFiles(ses, data, need, modsDir(), (r, t, rel) => { j.received = r; j.total = t; j.note = `Downloading ${rel}`; emitJob(j); }, j.abort.signal)
      .then((written) => {
        store.update('installs', (all) => ({ ...all, [`pack:${id}`]: { postId: data.post.id, title: `${data.name} pack`, link: data.post.link, image: data.post.image, categories: data.post.categories, siteModified: data.post.modified, installedAt: Date.now(), kind: 'pack', version: data.version, files: Array.from(new Set([...((store.get('installs')[`pack:${id}`] || {}).files || []), ...written])) } }));
        j.status = 'done'; j.installed = written; j.note = `Up to date — installed ${written.length} file(s)`; emitJob(j);
        cleanupStage(j);
        send('library:changed', {});
      })
      .catch((e) => fail(j, e));
    return j.id;
  });

  // ---- rider loadout (profile.ini) ----
  handle('rider:profiles', () => { watchRiderProfiles(); return profile.listProfiles(profUserDir()); });
  handle('rider:thumbCacheGet', (key) => gearThumbCache.get(key));
  handle('rider:thumbCacheScope', () => gearThumbCache.scope());
  handle('rider:thumbCacheSave', (key, image, sourceId, scope) => gearThumbCache.save(key, image, sourceId, scope));
  handle('rider:thumbCachePrune', () => gearThumbCache.prune((lastScan?.items || []).filter((item) => !item.disabled).map((item) => item.id)));
  handle('rider:createProfile', (name, source, copyGear) => profile.createProfile(profUserDir(), name, source, copyGear !== false));
  handle('rider:activateProfile', (name) => profile.activateProfile(profUserDir(), name));
  handle('rider:deleteProfile', (name) => profile.deleteProfile(profUserDir(), name, (folder) => shell.trashItem(folder)));
  async function installedBikeCategory(bike) {
    if (!gearAssets.validName(bike)) throw new Error('Invalid bike');
    const model = await profile.findBikeDir(modsDir(), bike);
    if (!model && !lastScan.items.some((it) => it.group === 'bikes' && it.name === bike)) throw new Error('That bike is not installed');
    let category = game.classFor(bike);
    if (!category && model) {
      const data = await readChain(await chainOf([{ dir: model }]), bike + '.ini');
      category = data?.buf.toString('latin1').match(/^\s*(?:category|cat)\s*=\s*([^\r\n;]+)/mi)?.[1].trim() || scanner.detectClass(bike);
    }
    return category;
  }
  async function selectSavedBike(name, bike) {
    const category = await installedBikeCategory(bike);
    await profile.activateProfile(profUserDir(), name);
    await game.quickStart(profUserDir(), name, { bike, bikeClass: category });
    if (profile.currentBike(await profile.readProfile(profUserDir(), name)) !== bike) throw new Error('The bike selection could not be saved');
    online?.refresh().catch(() => {}); return true;
  }
  handle('rider:selectBike', selectSavedBike);
  handle('rider:bikes', async (name) => profile.listBikes(modsDir(), await profile.readProfile(profUserDir(), name)));
  handle('rider:loadout', async (name, bike, changes = {}) => {
    const prof = await profile.readProfile(profUserDir(), name);
    const saved = await profile.loadout(modsDir(), prof, bike, stockRiderPkz());
    const lo = await profile.loadout(modsDir(), draftProfile(prof, bike, changes), bike, stockRiderPkz());
    lo.savedCurrent = saved.current;
    const appearances = bikeSwaps.list(bike);
    lo.slots = [...lo.slots, { id: 'bikeAppearance', label: 'Bike appearance' }];
    lo.options.bikeAppearance = appearances.options.map((o) => o.id);
    lo.appearances = appearances.options;
    lo.current.bikeAppearance = changes.bikeAppearance ?? appearances.active;
    lo.savedCurrent.bikeAppearance = appearances.active;
    const nickname = await profile.readNickname(profUserDir());
    lo.identity = { ...profile.riderIdentity(prof, nickname), ...(Object.hasOwn(changes, 'nickname') ? { nickname: changes.nickname } : {}), ...(Object.hasOwn(changes, 'riderNumber') ? { riderNumber: changes.riderNumber } : {}) };
    lo.savedIdentity = profile.riderIdentity(prof, nickname);
    const bikeDir = await profile.findBikeDir(modsDir(), bike);
    const packed = await bike3d.paints({ modsDir: modsDir(), installDir: store.get('settings').gameInstallDir, bike, bikeDir }).catch(() => []);
    lo.options.bikePaint = [...new Set(['', ...lo.options.bikePaint, ...packed])];
    // Synced-only gear is not offered (it lives under My gear > Synced from friends).
    const synced = syncedOnly();
    if (synced.size) lo.options = syncedGear.filterOptions(lo.options, syncedGear.hiddenChoices(synced, lo.current, bike, (kind, model) => syncedGear.modelInstalledElsewhere(modsDir(), synced, kind, model)), lo.current);
    lo.profileActive = (await profile.listProfiles(profUserDir())).last === name;
    lo.selectedInGame = lo.selectedInGame && lo.profileActive;
    return lo;
  });
  // MX Bikes rewrites the profile when it exits, so changes made while it runs would be lost.
  // Queue them instead and write them a few seconds after the game closes.
  handle('rider:apply', async (name, bike, changes = {}) => {
    if (!gearAssets.validName(bike)) throw new Error('Invalid bike');
    profile.validateRiderIdentity(changes);
    if (await profile.isGameRunning()) {
      const models = (store.get('pendingApply') || {})[`${name}|${bike}`]?.models || await pendingModels(name, bike).catch(() => null);
      store.update('pendingApply', (all) => ({ ...(all || {}), [`${name}|${bike}`]: { name, bike, changes, models, at: Date.now() } }));
      watchPendingApply();
      return { queued: true };
    }
    return applyRider(name, bike, changes);
  });
  queueRiderApply = async (name, bike, changes) => {
    const models = (store.get('pendingApply') || {})[`${name}|${bike}`]?.models || await pendingModels(name, bike).catch(() => null);
    store.update('pendingApply', (all) => { const prev = (all || {})[`${name}|${bike}`]; return { ...(all || {}), [`${name}|${bike}`]: { name, bike, changes: { ...(prev?.changes || {}), ...changes }, models, at: Date.now() } }; });
    watchPendingApply();
    online?.syncPaints().catch(() => {});
  };
  // ---- Saved setups (ride profiles): on this PC only, never synced (src/lib/ride-setups.js) ----
  const rideSetups = require('./src/lib/ride-setups');
  handle('setups:list', () => rideSetups.list(store.get('rideSetups')));
  handle('setups:save', (input) => { const next = rideSetups.save(store.get('rideSetups'), input || {}); store.set('rideSetups', next); return next; });
  handle('setups:rename', (id, name) => { const next = rideSetups.rename(store.get('rideSetups'), String(id || ''), name); store.set('rideSetups', next); return next; });
  handle('setups:delete', (id) => { const next = rideSetups.remove(store.get('rideSetups'), String(id || '')); store.set('rideSetups', next); return next; });
  // Apply a setup to the MX Bikes profile that's active now. whenRunning: 'ask' (default: answer
  // { running: true } so CoreMX can ask), 'close' (close MX Bikes, apply once it has closed) or 'queue'
  // (apply when it closes). Missing items are left out and listed.
  handle('setups:apply', async (id, whenRunning = 'ask') => {
    const setup = rideSetups.list(store.get('rideSetups')).find((x) => x.id === id);
    if (!setup) throw new Error('That setup was deleted');
    const running = await profile.isGameRunning();
    if (running && whenRunning !== 'close' && whenRunning !== 'queue') return { running: true };
    const name = (await profile.listProfiles(profUserDir())).last;
    if (!name) throw new Error('No MX Bikes profile found. Start MX Bikes once first.');
    const prof = await profile.readProfile(profUserDir(), name);
    const bikeThere = !!(await profile.findBikeDir(modsDir(), setup.bike)) || (lastScan?.items || []).some((it) => it.group === 'bikes' && !it.disabled && it.name === setup.bike);
    const plan = await rideSetups.resolve(setup, {
      bikeInstalled: (bike) => bike === setup.bike ? bikeThere : true,
      currentBike: profile.currentBike(prof),
      loadoutFor: (bike, changes) => profile.loadout(modsDir(), draftProfile(prof, bike, changes), bike, stockRiderPkz()),
    });
    if (!plan.bike) return { applied: false, missing: plan.missing, profile: name };
    if (running) {
      if (whenRunning === 'close') await require('./src/lib/platform').closeGame().catch(() => {});
      const models = await pendingModels(name, plan.bike).catch(() => null);
      store.update('pendingApply', (all) => ({ ...(all || {}), [`${name}|${plan.bike}`]: { name, bike: plan.bike, changes: plan.changes, models, at: Date.now() } }));
      watchPendingApply();
      return { queued: true, missing: plan.missing, bike: plan.bike, profile: name };
    }
    await applyRider(name, plan.bike, plan.changes);
    send('rider:changed', { active: name });
    return { applied: true, missing: plan.missing, bike: plan.bike, profile: name };
  });
  handle('rider:pendingApply', () => Object.values(store.get('pendingApply') || {}));
  handle('rider:cancelPendingApply', (name, bike) => { store.update('pendingApply', (all) => { const n = { ...(all || {}) }; delete n[`${name}|${bike}`]; return n; }); return true; });
  async function applyRider(name, bike, changes = {}) {
    if (!gearAssets.validName(bike)) throw new Error('Invalid bike');
    const prof = await profile.readProfile(profUserDir(), name), preview = draftProfile(prof, bike, changes);
    const next = await profile.loadout(modsDir(), preview, bike, stockRiderPkz());
    if (changes.tyres && !next.options.tyres.includes(changes.tyres)) throw new Error('That tyre set is not available for this bike. Choose one from its tyre list.');
    if (next.current.suitPaint) await paintCompat.validateRiderPaint({ modsDir: modsDir(), stockPkz: stockRiderPkz(), current: next.current });
    const values = Object.entries(changes).filter(([slot]) => profile.SLOTS.some((s) => s.id === slot)).map(([slot, value]) => { const desc = profile.SLOTS.find((s) => s.id === slot); return [desc.section, desc.key === 'protectionModel' ? next.current.protection || '' : bike, value]; });
    values.push(...profile.validateRiderIdentity(changes));
    // The game uses [info] protection as a fallback for an empty per-bike
    // setting.  Without this, the UI says None while the stock chest remains.
    values.push(['info', 'protection', next.current.protection || '']);
    const category = await installedBikeCategory(bike) || prof.sections.info?.values.class;
    values.push(['tyres', bike, next.current.tyres || '']);
    values.push(...game.bikeSelectionValues(bike, category));
    const previousAppearance = bikeSwaps.list(bike).active;
    if (Object.hasOwn(changes, 'bikeAppearance')) await bikeSwaps.select(bike, changes.bikeAppearance);
    try {
      await profile.writeValues(profUserDir(), name, values);
      await profile.activateProfile(profUserDir(), name);
      if (Object.hasOwn(changes, 'nickname')) await profile.writeNickname(profUserDir(), changes.nickname);
    }
    catch (error) { if (Object.hasOwn(changes, 'bikeAppearance')) await bikeSwaps.select(bike, previousAppearance); throw error; }
    const saved = await profile.readProfile(profUserDir(), name), actual = await profile.loadout(modsDir(), saved, bike, stockRiderPkz());
    const identity = profile.riderIdentity(saved, await profile.readNickname(profUserDir()));
    if (profile.currentBike(saved) !== bike || Object.entries(changes).some(([slot, value]) => (slot === 'bikeAppearance' ? bikeSwaps.list(bike).active : slot === 'nickname' ? identity.nickname : slot === 'riderNumber' ? identity.riderNumber : actual.current[slot] || '') !== (slot === 'riderNumber' ? String(Number(value)) : value))) throw new Error('Saved profile did not match the requested setup. Preview changes were kept.');
    online?.syncPaints().catch(() => {}); return { saved: true };
  }
  let pendingWatch = null;
  function watchPendingApply() {
    if (pendingWatch || !Object.keys(store.get('pendingApply') || {}).length) return;
    let closedAt = 0;
    pendingWatch = setInterval(async () => {
      if (await profile.isGameRunning()) { closedAt = 0; return; }
      // Give the game a moment to finish writing its profile on exit.
      if (!closedAt) { closedAt = Date.now(); return; }
      if (Date.now() - closedAt < 4000) return;
      clearInterval(pendingWatch); pendingWatch = null;
      const queued = Object.values(store.get('pendingApply') || {});
      store.set('pendingApply', {});
      const results = [];
      for (const p of queued) {
        try { await applyRider(p.name, p.bike, await pendingStillValid(p)); results.push({ bike: p.bike, ok: true }); }
        catch (e) { results.push({ bike: p.bike, ok: false, error: e.message }); }
      }
      send('rider:pendingApplied', results);
      send('rider:changed', { active: (await profile.listProfiles(profUserDir()).catch(() => ({}))).last });
    }, 2000);
    pendingWatch.unref?.();
  }
  watchPendingApply();
  handle('bike:model', async (name, bike, paint, texMax = 1024, previewCurrent = {}) => {
    if (typeof bike !== 'string' || /[\\/]|^\.+$/.test(bike)) throw new Error('Invalid bike name');
    if (paint == null) {
      const selected = name || (await profile.listProfiles(profUserDir())).last;
      const lo = selected && await profile.loadout(modsDir(), await profile.readProfile(profUserDir(), selected), bike);
      paint = lo && lo.current.bikePaint || '';
    }
    const active = name || (await profile.listProfiles(profUserDir())).last;
    const selected = active && await profile.loadout(modsDir(), await profile.readProfile(profUserDir(), active), bike, stockRiderPkz());
    const tyre = Object.hasOwn(previewCurrent, 'tyres') ? previewCurrent.tyres : selected?.current.tyres;
    if (tyre && !gearAssets.validName(tyre)) throw new Error('Invalid tyre selection');
    if (tyre && !selected?.options.tyres.includes(tyre)) throw new Error('That tyre set is not available for this bike');
    // Race number on the plates, in the chosen number font (previewed values win over saved ones).
    const font = Object.hasOwn(previewCurrent, 'bikeFont') ? previewCurrent.bikeFont : selected?.current.bikeFont;
    const savedNumber = active ? profile.riderIdentity(await profile.readProfile(profUserDir(), active)).riderNumber : '';
    const number = Object.hasOwn(previewCurrent, 'riderNumber') ? String(previewCurrent.riderNumber ?? '').trim() : savedNumber;
    const plate = font && selected?.options.bikeFont?.includes(font) && /^\d{1,3}$/.test(number) ? { font, number } : null;
    return modelWorkers.build('bike', { modsDir: modsDir(), installDir: store.get('settings').gameInstallDir, bike, tyresOverride: tyre, plate,
      ...bikeSwaps.preview(bike, previewCurrent.bikeAppearance),
      bikeDir: await profile.findBikeDir(modsDir(), bike), paint, texMax: Math.min(1024, Math.max(128, Number(texMax) || 1024)) });
  });
  handle('rider:deleteModel', async (model) => {
    try { await deleteRiderModel(model); }
    finally { await reconcileInstallRecords(); await scan(); send('library:changed', {}); }
    return { ok: true };
  });
  handle('rider:save', async (name, changes) => {
    const prof = await profile.readProfile(profUserDir(), name);
    for (const [bike, slots] of Object.entries(changes)) if (slots.suitPaint) {
      const lo = await profile.loadout(modsDir(), prof, bike);
      await paintCompat.validateRiderPaint({ modsDir: modsDir(), stockPkz: stockRiderPkz(), current: { ...lo.current, ...slots } });
    }
    const result = await profile.saveLoadouts(profUserDir(), name, changes); online?.syncPaints().catch(() => {}); return result;
  });
  handle('rider:deletePaint', async (name, bike, slot, value) => {
    if (await profile.isGameRunning()) throw new Error('Close MX Bikes before deleting a paint');
    const lo = await profile.loadout(modsDir(), await profile.readProfile(profUserDir(), name), bike);
    await riderPaints.remove({ modsDir: modsDir(), current: lo.current, bike, slot, value, trash: (file) => shell.trashItem(file) });
    await reconcileInstallRecords();
    if (lo.current[slot] === value) await profile.saveLoadouts(profUserDir(), name, { [bike]: { [slot]: '' } });
    await scan(); send('library:changed', {}); online?.syncPaints().catch(() => {});
    return { ok: true };
  });
  handle('rider:previewModel', async (model) => {
    if (typeof model !== 'string' || /[\\/]|^\.+$/.test(model)) throw new Error('Invalid rider model');
    const inst = store.get('settings').gameInstallDir;
    return modelWorkers.build('rider', { modsDir: modsDir(), gd: profile.gearDir(modsDir(), model), stockPkz: inst ? path.join(inst, 'rider.pkz') : null, current: { rider: model, helmet: 'default', boots: 'default' }, texMax: 512 });
  });
  // 3D preview of a bike's outfit. `override` previews values without saving them.
  handle('rider:model', async (name, bike, override) => {
    const lo = await profile.loadout(modsDir(), await profile.readProfile(profUserDir(), name), bike, stockRiderPkz());
    const inst = store.get('settings').gameInstallDir;
    return modelWorkers.build('rider', { modsDir: modsDir(), gd: lo.gearDir, stockPkz: inst ? path.join(inst, 'rider.pkz') : null, current: { ...lo.current, ...(override || {}) } });
  });
  // Thumbnail model for one option of one slot: only the gear that slot changes, small textures.
  const SLOT_PARTS = { helmet: ['helmet'], helmetPaint: ['helmet'], gogglesPaint: ['helmet'], suitPaint: ['body'], glovesPaint: ['body'], rider: ['body'], boots: ['boots'], bootsPaint: ['boots'], protection: ['protection'], protectionPaint: ['protection'] };
  handle('rider:thumbModel', async (name, bike, slot, value, previewCurrent = {}) => {
    const only = SLOT_PARTS[slot];
    if (!only) throw new Error('No 3D preview for this slot');
    const lo = await profile.loadout(modsDir(), await profile.readProfile(profUserDir(), name), bike, stockRiderPkz());
    const inst = store.get('settings').gameInstallDir;
    const overrides = Object.fromEntries(Object.entries(previewCurrent).filter(([key, v]) => profile.SLOTS.some((s) => s.id === key) && typeof v === 'string' && v.length < 200 && !/[\\/]|^\.+$/.test(v)));
    const cur = { ...lo.current, ...overrides, [slot]: value };
    if (slot === 'helmet') { cur.helmetPaint = ''; cur.gogglesPaint = ''; }
    if (slot === 'rider') { cur.suitPaint = ''; cur.glovesPaint = ''; }
    if (slot === 'boots') cur.bootsPaint = '';
    if (slot === 'protection') cur.protectionPaint = '';
    return modelWorkers.build('rider', { modsDir: modsDir(), gd: profile.gearDir(modsDir(), cur.rider), stockPkz: inst ? path.join(inst, 'rider.pkz') : null, current: cur, only, texMax: 256 }, true);
  });
  // A full-quality, interactive preview for an option in the Rider picker.
  // It deliberately builds only the relevant gear part (not the entire rider)
  // while still using the draft loadout's paint/model context.
  handle('rider:previewSlot', async (name, bike, slot, value, previewCurrent = {}) => {
    if (!profile.SLOTS.some((s) => s.id === slot) || typeof value !== 'string' || value.length > 200 || /[\\/]|^\.+$/.test(value)) throw new Error('Invalid rider preview');
    const lo = await profile.loadout(modsDir(), await profile.readProfile(profUserDir(), name), bike, stockRiderPkz());
    const overrides = Object.fromEntries(Object.entries(previewCurrent).filter(([key, v]) => profile.SLOTS.some((s) => s.id === key) && typeof v === 'string' && v.length < 200 && !/[\\/]|^\.+$/.test(v)));
    const cur = { ...lo.current, ...overrides, [slot]: value };
    if (slot === 'helmet') { cur.helmetPaint = ''; cur.gogglesPaint = ''; }
    if (slot === 'rider') { cur.suitPaint = ''; cur.glovesPaint = ''; }
    if (slot === 'boots') cur.bootsPaint = '';
    if (slot === 'protection') cur.protectionPaint = '';
    const inst = store.get('settings').gameInstallDir;
    const only = SLOT_PARTS[slot];
    if (!only) throw new Error('No isolated 3D preview for this item');
    return modelWorkers.build('rider', { modsDir: modsDir(), gd: profile.gearDir(modsDir(), cur.rider), stockPkz: inst ? path.join(inst, 'rider.pkz') : null, current: cur, only, texMax: 1024 });
  });
  handle('rider:copyToAll', async (name, fromBike) => {
    const prof = await profile.readProfile(profUserDir(), name);
    const lo = await profile.loadout(modsDir(), prof, fromBike);
    const bikes = (await profile.listBikes(modsDir(), prof)).filter((b) => b.installed && b.id !== fromBike);
    const outfit = {};
    for (const s of profile.SLOTS) if (s.group !== 'Bike' && lo.current[s.id] != null) outfit[s.id] = lo.current[s.id];
    const changes = Object.fromEntries(bikes.map((b) => [b.id, outfit]));
    await profile.saveLoadouts(profUserDir(), name, changes);
    return { count: bikes.length };
  });

  handle('installs:list', () => store.get('installs'));
  handle('installs:editLocation', async (key) => {
    if (bikeSwaps.hasRecord(key)) throw new Error('Manage this model swap under Rider → Bike → Appearance. Its saved originals must stay associated with this bike.');
    const rec = store.get('installs')[key]; if (!rec) throw new Error('Install record not found');
    if (graphicsPackages.isGraphics(rec)) throw new Error('Graphics packages use the game folder. Enable or disable them in Graphics.');
    const opts = recentInstalls.previousOptions(rec);
    const base = installer.KINDS[opts.kind]?.base({ gear: `rider/riders/${opts.riderTarget || 'default_mx'}`, trackType: opts.trackType, customDir: opts.customDir }) || '';
    const files = [];
    for (const rel of rec.files) {
      const abs = path.resolve(modsDir(), rel); if (!insideRoots(abs)) throw new Error('Invalid recorded install path');
      const st = await fsp.stat(abs); if (!st.isFile()) continue;
      files.push({ abs, size: st.size, rel: /\.pnt$/i.test(rel) ? path.posix.basename(rel) : rel.startsWith(base + '/') ? rel.slice(base.length + 1) : rel });
    }
    const inspected = await paintCompat.inspect(files, modsDir(), stockRiderPkz(), opts.kind);
    const j = newJob({ title: rec.title, link: rec.link, relocateKey: key, files, opts, modelWarningAccepted: true, ctx: { modsDir: modsDir(), title: rec.title, categories: rec.categories || [], kindHint: opts.kind, relocate: true, ...inspected } });
    j.plan = installer.plan(files, j.ctx, opts); j.status = 'review'; emitJob(j); return jobView(j);
  });
  handle('installs:moveBikePaints', async (key, bike) => {
    if (await profile.isGameRunning()) throw new Error('Close MX Bikes before moving paints');
    const rec = store.get('installs')[key]; if (!rec) throw new Error('Install record not found');
    const result = await recentInstalls.moveBikePaints({ modsDir: modsDir(), record: rec, bike, installedBikes: installer.listModels(modsDir(), 'bikes') });
    store.update('installs', (all) => Object.fromEntries(Object.entries(all).map(([id, record]) => [id, { ...record, files: record.files.map((rel) => result.changes.get(rel) || rel) }])));
    for (const j of jobs.values()) if (j.installed) j.installed = j.installed.map((rel) => result.changes.get(rel) || rel);
    await scan(); send('library:changed', {}); return { moved: result.moved };
  });
  handle('installs:checkUpdates', async () => {
    const recs = Object.values(store.get('installs')).filter((r) => r.postId);
    const posts = await site.postsByIds(recs.filter((r) => r.postId > 0).map((r) => r.postId));
    return posts.filter((p) => {
      const rec = recs.find((r) => r.postId === p.id);
      return rec && rec.siteModified && new Date(p.modified) > new Date(rec.siteModified);
    }).map((p) => ({ ...p, installedTitle: recs.find((r) => r.postId === p.id).title }));
  });
  handle('installs:uninstall', async (key) => {
    const rec = store.get('installs')[key];
    if (!rec) return;
    const resetJobs = () => { for (const j of jobs.values()) if (j.status === 'done' && (String(j.postId) === key || j.installed?.some((f) => rec.files.includes(f)))) { j.filesDeleted = true; j.installed = []; j.status = 'error'; j.error = null; j.note = 'Installed files removed'; emitJob(j); } };
    if (rec.kind === 'plugin') {
      const result = await uninstallPluginRecord(key);
      if (!result.kept) resetJobs();
      return result;
    }
    if (['animation', 'animationGame'].includes(rec.kind)) {
      if (await profile.isGameRunning()) throw new Error('Close MX Bikes before removing an animation.');
      const kept = [], removed = [];
      for (const rel of rec.files || []) {
        const prefix = rel.startsWith('game:') ? 'game:rider/animations/mx/' : 'rider/animations/';
        const suffix = rel.startsWith('game:rider/animations/mx/') ? rel.slice('game:rider/animations/mx/'.length)
          : rel.startsWith('rider/animations/') ? rel.slice('rider/animations/'.length) : null;
        if (!suffix || !/\.(?:anm|pkz)$/i.test(suffix)) { kept.push(rel); continue; }
        const id = prefix === 'game:rider/animations/mx/' ? `game:${suffix}` : `mods:${suffix}`;
        try {
          const args = [store.get('settings').gameInstallDir, modsDir(), disabledDir(), id];
          const activePath = animationState.filePath(...args, true);
          const disabledPath = animationState.filePath(...args, false);
          await animationState.assertSafe(activePath.root, activePath.file);
          await animationState.assertSafe(disabledPath.root, disabledPath.file);
          const active = activePath.file;
          const file = fs.existsSync(active) ? active : disabledPath.file;
          if (!fs.existsSync(file)) { removed.push(rel); continue; }
          if (!rec.hashes?.[rel] || await pluginFiles.digest(file) !== rec.hashes[rel]) { kept.push(rel); continue; }
          await shell.trashItem(file);
          if (fs.existsSync(active + '.mxbm-bak')) await fsp.rename(active + '.mxbm-bak', active);
          removed.push(rel);
        } catch { kept.push(rel); }
      }
      store.update('installs', (all) => { const next = { ...all }; if (kept.length) next[key] = { ...rec, files: kept }; else delete next[key]; return next; });
      if (!kept.length) resetJobs();
      await scan(); send('library:changed', {});
      return { removed: removed.length, kept: kept.length };
    }
    if (bikeSwaps.hasRecord(key)) { await bikeSwaps.removeRecord(key); for (const rel of rec.files) if (/\.pnt$/i.test(rel) && insideRootsStrict(path.resolve(modsDir(), rel)) && fs.existsSync(path.resolve(modsDir(), rel))) await shell.trashItem(path.resolve(modsDir(), rel)); store.update('installs', (all) => { const n = { ...all }; delete n[key]; return n; }); resetJobs(); send('library:changed', {}); return; }
    if (graphicsPackages.isGraphics(rec)) { await graphicsManager.uninstall(key); resetJobs(); send('library:changed', {}); return; }
    for (const f of rec.files) {
      const abs = recordedPath(f);
      if (f && fs.existsSync(abs) && (insideRootsStrict(abs) || insideGame(abs) || insideUser(abs))) await shell.trashItem(abs);
      // Game files this mod replaced come back (menus, stands, pitboards, translations).
      if (f.startsWith('game:') && insideGame(abs) && !fs.existsSync(abs) && fs.existsSync(abs + '.mxbm-bak')) await fsp.rename(abs + '.mxbm-bak', abs);
    }
    store.update('installs', (all) => { const n = { ...all }; delete n[key]; return n; });
    resetJobs();
    await scan();
    send('library:changed', {});
  });

  handle('game:launch', async (opts = {}) => {
    const env = environment();
    // No launch options: the game's -testing switch makes this build quit after ~4 s (checked
    // Nov 2026), so Ride sets the bike and track in the profile and opens the game normally.
    const args = [];
    if (await profile.isGameRunning()) throw new Error('MX Bikes is already running.');
    if (opts.profile && opts.bike) await selectSavedBike(opts.profile, opts.bike);
    else if (opts.profile) await profile.activateProfile(profUserDir(), opts.profile);
    if (env.gameExe && game.launch(env.gameExe, args)) return true;
    // Fallback: Steam (launch options can be passed via the applaunch URL)
    await shell.openExternal(args.length ? `steam://run/${paths.MXB_APPID}//${encodeURIComponent(args.join(' '))}/` : `steam://rungameid/${paths.MXB_APPID}`);
    return true;
  });
  handle('open:external', (url) => { if (/^https?:\/\//i.test(url)) shell.openExternal(url); });
  handle('open:folder', (which) => {
    const s = store.get('settings');
    const map = { mods: modsDir(), user: s.gameUserDir, install: s.gameInstallDir, disabled: disabledDir() };
    const p = map[which];
    if (p) { fs.mkdirSync(p, { recursive: true }); shell.openPath(p); }
  });
}

// ---------- window ----------
function createWindow() {
  linkInbox.reset();
  const area = screen.getPrimaryDisplay().workAreaSize;
  mainWin = new BrowserWindow({
    show: !process.env.MXB_DEBUG_SHOT,
    width: Math.min(1720, area.width - 24), height: Math.min(1000, area.height - 24), minWidth: 980, minHeight: 640,
    backgroundColor: '#08090b',
    title: 'CoreMX',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: '#cfd3dc', height: 60 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false, webviewTag: true, backgroundThrottling: !process.env.MXB_DEBUG_SHOT },
  });
  // The Ranked tab embeds mxb-ranked.com: lock embedded pages down to that site, no Node, shared login session.
  mainWin.webContents.on('will-attach-webview', (e, prefs, params) => {
    if (!/^https:\/\/(www\.)?mxb-ranked\.com\//.test(params.src || '')) { e.preventDefault(); return; }
    delete prefs.preload;
    prefs.nodeIntegration = false; prefs.contextIsolation = true; prefs.sandbox = true;
    params.partition = 'persist:mxb';
  });
  mainWin.webContents.on('did-attach-webview', (_e, wc) => {
    wc.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) wc.loadURL(url); return { action: 'deny' }; });
  });
  mainWin.webContents.on('did-start-loading', () => linkInbox.reset());
  mainWin.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  mainWin.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file:')) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); } });
  mainWin.loadFile(path.join(__dirname, 'src', 'renderer', 'index.html'));
  // Closing the main window closes the app: shut any hidden helper windows (e.g. the mxb-ranked reader)
  // so they can't keep it running invisibly in the background.
  mainWin.on('closed', () => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.destroy();
    rankedWin = null;
    mainWin = null;
  });
  if (process.env.MXB_DEBUG_SHOT) debugShots();
}

// ---------- background rescan of the mods folder (src/lib/mods-watch.js) ----------
// Mods added, deleted or renamed outside CoreMX (File Explorer, a file manager, another tool) show up by
// themselves. The window is only told when the scan or the install records actually changed.
let modsWatcher = null;
async function backgroundRescan() {
  if (!modsDir() || !fs.existsSync(modsDir())) return;
  const recordsBefore = JSON.stringify(store.get('installs'));
  await reconcileInstallRecords();
  const before = lastScan ? modsWatchLib.scanSignature(lastScan.items) : null;
  await scan();
  const changed = (before !== null && before !== modsWatchLib.scanSignature(lastScan.items)) || recordsBefore !== JSON.stringify(store.get('installs'));
  if (changed) send('library:changed', { background: true });
  recognizeHandInstalled().catch((e) => console.warn('Recognising mods:', e.message));
}
const modsWatchLib = require('./src/lib/mods-watch');
function startModsWatch() {
  modsWatcher = modsWatchLib.createModsWatch({ roots: () => [modsDir(), disabledDir()].filter(Boolean), rescan: backgroundRescan });
  modsWatcher.start();
  // The full rescan when CoreMX starts, in the background once the window has its first scan.
  setTimeout(() => modsWatcher.now(), 10000).unref();
  mainWin?.on('focus', () => modsWatcher.focus());
}

// Dev-only: run scripted steps in the renderer and save screenshots (MXB_DEBUG_SHOT=dir, MXB_DEBUG_STEPS=json file).
async function debugShots() {
  const outDir = process.env.MXB_DEBUG_SHOT;
  const steps = process.env.MXB_DEBUG_STEPS ? JSON.parse(fs.readFileSync(process.env.MXB_DEBUG_STEPS, 'utf8')) : [{ wait: 4000, shot: 'main' }];
  mainWin.webContents.on('console-message', (e) => { const m = e.message || ''; if (/error/i.test(m) || e.level === 'error' || e.level === 3) fs.appendFileSync(path.join(outDir, 'console.log'), m + '\n'); });
  await new Promise((r) => mainWin.webContents.once('did-finish-load', r));
  for (const s of steps) {
    if (s.js) { try { const v = await mainWin.webContents.executeJavaScript(s.js); if (v !== undefined) fs.appendFileSync(path.join(outDir, 'console.log'), `[js] ${JSON.stringify(v).slice(0, 4000)}\n`); } catch (e) { fs.appendFileSync(path.join(outDir, 'console.log'), `[js error] ${e.message}\n`); } }
    if (s.wait) await new Promise((r) => setTimeout(r, s.wait));
    if (s.shot) {
      // rect: crop {x, y, width, height}; width: scale down; jpeg: quality (onboarding pictures).
      let img = await mainWin.webContents.capturePage(s.rect || undefined);
      if (s.width) img = img.resize({ width: s.width, quality: 'best' });
      if (s.jpeg) fs.writeFileSync(path.join(outDir, s.shot + '.jpg'), img.toJPEG(s.jpeg));
      else fs.writeFileSync(path.join(outDir, s.shot + '.png'), img.toPNG());
    }
  }
  if (!process.env.MXB_DEBUG_KEEP) app.quit();
}

// mxbm:// links (see src/lib/deeplink.js): join a server, install a mod from the website, install an OEM pack.
const deeplink = require('./src/lib/deeplink');
const linkInbox = deeplink.createInbox((link) => send('deeplink:open', link));
// A Steam sign-in link goes straight to the sign-in waiting for it; the rest go to the window.
function routeLink(link) {
  if (link && link.type === 'signin') { if (online) online.signInCode(link.state, link.code); return; }
  linkInbox.push(link);
}
routeLink(deeplink.fromArgv(process.argv));
// Page caches (Get Mods pictures in CoreMX's window, pages in its built-in browser) are deleted at
// every start, before anything opens them: nothing installed needs them, and they sit on the drive
// with CoreMX's data (usually C:), which Electron can't move without moving sign-ins too. Only the
// first CoreMX does it (a second one just hands over and quits). Cookies and sign-ins are kept.
function removePageCaches() {
  const data = app.getPath('userData');
  for (const dir of ['Cache', 'Code Cache', 'Partitions/mxb/Cache', 'Partitions/mxb/Code Cache'])
    try { fs.rmSync(path.join(data, dir), { recursive: true, force: true }); } catch {}
}
if (process.env.MXB_DEBUG_SHOT) removePageCaches();
if (!process.env.MXB_DEBUG_SHOT) {
  if (!app.requestSingleInstanceLock()) app.quit();
  else removePageCaches();
  app.on('second-instance', (_e, argv) => {
    const l = deeplink.fromArgv(argv);
    if (!mainWin || mainWin.isDestroyed()) {
      // Window was closed but the app was still running: open a fresh one
      linkInbox.reset();
      routeLink(l);
      if (app.isReady()) createWindow();
      return;
    }
    if (mainWin.isMinimized()) mainWin.restore();
    mainWin.show(); mainWin.focus();
    routeLink(l);
  });
  try {
    if (process.defaultApp) app.setAsDefaultProtocolClient('mxbm', process.execPath, [path.resolve(process.argv[1] || '.')]);
    else app.setAsDefaultProtocolClient('mxbm');
  } catch {}
  // Linux: the AppImage/tar.gz aren't installed, so register mxbm:// with the desktop ourselves,
  // or Sign in with Steam can't hand its code back (see src/lib/linux-protocol.js).
  if (process.platform === 'linux' && !process.defaultApp) require('./src/lib/linux-protocol').register();
}
ipcMain.handle('deeplink:ready', () => linkInbox.ready());

app.whenReady().then(async () => {
  store = new Store(path.join(app.getPath('userData'), 'data.json'), { settings: {}, installs: {}, images: {}, favorites: [], servers: [], recentServers: [], friends: [], apps: [] });
  // CoreMX's own data can't be saved (usually a full drive): say so instead of crashing. It keeps
  // working from memory and saves again as soon as there's room.
  store.onError = (e) => { saveProblem = storeProblem(e); send('app:saveProblem', saveProblem); };
  store.onRecovered = () => { saveProblem = null; send('app:saveProblem', null); };
  thumbs = new Thumbs(path.join(app.getPath('userData'), 'thumbs'), () => Object.values(store.get('images')));
  bikePreviews = new BikePreviewCache(path.join(app.getPath('userData'), 'bike-previews'), { accountId: currentSteamId });
  gearThumbCache = new GearThumbCache(path.join(app.getPath('userData'), 'gear-thumbnails'), { accountId: currentSteamId });
  await thumbs.prune().catch(() => {});
  initSettings();
  updates = appUpdates.create({ updater: require('electron-updater').autoUpdater, packaged: app.isPackaged && !process.env.MXB_DEBUG_SHOT, version: app.getVersion(), notify: (state) => send('app:update', state) });
  setTimeout(() => updates.start(), 2500).unref();
  // Keep looking while the app stays open: quiet, and only a new version shows (as the update dialog).
  setInterval(() => updates.background().catch(() => {}), 5 * 60 * 1000).unref();
  // Repair this manager's previous accessory routing before online sync can use it.
  if (!await profile.isGameRunning()) await repairGearFolders().catch((e) => console.warn('Gear folder repair:', e.message));
  await reconcileInstallRecords();
  setupDownloadsSession();
  protocol.handle('mxb', handleImage);
  registerIpc();
  // Clear this app's scratch downloads before the window can accept new jobs.
  await fsp.rm(appStaging(), { recursive: true, force: true }).catch(() => {});
  if (stagingRoot() !== appStaging()) await fsp.rm(stagingRoot(), { recursive: true, force: true }).catch(() => {});
  createWindow();
  watchServerList();
  startModsWatch();
  online = onlineSvc.create({
    store, appDir: app.isPackaged ? process.resourcesPath : __dirname,
    userDir: () => gameDataDir(), installDir: () => store.get('settings').gameInstallDir,
    isGameRunning: () => profile.isGameRunning(),
    steamId: () => { const s = steam.detect(paths.steamRoot()); return s.found ? s.steamId : null; },
    steamName: () => { const s = steam.detect(paths.steamRoot()); return s.found ? s.name || '' : ''; },
    modsDir: () => modsDir(),
    ...onlineConfig(),
    // The outfit you're riding: your profile's current bike (what the game will put you on).
    // ridingBike: the bike the game says you are riding in a session (your profile keeps gear per
    // bike; its "current bike" may be another one). Otherwise the profile's current bike.
    currentOutfit: async (ridingBike) => {
      const list = await profile.listProfiles(profUserDir());
      if (!list.last) return null;
      const saved = await profile.readProfile(profUserDir(), list.last);
      const bike = ridingBike && gearAssets.validName(ridingBike) ? ridingBike : profile.currentBike(saved);
      // Changes queued while the game runs (Rider tab or the in-game overlay) are shared with
      // other riders straight away, not only once the game has closed and they are written.
      const pending = bike && (store.get('pendingApply') || {})[`${list.last}|${bike}`];
      let prof = saved;
      if (pending) { try { prof = draftProfile(saved, bike, await pendingStillValid(pending)); } catch {} }
      // A purchase from a shop is personal to that account.  Keep those paths
      // out of peer sync even when the file itself is readable locally.
      const protectedPaths = Object.values(store.get('installs'))
        .filter((r) => r.shopKey || /mxbikes-shop|mxb-hub/i.test(String(r.link || '')))
        .flatMap((r) => r.files || []);
      return bike ? { prof, bike, bikeName: bike, protectedPaths, stockPkz: stockRiderPkz(), appearance: bikeSwaps.shared(bike), sourceFor: paintsync.modSources(store.get('installs')), ownLink: paintsync.ownLinks(store.get('installs'), store.get('catalogShas') || {}) } : null;
    },
    resolveServerAddress: async (name) => {
      const matches = [...((await knownServerAddresses()).get(serverNameKey(name)) || [])];
      return matches.length === 1 ? matches[0] : null;
    },
    // Whether your game's server list marks the server you're on as private (needs a password).
    serverPrivate: async (address, name) => serverList.isPrivate(await serverList.read(gameDataDir()), { address, name }) === true,
    // Until this PC has decided on restoring your last gear, its stock outfit isn't shared.
    holdShare: () => gearRestoreHolds(),
    // Your game settings (saved with your account only if you said yes), and when not to save them.
    currentSettings: () => currentGameSettings(),
    holdSettings: () => settingsHolds(),
    // Whether a model a friend's paint needs is installed (bike / helmet / boots / protection).
    haveMod: async (n) => {
      if (n.kind === 'bike') return !!(lastScan && lastScan.items.some((i) => !i.disabled && i.group === 'bikes' && i.name === n.name)) || fs.existsSync(path.join(modsDir(), 'bikes', n.name + '.pkz'));
      const sub = { rider: 'riders', helmet: 'helmets', boots: 'boots', protection: 'protections' }[n.kind];
      if (!sub) return true;
      return gearAssets.hasModel({ modsDir: modsDir(), rider: n.rider || 'default_mx', stockPkz: stockRiderPkz() }, sub, n.name);
    },
    onInstalled: async () => { await scan(); writeSyncedList(); send('library:changed', {}); },
    findGear: (req) => friendGear.find(req),
    gearStatus: (slot, name) => friendGear.status(slot, name),
    gearStillMissing: (slot, name) => friendGear.stillMissing(slot, name),
    onChange: (st) => send('online:status', st),
  });
  online.start();
  watchPluginFiles();
  setTimeout(() => reportCatalog(), 60 * 1000).unref();
  setInterval(() => reportCatalog(), 30 * 60 * 1000).unref();
  setTimeout(checkFrostmod, 8000).unref();
  setTimeout(checkFrostmod, 30000).unref();
  setTimeout(writeUninstallList, 5000).unref();
  setInterval(writeUninstallList, 5 * 60 * 1000).unref();
  setTimeout(() => pruneSyncedGear().catch((e) => console.warn('Synced gear cleanup:', e.message)), 90 * 1000).unref();
  setInterval(() => pruneSyncedGear().catch(() => {}), 3 * 3600 * 1000).unref();
  setInterval(checkFrostmod, 10 * 60 * 1000).unref();
});

// Closing: remove the router port mapping first (at most 3 s), then quit.
app.on('window-all-closed', async () => {
  if (online) await Promise.race([online.stop(), new Promise((r) => setTimeout(r, 3000))]).catch(() => {});
  store && store.flush(); app.quit();
});
app.on('will-quit', () => modelWorkers.dispose());
