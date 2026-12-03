const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const platform = require('../src/lib/platform');
const paths = require('../src/lib/paths');

const linuxOnly = { skip: platform.isWindows && 'Linux behaviour' };

test('ping times are read from Windows and Linux output', () => {
  assert.strictEqual(platform.pingMs('Reply from 1.2.3.4: bytes=32 time=23ms TTL=52'), 23);
  assert.strictEqual(platform.pingMs('Reply from 1.2.3.4: bytes=32 time<1ms TTL=128'), 1);
  assert.strictEqual(platform.pingMs('64 bytes from 1.2.3.4: icmp_seq=1 ttl=52 time=12.6 ms'), 13);
  assert.strictEqual(platform.pingMs('Request timed out.'), null);
  assert.deepStrictEqual(platform.pingCommand('1.2.3.4')[1].slice(-1), ['1.2.3.4']);
});

test('Steam and Proton folders on Linux', () => {
  const roots = platform.linuxSteamRoots('/home/rider');
  assert.ok(roots.includes(path.join('/home/rider', '.local', 'share', 'Steam')));
  assert.ok(roots.some((r) => r.includes('com.valvesoftware.Steam')));
  assert.strictEqual(platform.protonDocuments('/lib'), path.join('/lib', 'steamapps', 'compatdata', '655500', 'pfx', 'drive_c', 'users', 'steamuser', 'Documents'));
});

test('game paths from global.ini map into the Proton prefix', linuxOnly, () => {
  const user = '/home/r/.local/share/Steam/steamapps/compatdata/655500/pfx/drive_c/users/steamuser/Documents/PiBoSo/MX Bikes';
  assert.strictEqual(platform.fromGamePath('Z:\\mnt\\games\\mxb mods', user), '/mnt/games/mxb mods');
  assert.strictEqual(platform.fromGamePath('C:\\Mods', user), '/home/r/.local/share/Steam/steamapps/compatdata/655500/pfx/drive_c/Mods');
  assert.strictEqual(platform.fromGamePath('D:\\Mods', user), '');
  assert.strictEqual(paths.modsFolderFromGlobalIni('[mods]\nfolder=Z:\\data\\mods\n', user), '/data/mods');
});

test('Windows game paths are kept as they are on Windows', { skip: !platform.isWindows && 'Windows behaviour' }, () => {
  assert.strictEqual(platform.fromGamePath('D:\\Mods', 'C:\\x'), 'D:\\Mods');
  assert.strictEqual(platform.matchCase('C:\\x', 'Plugins/a.dlo'), 'Plugins/a.dlo');
});

test('installs reuse a folder already there in another case', linuxOnly, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mxbm-case-'));
  try {
    fs.mkdirSync(path.join(root, 'plugins', 'mxbm_data'), { recursive: true });
    assert.strictEqual(platform.matchCase(root, 'Plugins/MXBM_Data/a.fnt'), 'plugins/mxbm_data/a.fnt');
    assert.strictEqual(platform.matchCase(root, 'plugins/New/b.dlo'), 'plugins/New/b.dlo');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('the user folder is found inside the game\'s Proton prefix', linuxOnly, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mxbm-home-'));
  const before = process.env.HOME;
  try {
    process.env.HOME = home;
    const steam = path.join(home, '.local', 'share', 'Steam');
    const user = path.join(platform.protonDocuments(steam), 'PiBoSo', 'MX Bikes');
    fs.mkdirSync(path.join(user, 'profiles', 'Rider'), { recursive: true });
    fs.writeFileSync(path.join(user, 'profiles', 'Rider', 'profile.ini'), '');
    fs.mkdirSync(path.join(steam, 'steamapps', 'common', 'MX Bikes'), { recursive: true });
    fs.writeFileSync(path.join(steam, 'steamapps', 'common', 'MX Bikes', 'mxbikes.exe'), '');
    assert.strictEqual(paths.steamRoot(), fs.realpathSync(steam));
    assert.strictEqual(paths.detectGameUserDir(path.join(home, 'Documents')), path.join(fs.realpathSync(steam), path.relative(steam, user)));
    assert.strictEqual(paths.detectGameInstallDir(), path.join(fs.realpathSync(steam), 'steamapps', 'common', 'MX Bikes'));
  } finally { process.env.HOME = before; fs.rmSync(home, { recursive: true, force: true }); }
});
