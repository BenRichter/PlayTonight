import { describe, expect, it, vi } from 'vitest';
import { recommend } from '../core/recommend';
import { EnrichmentWorker } from '../server/enrichment';
import { IgdbClient, ProviderError, normalizeIgdbGame, type MetadataProvider } from '../server/igdb';
import type { MetadataResult } from '../server/store';
import { Store } from '../server/store';
import { ans } from './helpers';

function seed(store: Store, n: number, playedEvery = 0) {
  store.upsertOwnedGames(
    Array.from({ length: n }, (_, i) => ({
      appId: i + 1,
      title: `G${i + 1}`,
      playtimeForever: playedEvery && (i + 1) % playedEvery === 0 ? 100 + i : 0,
      playtime2Weeks: null,
      lastPlayedAt: null,
    })),
    '2026-01-01T00:00:00Z',
  );
}

const meta = (genres: string[]): MetadataResult => ({
  providerId: 1,
  genres,
  themes: [],
  modes: ['solo'],
  rawModes: ['Single player'],
  summary: null,
});

describe('IGDB adapter (mocked HTTP)', () => {
  function mockFetch() {
    const calls: Array<{ url: string; body: string }> = [];
    let tokenCalls = 0;
    const fn = vi.fn(async (url: URL | RequestInfo, init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith('https://id.twitch.tv/oauth2/token')) {
        tokenCalls++;
        return Response.json({ access_token: `tok${tokenCalls}`, expires_in: 3600 });
      }
      const body = String(init?.body ?? '');
      calls.push({ url: u, body });
      expect((init?.headers as Record<string, string>)['Client-ID']).toBe('cid');
      if (u.endsWith('/external_game_sources')) return Response.json([{ id: 1, name: 'Steam' }]);
      if (u.endsWith('/external_games'))
        return Response.json([
          { game: 501, uid: '620' },
          { game: 502, uid: '730' },
          { game: 999, uid: '730' }, // duplicate mapping: first wins
        ]);
      if (u.endsWith('/games'))
        return Response.json([
          {
            id: 501,
            name: 'Portal 2',
            summary: ' Portals. ',
            cover: { image_id: 'co1rs4' },
            genres: [{ name: 'Puzzle' }],
            themes: [{ name: 'Science fiction' }],
            game_modes: [
              { name: 'Single player', slug: 'single-player' },
              { name: 'Co-operative', slug: 'co-operative' },
            ],
          },
          { id: 502, name: 'CS2', genres: [{ name: 'Shooter' }], game_modes: [{ name: 'Multiplayer', slug: 'multiplayer' }] },
        ]);
      return new Response('?', { status: 404 });
    });
    return { fn, calls, tokens: () => tokenCalls };
  }

  it('resolves Steam App IDs via external_games + external_game_source, then batches games', async () => {
    const m = mockFetch();
    const client = new IgdbClient({ clientId: 'cid', clientSecret: 'sec', fetchImpl: m.fn as typeof fetch, minIntervalMs: 0 });
    const out = await client.lookup([620, 730, 4242]);

    const ext = m.calls.find((c) => c.url.endsWith('/external_games'))!;
    expect(ext.body).toContain('external_game_source = 1');
    expect(ext.body).toContain('uid = ("620","730","4242")');
    expect(ext.body).not.toContain('category');
    const games = m.calls.find((c) => c.url.endsWith('/games'))!;
    expect(games.body).toContain('where id = (501,502)');
    expect(games.body).toContain('cover.image_id');

    expect(out.get(620)).toMatchObject({ providerId: 501, genres: ['Puzzle'], modes: ['solo', 'coop'], summary: 'Portals.', coverImageId: 'co1rs4' });
    expect(out.get(730)?.coverImageId).toBeNull();
    expect(out.get(730)).toMatchObject({ providerId: 502, modes: ['multiplayer'] });
    expect(out.get(4242)).toBeNull();

    // Steam source id is cached; token reused.
    await client.lookup([620]);
    expect(m.calls.filter((c) => c.url.endsWith('/external_game_sources'))).toHaveLength(1);
    expect(m.tokens()).toBe(1);
  });

  it('refreshes the token once on 401 and classifies 429 as temporary', async () => {
    let n = 0;
    const fn = vi.fn(async (url: URL | RequestInfo) => {
      const u = String(url);
      if (u.includes('oauth2/token')) return Response.json({ access_token: 't', expires_in: 3600 });
      n++;
      if (n === 1) return new Response('', { status: 401 });
      return new Response('', { status: 429 });
    });
    const client = new IgdbClient({ clientId: 'cid', clientSecret: 's', fetchImpl: fn as typeof fetch, minIntervalMs: 0 });
    const err = (await client.query('games', 'fields id;').catch((e: unknown) => e)) as ProviderError;
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.temporary).toBe(true);
    expect(fn.mock.calls.filter((c) => String(c[0]).includes('oauth2')).length).toBe(2);
  });

  it('normalises split screen / MMO to multiplayer, ignores unknown modes', () => {
    expect(
      normalizeIgdbGame({ id: 1, game_modes: [{ name: 'Split screen' }, { name: 'Something new' }] }).modes,
    ).toEqual(['multiplayer']);
  });
});

