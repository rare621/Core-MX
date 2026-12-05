'use strict';
// Your MX Bikes game settings, saved with your CoreMX account (when you said yes) so a new or reset PC
// can put them back: every control binding (controls.txt) and these sections of profile.ini. Graphics,
// network, gear and per-bike choices stay on each PC (other hardware; gear has its own restore).
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

const SECTIONS = ['input', 'aids', 'view', 'ext_view', 'sound', 'misc', 'autochat', 'riding_style'];
const LABELS = { input: 'Controller options', aids: 'Assists', view: 'Camera', ext_view: 'Chase camera', sound: 'Sound', misc: 'Game options', autochat: 'Quick chat', riding_style: 'Riding style' };
const MAX_CONTROLS = 32 * 1024;
const KEY = /^[\w .+-]{1,80}$/;

function eolOf(text) { return /\r\n/.test(text) ? '\r\n' : '\n'; }

// { section: { key: value } } for the sections we keep. Values are kept as written.
function pickSections(ini) {
  const out = {};
  let cur = null;
  for (const line of String(ini || '').split(/\r?\n/)) {
    const h = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (h) { cur = SECTIONS.includes(h[1].trim()) ? h[1].trim() : null; if (cur && !out[cur]) out[cur] = {}; continue; }
    if (!cur) continue;
    const m = line.match(/^([^=;#][^=]*)=(.*)$/);
    if (m && KEY.test(m[1].trim())) out[cur][m[1].trim()] = m[2].slice(0, 300);
  }
  return out;
}

// Writes those keys into a profile.ini: a key that's there is changed in place, a missing one is
// added to its section, a missing section is added at the end. Everything else stays as it was.
function mergeSections(ini, sections) {
  const eol = eolOf(ini);
  const lines = String(ini || '').split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const todo = Object.fromEntries(Object.entries(sections || {}).filter(([s]) => SECTIONS.includes(s)).map(([s, kv]) => [s, { ...kv }]));
  const out = [];
  let cur = null;
  const flush = () => {
    if (!cur || !todo[cur]) return;
    // Missing keys go after the section's last non-empty line.
    let at = out.length;
    while (at > 0 && out[at - 1].trim() === '') at--;
    const add = Object.entries(todo[cur]).map(([k, v]) => `${k}=${v}`);
    out.splice(at, 0, ...add);
    delete todo[cur];
  };
  for (const line of lines) {
    const h = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (h) { flush(); cur = h[1].trim(); out.push(line); continue; }
    const m = cur && todo[cur] && line.match(/^([^=;#][^=]*)=(.*)$/);
    if (m && Object.prototype.hasOwnProperty.call(todo[cur], m[1].trim())) {
      out.push(`${m[1].trim()}=${todo[cur][m[1].trim()]}`);
      delete todo[cur][m[1].trim()];
      continue;
    }
    out.push(line);
  }
  flush();
  for (const [s, kv] of Object.entries(todo)) {
    if (!Object.keys(kv).length) continue;
    if (out.length && out[out.length - 1].trim() !== '') out.push('');
    out.push(`[${s}]`, ...Object.entries(kv).map(([k, v]) => `${k}=${v}`));
  }
  return out.join(eol) + eol;
}

// Controller IDs in controls.txt: lines like "CTRL_LEAN C_AXIS <guid> ...". Keyboard lines ("KEY") have none.
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function parseControls(text) {
  return String(text || '').split(/\r?\n/).filter((l) => l.trim()).map((line) => {
    const f = line.trim().split(/\s+/);
    return { name: f[0], kind: f[1] || '', id: /^C_/.test(f[1] || '') && GUID.test(f[2] || '') ? f[2].toLowerCase() : null, line: line.trim() };
  });
}
const controllerIds = (text) => [...new Set(parseControls(text).map((c) => c.id).filter(Boolean))];

// Your saved bindings on this PC's controls. Windows gives the same controller another ID on another
// PC, so with one controller on each side the saved one becomes this PC's. A binding for a controller
// this PC doesn't have (or can't tell apart) keeps what this PC had. kept: how many did.
function remapControls(saved, current) {
  const from = controllerIds(saved), here = controllerIds(current);
  const map = new Map(from.filter((id) => here.includes(id)).map((id) => [id, id]));
  if (from.length === 1 && here.length === 1 && !map.size) map.set(from[0], here[0]);
  const mine = new Map(parseControls(current).map((c) => [c.name, c.line]));
  let kept = 0;
  const lines = parseControls(saved).map((c) => {
    if (!c.id) return c.line;
    const to = map.get(c.id);
    if (to) return c.line.replace(new RegExp(c.id, 'i'), to);
    kept++;
    return mine.get(c.name) || c.line;
  });
  // Controls this PC has that the saved file doesn't (a newer game version): kept.
  const names = new Set(parseControls(saved).map((c) => c.name));
  for (const [name, line] of mine) if (!names.has(name)) lines.push(line);
  return { text: lines.join(eolOf(current || saved)) + eolOf(current || saved), kept, controllers: from.length, matched: new Set(map.values()).size };
}

function profileDir(userDir, profile) {
  if (!profile || /[\\/]|\.\./.test(profile)) throw new Error('No MX Bikes profile');
  return path.join(userDir, 'profiles', profile);
}

// This PC's settings for the profile, as saved to your account. null when the profile has no files yet.
async function read(userDir, profile) {
  const dir = profileDir(userDir, profile);
  let ini, controls = '';
  try { ini = await fsp.readFile(path.join(dir, 'profile.ini'), 'latin1'); } catch { return null; }
  try { controls = await fsp.readFile(path.join(dir, 'controls.txt'), 'latin1'); } catch {}
  if (controls.length > MAX_CONTROLS) controls = '';
  return { sections: pickSections(ini), controls };
}
// Same settings, same hash (what's uploaded only changes when you change something).
function hash(s) { return crypto.createHash('sha256').update(JSON.stringify([s && s.sections, s && s.controls])).digest('hex'); }

// A short list of what's saved, for the restore window.
function summary(s) {
  const parts = SECTIONS.filter((k) => s && s.sections && s.sections[k] && Object.keys(s.sections[k]).length).map((k) => LABELS[k]);
  const binds = parseControls(s && s.controls).length;
  return { parts: [...(binds ? [`Controls (${binds} bindings)`] : []), ...parts], controllers: controllerIds(s && s.controls).length };
}

// Writes saved settings into this PC's profile. The files as they were are kept next to them
// (profile.ini.mxbm-settings-backup, controls.txt.mxbm-settings-backup) the first time.
async function apply(userDir, profile, saved) {
  const dir = profileDir(userDir, profile);
  const iniFile = path.join(dir, 'profile.ini'), ctlFile = path.join(dir, 'controls.txt');
  const ini = await fsp.readFile(iniFile, 'latin1');
  let current = '';
  try { current = await fsp.readFile(ctlFile, 'latin1'); } catch {}
  const backup = async (file, text) => { try { await fsp.writeFile(file + '.mxbm-settings-backup', text, { encoding: 'latin1', flag: 'wx' }); } catch (e) { if (e.code !== 'EEXIST') throw e; } };
  await backup(iniFile, ini);
  if (current) await backup(ctlFile, current);
  const nextIni = mergeSections(ini, saved.sections || {});
  await fsp.writeFile(iniFile + '.tmp', nextIni, 'latin1'); await fsp.rename(iniFile + '.tmp', iniFile);
  let controls = { kept: 0, controllers: 0, matched: 0 };
  if (saved.controls) {
    controls = remapControls(saved.controls, current);
    await fsp.writeFile(ctlFile + '.tmp', controls.text, 'latin1'); await fsp.rename(ctlFile + '.tmp', ctlFile);
  }
  return { kept: controls.kept, controllers: controls.controllers, matched: controls.matched };
}

// What the service accepts (the service checks it again).
function clean(s) {
  const sections = {};
  for (const sec of SECTIONS) {
    const kv = s && s.sections && s.sections[sec];
    if (!kv || typeof kv !== 'object') continue;
    sections[sec] = {};
    for (const [k, v] of Object.entries(kv).slice(0, 400)) if (KEY.test(k)) sections[sec][k] = String(v).slice(0, 300);
  }
  const controls = typeof (s && s.controls) === 'string' && s.controls.length <= MAX_CONTROLS ? s.controls : '';
  return { sections, controls };
}

module.exports = { SECTIONS, LABELS, pickSections, mergeSections, parseControls, controllerIds, remapControls, read, hash, summary, apply, clean };
