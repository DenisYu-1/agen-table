import { readFileSync } from 'node:fs';

// The release bumps one version, the root one; this package's own is never touched.
const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

/** @type {import('electron-builder').Configuration} */
export default {
  appId: 'io.github.denisyu-1.agentable',
  productName: 'Agentable',
  extraMetadata: { version },
  directories: { output: 'dist-electron' },
  // The build bundles everything into dist/, and there are no runtime dependencies.
  files: ['dist/**', 'package.json'],
  // No native module is tied to an ABI (ADR 0003).
  npmRebuild: false,
  // Beside the app, where they can be read without unpacking it.
  extraResources: [
    { from: '../../LICENSE', to: 'LICENSE' },
    { from: 'dist/page/licenses', to: 'licenses' },
  ],
  mac: {
    target: 'dmg',
    category: 'public.app-category.developer-tools',
    // Ad-hoc: not notarized, but without a signature Apple Silicon calls the app damaged.
    identity: '-',
    hardenedRuntime: false,
  },
  dmg: { artifactName: 'Agentable-${version}-${arch}.${ext}' },
  linux: {
    target: 'AppImage',
    executableName: 'agentable',
    category: 'Development',
    syncDesktopName: true,
    // Left out, the AppImage's desktop entry passes --no-sandbox.
    executableArgs: [],
  },
  appImage: { artifactName: 'Agentable-${version}-${arch}.${ext}' },
};
