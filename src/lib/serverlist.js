// Server addresses from the game's own server list. The CoreMX presence plugin copies the list
// MX Bikes downloads for Multiplayer and writes mxbm_servers.txt next to the game profiles:
//   coremx-serverlist 1 <unix ms>
//   <ipv4>:<port>\t<name>[\tprivate]
// "private": the game lists it as needing a password (plugin 2026-12 and later), so joining it from
// CoreMX, which has no password to give, times out; it is joined through MX Bikes' Multiplayer.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const LIST = 'mxbm_servers.txt';
const LIST_TTL = 6 * 3600 * 1000;

function listPath(userDir) { return userDir ? path.join(userDir, LIST) : null; }

function parse(text) {
  const lines = String(text).split(/\r?\n/);
  const head = (lines[0] || '').match(/^coremx-serverlist\s+\d+\s+(\d+)/);
  if (!head) return null;
  const seen = new Set();
  const servers = [];
  for (const l of lines.slice(1)) {
    const m = l.match(/^(\d{1,3}(?:\.\d{1,3}){3}:\d{1,5})\t([^\t]*)(?:\t(.*))?$/);
    if (!m || seen.has(m[1])) continue;
    seen.add(m[1]);
    const flags = String(m[3] || '').split(/\s+/);
    servers.push({ address: m[1], name: m[2].trim() || m[1], ...(flags.includes('private') ? { private: true } : {}) });
  }
  return { at: Number(head[1]), servers };
}

// Whether the game's list marks this server private: by its address, else by a name only one
// listed server has. null when the list doesn't have it (not seen, or several with that name).
function isPrivate(list, { address, name } = {}) {
  if (!list) return null;
  const byAddr = address && list.servers.find((s) => s.address === address);
  if (byAddr) return !!byAddr.private;
  const key = String(name || '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!key) return null;
  const named = list.servers.filter((s) => s.name.replace(/\s+/g, ' ').trim().toLowerCase() === key);
  return named.length === 1 ? !!named[0].private : null;
}

// The latest list, or null when there is none or it is older than 6 hours.
async function read(userDir, now = Date.now()) {
  const file = listPath(userDir);
  if (!file) return null;
  try {
    if ((await fsp.stat(file)).size > 512 * 1024) return null;
    const list = parse(await fsp.readFile(file, 'utf8'));
    if (!list || list.at > now + 60000 || now - list.at >= LIST_TTL) return null;
    return list;
  } catch { return null; }
}

// FrostMod (a game plugin by the maker of MXB App) is never changed or removed by CoreMX: it may
// belong to another tool. CoreMX only tells the player it is there, since both plugins work on the
// game's server list and network, and two such plugins can interfere.
function frostmodInstalled(installDir) {
  if (!installDir) return false;
  try { return fs.statSync(path.join(installDir, 'plugins', 'frostmod.dlo')).isFile(); } catch { return false; }
}

module.exports = { LIST, listPath, parse, read, isPrivate, frostmodInstalled };
