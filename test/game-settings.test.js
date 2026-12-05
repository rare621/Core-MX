const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const gs = require('../src/lib/game-settings');

const INI = '[info]\r\nname=Rider\r\n\r\n[input]\r\nrumble=1\r\n\r\n[gfx]\r\nx=3440\r\n\r\n[aids]\r\nleanhelp=1\r\nautoclutch=1\r\n\r\n[view]\r\nfov=108.000000\r\n';
const PAD_A = '47f219dc-2cb8-4afc-b670-56c637f64a5a', PAD_B = '11111111-2222-3333-4444-555555555555';

test('only the kept sections are read; graphics and identity are not', () => {
  const s = gs.pickSections(INI);
  assert.deepEqual(Object.keys(s).sort(), ['aids', 'input', 'view']);
  assert.equal(s.aids.leanhelp, '1');
});

test('merging changes keys in place, adds missing ones and sections, keeps everything else and CRLF', () => {
  const out = gs.mergeSections(INI, { aids: { leanhelp: '0', brakehelp: '1' }, sound: { master_volume: '0.5' }, gfx: { x: '1' } });
  assert.match(out, /\[aids\]\r\nleanhelp=0\r\nautoclutch=1\r\nbrakehelp=1\r\n/);
  assert.match(out, /\[gfx\]\r\nx=3440/);           // graphics never come from the saved copy
  assert.match(out, /\[sound\]\r\nmaster_volume=0\.5\r\n$/);
  assert.match(out, /\[info\]\r\nname=Rider/);
  assert.ok(!/[^\r]\n/.test(out));
});

test('one controller on each side: the saved bindings move to this PC\'s controller ID', () => {
  const saved = `CTRL_LEAN C_AXIS ${PAD_A} 0 1 0.03\nCTRL_REARBRAKE KEY 56 0.0\n`;
  const here = `CTRL_LEAN C_AXIS ${PAD_B} 0 1 0.5\nCTRL_REARBRAKE KEY 57 0.0\nCTRL_NEW KEY 1 0\n`;
  const r = gs.remapControls(saved, here);
  assert.equal(r.kept, 0); assert.equal(r.matched, 1);
  assert.match(r.text, new RegExp(`CTRL_LEAN C_AXIS ${PAD_B} 0 1 0.03`));
  assert.match(r.text, /CTRL_REARBRAKE KEY 56/);   // keyboard bindings come over as saved
  assert.match(r.text, /CTRL_NEW KEY 1 0/);        // controls only this PC has stay
});

test('a controller this PC has not seen keeps what this PC had; apply backs up first and says so', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mxbm-gs-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dir = path.join(root, 'profiles', 'Rider');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'profile.ini'), INI, 'latin1');
  await fs.writeFile(path.join(dir, 'controls.txt'), 'CTRL_LEAN KEY 30 0.5\r\n', 'latin1');
  const saved = { sections: { aids: { leanhelp: '0' } }, controls: `CTRL_LEAN C_AXIS ${PAD_A} 0 1 0.03\nCTRL_CLUTCH KEY 42 0\n` };
  const r = await gs.apply(root, 'Rider', saved);
  assert.deepEqual(r, { kept: 1, controllers: 1, matched: 0 });
  const ctl = await fs.readFile(path.join(dir, 'controls.txt'), 'latin1');
  assert.match(ctl, /CTRL_LEAN KEY 30 0.5/); assert.match(ctl, /CTRL_CLUTCH KEY 42/);
  assert.match(await fs.readFile(path.join(dir, 'profile.ini'), 'latin1'), /leanhelp=0/);
  assert.equal(await fs.readFile(path.join(dir, 'profile.ini.mxbm-settings-backup'), 'latin1'), INI);
  // A second apply keeps the first backup (the settings from before CoreMX changed anything).
  await gs.apply(root, 'Rider', saved);
  assert.equal(await fs.readFile(path.join(dir, 'profile.ini.mxbm-settings-backup'), 'latin1'), INI);
  await assert.rejects(gs.apply(root, '../x', saved));
});

test('summary and hash', () => {
  const s = { sections: gs.pickSections(INI), controls: `CTRL_LEAN C_AXIS ${PAD_A} 0\nCTRL_X KEY 1\n` };
  assert.deepEqual(gs.summary(s), { parts: ['Controls (2 bindings)', 'Controller options', 'Assists', 'Camera'], controllers: 1 });
  assert.equal(gs.hash(s), gs.hash(JSON.parse(JSON.stringify(s))));
  assert.notEqual(gs.hash(s), gs.hash({ ...s, controls: '' }));
});
