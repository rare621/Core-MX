const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const keys = require('../src/lib/gear-keys');
const friendGear = require('../src/lib/friend-gear');

test('gear keys come from the files an install really wrote', () => {
  assert.deepEqual(keys.keysForFiles([
    'rider/helmets/Bellmoto10-FCR.pkz', 'rider/helmets/BellMoto10-EKS.pkz',
    'rider/helmets/Fox V3/helmet.edf', 'rider/helmets/Fox V3/paints/Team.pnt', 'rider/helmets/Fox V3/goggles/Clear.pnt',
    'rider/riders/default_mx/paints/Kit.pnt', 'rider/riders/default_mx/gloves/G.pnt', 'rider/paints/Old.pnt',
    'rider/boots/Tech10/paints/White.pnt', 'rider/protections/Neck/model.edf',
    'bikes/KX250/paints/Livery.pnt', 'bikes/KX250.pkz', 'tyres/Dunlop.pkz', 'game:plugins/x.dlo', 'tracks/Some Track/track.trk',
  ]), [
    'helmets/bellmoto10-fcr', 'helmets/bellmoto10-eks', 'helmets/fox v3', 'helmetpaints/fox v3/team', 'goggles/fox v3/clear',
    'suits/default_mx/kit', 'gloves/default_mx/g', 'suits/default_mx/old', 'bootpaints/tech10/white', 'protections/neck',
    'bikepaints/kx250/livery', 'bikes/kx250', 'tyres/dunlop',
  ]);
  assert.equal(keys.keyForItem('helmet', 'Bellmoto10-FCR'), 'helmets/bellmoto10-fcr');
  assert.equal(keys.keyForItem('helmetPaint', 'Team', { helmet: 'Fox V3' }), 'helmetpaints/fox v3/team');
  assert.equal(keys.keyForItem('suitPaint', 'Kit', {}), 'suits/default_mx/kit');
  assert.equal(keys.keyForItem('bikePaint', 'Livery', {}, 'KX250'), 'bikepaints/kx250/livery');
  assert.equal(keys.keyForItem('helmetPaint', 'Team', {}), null, 'a paint needs its model');
  assert.deepEqual(keys.trackKeys(['tracks/motocross/2021 - Millville.pkz', 'tracks/supercross/Foo Bar/track.trk', 'tracks/motocross/readme.txt', 'tracks/x.pkz', 'bikes/KX250.pkz']), ['tracks/2021 - millville', 'tracks/foo bar']);
  assert.equal(keys.trackKey('2021 - Millville'), 'tracks/2021 - millville');
  assert.deepEqual(keys.keysForFile('rider/helmets/../x.pkz'), []);
});

