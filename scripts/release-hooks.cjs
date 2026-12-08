const { serviceId } = require('../src/lib/service-id');
const fs = require('fs');
const path = require('path');
const asar = require('@electron/asar');

function releaseServiceUrl(value = '') {
  if (!value.trim()) return '';
  const url = new URL(value.trim());
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('MXB_SERVICE_URL must be an HTTP(S) server origin without credentials or a path');
  }
  return url.origin;
}

async function prepareResources(context) {
  const root = context.packager.projectDir;
  if (!fs.existsSync(readerFile(root, context.electronPlatformName))) throw new Error(`The compiled private preview reader for ${context.electronPlatformName} is missing`);
  const target = path.join(root, 'build', 'generated');
  fs.mkdirSync(target, { recursive: true });
  // Inherit the project's configured server unless the build explicitly overrides it.
  const configured = JSON.parse(fs.readFileSync(path.join(root, 'online.config.json'), 'utf8'));
  const serviceUrl = releaseServiceUrl(process.env.MXB_SERVICE_URL || configured.serviceUrl || '');
  const bundled = { serviceUrl };
  // Old service addresses ship only as fingerprints (see serviceId in src/lib/online.js), never as addresses.
  if (serviceUrl === releaseServiceUrl(configured.serviceUrl || '')) {
    const ids = new Set(Array.isArray(configured.previousServiceIds) ? configured.previousServiceIds.filter((x) => /^[0-9a-f]{64}$/.test(String(x))) : []);
    for (const u of Array.isArray(configured.previousServiceUrls) ? configured.previousServiceUrls.map(releaseServiceUrl).filter(Boolean) : []) ids.add(serviceId(u));
    if (ids.size) bundled.previousServiceIds = [...ids];
  }
  fs.writeFileSync(path.join(target, 'online.config.json'), JSON.stringify(bundled, null, 2) + '\n');
  if (!fs.existsSync(path.join(root, 'plugin', 'mxbm_presence.dlo'))) throw new Error('The bundled presence plugin is missing');
}

// Where the preview reader for a platform lives under a project (or app.asar.unpacked) root.
function readerFile(root, platform = 'win32', arch = 'x64') {
  return platform === 'win32' ? path.join(root, 'src', 'lib', 'native', 'coremx_reader.node') : path.join(root, 'src', 'lib', 'native', `${platform}-${arch}`, 'coremx_reader.node');
}

async function verifyPackage({ appOutDir, packager, electronPlatformName }) {
  const windows = electronPlatformName === 'win32';
  const nativeReader = readerFile(path.join(appOutDir, 'resources', 'app.asar.unpacked'), electronPlatformName);
  if (!fs.existsSync(nativeReader)) throw new Error('Release is missing the compiled preview reader');
  if (!fs.existsSync(path.join(appOutDir, 'resources', 'plugin', 'mxbm_presence.dlo'))) throw new Error('Release is missing the CoreMX game plugin');
  if (fs.existsSync(path.join(appOutDir, 'resources', 'plugin', 'frostmod'))) throw new Error('Release must not bundle FrostMod');
  if (windows) for (const name of ['7z.exe', '7z.dll', 'License.txt']) if (!fs.existsSync(path.join(appOutDir, 'resources', '7zip', name))) throw new Error(`Release is missing the bundled 7-Zip (${name})`);
  const archive = path.join(appOutDir, 'resources', 'app.asar');
  const files = asar.listPackage(archive).map((name) => name.replace(/\\/g, '/').replace(/^\//, ''));
  const forbidden = files.filter((name) => /^(?:\.git|\.tmp|backup|test|scripts|server|dist|docs|build|CODEX_NOTES\.md|MODDING_PLAN\.md|online\.config\.json)(?:\/|$)/i.test(name)
    || /(?:^|\/)(?:data\.json|mxbm-data\.json|Cookies(?:-journal)?|Login Data|\.env)$/.test(name)
    || /\.(?:pkz|pnt|edf|lnk)$/i.test(name));
  if (forbidden.length) throw new Error(`Unexpected release content: ${forbidden.slice(0, 10).join(', ')}`);
  for (const required of ['main.js', 'preload.js', 'src/renderer/index.html', 'node_modules/three/build/three.module.min.js', 'THIRD_PARTY_NOTICES.md']) {
    if (!files.includes(required)) throw new Error(`Release is missing ${required}`);
  }
  const bundled = JSON.parse(fs.readFileSync(path.join(appOutDir, 'resources', 'online.config.json'), 'utf8'));
  const expected = JSON.parse(fs.readFileSync(path.join(packager.projectDir, 'build', 'generated', 'online.config.json'), 'utf8'));
  if (JSON.stringify(bundled) !== JSON.stringify(expected)) throw new Error('The installer online-service configuration does not match its build configuration');
  console.log(`  verified release contents (${files.length} entries; no game assets or user data)`);
  console.log(`  verified bundled online service: ${bundled.serviceUrl || '(none)'}`);
}

module.exports = { readerFile, releaseServiceUrl, prepareResources, verifyPackage };
