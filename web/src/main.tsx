import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { pwaInstallController, registerRexServiceWorker } from './protocol/pwaInstall';
import './styles.css';

pwaInstallController.start();
if (import.meta.env.PROD) void registerRexServiceWorker();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