test('the service keeps one shared catalog: reports, lookups and installs that turned out wrong', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'coremx-catalog-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const child = spawn(process.execPath, [path.join(__dirname, '../server/mxbm-server.js'), '--port', '0', '--openregister', 'yes', '--requireverified', 'no', '--oldapps', 'show', '--data', path.join(root, 'service.json')], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill(); await new Promise((r) => child.once('exit', r)); } });
  const port = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('service did not start')), 10000);
    child.stdout.on('data', (chunk) => { const m = chunk.toString().match(/on port (\d+)/); if (m) { clearTimeout(timeout); resolve(m[1]); } });
  });
  const call = async (token, route, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${route}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
  const reg = async (id, name) => (await call(null, '/v1/register', { steamId: id, name })).data;
  const a = await reg('76561198000000001', 'A'), b = await reg('76561198000000002', 'B'), c = await reg('76561198000000003', 'C');
  assert.equal((await call(null, '/v1/health')).data.version, 32);
  assert.ok((await call(null, '/v1/health')).data.features.includes('catalog-tracks'));
  const page = { postId: 91257, link: 'https://mxb-mods.com/bell-moto-10s-different-googles/', title: 'Bell Moto 10´S different Googles', download: 'https://www.mediafire.com/file/k/Bell+moto+10.rar/file' };
  assert.equal((await call(a.token, '/v1/catalog/report', { ...page, keys: ['helmets/bellmoto10-fcr', 'helmets/bellmoto10-eks', 'Helmets/UPPER', 'weird/x', 'helmets/../x'] })).data.keys, 2, 'bad keys are dropped');
  assert.equal((await call(a.token, '/v1/catalog/report', { ...page, link: 'https://evil.test/x', keys: ['helmets/x'] })).status, 400, 'only MXB Mods pages');
  assert.equal((await call(null, '/v1/catalog/report', { ...page, keys: ['helmets/x'] })).status, 401);
  let found = (await call(c.token, '/v1/catalog/lookup', { keys: ['helmets/bellmoto10-fcr', 'helmets/none'] })).data.matches;
  assert.deepEqual(Object.keys(found), ['helmets/bellmoto10-fcr']);
  assert.deepEqual(found['helmets/bellmoto10-fcr'][0], { ...page, votes: 1, shas: [], latest: null, background: false });
  await call(a.token, '/v1/catalog/report', { ...page, keys: ['helmets/bellmoto10-fcr'] });
  found = (await call(c.token, '/v1/catalog/lookup', { keys: ['helmets/bellmoto10-fcr'] })).data.matches;
  assert.equal(found['helmets/bellmoto10-fcr'][0].votes, 1, 'the same rider reporting again counts once');
  // A wrong page someone reported: installs that didn't contain the item push it out.
  const wrong = { postId: 5, link: 'https://mxb-mods.com/other/', title: 'Other', download: 'https://a.test/o.zip' };
  await call(b.token, '/v1/catalog/report', { ...wrong, keys: ['helmets/bellmoto10-fcr'] });
  assert.equal((await call(c.token, '/v1/catalog/lookup', { keys: ['helmets/bellmoto10-fcr'] })).data.matches['helmets/bellmoto10-fcr'].length, 2);
  await call(c.token, '/v1/catalog/bad', { key: 'helmets/bellmoto10-fcr', postId: 5 });
  assert.deepEqual((await call(c.token, '/v1/catalog/lookup', { keys: ['helmets/bellmoto10-fcr'] })).data.matches['helmets/bellmoto10-fcr'].map((e) => e.postId), [91257]);
  // v31: tracks, keyed by the track's file name (what the game and server lists call it).
  const trackPage = { postId: 4242, link: 'https://mxb-mods.com/millville/', title: '2021 Millville', download: 'https://mxb-mods.com/dl/millville.zip' };
  await call(a.token, '/v1/catalog/report', { ...trackPage, keys: keys.trackKeys(['tracks/motocross/2021 - Millville.pkz']), background: true });
  found = (await call(c.token, '/v1/catalog/lookup', { keys: [keys.trackKey('2021 - Millville')] })).data.matches;
  assert.equal(found['tracks/2021 - millville'][0].postId, 4242);
  assert.equal(found['tracks/2021 - millville'][0].background, true);
  // Shared items carry the page they were installed from to friends; anything not an MXB Mods page is dropped.
  await call(a.token, '/v1/friends', { ids: [b.id] }); await call(b.token, '/v1/friends', { ids: [a.id] });
  const item = { slot: 'suitPaint', label: 'Kit', value: 'Kit', rider: 'default_mx', path: 'rider/riders/default_mx/paints/Kit.pnt', sha256: 'b'.repeat(64), size: 10, needs: [] };
  await call(a.token, '/v1/loadout', { bike: 'B', items: [{ ...item, source: { postId: 9, link: 'https://mxb-mods.com/kit/', download: 'https://a.test/k.zip' } }, { ...item, slot: 'glovesPaint', path: 'rider/riders/default_mx/gloves/G.pnt', sha256: 'c'.repeat(64), source: { postId: 9, link: 'https://evil.test/' } }], equipped: [], unavailable: [], onDemand: true });
  const shared = (await call(b.token, '/v1/loadouts?pending=1')).data.loadouts[0].items;
  assert.deepEqual(shared[0].source, { postId: 9, title: '', link: 'https://mxb-mods.com/kit/', download: 'https://a.test/k.zip' });
  assert.equal(shared[1].source, undefined);
  // Kept after a restart.
  await new Promise((r) => setTimeout(r, 2600));   // the service writes its data at most 2 s after a change
  child.kill(); await new Promise((r) => child.once('exit', r));
  const saved = JSON.parse(await fs.readFile(path.join(root, 'service.json'), 'utf8'));
  assert.equal(saved.catalog['helmets/bellmoto10-fcr'].length, 2);
});

