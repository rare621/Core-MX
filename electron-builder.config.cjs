const { prepareResources, verifyPackage } = require('./scripts/release-hooks.cjs');

module.exports = {
  appId: 'com.rare621.mxbikesmanager',
  productName: 'CoreMX',
  executableName: 'CoreMX',
  asar: true,
  asarUnpack: ['src/lib/native/**/*.node'],
  npmRebuild: false,
  compression: 'normal',
  releaseInfo: { releaseNotes: require('fs').readFileSync(require('path').join(__dirname, 'build/release-notes.md'), 'utf8') },
  publish: [{ provider: 'github', owner: 'rare621', repo: 'Core-MX' }],
  directories: { output: 'dist', buildResources: 'build' },
  files: [
    'main.js', 'preload.js', 'src/**/*', 'package.json', 'THIRD_PARTY_NOTICES.md',
    '!**/*.map', '!**/.DS_Store',
  ],
  extraResources: [
    { from: 'build/generated/online.config.json', to: 'online.config.json' },
    // The game plugin is a Windows DLL on every system: on Linux the game runs it through Proton.
    { from: 'plugin', to: 'plugin', filter: ['mxbm_presence.dlo', 'README.md'] },
  ],
  protocols: [{ name: 'CoreMX website and join links', schemes: ['mxbm'] }],
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    // 7-Zip 26.06 (x64) from 7-zip.org, for unpacking .zip/.rar/.7z mods; License.txt is its licence.
    extraResources: [{ from: 'vendor/7zip', to: '7zip', filter: ['7z.exe', '7z.dll', 'License.txt'] }],
    icon: 'build/generated/icon.ico',
    signExecutable: false,
    artifactName: 'CoreMX-Setup-${version}-${arch}.${ext}',
  },
  // Linux: MX Bikes runs through Steam's Proton; CoreMX runs natively. 7-Zip comes from the system
  // (7zz/7z) unless vendor/7zip-linux holds 7-Zip's own Linux build (7zz + License.txt).
  linux: {
    target: [{ target: 'AppImage', arch: ['x64'] }, { target: 'tar.gz', arch: ['x64'] }],
    icon: 'build/coremx-icon.png',
    category: 'Game',
    synopsis: 'Content manager for MX Bikes',
    executableName: 'coremx',
    artifactName: 'CoreMX-${version}-${arch}.${ext}',
    extraResources: require('fs').existsSync(require('path').join(__dirname, 'vendor', '7zip-linux', '7zz'))
      ? [{ from: 'vendor/7zip-linux', to: '7zip', filter: ['7zz', 'License.txt'] }] : [],
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowElevation: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'CoreMX',
    uninstallDisplayName: 'CoreMX',
    deleteAppDataOnUninstall: false,
    runAfterFinish: true,
    packElevateHelper: false,
    differentialPackage: false,
    // Removes the CoreMX game plugin and its steam_appid.txt on uninstall (not on updates).
    include: 'build/installer.nsh',
  },
  beforePack: prepareResources,
  afterPack: verifyPackage,
};
