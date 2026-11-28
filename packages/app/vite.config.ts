import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { scopeCss } from './scopeCss.ts';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  css: { postcss: { plugins: [scopeCss] } },
});
