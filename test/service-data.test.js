const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ID = '76561198000000400';
const good = JSON.stringify({ users: { [ID]: { name: 'Rider', friends: [] } } });
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

const running = [];
async function folder(t, data) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'coremx-data-'));
  // Hooks run in order and a failed one skips the rest: stop every service before removing its folder.
  t.after(async () => { for (const stop of running.splice(0)) await stop(); await fs.rm(root, { recursive: true, force: true, maxRetries: 5 }); });
  const file = path.join(root, 'service.json'), backups = path.join(root, 'service-backups');
  if (data !== undefined) await fs.writeFile(file, data);
  return { file, backups };
}
// Starts the service; resolves once it listens or exits.
async function start(file) {
  const child = spawn(process.execPath, [path.join(__dirname, '../server/mxbm-server.js'), '--port', '0', '--openregister', 'yes', '--requireverified', 'no', '--data', file], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const closed = new Promise((resolve) => child.once('close', resolve));
  const stop = async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await closed; };
  running.push(stop);
  let out = '', err = '';
  child.stderr.on('data', (c) => { err += c; });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('service neither started nor stopped')), 10000);
    child.stdout.on('data', (c) => { out += c; const m = out.match(/on port (\d+)/); if (m) { clearTimeout(timer); resolve(m[1]); } });
    closed.then(() => { clearTimeout(timer); resolve(null); });
  });
  return { port, stop, code: () => child.exitCode, err: () => err };
}
async function until(check) {
  for (let i = 0; i < 100; i++) { const v = await check().catch(() => null); if (v) return v; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error('timed out');
}

test('a damaged data file stops the service and is left as it is', async (t) => {
  for (const bad of [good.slice(0, -10), '', 'null', '[]', '{"users":[]}', '\0\0\0\0']) {
    const { file } = await folder(t, bad);
    const s = await start(file);
    assert.equal(s.port, null, `must not start on ${JSON.stringify(bad)}`);
    assert.equal(s.code(), 1);
    assert.match(s.err(), /can't be read/);
    assert.equal(await fs.readFile(file, 'utf8'), bad);
  }
});

test('a damaged or missing data file names the newest backup; a restored backup starts', async (t) => {
  const { file, backups } = await folder(t, '{"users":');
  await fs.mkdir(backups);
  await fs.writeFile(path.join(backups, 'service-2026-01-01.json'), '{}');
  await fs.writeFile(path.join(backups, 'service-2026-01-02.json'), good);
  assert.match((await start(file)).err(), /service-2026-01-02\.json/);
  await fs.rm(file);
  const missing = await start(file);
  assert.equal(missing.port, null);
  assert.match(missing.err(), /is missing/);
  await assert.rejects(fs.access(file), 'no empty data file is made');
  await fs.copyFile(path.join(backups, 'service-2026-01-02.json'), file);
  assert.ok((await start(file)).port);
});

test('a first start works, saves changes, and makes no empty backup', async (t) => {
  const { file, backups } = await folder(t);
  const s = await start(file);
  assert.ok(s.port);
  const r = await fetch(`http://127.0.0.1:${s.port}/v1/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ steamId: ID, name: 'Rider' }) });
  assert.equal(r.status, 200);
  assert.ok(await until(async () => JSON.parse(await fs.readFile(file, 'utf8')).users[ID]));
  await assert.rejects(fs.access(backups));
  await assert.rejects(fs.access(file + '.tmp'));
});

test('one backup a day, the newest 14 kept, other files left alone', async (t) => {
  const { file, backups } = await folder(t, good);
  await fs.mkdir(backups);
  for (let d = 1; d <= 20; d++) await fs.writeFile(path.join(backups, `service-2026-01-${String(d).padStart(2, '0')}.json`), good);
  await fs.writeFile(path.join(backups, 'service-my-copy.json'), 'mine');
  const s = await start(file), name = `service-${today()}.json`;
  const saved = await until(async () => { const l = await fs.readdir(backups); return l.includes(name) && l.length === 15 && l; });
  assert.ok(saved.includes('service-my-copy.json') && saved.includes('service-2026-01-20.json') && !saved.includes('service-2026-01-07.json'));
  assert.ok(JSON.parse(await fs.readFile(path.join(backups, name), 'utf8')).users[ID]);
  await s.stop();
  await fs.writeFile(path.join(backups, name), 'first of the day');
  const again = await start(file);
  assert.equal((await fetch(`http://127.0.0.1:${again.port}/v1/health`)).status, 200);
  assert.equal(await fs.readFile(path.join(backups, name), 'utf8'), 'first of the day');
});
