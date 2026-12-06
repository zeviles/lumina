import { createRoot } from 'react-dom/client';
import { App } from './App';
import { initState } from './state';
import './styles.css';

async function boot() {
  // Electron's preload defines window.lumina; on Android we install the native bridge.
  if (!(window as any).lumina) {
    const { installAndroidBridge } = await import('./platform/android');
    await installAndroidBridge();
  }
  await initState();
  createRoot(document.getElementById('root')!).render(<App />);
}

void boot();
