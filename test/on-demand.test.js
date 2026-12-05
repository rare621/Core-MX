const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { looksText } = require('../src/lib/online');

// Synced files are uploaded only when someone needs them. Apps from before (no onDemand / pending
// flags) keep working: they upload everything, and what they list counts as asked for.
async function service(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mxbm-ondemand-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const child = spawn(process.execPath, [path.join(__dirname, '../server/mxbm-server.js'), '--port', '0', '--openregister', 'yes', '--requireverified', 'no', '--oldapps', 'show', '--data', path.join(root, 'service.json')], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => { if (child.exitCode === null) { child.kill(); await new Promise((r) => child.once('exit', r)); } });
  const port = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('service did not start')), 10000);
    child.stdout.on('data', (c) => { const m = c.toString().match(/on port (\d+)/); if (m) { clearTimeout(timeout); resolve(m[1]); } });
  });
  const url = `http://127.0.0.1:${port}`;
  const call = (token) => async (method, route, body, extra = {}) => {
    const res = await fetch(url + route, { method, headers: { 'content-type': 'application/json', ...extra, ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) });
    const data = await res.json(); assert.ok(res.ok, data.error); return data;
  };
  const reg = async (n, name) => { const r = await call()('POST', '/v1/register', { steamId: `765611980000003${n}0`, name }); return { ...r, c: call(r.token), put: (sha, buf) => fetch(`${url}/v1/files/${sha}`, { method: 'PUT', headers: { authorization: `Bearer ${r.token}` }, body: buf }) }; };
  return { reg };
}
const paint = (fill) => { const b = Buffer.alloc(512, fill); b.write('PNT\0', 0, 'latin1'); b.writeUInt32LE(1, 104); return b; };
const item = (buf, slot) => ({ slot, label: slot, value: slot, path: `rider/riders/default_mx/paints/${slot}.pnt`, sha256: crypto.createHash('sha256').update(buf).digest('hex'), size: buf.length });

// v30: nothing is ever uploaded. New apps see every item as not available here (they get it from MXB
// Mods), apps from before v30 see none and are never asked to upload, whatever they send.
test('v30: no app is ever asked to upload, new or old', async (t) => {
  const { reg } = await service(t);
  const owner = await reg(1, 'Owner'), rider = await reg(2, 'Rider'), oldRider = await reg(3, 'OldRider');
  for (const u of [owner, rider, oldRider]) await u.c('POST', '/v1/friends', { ids: [owner.id, rider.id, oldRider.id] });
  const a = paint(1), b = paint(2);
  const loadout = { bike: 'B', items: [item(a, 'suitPaint'), item(b, 'glovesPaint')], equipped: [], unavailable: [{ slot: 'tyres', label: 'Tyres: oem_mx', error: 'Comes with the bike', included: 'bike' }], onDemand: true };
  assert.deepEqual((await owner.c('POST', '/v1/loadout', loadout)).missing, []);
  const health = await owner.c('GET', '/v1/health');
  assert.ok(health.features.includes('links-only') && !health.features.includes('on-demand'));
  const seen = (await rider.c('GET', '/v1/loadouts?pending=1')).loadouts.find((l) => l.id === owner.id);
  assert.deepEqual(seen.items.map((it) => it.available), [false, false]);
  assert.deepEqual(seen.unavailable[0].included, 'bike', 'files that come with the bike stay marked');
  assert.deepEqual((await rider.c('POST', '/v1/want', { shas: [item(a).sha256] })).states, { [item(a).sha256]: 'gone' });
  await owner.c('POST', '/v1/presence', { state: { inGame: false } });
  assert.deepEqual((await owner.c('POST', '/v1/presence', { state: { inGame: false } })).upload, [], 'never told to upload');
  assert.equal((await owner.put(item(a).sha256, a)).status, 410, 'and an upload is refused');
  // Apps from before v30: no items to wait for, and an old owner app is asked for nothing.
  assert.deepEqual((await oldRider.c('GET', '/v1/loadouts')).loadouts.find((l) => l.id === owner.id).items, []);
  const legacy = await reg(4, 'LegacyOwner');
  assert.deepEqual((await legacy.c('POST', '/v1/loadout', { ...loadout, items: [item(paint(3), 'suitPaint')], onDemand: undefined })).missing, []);
});

