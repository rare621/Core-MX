// Background rescan of the mods folder while CoreMX is open (Windows and Linux alike):
//  - the OS's change notifications (fs.watch, recursive), so mods added, deleted or renamed outside
//    CoreMX show up within seconds;
//  - a light check every few minutes and when CoreMX's window comes back to the front, in case a
//    notification was missed (network drives, a folder recreated, Wine/Proton paths).
// It only asks for a rescan; whoever runs it decides whether anything changed (nothing redraws if not).
const fs = require('fs');

function createModsWatch({ roots, rescan, quietMs = 1500, everyMs = 5 * 60 * 1000, focusGapMs = 30 * 1000, watch = fs.watch }) {
  let watchers = [], watched = '', timer = null, interval = null, running = null, again = false, lastRun = 0, stopped = false;
  const run = () => {
    if (stopped) return Promise.resolve();
    if (running) { again = true; return running; }
    lastRun = Date.now();
    running = Promise.resolve().then(rescan).catch(() => {}).finally(() => {
      running = null;
      if (again) { again = false; schedule(); }
    });
    return running;
  };
  // Many events arrive for one change (an archive extracting writes hundreds of files): wait for quiet.
  const schedule = () => { clearTimeout(timer); timer = setTimeout(run, quietMs); timer.unref?.(); };
  function attach() {
    const dirs = (roots() || []).filter((d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } });
    const key = dirs.join('\n');
    if (key === watched) return;
    for (const w of watchers) try { w.close(); } catch {}
    watchers = []; watched = key;
    for (const dir of dirs) {
      try {
        const w = watch(dir, { recursive: true, persistent: false }, () => schedule());
        w.on?.('error', () => { try { w.close(); } catch {} watched = ''; });
        watchers.push(w);
      } catch {}
    }
  }
  function start() {
    stopped = false;
    attach();
    interval = setInterval(() => { attach(); run(); }, everyMs);
    interval.unref?.();
  }
  // CoreMX came back to the front: check, unless it checked a moment ago.
  function focus() { attach(); if (Date.now() - lastRun > focusGapMs) run(); }
  function stop() {
    stopped = true; clearTimeout(timer); clearInterval(interval);
    for (const w of watchers) try { w.close(); } catch {}
    watchers = []; watched = '';
  }
  return { start, stop, focus, now: run, attach, watching: () => watchers.length };
}

// A short fingerprint of a scan: what's installed, where, and how big. Equal = nothing to redraw.
function scanSignature(items) {
  return (items || []).map((i) => [i.id, i.disabled ? 1 : 0, i.size || 0, i.mtime || i.mtimeMs || 0, (i.parts || []).length].join('|')).sort().join('\n');
}

module.exports = { createModsWatch, scanSignature };
