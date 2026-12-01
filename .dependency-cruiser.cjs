/** Architecture rules. The app talks to the server only over HTTP, via the shared contract. */
module.exports = {
  forbidden: [
    {
      name: 'app-must-not-import-server',
      severity: 'error',
      from: { path: '^packages/app/' },
      to: { path: '^(packages/server/|@agentable/server)' },
    },
    {
      name: 'shared-imports-neither',
      comment: 'Shared holds types, the API contract and pure code both sides use.',
      severity: 'error',
      from: { path: '^packages/shared/' },
      to: { path: '^(packages/(app|server)/|@agentable/(app|server))' },
    },
    {
      name: 'no-electron-in-library',
      comment: 'The library also runs under plain Node and in a browser (ADR 0001).',
      severity: 'error',
      from: { path: '^packages/(shared|server|app)/' },
      to: { path: '(^|node_modules/)electron($|/)' },
    },
    {
      name: 'nothing-imports-design',
      comment: 'design/ is a read-only reference export.',
      severity: 'error',
      from: {},
      to: { path: '^design/' },
    },
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
  ],
  options: {
    // Count `import type` too.
    tsPreCompilationDeps: true,
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '/dist(-electron)?/' },
    tsConfig: { fileName: 'tsconfig.base.json' },
    // Follow workspace packages to their real paths so the rules above see them.
    enhancedResolveOptions: { exportsFields: ['exports'], conditionNames: ['import', 'require', 'node', 'default'] },
  },
};