test('v30: the overlay is told when a rider\'s gear needs them to reinstall it, or is installing', () => {
  const text = looksText([{ id: 'r1', num: 2, bikeId: 'B', name: 'Rare621', equipped: [] }], [], 1, {
    r1: { items: [{ state: 'nolink', value: 'Gloves' }, { state: 'outdated', value: 'Helmet' }, { state: 'page', value: 'Kit' }, { state: 'ready', value: 'Boots' }, { state: 'linkfailed', value: 'Paint' }, { state: 'have', value: 'Mine' }], unavailable: [] },
  });
  assert.deepEqual(text.trim().split('\n').filter((l) => l.startsWith('wait')), [
    'wait\t2\tB\tnolink\tGloves',
    'wait\t2\tB\toutdated\tHelmet',
    'wait\t2\tB\tinstalling\tKit',
    'wait\t2\tB\tinstalling\tBoots',
    'wait\t2\tB\tfailed\tPaint',
  ]);
});

test('the overlay is told why a rider\'s item is not there yet', () => {
  const text = looksText([{ id: 'r1', num: 2, bikeId: 'MX2OEM_2023_Kawasaki_KX250', name: 'Rare621', equipped: [{ slot: 'helmet', value: '2018_astars_sm_10' }] }], [], 1, {
    r1: { items: [{ state: 'uploading', value: '2018_astars_sm_10' }, { state: 'offline', value: 'Black' }, { state: 'have', value: 'Kit' }],
      unavailable: [{ included: 'bike', state: 'unavailable', label: 'Tyres: oem_mx' }, { included: 'bike', state: 'have', label: 'Bike paint: Stock' }, { error: 'This file is tied to your account. Your friend needs their own copy.', state: 'unavailable', label: 'Helmet: Locked' }] },
  });
  assert.deepEqual(text.trim().split('\n').filter((l) => l.startsWith('wait')), [
    'wait\t2\tMX2OEM_2023_Kawasaki_KX250\tuploading\t2018_astars_sm_10',
    'wait\t2\tMX2OEM_2023_Kawasaki_KX250\toffline\tBlack',
    'wait\t2\tMX2OEM_2023_Kawasaki_KX250\tbike\toem_mx',
    'wait\t2\tMX2OEM_2023_Kawasaki_KX250\tpaid\tLocked',
  ]);
});

// Each CoreMX user on a server reports the riders their own game knows; a late joiner's game only knows
// those who came after it. The list shown stays the host's (or the longest-present reporter's).
test('a server rider list does not jump between reports', async (t) => {
  const { reg } = await service(t);
  const host = await reg(5, 'Host'), late = await reg(6, 'Late'), other = await reg(7, 'Other');
  const state = (riders, extra = {}) => ({ state: { inGame: true, inEvent: true, server: 'What!', trackId: 'Echo', riders: riders.map((name) => ({ name })), ...extra } });
  await host.c('POST', '/v1/presence', state(['Uhh_sal', 'bshoener', 'Rare621'], { hosting: true, hostPort: 54210 }));
  await late.c('POST', '/v1/presence', state(['Rare621']));
  const names = async () => (await other.c('GET', '/v1/servers')).servers.find((s) => s.name === 'What!').riders.map((r) => r.name);
  assert.deepEqual(await names(), ['Uhh_sal', 'bshoener', 'Rare621'], 'the host knows everyone');
  await host.c('POST', '/v1/presence', state(['Uhh_sal', 'Rare621'], { hosting: true, hostPort: 54210 }));
  await late.c('POST', '/v1/presence', state(['Rare621']));
  assert.deepEqual(await names(), ['Uhh_sal', 'Rare621'], 'someone left: the host\'s list follows');
  // Not hosted: the reporter on the server longest wins over a later one.
  const a = await reg(8, 'First'), b = await reg(9, 'Second');
  const join = (riders) => ({ state: { inGame: true, inEvent: true, server: 'Public', trackId: 'T', riders: riders.map((name) => ({ name })) } });
  await a.c('POST', '/v1/presence', join(['First', 'X', 'Y']));
  await b.c('POST', '/v1/presence', join(['Second']));
  assert.deepEqual((await other.c('GET', '/v1/servers')).servers.find((s) => s.name === 'Public').riders.map((r) => r.name), ['First', 'X', 'Y']);
});