describe('enrichment worker', () => {
  it('enriches previously played games first, in bounded batches', async () => {
    const store = new Store();
    seed(store, 30, 10); // 10, 20, 30 played
    const seen: number[][] = [];
    let open = 0;
    let maxOpen = 0;
    const provider: MetadataProvider = {
      name: 'igdb',
      batchSize: 4,
      lookup: async (ids) => {
        open++;
        maxOpen = Math.max(maxOpen, open);
        seen.push(ids);
        await new Promise((r) => setTimeout(r, 2));
        open--;
        return new Map(ids.map((id) => [id, id % 3 === 0 ? null : meta(['Puzzle'])]));
      },
    };
    const w = new EnrichmentWorker(store, provider, null, { concurrency: 2 });
    w.start();
    await w.idle();
    expect(seen[0]!.slice(0, 3).sort((a, b) => a - b)).toEqual([10, 20, 30]);
    expect(seen.every((b) => b.length <= 4)).toBe(true);
    expect(maxOpen).toBeLessThanOrEqual(2);
    expect(store.coverage()).toMatchObject({ total: 30, enriched: 20, unmatched: 10, pending: 0, error: 0 });
  });

  it('caches unmatched IDs and does not look them up again', async () => {
    const store = new Store();
    seed(store, 3);
    const lookup = vi.fn(async (ids: number[]) => new Map(ids.map((id) => [id, null])));
    const w = new EnrichmentWorker(store, { name: 'igdb', batchSize: 10, lookup });
    w.start();
    await w.idle();
    w.start();
    await w.idle();
    expect(lookup).toHaveBeenCalledOnce();
    expect(store.coverage().unmatched).toBe(3);
  });

  it('re-checks unmatched games after the recheck period', async () => {
    const store = new Store();
    seed(store, 2);
    let t = 1_000_000;
    let found = false;
    const lookup = vi.fn(async (ids: number[]) => new Map(ids.map((id) => [id, found ? meta(['Puzzle']) : null])));
    const w = new EnrichmentWorker(store, { name: 'igdb', batchSize: 10, lookup }, null, { now: () => t, unmatchedRecheckMs: 5000 });
    w.start();
    await w.idle();
    expect(store.coverage().unmatched).toBe(2);
    t += 4999;
    w.start();
    await w.idle();
    expect(lookup).toHaveBeenCalledOnce();
    t += 1;
    found = true;
    w.start();
    await w.idle();
    w.stop();
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(store.coverage()).toMatchObject({ enriched: 2, unmatched: 0 });
  });

  it('"Retry lookups" requeues unmatched and failed games immediately', async () => {
    const store = new Store();
    seed(store, 4);
    let call = 0;
    const provider: MetadataProvider = {
      name: 'igdb',
      batchSize: 2,
      lookup: async (ids) => {
        call++;
        if (call === 1) return new Map(ids.map((id) => [id, null]));
        if (call === 2) throw new ProviderError('IGDB games HTTP 503', true);
        return new Map(ids.map((id) => [id, meta(['Puzzle'])]));
      },
    };
    const w = new EnrichmentWorker(store, provider, null, { concurrency: 1 });
    w.start();
    await w.idle();
    w.stop();
    expect(store.coverage()).toMatchObject({ unmatched: 2, error: 2 });
    w.setProvider(provider, null);
    expect(w.retryLookups()).toBe(4);
    await w.idle();
    w.stop();
    expect(store.coverage()).toMatchObject({ enriched: 4, unmatched: 0, error: 0 });
  });

  it('marks temporary errors, backs off, then retries successfully', async () => {
    const store = new Store();
    seed(store, 2);
    let t = 1_000_000;
    let fail = true;
    const provider: MetadataProvider = {
      name: 'igdb',
      batchSize: 10,
      lookup: async (ids) => {
        if (fail) throw new ProviderError('IGDB games HTTP 503', true);
        return new Map(ids.map((id) => [id, meta(['Puzzle'])]));
      },
    };
    const w = new EnrichmentWorker(store, provider, null, { now: () => t, baseBackoffMs: 1000 });
    w.start();
    await w.idle();
    w.stop(); // don't leave a timer behind; we drive time manually
    expect(store.coverage()).toMatchObject({ error: 2, pending: 0 });
    expect(store.allRecords()[0]!.metadata).toMatchObject({ status: 'error', attempts: 1, lastError: 'IGDB games HTTP 503' });
    // Not due yet.
    expect(store.dueForEnrichment(10, t)).toEqual([]);
    t += 1000;
    expect(store.dueForEnrichment(10, t)).toHaveLength(2);

    fail = false;
    w.setProvider(provider, null);
    w.start();
    await w.idle();
    w.stop();
    expect(store.coverage()).toMatchObject({ enriched: 2, error: 0 });
  });

  it('resumes pending work after a restart (fresh worker, same DB)', async () => {
    const store = new Store();
    seed(store, 6);
    const slow: MetadataProvider = {
      name: 'igdb',
      batchSize: 2,
      lookup: async (ids) => new Map(ids.map((id) => [id, meta(['Puzzle'])])),
    };
    // Simulate a crash after the first batch: enrich two manually.
    const first = await slow.lookup([1, 2]);
    for (const [id, m] of first) store.saveMetadata(id, 'igdb', m!, 'x');
    const w = new EnrichmentWorker(store, slow, null, { concurrency: 1 });
    w.start();
    await w.idle();
    expect(store.coverage()).toMatchObject({ enriched: 6, pending: 0 });
  });

  it('the picker returns results while enrichment is still in progress', async () => {
    const store = new Store();
    seed(store, 50, 5);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const provider: MetadataProvider = {
      name: 'igdb',
      batchSize: 5,
      lookup: async (ids) => {
        await gate;
        return new Map(ids.map((id) => [id, meta(['Puzzle'])]));
      },
    };
    const w = new EnrichmentWorker(store, provider, null, { concurrency: 1 });
    w.start();
    expect(w.coverage()).toMatchObject({ running: true, pending: 50 });
    const r = recommend({ records: store.allRecords(), answers: ans('60', 'none', 'unwind'), shown: [], allowTentative: false });
    expect(r.kind).toBe('pick');
    if (r.kind === 'pick') expect(r.pick.caveats).toContain('metadata_pending');
    release();
    await w.idle();
    expect(store.coverage().enriched).toBe(50);
  });
});

