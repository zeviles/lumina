import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';

const pkg = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
// Where installed copies look for new versions. Set "lumina.updateFeed" in package.json (or LUMINA_UPDATE_FEED) before building.
const updateFeed = process.env.LUMINA_UPDATE_FEED ?? pkg.lumina?.updateFeed ?? '';

export default defineConfig({
  plugins: [
    react(),
    // Dev only (the ?mock web preview): /proxy/?u=<url> just redirects, standing in for the app's proxy.
    {
      name: 'lumina-dev-proxy',
      apply: 'serve',
      configureServer(server) {
        server.middlewares.use('/proxy/', (req, res) => {
          const u = new URL(req.url ?? '', 'http://x').searchParams.get('u');
          if (!u || !(u.startsWith('http://') || u.startsWith('https://'))) return void ((res.statusCode = 400), res.end());
          res.statusCode = 302;
          res.setHeader('Location', u);
          res.end();
        });
      },
    },
  ],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __UPDATE_FEED__: JSON.stringify(updateFeed),
  },
  base: './',
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 1500 },
});
