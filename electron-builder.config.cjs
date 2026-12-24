const requireCodeSigning = process.env.COSSTAGE_REQUIRE_CODE_SIGNING === 'true';
const publisherName = process.env.COSSTAGE_WINDOWS_PUBLISHER_NAME?.trim();

if (requireCodeSigning && !publisherName) {
  throw new Error('COSSTAGE_WINDOWS_PUBLISHER_NAME is required when code signing is enforced');
}

module.exports = {
  appId: 'com.choreomaster.app',
  productName: 'CosStage',
  copyright: 'Copyright © 2025',
  directories: {
    output: 'release',
    buildResources: 'build',
  },
  files: [
    'dist-electron/main.js',
    'dist-electron/android-download.js',
    'dist-electron/preload.cjs',
    'dist-electron/ipc-handlers.js',
    'dist-electron/updater.js',
    'dist-electron/update-contract.js',
    'dist-electron/project-contract.js',
    'dist-electron/model-asset-contract.js',
    'dist-electron/model-asset-service.js',
    'dist-electron/builtin-model-assets.js',
    'dist-electron/glb-inspection.js',
    'dist-electron/project-service.js',
    'dist-electron/project-document.js',
    'dist-electron/stage-defaults.js',
    'dist-electron/project-template-service.js',
    'dist-electron/mcp/**/*',
    'dist/**/*',
    'package.json',
  ],
  extraFiles: [
    {
      from: 'build/icon.png',
      to: 'icon.png',
    },
  ],
  extraResources: [],
  forceCodeSigning: requireCodeSigning,
  releaseInfo: {
    releaseNotesFile: 'build/release-notes.md',
  },
  win: {
    target: [
      {
        target: 'nsis',
        arch: ['x64'],
      },
    ],
    icon: 'build/icon.ico',
    artifactName: '${productName}-Setup-${version}-${arch}.${ext}',
    ...(publisherName ? { signtoolOptions: { publisherName: [publisherName] } } : {}),
  },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    allowElevation: true,
    installerIcon: 'build/icon.ico',
    uninstallerIcon: 'build/icon.ico',
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'CosStage',
    deleteAppDataOnUninstall: false,
  },
  mac: {
    target: ['dmg'],
    icon: 'build/icon.icns',
    category: 'public.app-category.productivity',
  },
  linux: {
    target: ['AppImage', 'deb'],
    icon: 'build/icon.png',
    category: 'Productivity',
  },
  asar: true,
  asarUnpack: [],
  compression: 'maximum',
  publish: {
    provider: 'generic',
    url: 'https://beat.cosdrama.cn/downloads/',
    channel: 'latest',
  },
  // 只保留英文和中文 locale
  electronLanguages: ['en', 'en-US', 'zh-CN', 'zh-TW'],
};
