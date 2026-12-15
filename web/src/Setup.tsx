import { useState, type FormEvent } from 'react';
import type { AppStatus } from '../../core/types';
import { api, ApiError } from './api';

export function Setup({ status, onDone }: { status: AppStatus; onDone: (s: AppStatus) => void }) {
  const [steamId, setSteamId] = useState(status.steamId ?? '');
  const [busy, setBusy] = useState<'demo' | 'steam' | null>(null);
  const [message, setMessage] = useState<string | null>(status.lastSync && !status.lastSync.ok ? status.lastSync.message : null);

  async function run(kind: 'demo' | 'steam') {
    setBusy(kind);
    setMessage(null);
    try {
      const { report, status: next } = await api.setup(kind === 'demo' ? { mode: 'demo' } : { mode: 'steam', steamId });
      if (!report.ok) setMessage(report.message);
      onDone(next);
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'Something went wrong.');
    } finally {
      setBusy(null);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void run('steam');
  }

  return (
    <section className="setup" aria-labelledby="setup-title">
      <h2 id="setup-title">One game from what you already own.</h2>
      <p className="muted">Three quick questions, one pick. “Nothing fits tonight” is an answer too.</p>

      {message && (
        <p role="alert" className="notice">
          {message}
        </p>
      )}

      <div className="setup-options">
        <div className="panel">
          <h3>Try the demo</h3>
          <p className="muted">A sample library of 22 games. No accounts or keys needed.</p>
          <button type="button" className="primary" disabled={busy !== null} onClick={() => void run('demo')}>
            {busy === 'demo' ? 'Loading…' : 'Try demo'}
          </button>
        </div>

        <form className="panel" onSubmit={submit}>
          <h3>Import your Steam library</h3>
          <label htmlFor="steamid">SteamID64</label>
          <input
            id="steamid"
            inputMode="numeric"
            autoComplete="off"
            placeholder="7656119…"
            value={steamId}
            onChange={(e) => setSteamId(e.target.value)}
            aria-describedby="steamid-help"
            disabled={!status.steamKeyConfigured}
          />
          <p id="steamid-help" className="muted small">
            {status.steamKeyConfigured
              ? 'Your profile’s game details must be public. Nothing to tag or pick first.'
              : 'Set STEAM_API_KEY in .env on the server to enable import (see README).'}
          </p>
          <button
            type="submit"
            className="primary"
            disabled={busy !== null || !status.steamKeyConfigured || !/^\d{17}$/.test(steamId.trim())}
          >
            {busy === 'steam' ? 'Importing…' : 'Import library'}
          </button>
        </form>
      </div>
    </section>
  );
}
