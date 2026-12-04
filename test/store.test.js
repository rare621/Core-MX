const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/lib/store');

test('a save that fails (full drive) keeps the data, says so once and saves later', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mxb-store-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'data.json');
  const store = new Store(file, { settings: {} });
  const errors = [];
  let recovered = 0;
  store.onError = (e) => errors.push(e.code);
  store.onRecovered = () => { recovered++; };
  const write = fs.writeFileSync;
  let full = true;
  t.mock.method(fs, 'writeFileSync', (...args) => {
    if (full) { const e = new Error('ENOSPC: no space left on device, write'); e.code = 'ENOSPC'; throw e; }
    return write(...args);
  });
  store.set('settings', { a: 1 });
  assert.equal(store.flush(), false, 'no throw');
  assert.equal(store.flush(), false);
  assert.deepEqual(errors, ['ENOSPC'], 'told once per failure streak');
  assert.equal(store.get('settings').a, 1, 'kept in memory');
  assert.equal(fs.existsSync(file + '.tmp'), false);
  full = false;
  assert.equal(store.flush(), true);
  assert.equal(recovered, 1);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).settings.a, 1);
  clearTimeout(store._retry);
});
