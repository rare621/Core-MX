// What differs between Windows and Linux. On Linux, MX Bikes (a Windows game) runs through Steam's
// Proton: the game folder is a normal Steam library folder, and its Documents folder is inside the
// game's Proton prefix (steamapps/compatdata/655500/pfx/drive_c/users/steamuser/Documents).
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');

const isWindows = process.platform === 'win32';
const MXB_APPID = '655500';

// Where Steam may be installed on Linux: the usual folders, the Flatpak and the Snap.
function linuxSteamRoots(home = os.homedir()) {
  return [
    path.join(home, '.steam', 'steam'), path.join(home, '.steam', 'root'), path.join(home, '.local', 'share', 'Steam'),
    path.join(home, '.var', 'app', 'com.valvesoftware.Steam', '.local', 'share', 'Steam'),
    path.join(home, '.var', 'app', 'com.valvesoftware.Steam', 'data', 'Steam'),
    path.join(home, 'snap', 'steam', 'common', '.local', 'share', 'Steam'),
  ];
}

// The Documents folder of the game's Proton prefix, in one Steam library.
const protonDocuments = (library) => path.join(library, 'steamapps', 'compatdata', MXB_APPID, 'pfx', 'drive_c', 'users', 'steamuser', 'Documents');

// A Windows path from a game file (global.ini) as a path on this PC. In a Proton prefix, C: is the
// prefix's drive_c and Z: is the Linux root. userDir is the game's "MX Bikes" user folder.
function fromGamePath(value, userDir) {
  const v = String(value || '').trim();
  if (isWindows || !/^[a-z]:[\\/]/i.test(v)) return v;
  const rest = v.slice(3).split(/[\\/]+/).filter(Boolean);
  const drive = v[0].toLowerCase();
  if (drive === 'z') return path.join('/', ...rest);
  const at = String(userDir || '').split(path.sep).lastIndexOf('drive_c');
  if (drive === 'c' && at > 0) return path.join(userDir.split(path.sep).slice(0, at + 1).join(path.sep) || '/', ...rest);
  return '';
}

// Linux folders are case-sensitive, Windows ones (and the game under Proton) are not. Before writing
// "Plugins/x.dlo" into a game folder that has "plugins", use the folder that is already there, so
// the game never sees two folders whose names differ only in case. Returns the relative path to use.
function matchCase(root, rel) {
  if (isWindows) return rel;
  const out = [];
  let dir = root;
  for (const seg of String(rel).split('/').filter(Boolean)) {
    let name = seg;
    try {
      if (!fs.existsSync(path.join(dir, seg))) {
        const hit = fs.readdirSync(dir).find((n) => n.toLowerCase() === seg.toLowerCase());
        if (hit) name = hit;
      }
    } catch {}
    out.push(name);
    dir = path.join(dir, name);
  }
  return out.join('/');
}

// Game processes on Linux: Proton runs mxbikes.exe through Wine, so it shows up in a process's
// command line. Reads /proc directly (no tools needed).
function linuxGamePids() {
  const pids = [];
  let list = [];
  try { list = fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n)); } catch { return pids; }
  for (const pid of list) {
    let cmd = '';
    try { cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'latin1'); } catch { continue; }
    const first = cmd.split('\0').slice(0, 2).join(' ');
    // The game itself, not Steam's launcher scripts (which name the exe as an argument further on).
    if (/(^|[\\/ ])mxbikes(64)?\.exe(\0|\s|$)/i.test(first)) pids.push(Number(pid));
  }
  return pids;
}

function isGameRunning() {
  if (!isWindows) return Promise.resolve(linuxGamePids().length > 0);
  return new Promise((resolve) => {
    execFile('tasklist', ['/FI', 'IMAGENAME eq mxbikes*', '/FO', 'CSV', '/NH'], { windowsHide: true }, (err, out) => {
      resolve(!err && /^"mxbikes(?:64)?\.exe",/im.test(out || ''));
    });
  });
}

// Ask the game to close (Windows: like clicking X, so it saves its profile; Linux: SIGTERM, which
// Wine passes on as a normal close).
function closeGame() {
  if (!isWindows) {
    for (const pid of linuxGamePids()) { try { process.kill(pid, 'SIGTERM'); } catch {} }
    return Promise.resolve();
  }
  return new Promise((resolve) => execFile('taskkill', ['/IM', 'mxbikes.exe'], { windowsHide: true }, () => resolve()));
}

// One ping: the command and how to read its time.
const pingCommand = (ip) => isWindows ? ['ping.exe', ['-n', '1', '-w', '1000', ip]] : ['ping', ['-c', '1', '-W', '1', ip]];
const pingMs = (stdout) => { const m = String(stdout).match(/[=<]\s*(\d+(?:\.\d+)?)\s*ms/i); return m ? Math.round(Number(m[1])) : null; };

// The first of these programs found on PATH.
function onPath(names) {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const n of names) for (const d of dirs) { const f = path.join(d, n); try { if (fs.statSync(f).isFile()) return f; } catch {} }
  return null;
}

module.exports = { isWindows, MXB_APPID, linuxSteamRoots, protonDocuments, fromGamePath, matchCase, linuxGamePids, isGameRunning, closeGame, pingCommand, pingMs, onPath };
