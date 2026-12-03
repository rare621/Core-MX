const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

test('gear in a rider\'s own folder is keyed by the item, not the rider', () => {
  const keys = require('../src/lib/gear-keys');
  assert.deepEqual(keys.keysForFile('rider/riders/default_mx/helmets/TLD SE5.pkz'), ['helmets/tld se5']);
  assert.deepEqual(keys.keysForFile('rider/riders/default_mx/helmets/TLD SE5/paints/Red.pnt'), ['helmetpaints/tld se5/red']);
  assert.deepEqual(keys.keysForFile('rider/riders/default_mx/boots/Fox/c_boots.edf'), ['boots/fox']);
  assert.deepEqual(keys.keysForFile('rider/riders/default_mx/protections/Rope.pkz'), ['protections/rope']);
  assert.deepEqual(keys.keysForFile('rider/riders/default_mx/paints/Kit.pnt'), ['suits/default_mx/kit'], 'kits stay the rider\'s');
  assert.deepEqual(keys.keysForFile('rider/riders/my_rider/body.edf'), ['riders/my_rider'], 'a rider model stays a rider model');
});

test('older install records without a key fall back to the file\'s fingerprint', () => {
  const { ownLinks } = require('../src/lib/paintsync');
  const sha = 'a'.repeat(64);
  const rec = { postId: 9, title: 'SE5', link: 'https://mxb-mods.com/se5/', downloads: { 'https://a.test/se5.zip': ['rider/riders/default_mx/helmets/SE5.pkz'] },
    backgroundDownloads: { 'https://a.test/se5.zip': true }, gearShas: { 'riders/default_mx': 'b'.repeat(64) } };
  assert.equal(ownLinks({ 9: rec }, { 'rider/riders/default_mx/helmets/SE5.pkz': { sha } })('helmets/se5', sha).download, 'https://a.test/se5.zip');
});

test('a friend item that needs a bike or model you do not have waits instead of installing', async (t) => {
  const paintsync = require('../src/lib/paintsync');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'coremx-waits-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const lo = { id: 'z', name: 'zap', bike: 'MX2OEM_2023_Kawasaki_KX250', equipped: [{ slot: 'bikePaint', value: 'Camo' }], unavailable: [],
    items: [{ slot: 'bikePaint', label: 'Camo', value: 'Camo', path: 'bikes/MX2OEM_2023_Kawasaki_KX250/paints/Camo.pnt', sha256: 'c'.repeat(64), size: 10, needs: [{ kind: 'bike', name: 'MX2OEM_2023_Kawasaki_KX250' }], available: false }] };
  const asked = [];
  const report = await paintsync.fetchFriends({ call: async () => ({}), modsDir: root, received: {}, have: async () => false, preloaded: [lo], viaPage: (l, it) => { asked.push(it.value); return { state: 'installing' }; } });
  assert.equal(report[0].items[0].state, 'waitsfor');
  assert.deepEqual(asked, [], 'not installed: it would ask which bike');
  const later = await paintsync.fetchFriends({ call: async () => ({}), modsDir: root, received: {}, have: async () => true, preloaded: [lo], viaPage: (l, it) => { asked.push(it.value); return { state: 'installing' }; } });
  assert.equal(later[0].items[0].state, 'page', 'once the bike is there it installs');
});

test('a friend item whose download needs a browser can be opened there on request', async () => {
  const started = [];
  const fg = require('../src/lib/friend-gear').create({
    site: { post: async () => ({ id: 5, title: 'Redbull SE5', link: 'https://mxb-mods.com/se5/', downloads: [{ url: 'https://www.mediafire.com/file/x/se5.rar/file', label: 'Download' }] }), search: async () => ({ posts: [] }) },
    startJob: (post, dl, who, opts = {}) => { started.push({ url: dl.url, browser: !!opts.browser }); return 'job' + started.length; },
    jobStatus: (id) => (id === 'job1' ? { status: 'error', error: 'This download only works in a browser.' } : { status: 'downloading' }),
    isInstalled: () => false,
  });
  fg.find({ slot: 'helmet', name: 'TLD SE5', source: { postId: 5, link: 'https://mxb-mods.com/se5/', download: 'https://www.mediafire.com/file/x/se5.rar/file' }, exact: true, pageOnly: true });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(started, [{ url: 'https://www.mediafire.com/file/x/se5.rar/file', browser: false }], 'first try: no browser window by itself');
  assert.equal(fg.openInBrowser('helmet', 'TLD SE5'), true);
  assert.deepEqual(started[1], { url: 'https://www.mediafire.com/file/x/se5.rar/file', browser: true }, 'the same download, in a browser');
  assert.equal(fg.status('helmet', 'TLD SE5').state, 'installing');
  assert.equal(fg.openInBrowser('helmet', 'Unknown'), false);
});

test("a friend's bike livery is installed with the bike they use it on", async () => {
  const started = [];
  const fg = require('../src/lib/friend-gear').create({
    site: { post: async () => ({ id: 7, title: 'Camo kit', link: 'https://mxb-mods.com/camo/', downloads: [{ url: 'https://mxb-mods.com/dl/camo.zip', label: 'Download' }] }), search: async () => ({ posts: [] }) },
    startJob: (post, dl, who, opts = {}) => { started.push(opts); return 'job' + started.length; },
    jobStatus: () => ({ status: 'downloading' }), isInstalled: () => false,
  });
  fg.find({ slot: 'bikePaint', name: 'Camo', bike: 'MX2OEM_2023_Kawasaki_KX250', source: { postId: 7, link: 'https://mxb-mods.com/camo/', download: 'https://mxb-mods.com/dl/camo.zip' }, exact: true, pageOnly: true });
  fg.find({ slot: 'helmet', name: 'SE5', bike: 'MX2OEM_2023_Kawasaki_KX250', source: { postId: 8, link: 'https://mxb-mods.com/se5/', download: 'https://mxb-mods.com/dl/camo.zip' }, exact: true, pageOnly: true });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(started[0], { bike: 'MX2OEM_2023_Kawasaki_KX250' });
  assert.equal(started.length === 1 || !started[1].bike, true, 'only liveries carry the bike');
});
