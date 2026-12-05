const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const steam = require('./helpers/steam');

async function service(t, args = []) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'coremx-devices-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const fake = await steam.fakeSteam(); t.after(() => fake.close());
  const child = spawn(process.execPath, [path.join(__dirname, '../server/mxbm-server.js'), '--port', '0', '--steamopenid', fake.url, '--data', path.join(root, 'service.json'), ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill(); await new Promise((resolve) => child.once('exit', resolve)); } });
  const port = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('service did not start')), 10000);
    child.stdout.on('data', (chunk) => { const m = chunk.toString().match(/on port (\d+)/); if (m) { clearTimeout(timeout); resolve(m[1]); } });
  });
  const base = `http://127.0.0.1:${port}`;
  const call = async (token, route, body, pc) => {
    const r = await fetch(base + route, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(pc ? { 'x-coremx-pc': pc } : {}) }, body: body && JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
  return { base, call };
}
const ID = '76561198000000300', FRIEND = '76561198000000301';
const idle = { state: { inGame: false } }, inGame = { state: { inGame: true } };
const loadout = (bike) => ({ bike, items: [], equipped: [{ slot: 'helmet', label: 'Helmet', value: bike }] });

test('two PCs: only the active one publishes; launching the game takes over; Use this PC; old apps always publish', async (t) => {
  const { base, call } = await service(t);
  const health = (await call(null, '/v1/health')).data;
  assert.equal(health.version, 33);
  assert.ok(health.features.includes('devices') && health.features.includes('bios'));
  const a = (await steam.signIn(base, ID, { name: 'Rider' })).token, b = (await steam.signIn(base, ID, { name: 'Rider' })).token;
  const f = (await steam.signIn(base, FRIEND, { name: 'Friend' })).token;
  await call(a, '/v1/friends', { ids: [FRIEND] }); await call(f, '/v1/friends', { ids: [ID] });
  const bikeSeen = async () => (await call(f, '/v1/loadouts')).data.loadouts[0]?.bike;

  // The first PC to report becomes active; the second is paused, and the first isn't idle, so it is asked.
  assert.equal((await call(a, '/v1/presence', idle, 'DESK')).data.device.active, true);
  assert.equal((await call(a, '/v1/loadout', loadout('desk-bike'), 'DESK')).data.paused, undefined);
  await call(a, '/v1/device/active', { reason: 'use' }, 'DESK');
  const paused = (await call(b, '/v1/presence', idle, 'LAPTOP')).data;
  assert.equal(paused.paused, true);
  assert.deepEqual(paused.device, { active: false, activeName: 'DESK', otherInUse: true });
  assert.equal((await call(b, '/v1/loadout', loadout('laptop-bike'), 'LAPTOP')).data.paused, true);
  assert.equal(await bikeSeen(), 'desk-bike', 'the paused PC did not publish');

  // Launching MX Bikes on the laptop makes it active; the latest launch wins.
  assert.equal((await call(b, '/v1/presence', inGame, 'LAPTOP')).data.device.active, true);
  await call(b, '/v1/loadout', loadout('laptop-bike'), 'LAPTOP');
  assert.equal(await bikeSeen(), 'laptop-bike');
  assert.equal((await call(a, '/v1/presence', inGame, 'DESK')).data.device.active, true, 'desk launched later: it wins');
  assert.equal((await call(b, '/v1/presence', inGame, 'LAPTOP')).data.paused, true, 'still in game, but not a new launch');

  // Use this PC.
  assert.equal((await call(b, '/v1/device/active', { reason: 'claim' }, 'LAPTOP')).data.device.active, true);
  assert.equal((await call(a, '/v1/loadout', loadout('desk-bike'), 'DESK')).data.paused, true);
  // An app without a PC name (1.0.60 and older) always publishes.
  assert.equal((await call(a, '/v1/loadout', loadout('old-app'))).data.paused, undefined);
  assert.equal(await bikeSeen(), 'old-app');

  // The PC list, then signing out the other PC.
  const account = (await call(b, '/v1/account', undefined, 'LAPTOP')).data;
  assert.deepEqual(account.devices.map((d) => [d.name, d.current, d.active]), [['DESK', false, false], ['LAPTOP', true, true]]);
  const desk = account.devices.find((d) => d.name === 'DESK');
  assert.equal((await call(b, '/v1/devices/signout', { id: account.devices.find((d) => d.current).id }, 'LAPTOP')).status, 400);
  assert.equal((await call(b, '/v1/devices/signout', { id: desk.id }, 'LAPTOP')).status, 200);
  assert.equal((await call(a, '/v1/me')).status, 401, 'the desk is signed out');
  assert.deepEqual((await call(b, '/v1/account', undefined, 'LAPTOP')).data.devices.map((d) => d.name), ['LAPTOP']);
});

