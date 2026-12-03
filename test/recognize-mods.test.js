const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const gearKeys = require('../src/lib/gear-keys');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
async function harness(t, { matches, installs = {}, received = {} }) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mxb-recognize-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const write = async (rel, body) => { await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true }); await fs.writeFile(path.join(root, rel), body); };
  await write('rider/helmets/sm10.pkz', 'helmet bytes');
  await write('rider/helmets/unknown.pkz', 'nobody has this');
  await write('tracks/motocross/millville.pkz', 'track bytes');
  await write('rider/helmets/mine.pkz', 'installed by coremx');
  const items = ['rider/helmets/sm10.pkz', 'rider/helmets/unknown.pkz', 'tracks/motocross/millville.pkz', 'rider/helmets/mine.pkz'].map((p) => ({ id: p, parts: [p] }));
  const data = { installs: { real: { postId: 9, files: ['rider/helmets/mine.pkz'] }, ...installs }, online: { received }, recognized: {} };
  const lookups = [], sent = [];
  const source = await fs.readFile(path.join(__dirname, '../main.js'), 'utf8');
  const ctx = vm.createContext({
    path, crypto, fsp: fs, gearKeys, console: { log() {}, warn() {} }, setTimeout: (f) => setTimeout(f, 0),
    lastScan: { items }, modsDir: () => root, insideRoots: () => true,
    fileSha256: async (file) => sha(await fs.readFile(file)),
    store: { get: (k) => data[k], set: (k, v) => { data[k] = v; }, update: (k, f) => { data[k] = f(data[k]); } },
    online: { status: () => ({ service: { connected: true } }), serviceHas: async () => true, catalogLookup: async (keys) => { lookups.push(keys); return Object.fromEntries(keys.filter((k) => matches[k]).map((k) => [k, matches[k]])); } },
    site: { postsByIds: async (ids) => ids.map((id) => ({ id, title: `Post ${id}`, modified: '2026-11-01T00:00:00', image: 'https://mxb-mods.com/x.jpg' })) },
    send: (...a) => sent.push(a),
  });
  vm.runInContext(source.slice(source.indexOf('const RECOGNIZE_AGAIN'), source.indexOf('async function reconcileInstallRecords(')), ctx);
  return { run: () => ctx.recognizeHandInstalled(), data, lookups, sent };
}

test('hand-installed gear and tracks are recognised by exact fingerprint; unknown ones are skipped and looked at again only after a day', async (t) => {
  const matches = {
    'helmets/sm10': [{ postId: 5, link: 'https://mxb-mods.com/sm10/', title: 'SM10', download: 'https://dl/sm10.zip', shas: [sha('helmet bytes')], latest: sha('helmet bytes'), votes: 2, background: true }],
    'tracks/millville': [{ postId: 7, link: 'https://mxb-mods.com/millville/', title: 'Millville', download: 'https://dl/mv.zip', shas: [sha('old track'), sha('track bytes')], latest: sha('newer track'), votes: 1, background: true }],
    'helmets/unknown': [{ postId: 8, link: 'https://mxb-mods.com/other/', title: 'Same name, other file', download: 'https://dl/o.zip', shas: [sha('different')], votes: 3 }],
  };
  const h = await harness(t, { matches });
  await h.run();
  assert.deepEqual(h.lookups.flat().sort(), ['helmets/sm10', 'helmets/unknown', 'tracks/millville'], 'only files without a record; names only, no fingerprints sent');
  const found = Object.values(h.data.installs).filter((r) => r.recognized);
  assert.equal(found.length, 2, 'the unknown helmet (same name, other file) is skipped');
  const helmet = found.find((r) => r.postId === 5), track = found.find((r) => r.postId === 7);
  assert.deepEqual([...helmet.files], ['rider/helmets/sm10.pkz']);
  assert.equal(helmet.source, 'https://dl/sm10.zip');
  assert.equal(helmet.siteModified, '2026-11-01T00:00:00', 'the newest file: up to date');
  assert.equal(track.siteModified, '1970-01-01T00:00:00', 'an older file: Updates offers the new version');
  assert.equal(h.sent[0][0], 'library:changed');
  // Again right away: nothing is hashed or looked up again.
  h.lookups.length = 0;
  await h.run();
  assert.equal(h.lookups.length, 0);
  // A day later the unknown one is looked at again (recognised ones now have records).
  for (const r of Object.values(h.data.recognized)) r.checkedAt -= 25 * 3600 * 1000;
  await h.run();
  assert.deepEqual(h.lookups.flat(), ['helmets/unknown']);
});

test('gear synced from friends is never recognised, and recognised installs never report to the catalog', async (t) => {
  const h = await harness(t, { matches: {}, received: { 'rider/helmets/sm10.pkz': { from: 'zap' }, 'rider/helmets/unknown.pkz': { from: 'zap' }, 'tracks/motocross/millville.pkz': {} } });
  await h.run();
  assert.equal(h.lookups.length, 0);
  const source = await fs.readFile(path.join(__dirname, '../main.js'), 'utf8');
  const body = source.slice(source.indexOf('async function catalogReports('), source.indexOf('async function catalogReports(') + 400);
  assert.match(body, /rec\.recognized/);
});
