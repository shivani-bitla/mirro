import React from 'react';
import { createRoot } from 'react-dom/client';
import './links.js';
import App from './App.jsx';
import { Overlays } from './ui/overlays.jsx';
import '@fontsource-variable/geist/index.css';
import '@fontsource-variable/geist/wght-italic.css'; // only downloaded once a board has italic text
import './styles.css';

createRoot(document.getElementById('root')).render(<><App /><Overlays /></>);