test('the shared catalog is tried after the owner\'s page and before a name search; a wrong install moves on', async () => {
  const tick = () => new Promise((r) => setTimeout(r, 5));
  const jobs = new Map(), started = [], bad = [], searched = [];
  const posts = {
    91257: { id: 91257, title: 'Bell Moto 10´S different Googles', link: 'https://mxb-mods.com/bell-moto-10s/', downloads: [{ label: 'mediafire', url: 'https://www.mediafire.com/file/k/Bell+moto+10.rar/file' }] },
    5: { id: 5, title: 'Other', link: 'https://mxb-mods.com/other/', downloads: [{ label: 'Get', url: 'https://a.test/o.zip' }] },
  };
  const fg = friendGear.create({
    site: { post: async (id) => posts[id], search: async ({ query }) => { searched.push(query); return { posts: [] }; } },
    startJob: (post, dl) => { const id = 'job' + (jobs.size + 1); jobs.set(id, { status: 'downloading' }); started.push(post.id); return id; },
    jobStatus: (id) => jobs.get(id) || null,
    isInstalled: () => false,
    lookup: async (k) => ({ [k[0]]: [{ postId: 5, link: 'https://mxb-mods.com/other/', download: 'https://a.test/o.zip' }, { postId: 91257, link: 'https://mxb-mods.com/bell-moto-10s/', download: 'https://evil.test/x.exe' }] }),
    reportBad: (key, postId) => bad.push([key, postId]),
  });
  fg.find({ slot: 'helmet', name: 'Bellmoto10-FCR', catalogKey: 'helmets/bellmoto10-fcr' });
  await tick();
  assert.deepEqual(started, [5]);
  assert.equal(fg.status('helmet', 'Bellmoto10-FCR').via, 'catalog');
  jobs.get('job1').status = 'done';
  fg.stillMissing('helmet', 'Bellmoto10-FCR');   // installed, but the helmet isn't there
  await tick();
  assert.deepEqual(bad, [['helmets/bellmoto10-fcr', 5]]);
  assert.deepEqual(started, [5, 91257], 'the next catalog page, with the link from the page itself');
  fg.stillMissing('helmet', 'Bellmoto10-FCR');
  assert.equal(bad.length, 1, 'once per install');
  assert.deepEqual(searched, [], 'no name search while the catalog has options');
});

test('a file that can also come through the service tries pages only, then the service, then the name search', async () => {
  const tick = () => new Promise((r) => setTimeout(r, 5));
  const jobs = new Map(), started = [], searched = [], changes = [];
  const fg = friendGear.create({
    site: { post: async () => null, search: async ({ query }) => { searched.push(query); return { posts: [] }; } },
    startJob: (post) => { started.push(post.id); return 'job'; },
    jobStatus: (id) => jobs.get(id) || null,
    isInstalled: () => false,
    lookup: async () => ({}),
    onChange: (item) => changes.push(item && item.state),
  });
  fg.find({ slot: 'helmet', name: 'Bellmoto10-FCR', catalogKey: 'helmets/bellmoto10-fcr', pageOnly: true });
  await tick();
  assert.equal(fg.status('helmet', 'Bellmoto10-FCR').state, 'nopage');
  assert.deepEqual(searched, [], 'no name search before the service had its turn');
  assert.ok(changes.includes('nopage'), 'says so, so the service is used right away');
  fg.find({ slot: 'helmet', name: 'Bellmoto10-FCR', catalogKey: 'helmets/bellmoto10-fcr' });   // the service failed too
  await tick();
  assert.equal(searched.length, 2);
  assert.equal(fg.status('helmet', 'Bellmoto10-FCR').state, 'nomatch');
});

test('v30: a friend item comes only from its exact MXB Mods download; without one it says why', async (t) => {
  const paintsync = require('../src/lib/paintsync');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'coremx-viapage-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sha = 'a'.repeat(64), routes = [];
  const lo = { id: 'r', name: 'R', bike: 'B', equipped: [{ slot: 'suitPaint', value: 'Kit' }],
    items: [{ slot: 'suitPaint', label: 'Kit', value: 'Kit', rider: 'default_mx', path: 'rider/riders/default_mx/paints/Kit.pnt', sha256: sha, size: 10, needs: [], available: false, source: { postId: 9, link: 'https://mxb-mods.com/kit/' } }], unavailable: [] };
  const call = async (method, route) => { routes.push(route); return {}; };
  const run = async (viaPage) => (await paintsync.fetchFriends({ call, modsDir: root, received: {}, have: async () => true, preloaded: [lo], viaPage }))[0].items[0];
  assert.equal((await run(() => ({ state: 'installing', title: 'Kit page' }))).state, 'page');
  assert.equal((await run(() => null)).state, 'nolink');
  assert.equal((await run(() => ({ state: 'outdated' }))).state, 'outdated');
  const failed = await run(() => ({ state: 'linkfailed', error: 'The page no longer lists that download' }));
  assert.deepEqual([failed.state, failed.error], ['linkfailed', 'The page no longer lists that download']);
  assert.deepEqual(routes, [], 'nothing is asked of the service');
});

