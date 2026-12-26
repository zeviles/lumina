import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';

const pkg = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
// Where installed copies look for new versions. Set "lumina.updateFeed" in package.json (or LUMINA_UPDATE_FEED) before building.
const updateFeed = process.env.LUMINA_UPDATE_FEED ?? pkg.lumina?.updateFeed ?? '';

export default defineConfig({
  plugins: [
    react(),
    // The speech engine ships packed (public/voice/ort.wasm.bin): not its 15 MB original as well.
    {
      name: 'lumina-one-engine',
      generateBundle(_, bundle) {
        for (const f of Object.keys(bundle)) if (/ort-wasm.*\.wasm$/.test(f)) delete bundle[f];
      },
    },
    // Dev only (the ?mock web preview): /proxy/?u=<url> just redirects, standing in for the app's proxy.
    {
      name: 'lumina-dev-proxy',
      apply: 'serve',
      configureServer(server) {
        server.middlewares.use('/proxy/', (req, res) => {
          const u = new URL(req.url ?? '', 'http://x').searchParams.get('u');
          if (!u || !(u.startsWith('http://') || u.startsWith('https://'))) return void ((res.statusCode = 400), res.end());
          // MangaDex covers turn browsers away: fetch them here, as the app's proxy does.
          if (u.startsWith('https://uploads.mangadex.org/')) {
            void fetch(u, { headers: { 'User-Agent': 'Lumina-dev' } })
              .then(async (r) => {
                res.statusCode = r.status;
                res.setHeader('Content-Type', r.headers.get('content-type') ?? 'image/jpeg');
                res.end(Buffer.from(await r.arrayBuffer()));
              })
              .catch(() => ((res.statusCode = 502), res.end()));
            return;
          }
          res.statusCode = 302;
          res.setHeader('Location', u);
          res.end();
        });
      },
    },
  ],
  // Dev only: MangaDex for the ?mock preview (it refuses browser origins; the app asks it natively).
  server: { proxy: { '/mdx': { target: 'https://api.mangadex.org', changeOrigin: true, rewrite: (p) => p.replace(/^\/mdx/, ''), headers: { 'User-Agent': 'Lumina-dev', Origin: '' } } } },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __UPDATE_FEED__: JSON.stringify(updateFeed),
  },
  base: './',
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 1500 },
});
