import { useEffect, useState, type FormEvent } from 'react';
import type { AppStatus } from '../../core/types';
import { api, ApiError } from './api';
import { SteamKeyForm, TwitchKeyForm } from './Credentials';

export function Settings(props: { status: AppStatus; onStatus: (s: AppStatus) => void; refresh: () => Promise<void> }) {
  const { status, refresh } = props;
  const [hidden, setHidden] = useState<Array<{ appId: number; title: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [steamId, setSteamId] = useState('');
  const cov = status.coverage;

  const { onStatus } = props;
  useEffect(() => {
    void api.hidden().then(setHidden);
    void api.status().then(onStatus);
  }, [onStatus]);

  // Poll while enrichment runs, so progress is visible without blocking anything.
  useEffect(() => {
    if (!cov.running) return;
    const t = setInterval(() => void refresh(), 1500);
    return () => clearInterval(t);
  }, [cov.running, refresh]);

  async function sync() {
    setBusy(true);
    setMessage(null);
    try {
      const { report, status: next } = await api.sync();
      setMessage(report.message);
      props.onStatus(next);
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'Sync failed.');
    } finally {
      setBusy(false);
    }
  }

  async function reset() {
    if (!window.confirm('Start over? This clears the library, feedback and hidden games on this machine.')) return;
    props.onStatus(await api.reset());
  }

  async function retryLookups() {
    setBusy(true);
    try {
      const { queued, status: next } = await api.retryLookups();
      setMessage(`Looking up ${queued} game${queued === 1 ? '' : 's'} again.`);
      props.onStatus(next);
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'Retry failed.');
    } finally {
      setBusy(false);
    }
  }

  async function importSteam(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const { report, status: next } = await api.setup({ mode: 'steam', steamId: steamId.trim() });
      setMessage(report.message);
      props.onStatus(next);
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : 'Import failed.');
    } finally {
      setBusy(false);
    }
  }

  async function unhide(appId: number) {
    await api.unhide(appId);
    setHidden((h) => h.filter((g) => g.appId !== appId));
  }

  const done = cov.enriched + cov.unmatched;
  const pct = cov.total ? Math.round((done / cov.total) * 100) : 0;

  return (
    <section className="settings" aria-labelledby="settings-title">
      <h2 id="settings-title">Library &amp; settings</h2>

      <div className="panel">
        <h3>Library</h3>
        <p>
          {status.mode === 'demo' ? 'Demo library' : `Steam account ${status.steamId}`} · {status.gameCount} games
        </p>
        {status.lastSync && (
          <p className={status.lastSync.ok ? 'muted small' : 'notice'}>
            Last sync {new Date(status.lastSync.at).toLocaleString()}: {status.lastSync.message}
          </p>
        )}
        {message && (
          <p role="status" className="muted small">
            {message}
          </p>
        )}
        <button type="button" className={status.mode === 'demo' ? 'ghost' : 'primary'} disabled={busy} onClick={() => void sync()}>
          {busy ? 'Syncing…' : status.mode === 'demo' ? 'Reload demo library' : 'Sync library'}
        </button>

        {status.mode === 'demo' && (
          <form className="switch-account" onSubmit={(e) => void importSteam(e)}>
            <h4>Use your Steam library instead</h4>
            <label htmlFor="settings-steamid">SteamID64</label>
            <input
              id="settings-steamid"
              inputMode="numeric"
              autoComplete="off"
              placeholder="7656119…"
              value={steamId}
              onChange={(e) => setSteamId(e.target.value)}
              aria-describedby="settings-steamid-help"
            />
            <p id="settings-steamid-help" className="muted small">
              Shown on{' '}
              <a href="https://store.steampowered.com/account/" target="_blank" rel="noreferrer">
                your Steam account page
              </a>
              . Game details must be public. Replaces the demo library and its feedback; API keys are kept.
              {!status.steamKeyConfigured && ' Add your Steam API key under “API keys” first.'}
            </p>
            <button
              type="submit"
              className="primary"
              disabled={busy || !status.steamKeyConfigured || !/^\d{17}$/.test(steamId.trim())}
            >
              {busy ? 'Importing…' : 'Import Steam library'}
            </button>
          </form>
        )}
      </div>

      <div className="panel">
        <h3>Game details (IGDB)</h3>
        {cov.providerNote && <p className="notice">{cov.providerNote}</p>}
        <label htmlFor="cov" className="small">
          {done} of {cov.total} looked up {cov.running && '· working in the background'}
        </label>
        <progress id="cov" max={cov.total || 1} value={done} aria-valuetext={`${pct}%`} />
        <dl className="stats">
          <div>
            <dt>Enriched</dt>
            <dd>{cov.enriched}</dd>
          </div>
          <div>
            <dt>Not found</dt>
            <dd>{cov.unmatched}</dd>
          </div>
          <div>
            <dt>Pending</dt>
            <dd>{cov.pending}</dd>
          </div>
          <div>
            <dt>Temporary errors</dt>
            <dd>{cov.error}</dd>
          </div>
        </dl>
        <p className="muted small">
          The picker works while this runs; unknown games just get fewer reasons. Games not found are checked again
          automatically after 30 days.
        </p>
        {cov.providerAvailable && cov.unmatched + cov.error > 0 && (
          <button type="button" className="ghost" disabled={busy || cov.running} onClick={() => void retryLookups()}>
            Retry {cov.unmatched + cov.error} lookup{cov.unmatched + cov.error === 1 ? '' : 's'} now
          </button>
        )}
      </div>

      <div className="panel">
        <h3>Installed games</h3>
        {status.install.available ? (
          <p>
            {status.install.installedCount} installed in {status.install.libraries} library folder
            {status.install.libraries === 1 ? '' : 's'}
            {status.mode === 'demo' ? ' (demo data)' : ''}.
          </p>
        ) : (
          <p className="muted">Unknown.</p>
        )}
        {status.install.note && <p className="notice">{status.install.note}</p>}
        <p className="muted small">
          Read from the local Steam client's manifest files on this computer (no API, nothing uploaded). Updates within
          about 30 seconds after you install or uninstall a game.
        </p>
      </div>

      <div className="panel">
        <h3>API keys</h3>
        <p className="muted small">
          Kept by the local server only (<code>data/secrets.json</code>, readable by your user only). The browser can set
          or remove them but never read them back.
        </p>
        <h4>Steam</h4>
        <SteamKeyForm status={status} onStatus={props.onStatus} />
        <h4>IGDB (via Twitch)</h4>
        <TwitchKeyForm status={status} onStatus={props.onStatus} />
      </div>

      <div className="panel">
        <h3>Hidden games</h3>
        {hidden.length === 0 ? (
          <p className="muted">None.</p>
        ) : (
          <ul className="hidden-list">
            {hidden.map((g) => (
              <li key={g.appId}>
                {g.title}{' '}
                <button type="button" className="chip" onClick={() => void unhide(g.appId)}>
                  Unhide
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="panel">
        <h3>Start over</h3>
        <p className="muted small">Leave the demo or switch accounts. Clears library, feedback and hidden games; API keys are kept.</p>
        <button type="button" className="ghost danger" onClick={() => void reset()}>
          Start over
        </button>
      </div>
    </section>
  );
}
