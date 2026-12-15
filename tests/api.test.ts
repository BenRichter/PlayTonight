import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Answers, AppStatus, RecommendResult } from '../core/types';
import { request } from 'node:http';
import { createApi } from '../server/app';
import { CredentialStore } from '../server/credentials';
import { FixtureInstallSource } from '../server/installed';
import type { LibraryProvider } from '../server/steam';
import { AchievementWorker, FixtureAchievementProvider } from '../server/achievements';
import { EnrichmentWorker } from '../server/enrichment';
import { FixtureMetadataProvider } from '../server/igdb';
import { FixtureLibraryProvider } from '../server/steam';
import { Store } from '../server/store';

const fixtures = join(import.meta.dirname, '..', 'fixtures');

let server: Server;
let base: string;
let worker: EnrichmentWorker;
let achievements: AchievementWorker;
let store: Store;
let credentials: CredentialStore;
const steamKeysUsed: string[] = [];
const fakeSteam = (key: string): LibraryProvider => ({
  getOwnedGames: async () => {
    steamKeysUsed.push(key);
    return { response: { games: [{ appid: 620, name: 'Portal 2', playtime_forever: 30 }] } };
  },
});
const STEAM_KEY = 'ABCDEF0123456789ABCDEF0123456789';

beforeEach(async () => {
  store = new Store();
  worker = new EnrichmentWorker(store, null);
  achievements = new AchievementWorker(store, null, { delayMs: 0 });
  credentials = new CredentialStore(null, { twitchClientSecret: 'fromenv0123456789abcdef' });
  steamKeysUsed.length = 0;
  const api = createApi({
    achievements,
    demoAchievements: new FixtureAchievementProvider(join(fixtures, 'demo-achievements.json')),
    store,
    worker,
    credentials,
    installSource: {
      scan: async () => ({ available: false, steamRoot: null, libraries: [], installed: new Set(), note: 'No Steam client found.' }),
    },
    demoInstall: new FixtureInstallSource([413150, 620, 646570]),
    makeSteam: fakeSteam,
    makeIgdb: () => ({ name: 'igdb', batchSize: 10, lookup: async (ids) => new Map(ids.map((i) => [i, null])) }),
    demoLibrary: new FixtureLibraryProvider(join(fixtures, 'demo-owned-games.json')),
    demoMetadata: new FixtureMetadataProvider(join(fixtures, 'demo-igdb.json'), 4, 0),
  });
  server = createServer((req, res) => void api.handle(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  worker.stop();
  achievements.stop();
  await worker.idle();
  await achievements.idle();
  server.close();
});

async function post<T>(path: string, body: unknown = {}): Promise<{ status: number; data: T }> {
  const res = await fetch(base + path, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  return { status: res.status, data: (await res.json()) as T };
}

async function round(answers: Answers, allowTentative = false, onlyInstalled = false) {
  const shown: number[] = [];
  for (;;) {
    const { data } = await post<RecommendResult>('/api/recommend', { answers, shown, allowTentative, onlyInstalled, seed: 'r1' });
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
    if (first.data.kind === 'pick') expect(first.data.images?.[0]?.url).toContain(`/apps/${first.data.pick.appId}/`);

    await worker.idle();
    const cov = ((await (await fetch(base + '/api/status')).json()) as AppStatus).coverage;
    expect(cov).toMatchObject({ total: 22, enriched: 20, unmatched: 2, pending: 0 });
    await achievements.idle();
    const ach = ((await (await fetch(base + '/api/status')).json()) as AppStatus).achievements;
    expect(ach).toMatchObject({ played: 16, checked: 16, withAchievements: 15, available: true });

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

function raw(method: string, path: string, headers: Record<string, string>, body = ''): Promise<number> {
  const url = new URL(base);
  return new Promise((resolve, reject) => {
    const req = request({ host: url.hostname, port: url.port, method, path, headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end(body);
  });
}

describe('API keys entered in the app', () => {
  it('are write-only: stored server-side, never returned', async () => {
    const r = await post<AppStatus>('/api/credentials', { steamApiKey: ` ${STEAM_KEY} ` });
    expect(r.status).toBe(200);
    expect(r.data.steamKeyConfigured).toBe(true);
    expect(r.data.credentials.steamApiKey).toBe('app');
    expect(JSON.stringify(r.data)).not.toContain(STEAM_KEY);
    const st = await (await fetch(base + '/api/status')).text();
    expect(st).not.toContain(STEAM_KEY);

    // and are used for the real import
    const setup = await post<{ status: AppStatus }>('/api/setup', { mode: 'steam', steamId: '76561197960287930' });
    expect(setup.status).toBe(200);
    expect(setup.data.status.gameCount).toBe(1);
    expect(steamKeysUsed).toEqual([STEAM_KEY]);
  });

  it('can be removed', async () => {
    await post('/api/credentials', { steamApiKey: STEAM_KEY });
    const r = await post<AppStatus>('/api/credentials', { steamApiKey: null });
    expect(r.data.credentials.steamApiKey).toBe('none');
    expect(r.data.steamKeyConfigured).toBe(false);
  });

  it('rejects malformed keys and keys managed by .env', async () => {
    expect((await post('/api/credentials', { steamApiKey: 'not-a-key' })).status).toBe(400);
    expect((await post('/api/credentials', { steamApiKey: 42 })).status).toBe(400);
    const env = await post<{ error: string }>('/api/credentials', { twitchClientSecret: 'abcdefabcdefabcdefabcdef' });
    expect(env.status).toBe(400);
    expect(env.data.error).toMatch(/\.env/);
    expect(credentials.source('twitchClientSecret')).toBe('env');
  });

  it('blocks requests other websites could make to the local API', async () => {
    const json = { 'Content-Type': 'application/json' };
    const body = JSON.stringify({ steamApiKey: STEAM_KEY });
    // cross-site "simple" request (no preflight)
    expect(await raw('POST', '/api/credentials', { 'Content-Type': 'text/plain' }, body)).toBe(415);
    // cross-site origin
    expect(await raw('POST', '/api/credentials', { ...json, Origin: 'https://evil.example' }, body)).toBe(403);
    // DNS rebinding: foreign Host header
    expect(await raw('GET', '/api/status', { Host: 'evil.example:8787' })).toBe(403);
    expect(credentials.source('steamApiKey')).toBe('none');
    // same-origin browser request is fine
    const u = new URL(base);
    expect(await raw('POST', '/api/credentials', { ...json, Origin: `http://${u.host}` }, body)).toBe(200);
  });
});

describe('installed games', () => {
  it('demo: "only installed" filter and install state on the card', async () => {
    await post('/api/setup', { mode: 'demo' });
    await worker.idle();
    const st = (await (await fetch(base + '/api/status')).json()) as AppStatus;
    expect(st.install).toMatchObject({ available: true, installedCount: 3 });

    const r = await round({ time: '60', effort: 'none', mood: 'unwind' }, false, true);
    expect(r.shown.length).toBeGreaterThan(0);
    expect(r.shown.every((id) => [413150, 620, 646570].includes(id))).toBe(true);

    const all = await post<RecommendResult>('/api/recommend', {
      answers: { time: '60', effort: 'none', mood: 'unwind' },
      shown: [413150, 620, 646570],
    });
    expect(all.data.kind === 'pick' && all.data.pick.installed).toBe(false);
  });

  it('without a local Steam client, install state is unknown and the filter is refused', async () => {
    await post('/api/credentials', { steamApiKey: STEAM_KEY });
    await post('/api/setup', { mode: 'steam', steamId: '76561197960287930' });
    const st = (await (await fetch(base + '/api/status')).json()) as AppStatus;
    expect(st.install).toMatchObject({ available: false, note: 'No Steam client found.' });
    const pick = await post<RecommendResult>('/api/recommend', { answers: { time: '60', effort: 'none', mood: 'unwind' }, shown: [] });
    expect(pick.data.kind === 'pick' && pick.data.pick.installed).toBeNull();
    const filtered = await post('/api/recommend', { answers: { time: '60', effort: 'none', mood: 'unwind' }, shown: [], onlyInstalled: true });
    expect(filtered.status).toBe(409);
  });
});

describe('demo vs. Steam key', () => {
  it('saving a Steam key ends the demo and returns to setup; keys are kept', async () => {
    await post('/api/setup', { mode: 'demo' });
    await post('/api/feedback', { appId: 620, kind: 'hide', answers: { time: '60', effort: 'none', mood: 'unwind' }, mode: null });
    const r = await post<AppStatus>('/api/credentials', { steamApiKey: STEAM_KEY });
    expect(r.data).toMatchObject({ mode: 'none', gameCount: 0, steamKeyConfigured: true });
    expect(store.feedbackCount()).toBe(0);
    expect(credentials.source('steamApiKey')).toBe('app');
  });

  it('refuses the demo while a key is set, allows it again once removed', async () => {
    await post('/api/credentials', { steamApiKey: STEAM_KEY });
    const refused = await post<{ error: string }>('/api/setup', { mode: 'demo' });
    expect(refused.status).toBe(409);
    expect(refused.data.error).toMatch(/Steam API key/);
    await post('/api/credentials', { steamApiKey: null });
    expect((await post('/api/setup', { mode: 'demo' })).status).toBe(200);
  });

  it('saving only Twitch keys keeps the demo running', async () => {
    await post('/api/setup', { mode: 'demo' });
    const r = await post<AppStatus>('/api/credentials', { twitchClientId: 'abcdefabcdefabcdefabcdef' });
    expect(r.data).toMatchObject({ mode: 'demo', gameCount: 22 });
  });
});
