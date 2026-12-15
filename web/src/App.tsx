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
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <p className="brand">
            <img className="brand-logo" src="/favicon.svg" alt="" width={28} height={28} />
            Play Tonight
          </p>
          {!needsSetup && (
            <nav aria-label="Main" className="tabs">
              <button
                type="button"
                className={view === 'picker' ? 'tab active' : 'tab'}
                aria-current={view === 'picker' ? 'page' : undefined}
                onClick={() => setView('picker')}
              >
                Tonight
              </button>
              <button
                type="button"
                className={view === 'settings' ? 'tab active' : 'tab'}
                aria-current={view === 'settings' ? 'page' : undefined}
                onClick={() => setView('settings')}
              >
                Library
              </button>
            </nav>
          )}
        </div>
      </header>
      <main className="shell">
        {needsSetup ? (
          <Setup status={status} onDone={setStatus} />
        ) : view === 'settings' ? (
          <Settings status={status} onStatus={setStatus} refresh={refresh} />
        ) : (
          <Picker installAvailable={status.install.available} />
        )}
      </main>
    </>
  );
}
