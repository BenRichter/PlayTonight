// Steam achievements: my unlocks (ISteamUserStats/GetPlayerAchievements) plus global unlock
// rates (GetGlobalAchievementPercentagesForApp). Only played games are checked, one at a time,
// in the background. Queue state lives in the `achievements` table, so it resumes after a restart.
import { readFileSync } from 'node:fs';
import type { AchievementReport, AchievementStats } from '../core/types';
import { ProviderError } from './igdb';
import type { Store } from './store';

export type AchievementResult =
  | { kind: 'ok'; stats: AchievementStats }
  /** The game has no achievements (Steam: "Requested app has no stats"). */
  | { kind: 'none' }
  /** The profile's game details aren't public. */
  | { kind: 'private' };

export interface AchievementProvider {
  fetch(appId: number): Promise<AchievementResult>;
}

interface PlayerStatsResponse {
  playerstats?: {
    success?: boolean;
    error?: string;
    achievements?: Array<{ apiname?: string; achieved?: number }>;
  };
}

interface GlobalPercentagesResponse {
  achievementpercentages?: { achievements?: Array<{ name?: string; percent?: number | string }> };
}

export class SteamAchievementsClient implements AchievementProvider {
  constructor(
    private readonly apiKey: string,
    private readonly steamId: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 20_000,
  ) {}

  private async get(url: URL): Promise<{ status: number; body: unknown }> {
    let res: Response;
    try {
      res = await this.fetchImpl(url, { signal: AbortSignal.timeout(this.timeoutMs) });
    } catch {
      // Never include the URL or the cause: the URL carries the API key.
      throw new ProviderError('Steam could not be reached', true);
    }
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      /* non-JSON error page */
    }
    return { status: res.status, body };
  }

  async fetch(appId: number): Promise<AchievementResult> {
    const url = new URL('https://api.steampowered.com/ISteamUserStats/GetPlayerAchievements/v1/');
    url.searchParams.set('key', this.apiKey);
    url.searchParams.set('steamid', this.steamId);
    url.searchParams.set('appid', String(appId));
    const { status, body } = await this.get(url);
    const ps = (body as PlayerStatsResponse | null)?.playerstats;
    const error = (ps?.error ?? '').toLowerCase();
    if (error.includes('not public')) return { kind: 'private' };
    if (error.includes('no stats')) return { kind: 'none' };
    if (status === 429 || status >= 500) throw new ProviderError(`Steam responded with HTTP ${status}`, true);
    if (status !== 200 || !ps || ps.success === false) {
      throw new ProviderError(`Steam responded with HTTP ${status}${status === 401 || status === 403 ? ' (check STEAM_API_KEY)' : ''}`, false);
    }
    const list = Array.isArray(ps.achievements) ? ps.achievements : [];
    if (list.length === 0) return { kind: 'none' };
    const unlockedNames = list.filter((a) => a.achieved === 1 && a.apiname).map((a) => a.apiname!);
    let rarestPercent: number | null = null;
    if (unlockedNames.length > 0) rarestPercent = await this.rarest(appId, new Set(unlockedNames));
    return { kind: 'ok', stats: { total: list.length, unlocked: unlockedNames.length, rarestPercent } };
  }

  /** Global unlock rate of the rarest of my achievements. Null if Steam has no rates. */
  private async rarest(appId: number, mine: Set<string>): Promise<number | null> {
    const url = new URL('https://api.steampowered.com/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/');
    url.searchParams.set('gameid', String(appId));
    const { status, body } = await this.get(url);
    if (status === 429 || status >= 500) throw new ProviderError(`Steam responded with HTTP ${status}`, true);
    const list = (body as GlobalPercentagesResponse | null)?.achievementpercentages?.achievements;
    if (status !== 200 || !Array.isArray(list)) return null;
    let min: number | null = null;
    for (const a of list) {
      const p = Number(a.percent);
      if (!a.name || !mine.has(a.name) || !Number.isFinite(p) || p < 0) continue;
      if (min === null || p < min) min = p;
    }
    return min === null ? null : Math.round(min * 10) / 10;
  }
}

