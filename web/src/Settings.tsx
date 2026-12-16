import { useEffect, useState } from 'react';
import type { AppStatus } from '../../core/types';
import { api, ApiError } from './api';
import { SteamKeyForm, TwitchKeyForm } from './Credentials';
import { STEAM_PRIVACY_SETTINGS } from './links';

const SYNC_MIN_MS = 3000;

export function Settings(props: { status: AppStatus; onStatus: (s: AppStatus) => void; refresh: () => Promise<void> }) {
  const { status, refresh } = props;
  const [hidden, setHidden] = useState<Array<{ appId: number; title: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const cov = status.coverage;
  const ach = status.achievements;

  const { onStatus } = props;
  useEffect(() => {
    void api.hidden().then(setHidden);
    void api.status().then(onStatus);
  }, [onStatus]);

  // Poll while enrichment runs, so progress is visible without blocking anything.
  useEffect(() => {
    if (!cov.running && !ach.running) return;
    const t = setInterval(() => void refresh(), 1500);
    return () => clearInterval(t);
  }, [cov.running, ach.running, refresh]);

  async function sync() {
    setBusy(true);
    setSyncing(true);
    setMessage(null);
    // The spinner shows for at least SYNC_MIN_MS so a fast sync still reads as "work happened".
    const minimum = new Promise((r) => setTimeout(r, SYNC_MIN_MS));
    try {
      const [{ report, status: next }] = await Promise.all([api.sync(), minimum]);
      setMessage(report.message);
      props.onStatus(next);
    } catch (e) {
      await minimum;
      setMessage(e instanceof ApiError ? e.message : 'Sync failed.');
    } finally {
      setSyncing(false);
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
        <div className="with-spinner">
          <button type="button" className={status.mode === 'demo' ? 'ghost' : 'primary'} disabled={busy} onClick={() => void sync()}>
            {syncing ? 'Syncing…' : status.mode === 'demo' ? 'Reload demo library' : 'Sync library'}
          </button>
          {syncing && <span className="spinner" role="status" aria-label="Syncing library" />}
        </div>

        {status.mode === 'demo' && (
          <div className="switch-account">
            <h4>Use your Steam library instead</h4>
            <p className="muted small">
              Add your Steam Web API key. The demo then closes (its data and feedback are discarded) and you’re asked
              for your SteamID.
            </p>
            <SteamKeyForm status={status} onStatus={props.onStatus} />
          </div>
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
        <h3>Achievements (Steam)</h3>
        {ach.privateProfile && (
          <p className="notice">
            Steam doesn't show your achievements. Set Steam Profile &gt; Edit &gt;{' '}
            <a href={STEAM_PRIVACY_SETTINGS} target="_blank" rel="noreferrer">
              Privacy Settings
            </a>{' '}
            &gt; Game details to "Public", then sync again.
          </p>
        )}
        {ach.note && <p className="notice">{ach.note}</p>}
        {ach.available || ach.played > 0 ? (
          <>
            <label htmlFor="ach" className="small">
              {ach.checked} of {ach.played} played games checked {ach.running && '· working in the background'}
            </label>
            <progress id="ach" max={ach.played || 1} value={ach.checked} />
            <p className="small">
              {ach.withAchievements} with achievements
              {ach.errors > 0 ? ` · ${ach.errors} to retry later` : ''}
              {status.mode === 'demo' ? ' (demo data)' : ''}.
            </p>
          </>
        ) : (
          <p className="muted">Not available without a Steam API key.</p>
        )}
        <p className="muted small">
          Which achievements you have, and how many players have each one, tell how far you've got in a game compared
          with everyone else. On a "no learning" evening, games you're good at rank a little higher. Only played games
          are checked, and again whenever you've played them since.
        </p>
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
        {status.mode !== 'demo' && (
          <>
            <h4>Steam</h4>
            <SteamKeyForm status={status} onStatus={props.onStatus} />
          </>
        )}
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
