import { describe, expect, it } from 'vitest';
import { rank } from '../core/rank';
import { recommend } from '../core/recommend';
import type { AchievementStats, GameRecord } from '../core/types';
import { AchievementWorker, SteamAchievementsClient, type AchievementProvider } from '../server/achievements';
import { Store } from '../server/store';
import { ans, game } from './helpers';

const KEY = 'ABCDEF0123456789ABCDEF0123456789';
const STEAM_ID = '76561197960287930';

function fakeFetch(routes: { player: [number, unknown]; global?: [number, unknown] }, seen: string[] = []) {
  return (async (input: URL | string) => {
    const url = String(input);
    seen.push(url);
    const [status, body] = url.includes('GetPlayerAchievements') ? routes.player : (routes.global ?? [404, {}]);
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
}

describe('Steam achievements client', () => {
  it('counts my unlocks and finds the rarest one from global rates (which may be strings)', async () => {
    const seen: string[] = [];
    const client = new SteamAchievementsClient(
      KEY,
      STEAM_ID,
      fakeFetch(
        {
          player: [200, { playerstats: { success: true, achievements: [
            { apiname: 'A', achieved: 1 }, { apiname: 'B', achieved: 1 }, { apiname: 'C', achieved: 0 },
          ] } }],
          global: [200, { achievementpercentages: { achievements: [
            { name: 'A', percent: '72.5' }, { name: 'B', percent: 4.23 }, { name: 'C', percent: 0.5 },
          ] } }],
        },
        seen,
      ),
    );
    expect(await client.fetch(620)).toEqual({ kind: 'ok', stats: { total: 3, unlocked: 2, rarestPercent: 4.2 } });
    expect(seen[1]).toContain('gameid=620');
    expect(seen[1]).not.toContain(KEY); // the global endpoint needs no key
  });

  it('skips the global call when nothing is unlocked', async () => {
    const seen: string[] = [];
    const client = new SteamAchievementsClient(KEY, STEAM_ID, fakeFetch({ player: [200, { playerstats: { success: true, achievements: [{ apiname: 'A', achieved: 0 }] } }] }, seen));
    expect(await client.fetch(1)).toEqual({ kind: 'ok', stats: { total: 1, unlocked: 0, rarestPercent: null } });
    expect(seen).toHaveLength(1);
  });

  it('maps "no stats" and "not public" responses', async () => {
    const none = new SteamAchievementsClient(KEY, STEAM_ID, fakeFetch({ player: [400, { playerstats: { error: 'Requested app has no stats', success: false } }] }));
    expect(await none.fetch(1)).toEqual({ kind: 'none' });
    const priv = new SteamAchievementsClient(KEY, STEAM_ID, fakeFetch({ player: [403, { playerstats: { error: 'Profile is not public', success: false } }] }));
    expect(await priv.fetch(1)).toEqual({ kind: 'private' });
  });

  it('never puts the key in an error message', async () => {
    const down = new SteamAchievementsClient(KEY, STEAM_ID, fakeFetch({ player: [503, {}] }));
    await expect(down.fetch(1)).rejects.toMatchObject({ temporary: true });
    const failing = new SteamAchievementsClient(KEY, STEAM_ID, (async () => {
      throw new Error(`connect failed for https://api.steampowered.com/?key=${KEY}`);
    }) as unknown as typeof fetch);
    const err = (await failing.fetch(1).catch((e: unknown) => e)) as Error;
    expect(err.message).not.toContain(KEY);
    expect(String((err as Error & { cause?: unknown }).cause ?? '')).not.toContain(KEY);
  });
});

describe('achievement worker', () => {
  const at = '2026-12-15T00:00:00Z';
  function setup(provider: AchievementProvider) {
    const store = new Store();
    store.upsertOwnedGames(
      [
        { appId: 1, title: 'Played', playtimeForever: 600, playtime2Weeks: null, lastPlayedAt: null },
        { appId: 2, title: 'Unplayed', playtimeForever: 0, playtime2Weeks: null, lastPlayedAt: null },
        { appId: 3, title: 'No achievements', playtimeForever: 60, playtime2Weeks: null, lastPlayedAt: null },
      ],
      at,
    );
    const calls: number[] = [];
    const wrapped: AchievementProvider = { fetch: (id) => (calls.push(id), provider.fetch(id)) };
    return { store, calls, worker: new AchievementWorker(store, wrapped, { delayMs: 0 }) };
  }
  const stats: AchievementStats = { total: 10, unlocked: 6, rarestPercent: 3 };
  const provider: AchievementProvider = { fetch: async (id) => (id === 3 ? { kind: 'none' } : { kind: 'ok', stats }) };

  it('checks only played games, stores results and re-checks after more play', async () => {
    const { store, calls, worker } = setup(provider);
    worker.start();
    await worker.idle();
    expect(calls.sort()).toEqual([1, 3]);
    expect(worker.report()).toMatchObject({ played: 2, checked: 2, withAchievements: 1, pending: 0 });
    const rec = store.allRecords().find((r) => r.game.appId === 1)!;
    expect(rec.achievements).toEqual(stats);

    worker.start();
    await worker.idle();
    expect(calls).toHaveLength(2); // nothing new

    store.upsertOwnedGames([{ appId: 1, title: null, playtimeForever: 700, playtime2Weeks: null, lastPlayedAt: null }], at);
    worker.start();
    await worker.idle();
    expect(calls).toHaveLength(3);
  });

  it('stops on a private profile and reports it', async () => {
    const { calls, worker } = setup({ fetch: async () => ({ kind: 'private' }) });
    worker.start();
    await worker.idle();
    expect(calls).toHaveLength(1);
    expect(worker.report()).toMatchObject({ privateProfile: true, note: null });

    worker.setProvider(provider);
    worker.start();
    await worker.idle();
    expect(worker.report().privateProfile).toBe(false); // gone once Steam answers again
  });

  it('keeps earlier numbers when a re-check fails', async () => {
    const { store, worker } = setup(provider);
    worker.start();
    await worker.idle();
    store.upsertOwnedGames([{ appId: 1, title: null, playtimeForever: 900, playtime2Weeks: null, lastPlayedAt: null }], at);
    worker.setProvider({ fetch: async () => { throw new Error('boom'); } });
    worker.start();
    await worker.idle();
    expect(store.allRecords().find((r) => r.game.appId === 1)!.achievements).toEqual(stats);
  });
});

describe('mastery in the ranking', () => {
  const withAch = (rec: GameRecord, a: AchievementStats | null): GameRecord => ({ ...rec, achievements: a });

  it('ranks a game you are good at above one with the same hours, on a no-learning evening', () => {
    const expert = withAch(game({ playtime: 600, genres: ['Puzzle'] }), { total: 40, unlocked: 30, rarestPercent: 4 });
    const plain = withAch(game({ playtime: 600, genres: ['Puzzle'] }), { total: 40, unlocked: 3, rarestPercent: 70 });
    const out = rank({ records: [plain, expert], answers: ans('60', 'none', 'unwind'), shown: [] });
    expect(out.confirmed[0]!.appId).toBe(expert.game.appId);
    expect(out.confirmed[1]!.reasons.some((r) => r.code === 'achievements')).toBe(false);
  });

  it('has no effect when happy to learn', () => {
    const expert = withAch(game({ playtime: 600, genres: ['Puzzle'] }), { total: 40, unlocked: 30, rarestPercent: 4 });
    const plain = game({ playtime: 600, genres: ['Puzzle'] });
    const out = rank({ records: [plain, expert], answers: ans('60', 'learn', 'unwind'), shown: [] });
    expect(out.confirmed[0]!.score).toBe(out.confirmed[1]!.score);
  });

  it('states the achievement facts on the card', () => {
    const g = withAch(game({ playtime: 600, genres: ['Puzzle'] }), { total: 40, unlocked: 30, rarestPercent: 4.2 });
    const r = recommend({ records: [g], answers: ans('60', 'none', 'unwind'), shown: [], allowTentative: false });
    expect(r.kind === 'pick' && r.reasonText).toContain('Achievements: 30/40, incl. one only 4% of players have');
  });

  it('counts high completion as experienced even without global rates', () => {
    const g = withAch(game({ playtime: 600, genres: ['Puzzle'] }), { total: 10, unlocked: 6, rarestPercent: null });
    const r = recommend({ records: [g], answers: ans('60', 'none', 'unwind'), shown: [], allowTentative: false });
    expect(r.kind === 'pick' && r.reasonText).toContain('Achievements: 6/10');
  });

  it('always passes unlocked achievements to the card, without making them a reason', () => {
    const g = game({ playtime: 600, genres: ['Puzzle'] });
    const first = (a: AchievementStats | null, effort: 'none' | 'learn') =>
      rank({ records: [withAch(g, a)], answers: ans('60', effort, 'unwind'), shown: [] }).confirmed[0]!;

    const common = { total: 40, unlocked: 12, rarestPercent: 60 };
    for (const effort of ['none', 'learn'] as const) {
      const pick = first(common, effort);
      expect(pick.achievements).toEqual({ unlocked: 12, total: 40 });
      expect(pick.reasons.some((r) => r.code === 'achievements')).toBe(false);
      expect(pick.score).toBe(first(null, effort).score); // the badge never affects the ranking
    }
    expect(first({ total: 40, unlocked: 0, rarestPercent: null }, 'none').achievements).toBeNull();
    expect(first(null, 'none').achievements).toBeNull();
  });
});
