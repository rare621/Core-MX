const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const lp = require('../src/lib/linux-protocol');

test('desktop entry hands mxbm links to the running CoreMX', () => {
  const body = lp.desktopEntry('/home/rider/Apps/CoreMX-1.0.64-x86_64.AppImage');
  assert.match(body, /^\[Desktop Entry\]\n/);
  assert.match(body, /\nExec="\/home\/rider\/Apps\/CoreMX-1\.0\.64-x86_64\.AppImage" %u\n/);
  assert.match(body, /\nMimeType=x-scheme-handler\/mxbm;\n/);
  assert.match(body, /\nNoDisplay=true\n/);
});

test('Exec quoting escapes spaces, quotes, $ and %', () => {
  assert.strictEqual(lp.quoteExec('/home/a b/Core MX'), '"/home/a b/Core MX"');
  assert.strictEqual(lp.quoteExec('/x/50%/$HOME"q'), '"/x/50%%/\\\\$HOME\\\\"q"');
});

test('applications folder follows XDG_DATA_HOME', () => {
  assert.strictEqual(lp.applicationsDir({ XDG_DATA_HOME: '/data' }), path.join('/data', 'applications'));
  assert.strictEqual(lp.applicationsDir({}), path.join(os.homedir(), '.local', 'share', 'applications'));
  assert.strictEqual(lp.applicationsDir({ XDG_DATA_HOME: 'relative' }), path.join(os.homedir(), '.local', 'share', 'applications'));
});

test('register writes the handler once and sets it as default every start', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmx-apps-'));
  const calls = [];
  const run = async (cmd, args) => { calls.push([cmd, ...args]); return true; };
  const r1 = await lp.register({ exec: '/opt/CoreMX/coremx', dir, run });
  assert.strictEqual(r1.changed, true);
  assert.strictEqual(r1.defaultSet, true);
  assert.ok(fs.readFileSync(path.join(dir, lp.FILE), 'utf8').includes('Exec="/opt/CoreMX/coremx" %u'));
  assert.deepStrictEqual(calls, [['update-desktop-database', dir], ['xdg-mime', 'default', lp.FILE, lp.MIME]]);

  calls.length = 0;
  const r2 = await lp.register({ exec: '/opt/CoreMX/coremx', dir, run });
  assert.strictEqual(r2.changed, false);
  assert.deepStrictEqual(calls, [['xdg-mime', 'default', lp.FILE, lp.MIME]]);

  // moved AppImage: rewritten
  const r3 = await lp.register({ exec: '/home/r/CoreMX.AppImage', dir, run });
  assert.strictEqual(r3.changed, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('register never throws when tools are missing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmx-apps-'));
  const r = await lp.register({ exec: '/x/coremx', dir, run: async () => false });
  assert.strictEqual(r.defaultSet, false);
  fs.rmSync(dir, { recursive: true, force: true });
});