test('v30: nothing is asked of the service for a missing file', async () => {
  const { requestMissing } = require('../src/lib/paintsync');
  let calls = 0;
  const report = [{ items: [{ sha256: 'c'.repeat(64), state: 'waiting' }] }];
  await requestMissing(async () => { calls++; return { states: {} }; }, report);
  assert.equal(calls, 0);
  assert.equal(report[0].items[0].state, 'waiting');
});

// Riders matched only by name on a server's rider list (no plugin) are left out when their CoreMX shows
// them on another server. v30: a closed CoreMX doesn't matter (gear comes from MXB Mods, not from them).
test('name-matched riders who left are not offered; a closed CoreMX is fine', async (t) => {
  const { reg } = await service(t);
  const reporter = await reg(1, 'Reporter'), gone = await reg(2, 'GoneRider'), away = await reg(3, 'AwayRider'), viewer = await reg(4, 'Viewer');
  const kit = item(paint(9), 'suitPaint');
  for (const u of [gone, away]) await u.c('POST', '/v1/loadout', { bike: 'B', items: [kit], equipped: [], unavailable: [], onDemand: true });
  await away.c('POST', '/v1/presence', { state: { inGame: true, inEvent: true, server: 'Elsewhere', trackId: 'T', riders: [] } });
  await reporter.c('POST', '/v1/presence', { state: { inGame: true, inEvent: true, server: 'Busy', trackId: 'T', riders: [{ name: 'GoneRider' }, { name: 'AwayRider' }, { name: 'Reporter' }] } });
  const names = (await viewer.c('POST', '/v1/server-riders', { server: 'Busy', pending: true })).loadouts.map((l) => l.name);
  assert.ok(!names.includes('AwayRider'), 'their CoreMX shows them on another server');
  assert.ok(names.includes('GoneRider'), 'CoreMX closed: their gear still comes from MXB Mods');
});

// A home-hosted game ends when its host leaves it, even while another player's game (stuck on a
// "connection lost" screen) still reports it.
test('a hosted game leaves the list when its host closes it', async (t) => {
  const { reg } = await service(t);
  const host = await reg(1, 'Host'), stuck = await reg(2, 'Stuck'), viewer = await reg(3, 'Viewer');
  const on = (extra = {}) => ({ state: { inGame: true, inEvent: true, server: 'What!', trackId: 'Echo', riders: [{ name: 'Host' }], ...extra } });
  await host.c('POST', '/v1/presence', on({ hosting: true, hostPort: 54210 }), { 'x-forwarded-for': '203.0.113.9' });
  await stuck.c('POST', '/v1/presence', on());
  const listed = async () => (await viewer.c('GET', '/v1/servers')).servers.some((s) => s.name === 'What!');
  assert.equal(await listed(), true);
  await host.c('POST', '/v1/presence', { state: { inGame: true, inEvent: false } });
  await stuck.c('POST', '/v1/presence', on());
  assert.equal(await listed(), false, 'host closed it: gone, whatever the stuck player reports');
});

