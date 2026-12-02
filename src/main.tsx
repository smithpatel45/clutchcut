import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { GOOGLE_FONTS_URL } from './lib/presets';
import './styles.css';

// Display fonts for titles & callouts
const link = document.createElement('link');
link.rel = 'stylesheet';
link.href = GOOGLE_FONTS_URL;
document.head.appendChild(link);

function Unsupported() {
  return (
    <div style={{ display: 'grid', placeItems: 'center', height: '100%', padding: 24, textAlign: 'center' }}>
      <div style={{ maxWidth: 520 }}>
        <h2>Your browser can't run ClutchCut yet</h2>
        <p style={{ color: '#8b93a7', lineHeight: 1.6 }}>
          ClutchCut edits video locally using WebCodecs. Please open it in a recent version of <b>Chrome</b> or <b>Edge</b> on a desktop computer.
        </p>
      </div>
    </div>
  );
}

const supported = typeof window.VideoDecoder === 'function' && typeof window.VideoEncoder === 'function' && typeof OffscreenCanvas === 'function';

createRoot(document.getElementById('root')!).render(<StrictMode>{supported ? <App /> : <Unsupported />}</StrictMode>);
