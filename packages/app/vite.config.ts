import { readFileSync } from 'node:fs';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { scopeCss } from './scopeCss.ts';

/** The fonts are under the SIL OFL, which asks for its text with every copy, so every build carries it. */
const fontLicenses = (): Plugin => ({
  name: 'font-licenses',
  generateBundle() {
    for (const font of ['barlow', 'barlow-condensed', 'jetbrains-mono']) {
      const source = readFileSync(new URL(`./node_modules/@fontsource/${font}/LICENSE`, import.meta.url), 'utf8');
      this.emitFile({ type: 'asset', fileName: `licenses/${font}-OFL.txt`, source });
    }
  },
});

export default defineConfig({
  plugins: [react(), tailwindcss(), fontLicenses()],
  css: { postcss: { plugins: [scopeCss] } },
});
