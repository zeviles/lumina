import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';

const pkg = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
// Where installed copies look for new versions. Set "lumina.updateFeed" in package.json (or LUMINA_UPDATE_FEED) before building.
const updateFeed = process.env.LUMINA_UPDATE_FEED ?? pkg.lumina?.updateFeed ?? '';

export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __UPDATE_FEED__: JSON.stringify(updateFeed),
  },
  base: './',
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 1500 },
});
