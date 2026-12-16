// Steam library adapter: IPlayerService/GetOwnedGames with include_appinfo=true.
import { readFileSync } from 'node:fs';
import type { SyncReport } from '../core/types';
import type { IncomingGame, Store } from './store';

export interface SteamOwnedGame {
  appid: number;
  name?: string;
  playtime_forever?: number;
  playtime_2weeks?: number;
  rtime_last_played?: number;
}

export interface SteamOwnedGamesResponse {
  response?: { game_count?: number; games?: SteamOwnedGame[] };
}

export interface LibraryProvider {
  getOwnedGames(steamId: string): Promise<SteamOwnedGamesResponse>;
}

export const STEAM_ID64 = /^7656119\d{10}$/;

export class SteamApiClient implements LibraryProvider {
  constructor(
    private readonly apiKey: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 20_000,
  ) {}

  async getOwnedGames(steamId: string): Promise<SteamOwnedGamesResponse> {
    const url = new URL('https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/');
    url.searchParams.set('key', this.apiKey);
    url.searchParams.set('steamid', steamId);
    url.searchParams.set('include_appinfo', 'true');
    url.searchParams.set('include_played_free_games', 'true');
    url.searchParams.set('format', 'json');
    let res: Response;
    try {
      res = await this.fetchImpl(url, { signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (e) {
      // Never include the URL: it carries the API key.
      const timeout = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
      // eslint-disable-next-line preserve-caught-error -- the cause may reference the keyed URL
      throw new Error(timeout ? 'Steam did not respond in time' : 'Steam could not be reached (network error)');
    }
    if (!res.ok) {
      const hint =
        res.status === 401 || res.status === 403
          ? ' (check STEAM_API_KEY)'
          : res.status === 429
            ? ' (rate limited — try again later)'
            : '';
      throw new Error(`Steam responded with HTTP ${res.status}${hint}`);
    }
    return (await res.json()) as SteamOwnedGamesResponse;
  }
}

/** Serves the demo library from a fixture file. Same response shape as Steam. */
export class FixtureLibraryProvider implements LibraryProvider {
  constructor(
    private readonly path: string,
    /** When given, "last played" dates are shifted so the newest is two days before now. */
    private readonly now?: () => Date,
  ) {}
  async getOwnedGames(): Promise<SteamOwnedGamesResponse> {
    const resp = JSON.parse(readFileSync(this.path, 'utf8')) as SteamOwnedGamesResponse;
    const games = resp.response?.games ?? [];
    const newest = Math.max(0, ...games.map((g) => g.rtime_last_played ?? 0));
    if (this.now && newest > 0) {
      const shift = Math.floor(this.now().getTime() / 1000) - 2 * 86_400 - newest;
      for (const g of games) if (g.rtime_last_played) g.rtime_last_played += shift;
    }
    return resp;
  }
}

function optInt(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null;
}

export function normalizeSteamGames(resp: SteamOwnedGamesResponse): IncomingGame[] {
  const games = resp.response?.games;
  if (!Array.isArray(games)) return [];
  const out: IncomingGame[] = [];
  for (const g of games) {
    if (!g || !Number.isInteger(g.appid) || g.appid <= 0) continue;
    const lp = optInt(g.rtime_last_played);
    out.push({
      appId: g.appid,
      title: typeof g.name === 'string' && g.name.trim() ? g.name.trim() : null,
      playtimeForever: optInt(g.playtime_forever),
      playtime2Weeks: optInt(g.playtime_2weeks),
      lastPlayedAt: lp && lp > 0 ? lp : null,
    });
  }
  return out;
}

const EMPTY_MESSAGE =
  "Steam returned no visible games. That usually means the profile's game details aren't public " +
  '(set Steam Profile > Edit > Privacy Settings > Game details to "Public"), not that the account owns nothing.';

/**
 * Explicit "Sync library". Upserts by App ID; a failed or empty response
 * preserves the last good library and never deletes games.
 */
export async function syncLibrary(
  store: Store,
  provider: LibraryProvider,
  steamId: string,
  now: () => Date = () => new Date(),
): Promise<SyncReport> {
  const at = now().toISOString();
  const kept = store.countGames() > 0 ? ' Your last imported library was kept.' : ' Nothing was imported.';
  let report: SyncReport;
  try {
    const resp = await provider.getOwnedGames(steamId);
    const games = normalizeSteamGames(resp);
    if (games.length === 0) {
      report = { ok: false, at, received: 0, added: 0, updated: 0, message: EMPTY_MESSAGE + kept };
    } else {
      const { added, updated } = store.upsertOwnedGames(games, at);
      report = {
        ok: true,
        at,
        received: games.length,
        added,
        updated,
        message: `Imported ${games.length} games (${added} new, ${updated} updated).`,
      };
    }
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    report = {
      ok: false,
      at,
      received: 0,
      added: 0,
      updated: 0,
      message: `Sync failed: ${reason}.${kept}`,
    };
  }
  store.logSync(report);
  return report;
}