// A home-hosted game closed and started again under the same name: a player stuck on the old game's
// "connection lost" screen (an older CoreMX keeps reporting it) doesn't mix into the new game.
test('a restarted hosted game is not mixed with players stuck on the old one', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mxbm-restart-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const child = spawn(process.execPath, [path.join(__dirname, '../server/mxbm-server.js'), '--port', '0', '--openregister', 'yes', '--requireverified', 'no', '--oldapps', 'show', '--data', path.join(root, 'service.json'), '--hostgraceseconds', '0'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill(); await new Promise((r) => child.once('exit', r)); } });
  const port = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('service did not start')), 10000);
    child.stdout.on('data', (c) => { const m = c.toString().match(/on port (\d+)/); if (m) { clearTimeout(timeout); resolve(m[1]); } });
  });
  const call = (token) => async (method, route, body, extra = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, { method, headers: { 'content-type': 'application/json', ...extra, ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) });
    return (await res.json());
  };
  const reg = async (n, name) => { const r = await call()('POST', '/v1/register', { steamId: `7656119800000006${n}`, name }); return call(r.token); };
  const host = await reg(1, 'Host'), stuck = await reg(2, 'Stuck'), viewer = await reg(3, 'Viewer');
  const game = (riders, extra = {}) => ({ state: { inGame: true, inEvent: true, server: 'What!', trackId: 'Echo', riders: riders.map((name) => ({ name })), ...extra } });
  const ip = { 'x-forwarded-for': '203.0.113.9' };
  await host('POST', '/v1/presence', game(['Host', 'Stuck'], { hosting: true, hostPort: 54210 }), ip);
  await stuck('POST', '/v1/presence', game(['Host', 'Stuck'], { serverAddress: '203.0.113.9:54210', serverAddressSource: 'game' }));
  // The host closes the game (stuck stays "in" it) and starts a new one with the same name.
  await host('POST', '/v1/presence', { state: { inGame: true, inEvent: false } }, ip);
  await new Promise((r) => setTimeout(r, 50));
  await host('POST', '/v1/presence', game(['Host', 'NewRider'], { hosting: true, hostPort: 54210 }), ip);
  await stuck('POST', '/v1/presence', game(['Host', 'Stuck'], { serverAddress: '198.51.100.1:61000', serverAddressSource: 'game' }));
  const what = (await viewer('GET', '/v1/servers')).servers.find((s) => s.name === 'What!');
  assert.deepEqual(what.riders.map((r) => r.name), ['Host', 'NewRider'], 'the new game\'s riders');
  assert.equal(what.address, '203.0.113.9:54210', 'not the stuck player\'s old address');
});

