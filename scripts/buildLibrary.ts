/**
 * Builds the library tarball, the release asset a host installs: `pnpm build:library [outDir]` writes
 * `<outDir>/agentable-<version>.tgz` (default `dist/library`), packed from `<outDir>/package`. `outDir` must be new,
 * empty, or hold an earlier build only.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as esbuild } from 'esbuild';
import { build as vite } from 'vite';

const repo = fileURLToPath(new URL('..', import.meta.url));
const out = resolve(process.argv[2] ?? join(repo, 'dist/library'));
const pkg = join(out, 'package');
const manifest = (path: string) => JSON.parse(readFileSync(join(repo, path), 'utf8'));
const root = manifest('package.json');

// The folder is replaced, and its name comes from the command line: only what a build leaves may be in it.
const built = (name: string) => name === 'package' || name === '.DS_Store' || /^agentable-.*\.tgz$/.test(name);
if (existsSync(out) && !readdirSync(out).every(built)) {
  console.error(`${out} holds files this build did not write; give it an empty or a new folder.`);
  process.exit(1);
}
rmSync(out, { recursive: true, force: true });

// Vite takes development JSX from the environment it is run in.
process.env.NODE_ENV = 'production';
// The components. Not Vite's library mode: that inlines every font into the stylesheet.
await vite({
  root: join(repo, 'packages/app'),
  configFile: join(repo, 'packages/app/vite.config.ts'),
  base: './',
  logLevel: 'warn',
  build: {
    outDir: pkg,
    minify: false,
    emptyOutDir: true,
    copyPublicDir: false,
    modulePreload: false,
    cssCodeSplit: false,
    rolldownOptions: {
      input: join(repo, 'packages/app/src/index.ts'),
      preserveEntrySignatures: 'strict',
      // The host brings React; icons are an ordinary dependency.
      external: [/^react($|\/)/, /^react-dom($|\/)/, 'lucide-react'],
      output: {
        entryFileNames: 'react.js',
        assetFileNames: (asset) =>
          asset.names.some((name) => name.endsWith('.css')) ? 'style.css' : 'assets/[name]-[hash][extname]',
      },
    },
  },
});

// The server half, with the shared contract and the version built in. Its dependencies are installed with it.
const serverDependencies: Record<string, string> = Object.fromEntries(
  Object.entries<string>(manifest('packages/server/package.json').dependencies).filter(
    ([name]) => name !== '@agentable/shared',
  ),
);
// What the host has one copy of, shared with the library: the schemas of the tools.
const serverPeers: Record<string, string> = manifest('packages/server/package.json').peerDependencies;
await esbuild({
  entryPoints: [join(repo, 'packages/server/src/index.ts')],
  outfile: join(pkg, 'server.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: [...Object.keys(serverDependencies), ...Object.keys(serverPeers)],
});

// Types. They keep their folders; only the workspace name, which a host does not have, is rewritten.
const types = join(pkg, 'types');
const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
execFileSync(process.execPath, [tsc, '-p', join(repo, 'tsconfig.library.json'), '--outDir', types], {
  stdio: 'inherit',
});
for (const name of readdirSync(types, { recursive: true, encoding: 'utf8' })) {
  if (!name.endsWith('.d.ts')) continue;
  const file = join(types, name);
  const shared = (module: string) => {
    const path = relative(dirname(file), join(types, `packages/shared/src/${module}.ts`)).split(sep).join('/');
    return `'${path.startsWith('.') ? path : `./${path}`}'`;
  };
  const text = readFileSync(file, 'utf8')
    .replace(/'@agentable\/shared(?:\/(\w+))?'/g, (_, module: string | undefined) => shared(module ?? 'index'))
    // The stylesheet is the host's to import, as `agentable/style.css`.
    .replace(/^import '\.\/styles\.css';\n/m, '');
  writeFileSync(file, text);
}

const entry = (name: string, source: string) => ({ types: `./types/packages/${source}.d.ts`, default: `./${name}.js` });
writeFileSync(
  join(pkg, 'package.json'),
  `${JSON.stringify(
    {
      name: 'agentable',
      version: root.version,
      license: root.license,
      type: 'module',
      engines: root.engines,
      exports: {
        './server': entry('server', 'server/src/index'),
        './react': entry('react', 'app/src/index'),
        './style.css': './style.css',
      },
      dependencies: {
        ...serverDependencies,
        'lucide-react': manifest('packages/app/package.json').dependencies['lucide-react'],
      },
      peerDependencies: { react: '^19.0.0', ...serverPeers },
    },
    null,
    2,
  )}\n`,
);
cpSync(join(repo, 'LICENSE'), join(pkg, 'LICENSE'));

execFileSync('npm', ['pack', '--pack-destination', out], { cwd: pkg, stdio: ['ignore', 'ignore', 'inherit'] });
console.log(join(out, `agentable-${root.version}.tgz`));
