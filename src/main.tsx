import { createRoot } from 'react-dom/client';
import { App } from './App';
import { initState } from './state';
import './styles.css';

initState().then(() => {
  createRoot(document.getElementById('root')!).render(<App />);
});