// Two servers with the same name (another host, another track) are separate rows, by the server's IP
// as the players' games connected to it; a report without an address stays on its row.
test('servers with the same name are listed separately', async (t) => {
  const { reg } = await service(t);
  const a = await reg(1, 'RiderA'), b = await reg(2, 'RiderB'), c = await reg(3, 'RiderC'), viewer = await reg(4, 'Viewer');
  const at = (address, track, riders, extra = {}) => ({ state: { inGame: true, inEvent: true, server: 'Practice', trackId: track, riders: riders.map((name) => ({ name })), ...(address ? { serverAddress: address, serverAddressSource: 'game' } : {}), ...extra } });
  await a.c('POST', '/v1/presence', at('198.51.100.10:54210', 'Echo', ['RiderA']));
  await b.c('POST', '/v1/presence', at('198.51.100.20:54210', 'Kato', ['RiderB']));
  let rows = (await viewer.c('GET', '/v1/servers')).servers.filter((s) => s.name === 'Practice');
  assert.equal(rows.length, 2, 'two servers named Practice');
  assert.deepEqual(rows.map((r) => r.trackId).sort(), ['Echo', 'Kato']);
  assert.notEqual(rows[0].id, rows[1].id);
  // C's game hasn't read the address: C joins the newest row (Kato) and stays there.
  await c.c('POST', '/v1/presence', at(null, 'Kato', ['RiderB', 'RiderC']));
  await a.c('POST', '/v1/presence', at('198.51.100.10:54210', 'Echo', ['RiderA']));
  await c.c('POST', '/v1/presence', at(null, 'Kato', ['RiderB', 'RiderC']));
  rows = (await viewer.c('GET', '/v1/servers')).servers.filter((s) => s.name === 'Practice');
  assert.equal(rows.length, 2);
  assert.equal(rows.find((r) => r.trackId === 'Kato').reporters, 2, 'C stayed on the Kato server');
  // Riders on a server: the row clicked (its id), not just its name.
  const echo = rows.find((r) => r.trackId === 'Echo'), kato = rows.find((r) => r.trackId === 'Kato');
  for (const u of [a, b, c]) await u.c('POST', '/v1/loadout', { bike: 'B', items: [], equipped: [], unavailable: [] });
  const on = async (row) => (await viewer.c('POST', '/v1/server-riders', { server: 'Practice', id: row.id, pending: true })).loadouts.map((l) => l.name).sort();
  assert.deepEqual(await on(echo), ['RiderA']);
  assert.deepEqual(await on(kato), ['RiderB', 'RiderC']);
  // A name-only row is taken over once someone's game knows the address (no duplicate).
  const d = await reg(5, 'RiderD'), e = await reg(6, 'RiderE');
  await d.c('POST', '/v1/presence', { state: { inGame: true, inEvent: true, server: 'Solo', trackId: 'T', riders: [{ name: 'RiderD' }] } });
  await e.c('POST', '/v1/presence', { state: { inGame: true, inEvent: true, server: 'Solo', trackId: 'T', riders: [{ name: 'RiderD' }, { name: 'RiderE' }], serverAddress: '198.51.100.30:54210', serverAddressSource: 'game' } });
  await d.c('POST', '/v1/presence', { state: { inGame: true, inEvent: true, server: 'Solo', trackId: 'T', riders: [{ name: 'RiderD' }] } });
  const solo = (await viewer.c('GET', '/v1/servers')).servers.filter((s) => s.name === 'Solo');
  assert.equal(solo.length, 1);
  assert.equal(solo[0].reporters, 2);
});

