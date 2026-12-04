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
