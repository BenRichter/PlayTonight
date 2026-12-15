import { useId, useState, type FormEvent } from 'react';
import type { AppStatus } from '../../core/types';
import { api, ApiError } from './api';

type Source = AppStatus['credentials']['steamApiKey'];

function SourceNote({ source }: { source: Source }) {
  if (source === 'env') return <p className="muted small">Set in <code>.env</code> on this computer. Change it there.</p>;
  if (source === 'app') return <p className="small ok">✓ Saved on this computer.</p>;
  return null;
}

/** Write-only key entry. Values go to the local server and are never shown again. */
export function SteamKeyForm({ status, onStatus }: { status: AppStatus; onStatus: (s: AppStatus) => void }) {
  const id = useId();
  const source = status.credentials.steamApiKey;
  const [value, setValue] = useState('');
  const [editing, setEditing] = useState(source === 'none');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(patch: { steamApiKey: string | null }) {
    setBusy(true);
    setError(null);
    try {
      onStatus(await api.setCredentials(patch));
      setValue('');
      setEditing(patch.steamApiKey === null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save the key.');
    } finally {
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void save({ steamApiKey: value });
  }

  return (
    <div className="key-form">
      <SourceNote source={source} />
      {source !== 'env' && editing && (
        <form onSubmit={submit}>
          <label htmlFor={id}>Steam Web API key</label>
          <div className="inline">
            <input
              id={id}
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              aria-describedby={`${id}-help`}
            />
            <button type="submit" className="primary" disabled={busy || !value.trim()}>
              Save
            </button>
          </div>
          <p id={`${id}-help`} className="muted small">
            Get one at{' '}
            <a href="https://steamcommunity.com/dev/apikey" target="_blank" rel="noreferrer">
              steamcommunity.com/dev/apikey
            </a>{' '}
            (domain: <code>localhost</code>). It's stored only on this computer and never shown again.
          </p>
        </form>
      )}
      {source === 'app' && !editing && (
        <div className="actions tight">
          <button type="button" className="ghost" onClick={() => setEditing(true)}>
            Replace
          </button>
          <button type="button" className="ghost danger" disabled={busy} onClick={() => void save({ steamApiKey: null })}>
            Remove
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="notice error">
          {error}
        </p>
      )}
    </div>
  );
}

export function TwitchKeyForm({ status, onStatus }: { status: AppStatus; onStatus: (s: AppStatus) => void }) {
  const idId = useId();
  const secretId = useId();
  const src = status.credentials;
  const anyEnv = src.twitchClientId === 'env' || src.twitchClientSecret === 'env';
  const saved = src.twitchClientId === 'app' && src.twitchClientSecret === 'app';
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [editing, setEditing] = useState(!saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(patch: { twitchClientId: string | null; twitchClientSecret: string | null }) {
    setBusy(true);
    setError(null);
    try {
      onStatus(await api.setCredentials(patch));
      setClientId('');
      setSecret('');
      setEditing(patch.twitchClientId === null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  }

  if (anyEnv) return <SourceNote source="env" />;

  return (
    <div className="key-form">
      {saved && <SourceNote source="app" />}
      {editing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save({ twitchClientId: clientId, twitchClientSecret: secret });
          }}
        >
          <label htmlFor={idId}>Twitch Client ID</label>
          <input id={idId} autoComplete="off" spellCheck={false} value={clientId} onChange={(e) => setClientId(e.target.value)} />
          <label htmlFor={secretId}>Twitch Client Secret</label>
          <input
            id={secretId}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
          />
          <p className="muted small">
            Optional, for genres and play modes. IGDB is free for personal use; it only needs a Twitch account as a
            developer login (no streaming).
          </p>
          <details className="howto">
            <summary>How to get these (about 5 minutes)</summary>
            <ol className="small">
              <li>Create a free Twitch account and turn on two-factor authentication (required for the developer console).</li>
              <li>
                Open{' '}
                <a href="https://dev.twitch.tv/console/apps" target="_blank" rel="noreferrer">
                  dev.twitch.tv/console/apps
                </a>{' '}
                → <em>Register Your Application</em>.
              </li>
              <li>
                <strong>Name:</strong> anything, e.g. <code>PlayTonight</code>.
              </li>
              <li>
                <strong>OAuth Redirect URLs:</strong> type <code>http://localhost</code> and click <em>Add</em>. IGDB
                doesn’t use it, but the form requires one.
              </li>
              <li>
                <strong>Category:</strong> <em>Application Integration</em>.
              </li>
              <li>
                <strong>Client Type: Confidential</strong> — only confidential clients get a client secret. (Not
                “Public”.)
              </li>
              <li>
                Create, then open the app via <em>Manage</em>, copy the <strong>Client ID</strong>, click{' '}
                <em>New Secret</em> and copy the <strong>Client Secret</strong> (shown once).
              </li>
            </ol>
          </details>
          <button type="submit" className="primary" disabled={busy || !clientId.trim() || !secret.trim()}>
            Save
          </button>
        </form>
      ) : (
        <div className="actions tight">
          <button type="button" className="ghost" onClick={() => setEditing(true)}>
            Replace
          </button>
          <button
            type="button"
            className="ghost danger"
            disabled={busy}
            onClick={() => void save({ twitchClientId: null, twitchClientSecret: null })}
          >
            Remove
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="notice error">
          {error}
        </p>
      )}
    </div>
  );
}