test('v30: the shared list says which file a download gives now (by install time)', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'coremx-catalog30-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const child = spawn(process.execPath, [path.join(__dirname, '../server/mxbm-server.js'), '--port', '0', '--openregister', 'yes', '--requireverified', 'no', '--oldapps', 'show', '--data', path.join(root, 'service.json')], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill(); await new Promise((r) => child.once('exit', r)); } });
  const port = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('service did not start')), 10000);
    child.stdout.on('data', (chunk) => { const m = chunk.toString().match(/on port (\d+)/); if (m) { clearTimeout(timeout); resolve(m[1]); } });
  });
  const call = async (token, route, body) => (await (await fetch(`http://127.0.0.1:${port}${route}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) })).json());
  const reg = async (id) => (await (await fetch(`http://127.0.0.1:${port}/v1/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ steamId: id, name: id.slice(-1) }) })).json());
  const a = await reg('76561198000000001'), b = await reg('76561198000000002'), c = await reg('76561198000000003');
  const key = 'helmets/fox_v3', v1 = '1'.repeat(64), v2 = '2'.repeat(64), v0 = '0'.repeat(64);
  const page = { postId: 5, link: 'https://mxb-mods.com/fox-v3/', title: 'Fox V3', download: 'https://a.test/fox.zip', keys: [key], background: true };
  const latest = async () => (await call(b.token, '/v1/catalog/lookup', { keys: [key] })).matches[key][0];
  await call(a.token, '/v1/catalog/report', { ...page, shas: { [key]: v1 }, installedAt: Date.now() - 10 * 86400000 });
  assert.equal((await latest()).latest, v1);
  // The creator updated the file: someone installs it now.
  await call(b.token, '/v1/catalog/report', { ...page, shas: { [key]: v2 }, installedAt: Date.now() });
  let e = await latest();
  assert.deepEqual([e.latest, e.shas], [v2, [v1, v2]]);
  // An install from long ago, reported for the first time, is not the newest.
  await call(c.token, '/v1/catalog/report', { ...page, shas: { [key]: v0 }, installedAt: Date.now() - 100 * 86400000 });
  e = await latest();
  assert.equal(e.latest, v2);
  assert.ok(e.shas.includes(v0));
});

test('v30: your own installs link what you wear only when it is the exact file the download gave', () => {
  const { ownLinks } = require('../src/lib/paintsync');
  const sha = 'a'.repeat(64), changed = 'b'.repeat(64);
  const rec = (extra) => ({ postId: 7, title: 'Fox V3', link: 'https://mxb-mods.com/fox/', downloads: { 'https://a.test/fox.zip': ['rider/helmets/Fox.pkz'] }, backgroundDownloads: { 'https://a.test/fox.zip': true }, gearShas: { 'helmets/fox': sha }, ...extra });
  const link = ownLinks({ 7: rec() });
  assert.deepEqual(link('helmets/fox', sha), { postId: 7, title: 'Fox V3', link: 'https://mxb-mods.com/fox/', download: 'https://a.test/fox.zip', exact: true });
  assert.equal(link('helmets/fox', changed), null, 'changed since the install: not that download\'s file');
  assert.equal(link('helmets/other', sha), null);
  // A download that needed a browser window is still the right link (a friend opens it in the browser),
  // but one that worked in the background is preferred.
  assert.equal(ownLinks({ 7: rec({ backgroundDownloads: {} }) })('helmets/fox', sha).download, 'https://a.test/fox.zip');
  const both = ownLinks({ 6: rec({ postId: 6, downloads: { 'https://b.test/fox.zip': ['rider/helmets/Fox.pkz'] }, backgroundDownloads: {} }), 7: rec() });
  assert.equal(both('helmets/fox', sha).download, 'https://a.test/fox.zip');
  assert.equal(ownLinks({ 7: rec({ shopKey: 'shop:1' }) })('helmets/fox', sha), null, 'shop installs are personal');
  assert.equal(ownLinks({ 7: rec({ link: 'https://elsewhere.test/fox' }) })('helmets/fox', sha), null, 'MXB Mods pages only');
  // Installs from before v30: the fingerprint last read from the installed file.
  const old = rec({ gearShas: undefined });
  assert.equal(ownLinks({ 7: old }, { 'rider/helmets/Fox.pkz': { sha } })('helmets/fox', sha).exact, true);
  assert.equal(ownLinks({ 7: old }, {})('helmets/fox', sha), null);
});

test('v28: the shared list keeps each file\'s fingerprint and whether the download worked in the background', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'coremx-catalog28-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const child = spawn(process.execPath, [path.join(__dirname, '../server/mxbm-server.js'), '--port', '0', '--openregister', 'yes', '--requireverified', 'no', '--oldapps', 'show', '--data', path.join(root, 'service.json')], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill(); await new Promise((r) => child.once('exit', r)); } });
  const port = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('service did not start')), 10000);
    child.stdout.on('data', (chunk) => { const m = chunk.toString().match(/on port (\d+)/); if (m) { clearTimeout(timeout); resolve(m[1]); } });
  });
  const call = async (token, route, body) => (await (await fetch(`http://127.0.0.1:${port}${route}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) })).json());
  const reg = async (id) => (await (await fetch(`http://127.0.0.1:${port}/v1/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ steamId: id, name: id.slice(-1) }) })).json());
  const a = await reg('76561198000000001'), b = await reg('76561198000000002');
  const sha = 'a'.repeat(64);
  const page = { postId: 187091, link: 'https://mxb-mods.com/opo-supply-co-podium-gear-sets-public/', title: 'OPO', download: 'https://www.mediafire.com/file/x/OPOkits.zip/file' };
  await call(a.token, '/v1/catalog/report', { ...page, keys: ['suits/default_mx/opolitpropub'], shas: { 'suits/default_mx/opolitpropub': sha, 'other/x': 'b'.repeat(64) }, background: false });
  let e = (await call(b.token, '/v1/catalog/lookup', { keys: ['suits/default_mx/opolitpropub'] })).matches['suits/default_mx/opolitpropub'][0];
  assert.deepEqual([e.shas, e.background], [[sha], false], 'needed a browser window: not proven to work in the background');
  await call(b.token, '/v1/catalog/report', { ...page, keys: ['suits/default_mx/opolitpropub'], shas: { 'suits/default_mx/opolitpropub': sha }, background: true });
  e = (await call(b.token, '/v1/catalog/lookup', { keys: ['suits/default_mx/opolitpropub'] })).matches['suits/default_mx/opolitpropub'][0];
  assert.deepEqual([e.shas, e.background], [[sha], true]);
  await call(b.token, '/v1/catalog/report', { ...page, keys: ['suits/default_mx/opolitpropub'], shas: { 'suits/default_mx/opolitpropub': 'not-a-hash' }, background: true });
  e = (await call(b.token, '/v1/catalog/lookup', { keys: ['suits/default_mx/opolitpropub'] })).matches['suits/default_mx/opolitpropub'][0];
  assert.deepEqual(e.shas, [sha], 'bad fingerprints are dropped');
});

test('an exact file in the shared list (same fingerprint, installed in the background) comes from MXB Mods; anything else is not fetched', async (t) => {
  const online = require('../src/lib/online');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'coremx-exact-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sha = 'e'.repeat(64), other = 'f'.repeat(64), old = 'd'.repeat(64), newer = '1'.repeat(64);
  const item = (slot, value, s) => ({ slot, label: value, value, rider: 'default_mx', path: `rider/riders/default_mx/${slot === 'glovesPaint' ? 'gloves' : 'paints'}/${value}.pnt`, sha256: s, size: 10, needs: [], available: false });
  const loadout = { id: 'r', name: 'Chase', bike: 'B', num: 917, equipped: [{ slot: 'suitPaint', value: 'OPOlitPROpub' }, { slot: 'glovesPaint', value: 'OPOlitGloves' }], unavailable: [],
    items: [item('suitPaint', 'OPOlitPROpub', sha), item('glovesPaint', 'OPOlitGloves', other), item('helmetPaint', 'Old', old)] };
  loadout.equipped.push({ slot: 'helmet', value: 'H' }, { slot: 'helmetPaint', value: 'Old' });
  loadout.items[2].path = 'rider/helmets/H/paints/Old.pnt';
  const wanted = [], found = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const body = opts && opts.body ? JSON.parse(opts.body) : {};
    if (/want$/.test(url)) { wanted.push(...body.shas); return new Response(JSON.stringify({ states: Object.fromEntries(body.shas.map((s) => [s, 'uploading'])) })); }
    if (/catalog\/lookup$/.test(url)) return new Response(JSON.stringify({ matches: Object.fromEntries(body.keys.map((k) => [k, k === 'suits/default_mx/opolitpropub' ? [{ postId: 187091, link: 'https://mxb-mods.com/opo/', download: 'https://a.test/OPOkits.zip', shas: [sha], background: true }] : k === 'gloves/default_mx/opolitgloves' ? [{ postId: 187091, link: 'https://mxb-mods.com/opo/', download: 'https://a.test/OPOkits.zip', shas: [other], background: false }] : k === 'helmetpaints/h/old' ? [{ postId: 3, link: 'https://mxb-mods.com/h/', download: 'https://a.test/h.zip', shas: [old, newer], latest: newer, background: true }] : []])) }));
    return new Response(JSON.stringify(/health$/.test(url) ? { ok: true, version: 28 } : /server-riders$/.test(url) ? { loadouts: [loadout] } : {}));
  });
  let status = null;
  const client = online.create({
    store: { get: (key) => key === 'online' ? { url: 'https://example.test', token: 't', received: {} } : key === 'friends' ? [] : undefined, set: () => {} },
    appDir: __dirname, userDir: () => null, installDir: () => null, isGameRunning: async () => false, steamId: () => '76561198000000000', steamName: () => 'Me',
    modsDir: () => root, haveMod: async () => true, onChange: () => {},
    findGear: (req) => { found.push(req); status = { state: 'installing' }; }, gearStatus: (slot) => slot === 'suitPaint' ? status : null,
  });
  const report = await client.syncServerRiders('Server', ['r']);
  const kit = report[0].items.find((it) => it.slot === 'suitPaint'), gloves = report[0].items.find((it) => it.slot === 'glovesPaint');
  assert.equal(kit.state, 'page', 'installing from MXB Mods');
  assert.equal(found[0].exact, true);
  assert.equal(found[0].source.download, 'https://a.test/OPOkits.zip');
  assert.deepEqual(wanted, [], 'nothing is asked for through the service');
  // The gloves' download needed a browser window: still the exact file, so it's tried (and the
  // friend's CoreMX says to open it in the browser if it can't fetch it by itself).
  assert.equal(gloves.state, 'linkfailed', 'nothing installing it in this fixture');
  assert.equal(found[1].source.download, 'https://a.test/OPOkits.zip');
  assert.equal(report[0].items.find((it) => it.slot === 'helmetPaint').state, 'outdated', 'that download gives a newer file now');
  assert.equal(found.length, 2, 'the out-of-date one is not installed');
});

