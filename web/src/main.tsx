import '@fontsource-variable/newsreader/opsz.css';
import '@fontsource-variable/newsreader/opsz-italic.css';
import '@fontsource-variable/instrument-sans/wght.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import '@fontsource/ibm-plex-mono/latin-500.css';
import './styles/index.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { addressChanged, bootstrapToken } from './api/client';
import { Gate } from './components/Gate';
import { initReading } from './lib/reading';
import { initTheme } from './lib/theme';
import { Shell } from './Shell';

// Before the first paint, so the page never flashes the wrong theme.
initTheme();
initReading();

const container = document.getElementById('root');
if (!container) throw new Error('index.html is missing #root');
const root = createRoot(container);

// A new link pasted into this tab (e.g. as the Gate asks) changes only the
// `#…`, which doesn't load the page: load it, so the link is used. Another
// project's address is followed in place (Shell).
window.addEventListener('hashchange', () => {
  if (addressChanged()) window.location.reload();
});

bootstrapToken().then((boot) => {
  root.render(
    <StrictMode>
      {boot.ok ? (
        <Shell token={boot.token} initialProject={boot.project} />
      ) : (
        <Gate reason={boot.reason} />
      )}
    </StrictMode>,
  );
});
