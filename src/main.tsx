import { createRoot } from 'react-dom/client';
import { App } from './App';
import { recoverDevices } from './lib/devices';
import { initState } from './state';
import './styles.css';
import { Safe } from './components/Safe';
import { logNote, startDiagnostics } from './lib/diagnostics';
import { startImageRetry } from './lib/images';

startDiagnostics();
startImageRetry();

async function boot() {
  // Electron's preload defines window.lumina; on Android we install the native bridge.
  // Development only: /?mock (desktop) or /?mock=android runs the UI in a plain browser.
  if (import.meta.env.DEV && !(window as any).lumina && new URLSearchParams(location.search).has('mock')) {
    const { installWebMock } = await import('./platform/webmock');
    installWebMock();
  }
  if (!(window as any).lumina) {
    const { installAndroidBridge } = await import('./platform/android');
    await installAndroidBridge();
  }
  await initState();
  await recoverDevices();
  createRoot(document.getElementById('root')!).render(
    <Safe name="Lumina">
      <App />
    </Safe>,
  );
}

boot().catch((e) => {
  // Without this the window stayed empty, with nothing to press.
  logNote('error', 'Lumina could not start:', e);
  const Stop = () => {
    throw e;
  };
  createRoot(document.getElementById('root')!).render(
    <Safe name="Lumina">
      <Stop />
    </Safe>,
  );
});
