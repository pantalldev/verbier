import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { demo } from './demo.ts';
import { STORY } from './guide.ts';
import { connect } from './live.ts';
import './style.css';

if (import.meta.env.MODE === 'pages') {
  connect(demo(`${import.meta.env.BASE_URL}demo.json`));
  // Links made before the demo existed went straight to a pull request.
  const old = /^#\/?((?:code|release)\/\d+)$/.exec(location.hash);
  if (old) location.replace(`#/github/${old[1]}`);
  else if (!location.hash) history.replaceState(null, '', `#${STORY}`);
}
createRoot(document.getElementById('root')!).render(<App />);
