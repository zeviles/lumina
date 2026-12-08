import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.lumina.player',
  appName: 'Lumina',
  webDir: 'dist',
  backgroundColor: '#07060f',
  server: {
    androidScheme: 'https',
    // Jellyfin servers on a home network usually use plain http.
    cleartext: true,
  },
  android: {
    // The page (https://localhost) loads media from the app's own local server on http://127.0.0.1.
    allowMixedContent: true,
    // Test builds only (LUMINA_WEBDEBUG=1): lets Chrome DevTools attach to the app's WebView.
    webContentsDebuggingEnabled: process.env.LUMINA_WEBDEBUG === '1',
  },
  plugins: {
    SystemBars: { insetsHandling: 'css', style: 'DARK' },
  },
};

export default config;
