// Ride setups ("Saved setups" in the Rider tab): a bike, its livery and the rider's gear, nickname and
// race number, saved in CoreMX on this PC only. They are never synced between PCs or sent anywhere.
// Applying one writes it into the MX Bikes profile that's active, leaving out anything that has since
// been deleted, disabled or renamed (listed for the rider instead; nothing is downloaded).
const crypto = require('crypto');

const SLOTS = ['bikePaint', 'tyres', 'bikeFont', 'rider', 'helmet', 'helmetPaint', 'gogglesPaint', 'suitPaint', 'protection', 'protectionPaint', 'glovesPaint', 'boots', 'bootsPaint'];
const LABELS = { bike: 'Bike', bikePaint: 'Livery', tyres: 'Tyres', bikeFont: 'Number font', rider: 'Rider model', helmet: 'Helmet', helmetPaint: 'Helmet paint', gogglesPaint: 'Goggles', suitPaint: 'Rider kit', protection: 'Protector', protectionPaint: 'Protector paint', glovesPaint: 'Gloves', boots: 'Boots', bootsPaint: 'Boot paint' };
// Which model a paint belongs to: a missing model takes its paint with it.
const PARENT = { helmetPaint: 'helmet', gogglesPaint: 'helmet', bootsPaint: 'boots', protectionPaint: 'protection', suitPaint: 'rider', glovesPaint: 'rider' };
const MAX = 50;
const okValue = (v) => typeof v === 'string' && v.length <= 200 && !/[\\/\r\n\u0000-\u001f]|^\.+$/.test(v);
const cleanName = (v) => String(v || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60);

// A setup from what the Rider tab shows: { name, bike, values, nickname, riderNumber }.
function make(input, id) {
  const name = cleanName(input && input.name);
  if (!name) throw new Error('Give the setup a name');
  const bike = String(input.bike || '');
  if (!bike || !okValue(bike)) throw new Error('Pick a bike first');
  const values = {};
  for (const slot of SLOTS) {
    const v = input.values && input.values[slot];
    if (v == null) continue;
    if (!okValue(String(v))) throw new Error('Invalid gear selection');
    values[slot] = String(v);
  }
  const nickname = String(input.nickname ?? '').trim();
  const riderNumber = String(input.riderNumber ?? '').trim();
  return {
    id: id || crypto.randomUUID(), name, bike, values,
    ...(nickname && nickname.length <= 40 && !/[=\r\n\x00-\x1f]/.test(nickname) ? { nickname } : {}),
    ...(/^\d{1,3}$/.test(riderNumber) ? { riderNumber: String(Number(riderNumber)) } : {}),
    savedAt: Date.now(),
  };
}

function list(all) { return (Array.isArray(all) ? all : []).filter((s) => s && s.id && s.name).slice(0, MAX); }
function save(all, input) {
  const cur = list(all);
  const existing = input.id ? cur.find((s) => s.id === input.id) : null;
  const next = make(input, existing ? existing.id : null);
  return existing ? cur.map((s) => (s.id === existing.id ? next : s)) : [...cur, next].slice(-MAX);
}
function rename(all, id, name) {
  const n = cleanName(name);
  if (!n) throw new Error('Give the setup a name');
  return list(all).map((s) => (s.id === id ? { ...s, name: n } : s));
}
function remove(all, id) { return list(all).filter((s) => s.id !== id); }

// What applying a setup changes, and what's gone. env:
//   bikeInstalled(bike) -> bool, currentBike -> the bike selected now (used when the saved bike is gone),
//   loadoutFor(bike, changes) -> Promise<{ options }> for a draft of the active profile.
// Options are read in three passes because what a slot offers depends on the models chosen before it
// (paints for a helmet, gear in a rider model's folder). Each pass blanks the slots it doesn't check, so
// a saved value that's missing on disk isn't mistaken for one that's there.
async function resolve(setup, env) {
  const missing = [];
  const want = setup.values || {};
  let bike = setup.bike;
  if (!env.bikeInstalled(bike)) {
    missing.push({ slot: 'bike', label: LABELS.bike, value: bike, why: 'isn\'t installed anymore' });
    bike = env.currentBike;
    if (!bike) return { bike: null, changes: {}, missing };
  }
  const blank = Object.fromEntries(SLOTS.map((s) => [s, '']));
  const changes = {};
  const check = (slot, options) => {
    if (!Object.hasOwn(want, slot)) return;
    const v = want[slot];
    if (!v || (options || []).includes(v)) { changes[slot] = v; return; }
    if (slot === 'bikePaint' && bike !== setup.bike) return; // a livery belongs to the missing bike
    missing.push({ slot, label: LABELS[slot], value: v, why: 'isn\'t installed anymore' });
  };
  const pass1 = (await env.loadoutFor(bike, blank)).options || {};
  if (bike === setup.bike) check('bikePaint', pass1.bikePaint);
  for (const slot of ['tyres', 'bikeFont', 'rider', 'protection']) check(slot, pass1[slot]);
  const rider = changes.rider || '';
  const pass2 = (await env.loadoutFor(bike, { ...blank, rider })).options || {};
  for (const slot of ['helmet', 'boots', 'suitPaint', 'glovesPaint']) {
    if (PARENT[slot] && Object.hasOwn(want, PARENT[slot]) && want[PARENT[slot]] && !Object.hasOwn(changes, PARENT[slot])) { skipWithParent(slot); continue; }
    check(slot, pass2[slot]);
  }
  const pass3 = (await env.loadoutFor(bike, { ...blank, rider, helmet: changes.helmet || '', boots: changes.boots || '', protection: changes.protection || '' })).options || {};
  for (const slot of ['helmetPaint', 'gogglesPaint', 'bootsPaint', 'protectionPaint']) {
    if (Object.hasOwn(want, PARENT[slot]) && want[PARENT[slot]] && !Object.hasOwn(changes, PARENT[slot])) { skipWithParent(slot); continue; }
    check(slot, pass3[slot]);
  }
  function skipWithParent(slot) {
    if (want[slot]) missing.push({ slot, label: LABELS[slot], value: want[slot], why: `needs the ${LABELS[PARENT[slot]].toLowerCase()} ${want[PARENT[slot]]}` });
  }
  if (setup.nickname) changes.nickname = setup.nickname;
  if (setup.riderNumber) changes.riderNumber = setup.riderNumber;
  return { bike, changes, missing };
}

module.exports = { SLOTS, LABELS, make, list, save, rename, remove, resolve };
