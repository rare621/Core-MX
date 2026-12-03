const { test } = require('node:test');
const assert = require('node:assert/strict');
const setups = require('../src/lib/ride-setups');

// A fake mods folder: what each slot offers given the models chosen, plus the real loadout's habit of
// adding the current value to its options (built-in paints live inside .pkz files).
const disk = {
  bikePaint: ['Red', 'Blue'], tyres: ['', 'mx_soft'], bikeFont: ['', 'default_black'], rider: ['default_mx', 'pro_rider'], protection: ['', 'full', 'neck'],
  helmet: { default_mx: ['default', 'SM10'], pro_rider: ['default', 'SM10', 'Bell'] }, boots: { default_mx: ['default', 'Tech10'], pro_rider: ['default'] },
  suitPaint: { default_mx: ['Kit A'], pro_rider: ['Kit B'] }, glovesPaint: { default_mx: ['Gloves A'], pro_rider: ['Gloves B'] },
  helmetPaint: { SM10: ['Black'], Bell: ['Red'] }, gogglesPaint: { SM10: ['Clear'], Bell: [] }, bootsPaint: { Tech10: ['White'] }, protectionPaint: { full: ['Blue chest'] },
};
function loadoutFor(bike, changes) {
  const rider = changes.rider || 'default_mx';
  const options = {
    bikePaint: disk.bikePaint, tyres: disk.tyres, bikeFont: disk.bikeFont, rider: disk.rider, protection: disk.protection,
    helmet: disk.helmet[rider], boots: disk.boots[rider], suitPaint: disk.suitPaint[rider], glovesPaint: disk.glovesPaint[rider],
    helmetPaint: disk.helmetPaint[changes.helmet] || [], gogglesPaint: disk.gogglesPaint[changes.helmet] || [], bootsPaint: disk.bootsPaint[changes.boots] || [], protectionPaint: disk.protectionPaint[changes.protection] || [],
  };
  for (const [slot, v] of Object.entries(changes)) if (v && options[slot] && !options[slot].includes(v)) options[slot] = [v, ...options[slot]];
  return Promise.resolve({ options });
}
const env = (installed = true) => ({ bikeInstalled: () => installed, currentBike: 'OTHER_BIKE', loadoutFor });

test('saved setups: saved, renamed and deleted on this PC; bad input refused', () => {
  let all = setups.save([], { name: ' Race day ', bike: 'MX1OEM_2024_Honda', values: { helmet: 'SM10', helmetPaint: 'Black' }, nickname: 'Rare', riderNumber: '021' });
  assert.equal(all.length, 1);
  assert.equal(all[0].name, 'Race day');
  assert.equal(all[0].riderNumber, '21');
  const id = all[0].id;
  all = setups.save(all, { id, name: 'Race day', bike: 'MX1OEM_2024_Honda', values: { helmet: 'Bell' } });
  assert.equal(all.length, 1, 'saving over keeps one');
  assert.equal(all[0].values.helmet, 'Bell');
  all = setups.rename(all, id, 'Practice');
  assert.equal(all[0].name, 'Practice');
  assert.throws(() => setups.save(all, { name: '', bike: 'x' }), /name/);
  assert.throws(() => setups.save(all, { name: 'x', bike: '../bikes' }), /bike/);
  assert.throws(() => setups.save(all, { name: 'x', bike: 'b', values: { helmet: 'a/b' } }), /Invalid/);
  assert.deepEqual(setups.remove(all, id), []);
});

test('applying a setup with everything installed changes every slot', async () => {
  const s = setups.make({ name: 'A', bike: 'B1', values: { bikePaint: 'Red', rider: 'pro_rider', helmet: 'Bell', helmetPaint: 'Red', suitPaint: 'Kit B', boots: 'default', protection: 'full', protectionPaint: 'Blue chest' }, nickname: 'Rare', riderNumber: '7' });
  const r = await setups.resolve(s, env());
  assert.deepEqual(r.missing, []);
  assert.equal(r.bike, 'B1');
  assert.deepEqual(r.changes, { bikePaint: 'Red', rider: 'pro_rider', protection: 'full', helmet: 'Bell', boots: 'default', suitPaint: 'Kit B', helmetPaint: 'Red', protectionPaint: 'Blue chest', nickname: 'Rare', riderNumber: '7' });
});

test('missing items are left out and listed; a missing helmet takes its paint along; no bike → the current bike, no livery', async () => {
  const s = setups.make({ name: 'A', bike: 'B1', values: { bikePaint: 'Gold', helmet: 'Arai', helmetPaint: 'Black', boots: 'Tech10', bootsPaint: 'White', glovesPaint: 'Gone' } });
  const r = await setups.resolve(s, env());
  assert.deepEqual(r.missing.map((m) => [m.slot, m.value, m.why]), [
    ['bikePaint', 'Gold', "isn't installed anymore"], ['helmet', 'Arai', "isn't installed anymore"], ['glovesPaint', 'Gone', "isn't installed anymore"], ['helmetPaint', 'Black', 'needs the helmet Arai']]);
  assert.deepEqual(r.changes, { boots: 'Tech10', bootsPaint: 'White' });
  const noBike = await setups.resolve(setups.make({ name: 'A', bike: 'GONE', values: { bikePaint: 'Red', helmet: 'SM10' } }), env(false));
  assert.equal(noBike.bike, 'OTHER_BIKE');
  assert.deepEqual(noBike.missing.map((m) => m.slot), ['bike']);
  assert.deepEqual(noBike.changes, { helmet: 'SM10' });
});
