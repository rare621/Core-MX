const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { parseAppManifest } = require('../src/lib/paths');

const acf = (fields) => `"AppState"\n{\n\t"appid"\t\t"655500"\n\t"installdir"\t\t"MX Bikes"\n${Object.entries(fields).map(([k, v]) => `\t"${k}"\t\t"${v}"`).join('\n')}\n}\n`;

test('Steam install record: up to date, update waiting, updating, paused', () => {
  // The real record from an up-to-date install: same build, flags 4 (fully installed).
  const ok = parseAppManifest(acf({ StateFlags: 4, buildid: 26980871, TargetBuildID: 26980871, BytesToDownload: 3744784 }));
  assert.equal(ok.needsUpdate, false);
  assert.equal(ok.build, '26980871');
  // Steam flags an update as required (bit 2).
  assert.equal(parseAppManifest(acf({ StateFlags: 6, buildid: 1, TargetBuildID: 2 })).needsUpdate, true);
  // A newer target build without the flag still counts.
  assert.equal(parseAppManifest(acf({ StateFlags: 4, buildid: 1, TargetBuildID: 2 })).needsUpdate, true);
  // TargetBuildID 0 means "no target", not an update.
  assert.equal(parseAppManifest(acf({ StateFlags: 4, buildid: 1, TargetBuildID: 0 })).needsUpdate, false);
  const running = parseAppManifest(acf({ StateFlags: 1030, buildid: 1, TargetBuildID: 2 }));
  assert.equal(running.updating, true);
  assert.equal(parseAppManifest(acf({ StateFlags: 516, buildid: 1, TargetBuildID: 2 })).paused, true);
  assert.equal(parseAppManifest('').needsUpdate, false);
});

test('the update line shows when Steam has an update and stays hidden once dismissed for that update', () => {
  const storage = new Map(), body = [];
  const el = () => ({ id: '', className: '', dataset: {}, innerHTML: '', remove() { const i = body.indexOf(this); if (i >= 0) body.splice(i, 1); } });
  const context = vm.createContext({
    S: { live: { status: null }, friends: [], accounts: {} },
    api: { on: () => {}, invoke: async () => ({}) },
    document: { addEventListener: () => {}, createElement: el, body: { append: (e) => body.push(e) } },
    setInterval: () => {},
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) },
    $: (sel) => body.find((e) => `#${e.id}` === sel) || null, $$: () => [], icon: () => '', esc: String,
    cleanErr: (e) => e.message, timeAgo: () => 'now', onlineTabs: () => '', modal: () => ({ addEventListener() {}, close() {} }),
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/renderer/live.js'), 'utf8'), context);
  context.drawGameUpdateBar({ found: true, build: '1', target: '2', needsUpdate: true });
  assert.equal(body.length, 1);
  assert.match(body[0].innerHTML, /has an update in Steam/);
  context.drawGameUpdateBar({ found: true, build: '2', target: '2', needsUpdate: false });
  assert.equal(body.length, 0, 'gone once the game is updated');
  storage.set('gameUpdateDismissed', '2>3');
  context.drawGameUpdateBar({ found: true, build: '2', target: '3', needsUpdate: true });
  assert.equal(body.length, 0, 'dismissed for this update');
  context.drawGameUpdateBar({ found: true, build: '2', target: '4', needsUpdate: true });
  assert.equal(body.length, 1, 'a newer update shows again');
});
