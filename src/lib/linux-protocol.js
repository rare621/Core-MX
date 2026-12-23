// Linux: make mxbm:// links open CoreMX.
//
// On Windows the installer registers the link type. The Linux AppImage and tar.gz are just run from
// wherever they were saved, so nothing tells the desktop that mxbm:// belongs to CoreMX. Electron's
// setAsDefaultProtocolClient can't fix that on its own (it needs a .desktop file that isn't there).
// Without it, Sign in with Steam never finishes: Steam confirms the account, but the browser can't
// hand the mxbm://signin/... link back to CoreMX and only asks "Choose an application".
//
// So at every start CoreMX writes a small hidden launcher (~/.local/share/applications/
// coremx-mxbm-handler.desktop) pointing at the copy that is running now, and makes it the handler
// for x-scheme-handler/mxbm with xdg-mime. It is rewritten when the AppImage is moved or updated.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const FILE = 'coremx-mxbm-handler.desktop';
const MIME = 'x-scheme-handler/mxbm';

// Quote a path for the Exec key (Desktop Entry spec: inside double quotes, escape " ` $ and \,
// then double every backslash again for the file's own string escapes; a literal % is %%).
function quoteExec(p) {
  const inner = String(p).replace(/(["`$\\])/g, '\\$1').replace(/%/g, '%%');
  return `"${inner.replace(/\\/g, '\\\\')}"`;
}

function desktopEntry(exec) {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=CoreMX',
    'Comment=Opens CoreMX links (mxbm://)',
    `Exec=${quoteExec(exec)} %u`,
    'Terminal=false',
    'NoDisplay=true',
    `MimeType=${MIME};`,
    '',
  ].join('\n');
}

function applicationsDir(env = process.env) {
  const base = env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'applications');
}

function runQuiet(cmd, args) {
  return new Promise((resolve) => {
    try { execFile(cmd, args, { timeout: 10000 }, (err) => resolve(!err)); } catch { resolve(false); }
  });
}

// Writes the handler (only when it changed) and makes it the default for mxbm:// links.
// opts.exec: what to run (default: the AppImage file, else this executable); opts.dir: where;
// opts.run: command runner (tests). Never throws: links are a convenience, not a reason to fail.
async function register(opts = {}) {
  try {
    const exec = opts.exec || process.env.APPIMAGE || process.execPath;
    const dir = opts.dir || applicationsDir();
    const run = opts.run || runQuiet;
    const file = path.join(dir, FILE), body = desktopEntry(exec);
    let old = null;
    try { old = fs.readFileSync(file, 'utf8'); } catch {}
    if (old !== body) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, body, { mode: 0o644 });
      await run('update-desktop-database', [dir]);
    }
    const ok = await run('xdg-mime', ['default', FILE, MIME]);
    return { file, changed: old !== body, defaultSet: ok };
  } catch (e) {
    return { error: e.message };
  }
}

module.exports = { register, desktopEntry, quoteExec, applicationsDir, FILE, MIME };