test('v30: nobody, not even a mutual friend, can make your CoreMX upload a file', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'coremx-asks-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const child = spawn(process.execPath, [path.join(__dirname, '../server/mxbm-server.js'), '--port', '0', '--openregister', 'yes', '--requireverified', 'no', '--oldapps', 'show', '--data', path.join(root, 'service.json')], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill(); await new Promise((r) => child.once('exit', r)); } });
  const port = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('service did not start')), 10000);
    child.stdout.on('data', (chunk) => { const m = chunk.toString().match(/on port (\d+)/); if (m) { clearTimeout(timeout); resolve(m[1]); } });
  });
  const call = async (token, route, body) => (await (await fetch(`http://127.0.0.1:${port}${route}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) })).json());
  const reg = async (id) => (await (await fetch(`http://127.0.0.1:${port}/v1/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ steamId: id, name: 'R' + id.slice(-1) }) })).json());
  const owner = await reg('76561198000000001'), rider = await reg('76561198000000002');
  const sha = 'c'.repeat(64);
  const loadout = { bike: 'B', items: [{ slot: 'helmet', label: 'Helmet', value: 'H', rider: 'default_mx', path: 'rider/helmets/H.pkz', modelKind: 'helmet', sha256: sha, size: 1000, needs: [] }], equipped: [], unavailable: [], onDemand: true };
  assert.deepEqual((await call(owner.token, '/v1/loadout', loadout)).missing, []);
  await call(rider.token, '/v1/want', { shas: [sha] });   // a rider you rode with earlier, not a friend
  assert.deepEqual((await call(owner.token, '/v1/loadout', loadout)).missing, [], 'not a friend, not on your server: no upload');
  await call(owner.token, '/v1/friends', { ids: [rider.id] }); await call(rider.token, '/v1/friends', { ids: [owner.id] });
  await call(rider.token, '/v1/want', { shas: [sha] });
  assert.deepEqual((await call(owner.token, '/v1/loadout', loadout)).missing, [], 'a mutual friend: still no upload');
});