test('an idle or closed PC hands over quietly', async (t) => {
  const { base, call } = await service(t, ['--idlehandover', '300']);
  const a = (await steam.signIn(base, ID)).token, b = (await steam.signIn(base, ID)).token;
  await call(a, '/v1/presence', idle, 'DESK');
  await call(a, '/v1/device/active', { reason: 'use' }, 'DESK');
  assert.equal((await call(b, '/v1/presence', idle, 'LAPTOP')).data.paused, true);
  await new Promise((r) => setTimeout(r, 400));
  const now = (await call(b, '/v1/device/active', { reason: 'use' }, 'LAPTOP')).data.device;
  assert.equal(now.active, true, 'the desk was idle, so the laptop took over without asking');
  // A PC whose game is open is never idle.
  await call(b, '/v1/presence', inGame, 'LAPTOP');
  await new Promise((r) => setTimeout(r, 400));
  const desk = (await call(a, '/v1/device/active', { reason: 'use' }, 'DESK')).data.device;
  assert.deepEqual(desk, { active: false, activeName: 'LAPTOP', otherInUse: true });
});

test('sign out: this PC only; the last PC can also delete the account; old Go offline no longer deletes it while another PC is signed in', async (t) => {
  const { base, call } = await service(t);
  const a = (await steam.signIn(base, ID, { name: 'Rider' })).token, b = (await steam.signIn(base, ID, { name: 'Rider' })).token;
  await call(a, '/v1/friends', { ids: [FRIEND] });
  // 1.0.60's Go offline.
  assert.equal((await call(a, '/v1/unregister', {})).status, 200);
  assert.equal((await call(a, '/v1/me')).status, 401);
  assert.equal((await call(b, '/v1/me')).status, 200, 'the other PC stays signed in');
  const c = (await steam.signIn(base, ID, { name: 'Rider' })).token;
  assert.deepEqual((await call(c, '/v1/signout', {}, 'NEW')).data, { ok: true, deleted: false });
  // The last PC, keeping the account: friends stay for the next sign-in.
  assert.deepEqual((await call(b, '/v1/signout', {}, 'LAPTOP')).data, { ok: true, deleted: false });
  const again = (await steam.signIn(base, ID, { name: 'Rider' })).token;
  assert.deepEqual((await call(again, '/v1/friends')).data.friends.map((x) => x.id), [FRIEND], 'friends list kept');
  // The last PC, deleting the account.
  assert.deepEqual((await call(again, '/v1/signout', { deleteAccount: true }, 'LAPTOP')).data, { ok: true, deleted: true });
  const fresh = (await steam.signIn(base, ID, { name: 'Rider' })).token;
  assert.deepEqual((await call(fresh, '/v1/friends')).data.friends, []);
});

test('bios: plain text, up to 200 characters, only mutual friends see them', async (t) => {
  const { base, call } = await service(t);
  const me = (await steam.signIn(base, ID, { name: 'Rider' })).token, f = (await steam.signIn(base, FRIEND, { name: 'Friend' })).token;
  const set = (await call(me, '/v1/bio', { bio: `  Hi\u0000 there‮\n\n\n\nI ride ${'x'.repeat(300)}` })).data.bio;
  assert.equal(set.length, 200);
  assert.ok(set.startsWith('Hi there\n\nI ride'));
  assert.equal((await call(me, '/v1/account')).data.bio, set);
  await call(f, '/v1/friends', { ids: [ID] });
  assert.equal((await call(f, '/v1/friends')).data.friends[0].bio, undefined, 'not added back yet');
  await call(me, '/v1/friends', { ids: [FRIEND] });
  assert.equal((await call(f, '/v1/friends')).data.friends[0].bio, set);
});