describe('preview images', () => {
  it('stores the IGDB cover id and survives an old database without the column', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const path = join(mkdtempSync(join(tmpdir(), 'pt-')), 'old.db');
    const old = new DatabaseSync(path);
    old.exec("CREATE TABLE game_metadata (app_id INTEGER PRIMARY KEY, provider TEXT, provider_id INTEGER, genres TEXT NOT NULL DEFAULT '[]', themes TEXT NOT NULL DEFAULT '[]', modes TEXT NOT NULL DEFAULT '[]', raw_modes TEXT NOT NULL DEFAULT '[]', summary TEXT, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, next_attempt_at INTEGER NOT NULL DEFAULT 0, updated_at TEXT)");
    old.close();
    const store = new Store(path);
    seed(store, 1);
    store.saveMetadata(1, 'igdb', { ...meta(['Puzzle']), coverImageId: 'co1abc' }, 'x');
    expect(store.allRecords()[0]!.metadata?.coverImageId).toBe('co1abc');
    store.close();
  });

  it('builds Steam capsule URLs first, IGDB cover last', async () => {
    const { previewImages } = await import('../server/images');
    expect(previewImages(620, 'co1abc').map((i) => i.url)).toEqual([
      'https://cdn.cloudflare.steamstatic.com/steam/apps/620/capsule_231x87.jpg',
      'https://cdn.cloudflare.steamstatic.com/steam/apps/620/header.jpg',
      'https://images.igdb.com/igdb/image/upload/t_cover_small/co1abc.jpg',
    ]);
    expect(previewImages(620, null)).toHaveLength(2);
  });

  it('ignores cover ids that are not plain identifiers', () => {
    expect(normalizeIgdbGame({ id: 1, cover: { image_id: '../x' } }).coverImageId).toBeNull();
  });
});