/** Demo data: `{ "<appId>": { total, unlocked, rarestPercent } | "none" }`. */
export class FixtureAchievementProvider implements AchievementProvider {
  private readonly data: Record<string, AchievementStats | 'none'>;
  constructor(path: string) {
    this.data = JSON.parse(readFileSync(path, 'utf8')) as Record<string, AchievementStats | 'none'>;
  }
  async fetch(appId: number): Promise<AchievementResult> {
    const d = this.data[String(appId)];
    return !d || d === 'none' ? { kind: 'none' } : { kind: 'ok', stats: d };
  }
}

export interface AchievementWorkerOptions {
  /** Pause between games, to stay well inside Steam's rate limits. */
  delayMs?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  /** After "profile not public", wait this long before trying again. */
  privateRecheckMs?: number;
  now?: () => number;
  log?: (msg: string) => void;
}

export class AchievementWorker {
  private running: Promise<void> | null = null;
  private generation = 0;
  private note: string | null = null;
  private privateProfile = false;
  private readonly delayMs: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly privateRecheckMs: number;
  private readonly now: () => number;
  private readonly log: (msg: string) => void;

  constructor(
    private readonly store: Store,
    private provider: AchievementProvider | null = null,
    opts: AchievementWorkerOptions = {},
  ) {
    this.delayMs = opts.delayMs ?? 300;
    this.baseBackoffMs = opts.baseBackoffMs ?? 60_000;
    this.maxBackoffMs = opts.maxBackoffMs ?? 6 * 60 * 60_000;
    this.privateRecheckMs = opts.privateRecheckMs ?? 24 * 60 * 60_000;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? (() => {});
  }

  setProvider(provider: AchievementProvider | null, note: string | null = null): void {
    this.provider = provider;
    this.note = note;
    this.privateProfile = false;
    this.generation++;
  }

  report(): AchievementReport {
    return {
      ...this.store.achievementCoverage(),
      running: this.running !== null,
      available: this.provider !== null,
      privateProfile: this.privateProfile,
      note: this.note,
    };
  }

  start(): void {
    if (!this.provider || this.running) return;
    const gen = this.generation;
    this.running = this.loop(gen).finally(() => {
      this.running = null;
      if (gen !== this.generation) this.start();
    });
  }

  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  stop(): void {
    this.setProvider(null);
  }

  private async loop(gen: number): Promise<void> {
    let failures = 0;
    while (this.provider && gen === this.generation) {
      const provider = this.provider;
      const [appId] = this.store.dueForAchievements(1, this.now());
      if (appId === undefined) return;
      const at = new Date(this.now()).toISOString();
      try {
        const r = await provider.fetch(appId);
        if (gen !== this.generation) return;
        if (r.kind === 'private') {
          this.store.markAchievementsRetry(appId, 'private', null, this.now() + this.privateRecheckMs, at);
          this.note = null;
          this.privateProfile = true; // the client shows how to fix it, with a link
          return; // the whole profile is private: don't hammer every game
        }
        this.store.saveAchievements(appId, r.kind === 'ok' ? r.stats : null, at);
        this.note = null;
        this.privateProfile = false;
        failures = 0;
      } catch (e) {
        if (gen !== this.generation) return;
        const msg = e instanceof Error ? e.message : String(e);
        const temporary = !(e instanceof ProviderError) || e.temporary;
        this.log(`achievements for ${appId} failed: ${msg}`);
        const attempts = this.store.achievementAttempts(appId);
        const backoff = temporary ? Math.min(this.maxBackoffMs, this.baseBackoffMs * 2 ** attempts) : this.maxBackoffMs;
        this.store.markAchievementsRetry(appId, 'error', msg, this.now() + backoff, at);
        // Permanent errors (bad key) or Steam being down: stop; the next sync or restart resumes.
        if (!temporary || ++failures >= 3) {
          this.note = `Achievements could not be loaded: ${msg}.`;
          this.privateProfile = false;
          return;
        }
      }
      if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs));
    }
  }
}
