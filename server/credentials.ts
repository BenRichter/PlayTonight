// API credentials, held only by the local server. Never sent to the browser.
// Sources, in order: environment (.env) → saved in-app (secrets file, mode 0600).
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type CredentialKey = 'steamApiKey' | 'twitchClientId' | 'twitchClientSecret';
export type CredentialSource = 'env' | 'app' | 'none';
export type CredentialValues = Partial<Record<CredentialKey, string>>;

const KEYS: CredentialKey[] = ['steamApiKey', 'twitchClientId', 'twitchClientSecret'];

/** Format checks only — they catch paste mistakes, not validity. */
const FORMAT: Record<CredentialKey, RegExp> = {
  steamApiKey: /^[0-9A-F]{32}$/i,
  twitchClientId: /^[a-z0-9]{20,40}$/i,
  twitchClientSecret: /^[a-z0-9]{20,40}$/i,
};

export class CredentialError extends Error {}

export class CredentialStore {
  private saved: CredentialValues = {};

  /** `path` null keeps saved values in memory only (tests). */
  constructor(
    private readonly path: string | null,
    private readonly env: CredentialValues = {},
  ) {
    if (path && existsSync(path)) {
      try {
        const raw = JSON.parse(readFileSync(path, 'utf8')) as CredentialValues;
        for (const k of KEYS) if (typeof raw[k] === 'string' && raw[k]) this.saved[k] = raw[k];
      } catch {
        // Unreadable file: start empty rather than crash; it is overwritten on next save.
      }
    }
  }

  get(key: CredentialKey): string | null {
    return this.env[key] || this.saved[key] || null;
  }

  source(key: CredentialKey): CredentialSource {
    return this.env[key] ? 'env' : this.saved[key] ? 'app' : 'none';
  }

  sources(): Record<CredentialKey, CredentialSource> {
    return { steamApiKey: this.source('steamApiKey'), twitchClientId: this.source('twitchClientId'), twitchClientSecret: this.source('twitchClientSecret') };
  }

  /** Set (string) or remove (null) saved values. Values from .env can't be changed here. */
  update(patch: Partial<Record<CredentialKey, string | null>>): void {
    const next = { ...this.saved };
    for (const k of KEYS) {
      if (!(k in patch)) continue;
      if (this.env[k]) throw new CredentialError(`${k} is set in .env; change it there.`);
      const v = patch[k];
      if (v === null || v === '') {
        delete next[k];
        continue;
      }
      if (typeof v !== 'string') throw new CredentialError(`invalid ${k}`);
      const trimmed = v.trim();
      if (!FORMAT[k].test(trimmed)) throw new CredentialError(`That doesn't look like a valid ${LABEL[k]}.`);
      next[k] = trimmed;
    }
    this.persist(next);
    this.saved = next;
  }

  private persist(values: CredentialValues): void {
    if (!this.path) return;
    if (Object.keys(values).length === 0) {
      rmSync(this.path, { force: true });
      return;
    }
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(values), { mode: 0o600 });
    chmodSync(tmp, 0o600); // in case the file pre-existed with wider permissions
    renameSync(tmp, this.path);
  }
}

const LABEL: Record<CredentialKey, string> = {
  steamApiKey: 'Steam Web API key (32 hex characters)',
  twitchClientId: 'Twitch Client ID',
  twitchClientSecret: 'Twitch Client Secret',
};