// Servers only reported by apps without the disconnect check (1.0.47 and earlier) stay off the Online
// list: a player stuck on a closed game would keep it there. One current app is enough to list it.
test('servers only older apps report are not listed', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mxbm-oldapps-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const child = spawn(process.execPath, [path.join(__dirname, '../server/mxbm-server.js'), '--port', '0', '--openregister', 'yes', '--requireverified', 'no', '--data', path.join(root, 'service.json')], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill(); await new Promise((r) => child.once('exit', r)); } });
  const port = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('service did not start')), 10000);
    child.stdout.on('data', (c) => { const m = c.toString().match(/on port (\d+)/); if (m) { clearTimeout(timeout); resolve(m[1]); } });
  });
  const call = (token) => async (method, route, body) => (await (await fetch(`http://127.0.0.1:${port}${route}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) })).json());
  const reg = async (n, name) => { const r = await call()('POST', '/v1/register', { steamId: `7656119800000007${n}`, name }); return call(r.token); };
  const old = await reg(1, 'OldApp'), current = await reg(2, 'NewApp'), viewer = await reg(3, 'Viewer');
  const on = (extra = {}) => ({ state: { inGame: true, inEvent: true, server: 'Stuck Server', trackId: 'T', riders: [], ...extra } });
  await old('POST', '/v1/presence', on());
  const listed = async () => (await viewer('GET', '/v1/servers')).servers.some((s) => s.name === 'Stuck Server');
  assert.equal(await listed(), false, 'only an older app reports it');
  await current('POST', '/v1/presence', on({ connCheck: true }));
  assert.equal(await listed(), true, 'a current app is on it');
});

// A rider whose game lists their server as needing a password reports it; the row says private.
test('a server listed as private in a rider game is marked private', async (t) => {
  const { reg } = await service(t);
  const rider = await reg(4, 'PrivRider'), viewer = await reg(5, 'PrivViewer');
  const on = (extra = {}) => ({ state: { inGame: true, inEvent: true, server: 'Locked Up', trackId: 'T', riders: [], connCheck: true, ...extra } });
  const row = async () => (await viewer.c('GET', '/v1/servers')).servers.find((s) => s.name === 'Locked Up');
  await rider.c('POST', '/v1/presence', on());
  assert.equal((await row()).private, undefined);
  await rider.c('POST', '/v1/presence', on({ serverPrivate: true }));
  assert.equal((await row()).private, true);
  assert.ok((await viewer.c('GET', '/v1/health')).features.includes('private-servers'));
});

// A new or reset PC asks for the outfit your CoreMX last shared (v33); a new user has none.
test('your own last outfit is kept for a new PC; nobody else gets it this way', async (t) => {
  const { reg } = await service(t);
  const me = await reg(6, 'Restorer'), fresh = await reg(7, 'Newcomer');
  const a = paint(7);
  await me.c('POST', '/v1/loadout', { bike: 'MX1OEM_2024_KTM', bikeName: 'KTM', items: [item(a, 'suitPaint')], equipped: [{ slot: 'suitPaint', label: 'Kit', value: 'suitPaint', state: 'shared' }], unavailable: [], onDemand: true });
  const mine = (await me.c('GET', '/v1/myloadout')).loadout;
  assert.equal(mine.bike, 'MX1OEM_2024_KTM');
  assert.equal(mine.items.length, 1); assert.equal(mine.items[0].sha256, item(a, 'suitPaint').sha256);
  assert.equal(mine.equipped[0].value, 'suitPaint');
  assert.equal((await fresh.c('GET', '/v1/myloadout')).loadout, null);
  assert.ok((await fresh.c('GET', '/v1/health')).features.includes('my-loadout'));
});

// v34: your game settings, only for you, only after you said yes; a no is remembered for every PC.
test('v34: game settings are kept per user, never for friends, and a no is remembered', async (t) => {
  const { reg } = await service(t);
  const me = await reg(8, 'Settings'), friend = await reg(9, 'Friend');
  for (const u of [me, friend]) await u.c('POST', '/v1/friends', { ids: [me.id, friend.id] });
  assert.ok((await me.c('GET', '/v1/health')).features.includes('my-settings'));
  assert.deepEqual(await me.c('GET', '/v1/mysettings'), { settings: null, off: false, wanted: false });
  // A yes before there's an MX Bikes profile: only the yes is kept.
  await me.c('POST', '/v1/mysettings', { sections: {}, controls: '' });
  assert.deepEqual(await me.c('GET', '/v1/mysettings'), { settings: null, off: false, wanted: true });
  await me.c('POST', '/v1/mysettings', { sections: { aids: { leanhelp: '1', 'bad key!': 'x' }, gfx: { x: '3440' } }, controls: 'CTRL_LEAN C_AXIS 47f219dc-2cb8-4afc-b670-56c637f64a5a 0 1\n' });
  const mine = (await me.c('GET', '/v1/mysettings')).settings;
  assert.deepEqual(mine.sections, { aids: { leanhelp: '1' } });   // only the kept sections and plain keys
  assert.match(mine.controls, /^CTRL_LEAN C_AXIS/);
  assert.equal((await friend.c('GET', '/v1/mysettings')).settings, null);   // a friend gets their own, not yours
  await me.c('POST', '/v1/mysettings', { off: true });
  assert.deepEqual(await me.c('GET', '/v1/mysettings'), { settings: null, off: true, wanted: false });
});
