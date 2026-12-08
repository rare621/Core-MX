// One-way fingerprint of an online-service address (scheme + host + port). CoreMX recognises
// sign-ins saved for an old service address by this fingerprint, so the old addresses themselves
// never have to ship in the app or sit in the repo.
const crypto = require('crypto');

function serviceId(url) {
  const origin = String(url || '').trim().replace(/\/+$/, '').toLowerCase();
  return crypto.createHash('sha256').update('coremx-service:' + origin).digest('hex');
}

module.exports = { serviceId };
