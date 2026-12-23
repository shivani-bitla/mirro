import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { Overlays } from './ui/overlays.jsx';
import '@fontsource-variable/geist/index.css';
import '@fontsource-variable/geist/wght-italic.css'; // only downloaded once a board has italic text
import './styles.css';

// accept path-style links too: /b/<id>?token=... and /s/<token>
{
  const m = location.pathname.match(/^\/(b|s)\/([A-Za-z0-9_-]+)\/?$/);
  if (m) history.replaceState(null, '', `/#/${m[1]}/${m[2]}${location.search}`);
}

createRoot(document.getElementById('root')).render(<><App /><Overlays /></>);
