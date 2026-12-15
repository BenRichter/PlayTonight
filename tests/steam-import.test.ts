import { describe, expect, it, vi } from 'vitest';
import { SteamApiClient, syncLibrary, type LibraryProvider, type SteamOwnedGamesResponse } from '../server/steam';
import { Store } from '../server/store';
import { ans } from './helpers';

const STEAM_ID = '76561197960287930';

function bigLibrary(n: number, opts: { withPlaytime?: boolean } = {}): SteamOwnedGamesResponse {
  return {
    response: {
      game_count: n,
      games: Array.from({ length: n }, (_, i) => ({
        appid: 10 + i * 10,
        name: `Game ${i}`,
        ...(opts.withPlaytime === false ? {} : { playtime_forever: i % 7 === 0 ? 0 : i, rtime_last_played: i ? 1_700_000_000 + i : 0 }),
      })),
    },
  };
}

const provider = (resp: SteamOwnedGamesResponse | Error): LibraryProvider => ({
  getOwnedGames: async () => {
    if (resp instanceof Error) throw resp;
    return resp;
  },
});

describe('Steam import', () => {
  it('imports a large library twice without duplicates or losing feedback/overrides', async () => {
    const store = new Store();
    const lib = bigLibrary(5000);
    const first = await syncLibrary(store, provider(lib), STEAM_ID);
    expect(first).toMatchObject({ ok: true, received: 5000, added: 5000, updated: 0 });

    store.addFeedback(10, 'good_fit', ans('30', 'none', 'unwind'), null, 'now');
    store.setOverrides(20, { easyToStop: true }, 'now');
    store.setHidden(30, true, 'now');

    const second = await syncLibrary(store, provider(lib), STEAM_ID);
    expect(second).toMatchObject({ ok: true, added: 0, updated: 5000 });
    expect(store.countGames()).toBe(5000);
    const recs = store.allRecords();
    expect(recs.find((r) => r.game.appId === 10)!.user.feedback).toHaveLength(1);
    expect(recs.find((r) => r.game.appId === 20)!.user.overrides.easyToStop).toBe(true);
    expect(recs.find((r) => r.game.appId === 30)!.user.hidden).toBe(true);
    // every game is queued for enrichment exactly once
    expect(store.coverage()).toMatchObject({ total: 5000, pending: 5000 });
  });

  it('keeps previous values for fields Steam omits, and never deletes missing games', async () => {
    const store = new Store();
    await syncLibrary(store, provider(bigLibrary(3)), STEAM_ID);
    const before = store.allRecords().find((r) => r.game.appId === 20)!.game;
    expect(before.playtimeForever).toBe(1);

    // Later response: only one game, no playtime fields, no name.
    await syncLibrary(store, provider({ response: { games: [{ appid: 20 }] } }), STEAM_ID);
    const after = store.allRecords().find((r) => r.game.appId === 20)!.game;
    expect(after.title).toBe('Game 1');
    expect(after.playtimeForever).toBe(1);
    expect(store.countGames()).toBe(3);
  });

  it('stores unknown playtime as null, not zero', async () => {
    const store = new Store();
    await syncLibrary(store, provider(bigLibrary(2, { withPlaytime: false })), STEAM_ID);
    expect(store.allRecords().every((r) => r.game.playtimeForever === null)).toBe(true);
  });

  it.each([
    ['a response without games (private profile)', { response: {} }],
    ['an empty games list', { response: { game_count: 0, games: [] } }],
    ['a missing response object', {}],
  ])('treats %s as "not visible", preserving the last good library', async (_label, resp) => {
    const store = new Store();
    await syncLibrary(store, provider(bigLibrary(10)), STEAM_ID);
    const r = await syncLibrary(store, provider(resp as SteamOwnedGamesResponse), STEAM_ID);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/no visible games/);
    expect(r.message).toMatch(/not that the account owns nothing/);
    expect(store.countGames()).toBe(10);
    expect(store.lastSync()?.ok).toBe(false);
  });

  it('preserves the library when the request fails', async () => {
    const store = new Store();
    await syncLibrary(store, provider(bigLibrary(10)), STEAM_ID);
    const r = await syncLibrary(store, provider(new Error('network down')), STEAM_ID);
    expect(r).toMatchObject({ ok: false });
    expect(r.message).toMatch(/network down.*kept/);
    expect(store.countGames()).toBe(10);
  });

  it('calls GetOwnedGames with include_appinfo and reports HTTP errors without leaking the key', async () => {
    const fetchMock = vi.fn(async (url: URL | RequestInfo) => {
      const u = new URL(String(url));
      expect(u.pathname).toBe('/IPlayerService/GetOwnedGames/v1/');
      expect(u.searchParams.get('include_appinfo')).toBe('true');
      expect(u.searchParams.get('steamid')).toBe(STEAM_ID);
      return new Response('nope', { status: 403 });
    });
    const client = new SteamApiClient('SECRET_KEY', fetchMock as typeof fetch);
    const store = new Store();
    const r = await syncLibrary(store, client, STEAM_ID);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/HTTP 403/);
    expect(r.message).not.toContain('SECRET_KEY');
  });

  it('explains network errors without leaking the key, and says when nothing was imported', async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    const r = await syncLibrary(new Store(), new SteamApiClient('SECRET_KEY', fetchMock as typeof fetch), STEAM_ID);
    expect(r.message).toBe('Sync failed: Steam could not be reached (network error). Nothing was imported.');
  });

  it('parses a successful Steam response', async () => {
    const fetchMock = vi.fn(async () => Response.json(bigLibrary(4)));
    const r = await syncLibrary(new Store(), new SteamApiClient('k', fetchMock as typeof fetch), STEAM_ID);
    expect(r).toMatchObject({ ok: true, received: 4 });
  });
});
