const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createModsWatch, scanSignature } = require('../src/lib/mods-watch');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('a burst of file changes runs one rescan after things go quiet; focus checks unless it just did', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mxb-watch-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let fire = null, runs = 0, opened = [];
  const w = createModsWatch({ roots: () => [root, path.join(root, 'missing')], rescan: async () => { runs++; }, quietMs: 40, everyMs: 60000, focusGapMs: 200,
    watch: (dir, opts, cb) => { opened.push([dir, opts.recursive]); fire = cb; return { close() {}, on() {} }; } });
  w.start(); t.after(() => w.stop());
  assert.deepEqual(opened, [[root, true]], 'only folders that exist, watched recursively');
  for (let i = 0; i < 20; i++) fire('change', `file${i}`);
  await wait(120);
  assert.equal(runs, 1);
  w.focus(); await wait(10);
  assert.equal(runs, 1, 'it just checked');
  await wait(220); w.focus(); await wait(10);
  assert.equal(runs, 2);
});

test('the real OS watcher notices a mod added outside CoreMX (Windows and Linux)', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mxb-watch-real-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'tracks', 'motocross'), { recursive: true });
  let runs = 0;
  const w = createModsWatch({ roots: () => [root], rescan: async () => { runs++; }, quietMs: 50, everyMs: 60000 });
  w.start(); t.after(() => w.stop());
  await wait(100);
  await fs.writeFile(path.join(root, 'tracks', 'motocross', 'new_track.pkz'), 'x');
  for (let i = 0; i < 40 && !runs; i++) await wait(50);
  assert.ok(runs >= 1, 'a nested change was seen');
});

test('scan signatures only differ when something installed changed', () => {
  const a = [{ id: 'bikes/a', size: 10, parts: ['bikes/a'] }, { id: 'tracks/b', size: 5, parts: ['x'] }];
  assert.equal(scanSignature(a), scanSignature([...a].reverse()));
  assert.notEqual(scanSignature(a), scanSignature([a[0]]));
  assert.notEqual(scanSignature(a), scanSignature([{ ...a[0], disabled: true }, a[1]]));
});
