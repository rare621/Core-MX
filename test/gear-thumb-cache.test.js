const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { GearThumbCache } = require('../src/lib/gear-thumb-cache');

test('gear thumbnails are visible only to the account that rendered them', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'coremx-gear-thumb-'));
  let account = '76561198098586128';
  try {
    const cache = new GearThumbCache(dir, { accountId: () => account });
    const bytes = Buffer.alloc(120);
    bytes.write('RIFF', 0); bytes.write('WEBP', 8);
    const image = `data:image/webp;base64,${bytes.toString('base64')}`;
    const scope = cache.scope();
    await cache.save('helmet', image, 'source', scope);
    assert.equal(await cache.get('helmet'), image);

    account = '76561198000000002';
    assert.equal(await cache.get('helmet'), null);
    await assert.rejects(cache.save('new-helmet', image, 'source', scope), /account changed/i);
    assert.equal(await cache.get('new-helmet'), null);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
