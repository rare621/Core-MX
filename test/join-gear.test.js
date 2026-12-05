// The Online tab's join window waits for the riders' gear (src/renderer/live.js judgeJoinGear).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '../src/renderer/live.js'), 'utf8');
const start = src.indexOf('function judgeJoinGear(');
const body = src.slice(start, src.indexOf('\n}', start) + 2);
const judge = vm.runInNewContext(`${body}; judgeJoinGear`);

test('join window: each item says where it is, and which ones need you', () => {
  const t0 = 1000;
  assert.deepEqual({ ...judge({ since: t0 }, null, t0 + 1000) }, { pending: true, need: null, pct: null, cls: '', text: 'Finding its download…' });
  assert.equal(judge({ since: t0 }, { state: 'searching' }, t0 + 61 * 1000).cls, 'err', 'searching over a minute gives up');
  assert.equal(judge({ since: t0, firstError: 'This download only works in a browser.' }, null, t0).need, 'browser');
  const dl = judge({}, { state: 'installing', jobState: 'downloading', progress: 0.256 }, t0);
  assert.equal(dl.pct, 26); assert.equal(dl.text, 'Downloading 26%'); assert.equal(dl.pending, true);
  assert.equal(judge({}, { state: 'installing', jobState: 'browser' }, t0).need, 'browser-open');
  assert.equal(judge({}, { state: 'installing', jobState: 'review' }, t0).need, 'review');
  assert.equal(judge({}, { state: 'failed', error: 'This download only works in a browser. Click "Open in browser"' }, t0).need, 'browser');
  assert.equal(judge({}, { state: 'failed', error: 'Not in that download' }, t0).cls, 'err');
  assert.equal(judge({}, { state: 'installed' }, t0).text, 'Installed');
});

// The rows: paints and models (helmet, boots...), and a paint waiting for its model. In the gear
// restore a livery waits for its bike too (bikeWaits).
const rowsSrc = src.slice(src.indexOf('const plural2 ='), src.indexOf('// Shows the rows in list and progress'));
const gearWaitRows = vm.runInNewContext(`const prettyBikeId = (x) => x; const needInstalling = (n) => n.kind === 'helmet'; ${body}; ${rowsSrc}; gearWaitRows`);
test('join window and gear restore list models too, and paints that wait for them', () => {
  const report = [{
    id: 'u1', name: 'Zap', bike: 'MX1OEM_2024_KTM', bikeName: 'KTM',
    equipped: [{ slot: 'helmet', value: 'airoh_aviator' }, { slot: 'helmetPaint', value: 'zap_lid' }, { slot: 'boots', value: 'paid_boots' }, { slot: 'bikePaint', value: 'zap_ktm' }],
    items: [
      { slot: 'helmetPaint', label: 'Helmet paint: zap_lid', value: 'zap_lid', state: 'waitsfor', needs: [{ kind: 'helmet', name: 'airoh_aviator' }] },
      { slot: 'bikePaint', label: 'Bike livery: zap_ktm', value: 'zap_ktm', state: 'waitsfor', needs: [{ kind: 'bike', name: 'MX1OEM_2024_KTM' }] },
    ],
    unavailable: [
      { slot: 'helmet', state: 'unavailable', find: { state: 'installing', jobState: 'downloading', progress: 0.5 } },
      { slot: 'boots', state: 'unavailable', error: 'Paid: not shared' },
      { slot: 'tyres', state: 'unavailable', included: 'bike', label: 'Tyres: oem' },
    ],
  }];
  const rows = gearWaitRows(report);
  const by = (slot) => rows.find((r) => r.slot === slot);
  assert.equal(by('helmet').track, true); assert.equal(by('helmet').text, 'Downloading 50%');
  assert.equal(by('helmetPaint').waits, true, 'the paint waits for its helmet');
  assert.equal(by('bikePaint').pending, undefined, 'joining: a livery for a bike you lack is not waited for');
  assert.equal(by('boots').pending, undefined); assert.match(by('boots').text, /Paid/);
  assert.equal(by('tyres').bikeItem, true);
  assert.equal(gearWaitRows(report, [], { bikeWaits: true }).find((r) => r.slot === 'bikePaint').waits, true, 'restore: the livery waits for the bike');
  const later = gearWaitRows(report, rows.map((r) => ({ ...r, since: 5 })));
  assert.equal(later.find((r) => r.slot === 'helmet').since, 5, 'a row keeps its start time across syncs');
});
