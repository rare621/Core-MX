// Conservative name/path matching. This identifies the intended bike, not UV
// compatibility: absent years or author/version details still need review.
const { detectBrand } = require('./scanner');
// [pattern, model name from the match]. Hyphens and underscores are spaces by then.
const joined = (m) => m.slice(1).filter(Boolean).join('');
const PATTERNS = [
  [/\b(kx|yz|wr)\s*(\d{2,3})\s*(fx|f|x)?\b/g, joined],
  [/\b(crf|cr)\s*(\d{2,3})\s*(rx|r|x|af)?\b/g, joined],                  // Honda CR500AF too
  [/\b(rm\s*z|rm)\s*(\d{2,3})\b/g, joined],
  [/\b(fc|tc|fe|te|mc|ec|ex|xxf|xx)\s*(\d{2,3})\s*(f)?\b/g, joined],     // GasGas MC 250F (four-stroke) vs MC 250
  [/\b(\d{2,3})\s*(sx|xc|exc)\s*(f|w)?\b/g, (m) => m[2] + (m[3] || '') + m[1]],
  [/\b(sx|xc|exc)\s*(f|w)?\s*(\d{2,3})\b/g, (m) => m[1] + (m[2] || '') + m[3]],
  [/\btf\s*(\d{3})\s*(x|rc)?\b/g, (m) => 'tf' + m[1] + (m[2] || '')],    // Triumph TF 250-X, TF 450-RC
  [/\btm\s*(?:mx\s*)?(\d{2,3})\s*(fi)?\b/g, (m) => 'tm' + m[1] + (m[2] || '')], // TM MX 250 Fi
  [/\bvarg\b/g, () => 'varg'],                                          // Stark Varg
  [/\bredshift\s*(mxr|mx|sm|exr)?\b/g, (m) => 'redshift' + (m[1] || '')], // Alta Redshift MX / MXR
];
// Beta's "RX 450" / "300 RX" only when the name says Beta (Honda's CRF 250 RX would match too).
const BETA = [[/\brx\s*(\d{3})\b/g, (m) => 'rx' + m[1]], [/\b(\d{3})\s*rx\b/g, (m) => 'rx' + m[1]]];
function identify(text) {
  const clean = String(text || '').toLowerCase().replace(/[_–—-]/g, ' ');
  const brand = detectBrand(clean);
  const hits = [...PATTERNS, ...(brand === 'Beta' ? BETA : [])].flatMap(([pattern, name]) => [...clean.matchAll(pattern)].map((m) => ({
    at: m.index, end: m.index + m[0].length, model: name(m).replace(/\s/g, '').toUpperCase(),
  })));
  const models = [...new Set(hits.map((h) => h.model))];
  if (models.length !== 1) return { brand, model: null, years: [], ambiguous: models.length > 1 };
  const years = new Set();
  for (const hit of hits) {
    // A race/paint collection's year elsewhere in the title is not a bike year.
    const before = clean.slice(0, hit.at).match(/((?:(?:19|20)\d{2})(?:\s*(?:to|through|\/|,)\s*(?:19|20)\d{2}|\s+(?:19|20)\d{2})*)\s*(?:kawasaki|yamaha|honda|suzuki|ktm|husqvarna|husky|gas\s*gas|fantic|beta|triumph|stark|alta|tm)?\s*$/);
    const after = clean.slice(hit.end).match(/^\s*\(?((?:19|20)\d{2}(?:\s*(?:to|through|\/|,)\s*(?:19|20)\d{2}|\s+(?:19|20)\d{2})*)/);
    const yearText = before?.[1] || after?.[1];
    if (yearText) {
      const values = yearText.match(/(?:19|20)\d{2}/g).map(Number);
      // Hyphenated ranges were normalized to spaces above.
      if (values.length === 2 && values[1] > values[0] && values[1] - values[0] <= 15 && !/[,/]/.test(yearText)) for (let y = values[0]; y <= values[1]; y++) years.add(y);
      else values.forEach((y) => years.add(y));
    }
  }
  const version = clean.match(/\boem\s*v(?:ersion)?\s*(\d+(?:\.\d+)+)/)?.[1] || null;
  return { brand, model: models[0], years: [...years], version, ambiguous: false };
}
function requirement(rel, title) {
  const normalized = rel.replace(/\\/g, '/');
  const exact = normalized.match(/(?:^|\/)bikes\/([^/]+)\/paints\/[^/]+\.pnt$/i)?.[1];
  const fromTitle = identify(title);
  const fromFile = normalized.split('/').reverse().map(identify).find((r) => r.model);
  const req = exact ? identify(exact) : fromFile || fromTitle;
  if (!exact && fromFile?.model === fromTitle.model && !req.years.length) req.years = fromTitle.years;
  if (!req.version && req.model === fromTitle.model) req.version = fromTitle.version;
  return { ...req, exact, label: exact || [req.years.join('/'), req.brand, req.model].filter(Boolean).join(' ') || 'Bike not identified' };
}
// Kawasaki dropped the F from its four-strokes: the KX450F is called KX450 from 2019, the KX250F KX250
// from 2021 (an older KX250 is the two-stroke). A livery naming one and a bike named the other can be the
// same bike: not incompatible, but not a sure match either (the creator's instructions decide).
function kawasakiRename(req, bike) {
  const [a, b] = [req, bike].map((x) => String(x.model || '').match(/^KX(250|450)(F?)$/));
  if (!a || !b || a[1] !== b[1] || a[2] === b[2]) return false;
  if (a[1] === '450') return true;
  const plain = a[2] ? bike : req;
  return plain.years.every((year) => year >= 2021);
}
const yearsDiffer = (req, bike) => req.years.length > 0 && bike.years.length > 0 && !req.years.some((year) => bike.years.includes(year));
function compare(req, name) {
  if (req.exact) return req.exact.toLowerCase() === name.toLowerCase() ? 'match' : 'incompatible';
  const bike = identify(name);
  if (req.ambiguous) return 'unknown';
  if (req.brand && bike.brand && req.brand !== bike.brand || req.model && bike.model && req.model !== bike.model && !kawasakiRename(req, bike)) return 'incompatible';
  // Another model year: often the same bike (the model didn't change), so the player checks; not blocked.
  if (yearsDiffer(req, bike)) return 'unknown';
  if (req.version && bike.version && req.version !== bike.version) return 'incompatible';
  return req.model && bike.model === req.model && req.years.length && bike.years.length && (!req.version || req.version === bike.version) ? 'match' : 'unknown';
}
function resolve(req, models, selected) {
  const candidates = models.map((name) => ({ name, status: compare(req, name) }));
  const matches = candidates.filter((c) => c.status === 'match');
  if (selected) {
    const entry = candidates.find((c) => c.name.toLowerCase() === selected.toLowerCase());
    if (!entry) return { status: 'missing', target: null, message: `Bike mod not installed: ${selected}.` };
    if (entry.status === 'incompatible') return { status: 'incompatible', target: null, message: `Incompatible bike: ${selected}. This livery names ${req.label}. Install the matching bike/year/version.` };
    const bike = identify(entry.name);
    const otherYear = entry.status === 'unknown' && !req.exact && yearsDiffer(req, bike);
    return { status: entry.status, target: entry.name, message: entry.status === 'match' ? `Bike found: ${req.label}.`
      : otherYear ? `This livery is made for ${req.years.join('/')}; this bike is ${bike.years.join('/')}. It fits only if the model didn’t change. Check the creator’s instructions before installing.`
      : 'Bike year or model version is not fully specified. Check the creator’s instructions before installing.' };
  }
  if (matches.length === 1) return { status: 'match', target: matches[0].name, message: `Bike found: ${req.label}.` };
  if (!models.length || !matches.length && !candidates.some((c) => c.status === 'unknown')) return { status: 'missing', target: null, message: `Bike mod not installed: ${req.label}. This may require an older bike or mod version.` };
  return { status: 'unknown', target: null, message: matches.length > 1 ? `Several bikes match ${req.label}. Choose the creator’s intended bike.` : 'Bike year or model version is not fully specified. Choose the matching bike using the creator’s instructions.' };
}
module.exports = { identify, requirement, compare, resolve };
