// Small JSON-file persistence for settings, install records, custom images, favorites.
const fs = require('fs');
const path = require('path');

// A save that fails (a full drive, a locked file) keeps the data in memory and tries again; it never
// throws, so a full C: drive can't crash CoreMX. onError(err) is told once per failure streak.
const RETRY_MS = 30 * 1000;

class Store {
  constructor(file, defaults) {
    this.file = file;
    this.data = { ...defaults };
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      this.data = { ...defaults, ...raw };
    } catch { /* first run */ }
    this._timer = null;
    this._retry = null;
    this.error = null;
    this.onError = null;
    this.onRecovered = null;
  }
  get(key) { return this.data[key]; }
  set(key, value) { this.data[key] = value; this.save(); }
  update(key, fn) { this.data[key] = fn(this.data[key]); this.save(); return this.data[key]; }
  save() {
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.flush(), 150);
  }
  // true when written. On failure the old file is left as it was (the write goes to a .tmp first).
  flush() {
    clearTimeout(this._timer);
    clearTimeout(this._retry); this._retry = null;
    const tmp = this.file + '.tmp';
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
      fs.renameSync(tmp, this.file);
    } catch (e) {
      try { fs.rmSync(tmp, { force: true }); } catch {}
      const first = !this.error;
      this.error = e;
      this._retry = setTimeout(() => this.flush(), RETRY_MS);
      if (this._retry.unref) this._retry.unref();
      if (first && this.onError) { try { this.onError(e); } catch {} }
      return false;
    }
    if (this.error) { this.error = null; if (this.onRecovered) { try { this.onRecovered(); } catch {} } }
    return true;
  }
}

module.exports = { Store };
