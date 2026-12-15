import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Answers, AppStatus, RecommendResult } from '../core/types';
import { createApi } from '../server/app';
import { EnrichmentWorker } from '../server/enrichment';
import { FixtureMetadataProvider } from '../server/igdb';
import { FixtureLibraryProvider } from '../server/steam';
import { Store } from '../server/store';

const fixtures = join(import.meta.dirname, '..', 'fixtures');

let server: Server;
let base: string;
let worker: EnrichmentWorker;
let store: Store;

beforeEach(async () => {
  store = new Store();
  worker = new EnrichmentWorker(store, null);
  const api = createApi({
    store,
    worker,
    demoLibrary: new FixtureLibraryProvider(join(fixtures, 'demo-owned-games.json')),
    demoMetadata: new FixtureMetadataProvider(join(fixtures, 'demo-igdb.json'), 4, 0),
    steamLibrary: null, // no credentials
    igdb: null,
  });
  server = createServer((req, res) => void api.handle(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  worker.stop();
  await worker.idle();
  server.close();
});

async function post<T>(path: string, body: unknown = {}): Promise<{ status: number; data: T }> {
  const res = await fetch(base + path, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  return { status: res.status, data: (await res.json()) as T };
}

async function round(answers: Answers, allowTentative = false) {
  const shown: number[] = [];
  for (;;) {
    const { data } = await post<RecommendResult>('/api/recommend', { answers, shown, allowTentative, seed: 'r1' });
    if (data.kind !== 'pick') return { shown, end: data };
    shown.push(data.pick.appId);
  }
}

describe('demo flow without any credentials', () => {
  it('runs end to end', async () => {
    const status = (await (await fetch(base + '/api/status')).json()) as AppStatus;
    expect(status).toMatchObject({ mode: 'none', gameCount: 0, steamKeyConfigured: false, igdbConfigured: false });

    const setup = await post<{ status: AppStatus }>('/api/setup', { mode: 'demo' });
    expect(setup.status).toBe(200);
    expect(setup.data.status.gameCount).toBe(22);

    // Picker works immediately, while enrichment runs.
    const first = await post<RecommendResult>('/api/recommend', {
      answers: { time: '60', effort: 'none', mood: 'unwind' },
      shown: [],
    });
    expect(first.data.kind).toBe('pick');

    await worker.idle();
    const cov = ((await (await fetch(base + '/api/status')).json()) as AppStatus).coverage;
    expect(cov).toMatchObject({ total: 22, enriched: 20, unmatched: 2, pending: 0 });

    // Another pick never repeats within a round, and the round ends.
    const r = await round({ time: '60', effort: 'some', mood: 'absorbed' });
    expect(new Set(r.shown).size).toBe(r.shown.length);
    expect(r.shown.length).toBeGreaterThan(3);
    expect(r.end.kind).toBe('exhausted');

    // Interruptible: nothing is known to be easy to stop yet.
    const interrupted = await post<RecommendResult>('/api/recommend', {
      answers: { time: 'interruptible', effort: 'none', mood: 'unwind' },
      shown: [],
    });
    expect(interrupted.data).toEqual({ kind: 'no_confirmed_fit', tentativeAvailable: true });

    // Teach it one fact via the one-tap correction.
    const stardew = 413150;
    expect((await post('/api/facts', { appId: stardew, easyToStop: true })).status).toBe(200);
    const after = await post<RecommendResult>('/api/recommend', {
      answers: { time: 'interruptible', effort: 'none', mood: 'unwind' },
      shown: [],
    });
    expect(after.data.kind === 'pick' && after.data.pick.appId).toBe(stardew);
    if (after.data.kind === 'pick') expect(after.data.pick.tentative).toBe(false);

    // Play with someone only returns games with multiplayer/co-op evidence.
    const social = await round({ time: '60', effort: 'some', mood: 'social' });
    expect(social.shown).toContain(1426210); // It Takes Two: co-op
    expect(social.shown).not.toContain(1145360); // Hades: solo only
    expect(social.shown).not.toContain(1172470); // Apex: unmatched, no evidence
  });

  it('"Too hard to stop" affects interrupted sessions only; "Hide" excludes everywhere', async () => {
    await post('/api/setup', { mode: 'demo' });
    await worker.idle();
    const factorio = 427520;
    const civ = 289070;
    await post('/api/facts', { appId: factorio, easyToStop: true });
    await post('/api/facts', { appId: civ, easyToStop: true });
    const interrupted = { time: 'interruptible', effort: 'some', mood: 'absorbed' } as const;
    expect((await round(interrupted)).shown).toEqual(expect.arrayContaining([factorio, civ]));

    await post('/api/feedback', { appId: factorio, kind: 'too_hard_to_stop', answers: interrupted, mode: 'solo' });
    expect((await round(interrupted)).shown).not.toContain(factorio);
    expect((await round({ time: '60', effort: 'some', mood: 'absorbed' })).shown).toContain(factorio);

    await post('/api/feedback', { appId: civ, kind: 'hide', answers: interrupted, mode: 'solo' });
    for (const mood of ['unwind', 'absorbed', 'rush', 'social'] as const) {
      expect((await round({ time: '60', effort: 'learn', mood })).shown).not.toContain(civ);
    }
    const hidden = (await (await fetch(base + '/api/hidden')).json()) as Array<{ appId: number }>;
    expect(hidden.map((h) => h.appId)).toEqual([civ]);
  });

  it('re-syncing the demo keeps feedback and does not duplicate', async () => {
    await post('/api/setup', { mode: 'demo' });
    await post('/api/feedback', { appId: 620, kind: 'good_fit', answers: { time: '30', effort: 'none', mood: 'unwind' }, mode: null });
    const again = await post<{ status: AppStatus; report: { added: number; updated: number } }>('/api/sync');
    expect(again.data.report).toMatchObject({ added: 0, updated: 22 });
    expect(again.data.status.gameCount).toBe(22);
    expect(store.feedbackCount()).toBe(1);
  });

  it('retries unmatched lookups on request', async () => {
    await post('/api/setup', { mode: 'demo' });
    await worker.idle();
    const r = await post<{ queued: number; status: AppStatus }>('/api/enrichment/retry');
    expect(r.status).toBe(200);
    expect(r.data.queued).toBe(2);
    await worker.idle();
    expect(store.coverage()).toMatchObject({ enriched: 20, unmatched: 2, pending: 0 });
  });

  it('refuses Steam import without a key, and validates input', async () => {
    expect((await post('/api/setup', { mode: 'steam', steamId: '123' })).status).toBe(400);
    expect((await post('/api/setup', { mode: 'steam', steamId: '76561197960287930' })).status).toBe(409);
    expect((await post('/api/recommend', { answers: { time: '5', effort: 'none', mood: 'unwind' } })).status).toBe(400);
  });
});
