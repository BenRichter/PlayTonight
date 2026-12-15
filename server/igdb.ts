// IGDB metadata adapter. Kept separate from ranking: it only produces normalised
// MetadataResult values. Steam App IDs are resolved through external_games
// filtered by external_game_source (the deprecated `category` field is not used).
import { readFileSync } from 'node:fs';
import { MODE_MAP } from '../core/config';
import type { PlayMode } from '../core/types';
import type { MetadataResult } from './store';

export interface MetadataProvider {
  readonly name: 'igdb' | 'fixture';
  /** Max App IDs per lookup call. */
  readonly batchSize: number;
  /** Resolves App IDs. `null` = no match (cache as unmatched). Throws on temporary failure. */
  lookup(appIds: number[]): Promise<Map<number, MetadataResult | null>>;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly temporary: boolean,
  ) {
    super(message);
  }
}

interface IgdbNamed {
  name?: string;
  slug?: string;
}
export interface IgdbGame {
  id: number;
  name?: string;
  summary?: string;
  cover?: { image_id?: string };
  genres?: IgdbNamed[];
  themes?: IgdbNamed[];
  game_modes?: IgdbNamed[];
}
export interface IgdbExternalGame {
  game?: number;
  uid?: string;
}

export function normalizeIgdbGame(g: IgdbGame): MetadataResult {
  const names = (xs?: IgdbNamed[]) => (xs ?? []).map((x) => x.name).filter((n): n is string => !!n);
  const rawModes = names(g.game_modes);
  const modes = new Set<PlayMode>();
  for (const m of g.game_modes ?? []) {
    const key = (m.slug ?? m.name ?? '').toLowerCase();
    const mapped = MODE_MAP[key] ?? MODE_MAP[(m.name ?? '').toLowerCase()];
    if (mapped) modes.add(mapped);
  }
  return {
    providerId: g.id,
    genres: names(g.genres),
    themes: names(g.themes),
    modes: [...modes],
    rawModes,
    summary: g.summary?.trim() || null,
    coverImageId: g.cover?.image_id && /^[a-z0-9]+$/i.test(g.cover.image_id) ? g.cover.image_id : null,
  };
}

/** Combines external_games and games responses into a per-App-ID result. */
export function joinResults(
  appIds: number[],
  external: IgdbExternalGame[],
  games: IgdbGame[],
): Map<number, MetadataResult | null> {
  const gameByApp = new Map<number, number>();
  for (const e of external) {
    const appId = Number(e.uid);
    if (!Number.isInteger(appId) || typeof e.game !== 'number') continue;
    // Keep the first mapping per uid; IGDB can list duplicates.
    if (!gameByApp.has(appId)) gameByApp.set(appId, e.game);
  }
  const gameById = new Map(games.map((g) => [g.id, g]));
  const out = new Map<number, MetadataResult | null>();
  for (const appId of appIds) {
    const gid = gameByApp.get(appId);
    const g = gid === undefined ? undefined : gameById.get(gid);
    out.set(appId, g ? normalizeIgdbGame(g) : null);
  }
  return out;
}

const DEFAULT_STEAM_SOURCE_ID = 1;

export interface IgdbClientOptions {
  clientId: string;
  clientSecret: string;
  fetchImpl?: typeof fetch;
  /** Minimum ms between request starts. IGDB allows 4 req/s. */
  minIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export class IgdbClient implements MetadataProvider {
  readonly name = 'igdb' as const;
  readonly batchSize = 100;
  private token: { value: string; expiresAt: number } | null = null;
  private steamSourceId: number | null = null;
  private nextSlot = 0;
  private readonly fetchImpl: typeof fetch;
  private readonly minIntervalMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly opts: IgdbClientOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.minIntervalMs = opts.minIntervalMs ?? 260;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private async getToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 60_000) return this.token.value;
    const url = new URL('https://id.twitch.tv/oauth2/token');
    url.searchParams.set('client_id', this.opts.clientId);
    url.searchParams.set('client_secret', this.opts.clientSecret);
    url.searchParams.set('grant_type', 'client_credentials');
    let res: Response;
    try {
      res = await this.fetchImpl(url, { method: 'POST', signal: AbortSignal.timeout(15_000) });
    } catch (e) {
      throw new ProviderError(`Twitch auth unreachable: ${(e as Error).message}`, true);
    }
    if (!res.ok) {
      throw new ProviderError(`Twitch auth failed with HTTP ${res.status}`, res.status >= 500 || res.status === 429);
    }
    const body = (await res.json()) as { access_token: string; expires_in: number };
    this.token = { value: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
    return this.token.value;
  }

