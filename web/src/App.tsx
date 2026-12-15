import { useCallback, useEffect, useState } from 'react';
import type { AppStatus } from '../../core/types';
import { api } from './api';
import { Picker } from './Picker';
import { Settings } from './Settings';
import { Setup } from './Setup';

type View = 'picker' | 'settings';

export function App() {
  const [status, setStatus] = useState<AppStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>('picker');

  const refresh = useCallback(async () => {
    try {
      setStatus(await api.status());
      setError(null);
    } catch {
      setError('Can’t reach the local server. Is `npm run dev` running?');
    }
  }, []);

  useEffect(() => {
    api.status().then(setStatus, () => setError('Can’t reach the local server. Is `npm run dev` running?'));
  }, []);

  if (error) {
    return (
      <main className="shell">
        <p role="alert" className="notice error">
          {error}
        </p>
      </main>
    );
  }
  if (!status) return <main className="shell" aria-busy="true" />;

  const needsSetup = status.mode === 'none' || status.gameCount === 0;

  return (
    <div className="shell">
      <header className="top">
        <h1 className="brand">
          <button type="button" className="linklike" onClick={() => setView('picker')}>
            Play Tonight
          </button>
        </h1>
        {!needsSetup && (
          <nav aria-label="Main">
            {view === 'picker' ? (
              <button type="button" className="ghost" onClick={() => setView('settings')}>
                Library &amp; settings
              </button>
            ) : (
              <button type="button" className="ghost" onClick={() => setView('picker')}>
                ← Back to picker
              </button>
            )}
          </nav>
        )}
      </header>
      <main>
        {needsSetup ? (
          <Setup status={status} onDone={setStatus} />
        ) : view === 'settings' ? (
          <Settings status={status} onStatus={setStatus} refresh={refresh} />
        ) : (
          <Picker />
        )}
      </main>
    </div>
  );
}