  private async throttle(): Promise<void> {
    const now = Date.now();
    const wait = Math.max(0, this.nextSlot - now);
    this.nextSlot = Math.max(now, this.nextSlot) + this.minIntervalMs;
    if (wait > 0) await this.sleep(wait);
  }

  async query<T>(endpoint: string, body: string, retriedAuth = false): Promise<T> {
    const token = await this.getToken();
    await this.throttle();
    let res: Response;
    try {
      res = await this.fetchImpl(`https://api.igdb.com/v4/${endpoint}`, {
        method: 'POST',
        headers: {
          'Client-ID': this.opts.clientId,
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'Content-Type': 'text/plain',
        },
        body,
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      throw new ProviderError(`IGDB unreachable: ${(e as Error).message}`, true);
    }
    if (res.status === 401 && !retriedAuth) {
      this.token = null;
      return this.query<T>(endpoint, body, true);
    }
    if (!res.ok) {
      throw new ProviderError(`IGDB ${endpoint} HTTP ${res.status}`, res.status === 429 || res.status >= 500);
    }
    return (await res.json()) as T;
  }

  private async resolveSteamSource(): Promise<number> {
    if (this.steamSourceId !== null) return this.steamSourceId;
    const rows = await this.query<Array<{ id: number; name?: string }>>(
      'external_game_sources',
      'fields id,name; where name = "Steam"; limit 10;',
    );
    this.steamSourceId = rows.find((r) => r.name === 'Steam')?.id ?? DEFAULT_STEAM_SOURCE_ID;
    return this.steamSourceId;
  }

  async lookup(appIds: number[]): Promise<Map<number, MetadataResult | null>> {
    if (appIds.length === 0) return new Map();
    if (appIds.length > this.batchSize) throw new Error(`batch too large: ${appIds.length}`);
    const source = await this.resolveSteamSource();
    const uids = appIds.map((id) => `"${id}"`).join(',');
    const external = await this.query<IgdbExternalGame[]>(
      'external_games',
      `fields game,uid; where external_game_source = ${source} & uid = (${uids}); limit 500;`,
    );
    // One IGDB game per App ID (first mapping wins, as in joinResults).
    const firstByUid = new Map<string, number>();
    for (const e of external) if (e.uid && typeof e.game === 'number' && !firstByUid.has(e.uid)) firstByUid.set(e.uid, e.game);
    const gameIds = [...new Set(firstByUid.values())];
    const games = gameIds.length
      ? await this.query<IgdbGame[]>(
          'games',
          `fields name,summary,cover.image_id,genres.name,themes.name,game_modes.name,game_modes.slug; where id = (${gameIds.join(',')}); limit 500;`,
        )
      : [];
    return joinResults(appIds, external, games);
  }
}

/** Demo provider: same IGDB response shapes, read from a fixture, with a delay so progress is visible. */
export class FixtureMetadataProvider implements MetadataProvider {
  readonly name = 'fixture' as const;
  private readonly data: { externalGames: IgdbExternalGame[]; games: IgdbGame[] };
  constructor(
    path: string,
    readonly batchSize = 4,
    private readonly delayMs = 900,
  ) {
    this.data = JSON.parse(readFileSync(path, 'utf8'));
  }
  async lookup(appIds: number[]): Promise<Map<number, MetadataResult | null>> {
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    const want = new Set(appIds.map(String));
    const external = this.data.externalGames.filter((e) => e.uid && want.has(e.uid));
    const ids = new Set(external.map((e) => e.game));
    return joinResults(appIds, external, this.data.games.filter((g) => ids.has(g.id)));
  }
}
