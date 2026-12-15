// HTTP API. Provider calls and secrets stay here; the client only sees results.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { recommend } from '../core/recommend';
import type { Answers, AppStatus, FeedbackKind, PlayMode } from '../core/types';
import { AchievementWorker, type AchievementProvider } from './achievements';
import { CredentialError, type CredentialKey, type CredentialStore } from './credentials';
import type { EnrichmentWorker } from './enrichment';
import { previewImages } from './images';
import type { InstallScan, InstallSource } from './installed';
import type { MetadataProvider } from './igdb';
import { STEAM_ID64, syncLibrary, type LibraryProvider } from './steam';
import type { Store } from './store';

export interface AppDeps {
  store: Store;
  worker: EnrichmentWorker;
  /** Library source for demo mode. */
  demoLibrary: LibraryProvider;
  demoMetadata: MetadataProvider;
  /** Local install state: the Steam client's manifests, and a fixture for the demo. */
  installSource: InstallSource;
  demoInstall: InstallSource;
  /** Keys from .env or saved in-app. Read only on the server. */
  credentials: CredentialStore;
  makeSteam: (apiKey: string) => LibraryProvider;
  makeIgdb: (clientId: string, clientSecret: string) => MetadataProvider;
  /** Steam achievements. Without these, achievements are simply not used. */
  achievements?: AchievementWorker;
  demoAchievements?: AchievementProvider;
  makeAchievements?: (apiKey: string, steamId: string) => AchievementProvider;
  now?: () => Date;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const TIMES = ['15', '30', '60', 'interruptible'];
const EFFORTS = ['none', 'some', 'learn'];
const MOODS = ['unwind', 'absorbed', 'rush', 'social'];
const FEEDBACK: FeedbackKind[] = ['good_fit', 'too_much_effort', 'wrong_mood', 'too_hard_to_stop', 'hide'];
const MODES: PlayMode[] = ['solo', 'coop', 'multiplayer'];
const SESSION_MINUTES = [15, 30, 60, 120];

function parseAnswers(v: unknown): Answers {
  const a = v as Partial<Answers> | undefined;
  if (!a || !TIMES.includes(a.time!) || !EFFORTS.includes(a.effort!) || !MOODS.includes(a.mood!)) {
    throw new HttpError(400, 'invalid answers');
  }
  return { time: a.time!, effort: a.effort!, mood: a.mood! };
}

function parseAppId(v: unknown): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'invalid appId');
  return n;
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 64 * 1024) throw new HttpError(413, 'body too large');
    chunks.push(c as Buffer);
  }
  if (!chunks.length) return {};
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return v && typeof v === 'object' ? v : {};
  } catch {
    throw new HttpError(400, 'invalid JSON');
  }
}

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/**
 * The API is for this machine's browser only. Reject:
 * - foreign Host headers (DNS-rebinding),
 * - cross-site Origins,
 * - POSTs without a JSON content type (cross-site forms/simple requests can't send one
 *   without a CORS preflight, which this server never approves).
 */
function guardLocalRequest(req: IncomingMessage): void {
  if (!LOCAL_HOST.test(req.headers.host ?? '')) throw new HttpError(403, 'forbidden host');
  const origin = req.headers.origin;
  if (origin) {
    let host = '';
    try {
      host = new URL(origin).host;
    } catch {
      /* invalid origin → rejected below */
    }
    if (host !== req.headers.host) throw new HttpError(403, 'forbidden origin');
  }
  if (req.method === 'POST' && !(req.headers['content-type'] ?? '').startsWith('application/json')) {
    throw new HttpError(415, 'expected application/json');
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

export function createApi(deps: AppDeps) {
  const { store, worker } = deps;
  const achievements = deps.achievements ?? new AchievementWorker(store, null);
  const now = deps.now ?? (() => new Date());

  const mode = () => (store.getSetting('mode') as AppStatus['mode'] | null) ?? 'none';
  const creds = deps.credentials;

  // Providers are rebuilt only when their credentials change (keeps the IGDB token cache).
  let steamCache: { key: string; provider: LibraryProvider } | null = null;
  let igdbCache: { key: string; provider: MetadataProvider } | null = null;
  function steamLibrary(): LibraryProvider | null {
    const key = creds.get('steamApiKey');
    if (!key) return null;
    if (steamCache?.key !== key) steamCache = { key, provider: deps.makeSteam(key) };
    return steamCache.provider;
  }
  function igdb(): MetadataProvider | null {
    const id = creds.get('twitchClientId');
    const secret = creds.get('twitchClientSecret');
    if (!id || !secret) return null;
    const key = `${id}:${secret}`;
    if (igdbCache?.key !== key) igdbCache = { key, provider: deps.makeIgdb(id, secret) };
    return igdbCache.provider;
  }

  function activateProvider(): void {
    if (mode() === 'demo') worker.setProvider(deps.demoMetadata, null);
    else if (igdb()) worker.setProvider(igdb(), null);
    else
      worker.setProvider(
        null,
        'IGDB credentials are not configured, so genres and modes are unknown. Recommendations still work from Steam data and your feedback.',
      );
    worker.start();
    activateAchievements();
  }

  function activateAchievements(): void {
    const m = mode();
    const key = creds.get('steamApiKey');
    const steamId = store.getSetting('steamId');
    if (m === 'demo') achievements.setProvider(deps.demoAchievements ?? null);
    else if (m === 'steam' && key && steamId && deps.makeAchievements)
      achievements.setProvider(deps.makeAchievements(key, steamId));
    else achievements.setProvider(null);
    achievements.start();
  }

  async function installScan(): Promise<InstallScan | null> {
    const m = mode();
    if (m === 'none') return null;
    try {
      return await (m === 'demo' ? deps.demoInstall : deps.installSource).scan();
    } catch {
      return null;
    }
  }

  async function status(): Promise<AppStatus> {
    const scan = await installScan();
    return {
      install: {
        available: scan?.available ?? false,
        installedCount: scan?.installed.size ?? 0,
        libraries: scan?.libraries.length ?? 0,
        note: scan?.note ?? null,
      },
      mode: mode(),
      steamId: store.getSetting('steamId'),
      gameCount: store.countGames(),
      lastSync: store.lastSync(),
      coverage: worker.coverage(),
      achievements: achievements.report(),
      steamKeyConfigured: steamLibrary() !== null,
      igdbConfigured: igdb() !== null,
      credentials: creds.sources(),
    };
  }

  async function sync() {
    const m = mode();
    if (m === 'none') throw new HttpError(409, 'choose demo or Steam first');
    const provider = m === 'demo' ? deps.demoLibrary : steamLibrary();
    if (!provider) throw new HttpError(409, 'No Steam API key configured. Add one under Library → API keys.');
    const report = await syncLibrary(store, provider, store.getSetting('steamId') ?? 'demo', now);
    worker.start();
    achievements.start();
    return report;
  }

  const routes: Record<string, (body: Record<string, unknown>, param?: string) => Promise<unknown> | unknown> = {
    'GET /api/status': () => status(),

    'POST /api/setup': async (body) => {
      if (body.mode === 'demo') {
        if (steamLibrary()) {
          throw new HttpError(409, 'The demo is disabled while a Steam API key is set. Remove the key to use the demo.');
        }
        if (mode() === 'steam' && store.countGames() > 0 && body.confirmReset !== true) {
          throw new HttpError(409, 'Switching to the demo clears your imported library and feedback. Confirm to continue.');
        }
        store.resetAll();
        store.setSetting('mode', 'demo');
      } else if (body.mode === 'steam') {
        const steamId = String(body.steamId ?? '').trim();
        if (!STEAM_ID64.test(steamId)) throw new HttpError(400, 'That does not look like a SteamID64 (17 digits starting with 7656119).');
        if (!steamLibrary()) throw new HttpError(409, 'No Steam API key configured yet.');
        // Leaving the demo clears demo data; a real library is never wiped here.
        if (mode() === 'demo') store.resetAll();
        store.setSetting('mode', 'steam');
        store.setSetting('steamId', steamId);
      } else throw new HttpError(400, 'mode must be demo or steam');
      activateProvider();
      const report = await sync();
      return { report, status: await status() };
    },

    'POST /api/sync': async () => ({ report: await sync(), status: await status() }),

    'POST /api/reset': async () => {
      worker.setProvider(null, null);
      achievements.setProvider(null);
      store.resetAll();
      return await status();
    },

    'POST /api/recommend': async (body) => {
      const answers = parseAnswers(body.answers);
      const shown = Array.isArray(body.shown) ? body.shown.map(parseAppId) : [];
      const scan = await installScan();
      const records = store.allRecords().map((r) => ({
        ...r,
        installed: scan?.available ? scan.installed.has(r.game.appId) : null,
      }));
      const onlyInstalled = body.onlyInstalled === true;
      if (onlyInstalled && !scan?.available) {
        throw new HttpError(409, 'Install state is unknown: no local Steam client was found.');
      }
      const result = recommend({
        records,
        onlyInstalled,
        answers,
        shown,
        allowTentative: body.allowTentative === true,
        seed: typeof body.seed === 'string' ? body.seed.slice(0, 64) : undefined,
        now: now().getTime(),
      });
      if (result.kind !== 'pick') return result;
      const rec = records.find((r) => r.game.appId === result.pick.appId);
      return { ...result, images: previewImages(result.pick.appId, rec?.metadata?.coverImageId ?? null) };
    },

    'POST /api/feedback': (body) => {
      const appId = parseAppId(body.appId);
      if (!store.gameExists(appId)) throw new HttpError(404, 'unknown game');
      const kind = body.kind as FeedbackKind;
      if (!FEEDBACK.includes(kind)) throw new HttpError(400, 'invalid feedback kind');
      const answers = parseAnswers(body.answers);
      const pickMode = MODES.includes(body.mode as PlayMode) ? (body.mode as PlayMode) : null;
      const at = now().toISOString();
      store.addFeedback(appId, kind, answers, pickMode, at);
      if (kind === 'hide') store.setHidden(appId, true, at);
      if (kind === 'too_hard_to_stop') store.setOverrides(appId, { easyToStop: false }, at);
      return { ok: true };
    },

    'POST /api/facts': (body) => {
      const appId = parseAppId(body.appId);
      if (!store.gameExists(appId)) throw new HttpError(404, 'unknown game');
      const o: { easyToStop?: boolean; minSessionMinutes?: number } = {};
      if (typeof body.easyToStop === 'boolean') o.easyToStop = body.easyToStop;
      if (body.minSessionMinutes !== undefined) {
        const m = Number(body.minSessionMinutes);
        if (!SESSION_MINUTES.includes(m)) throw new HttpError(400, 'invalid minSessionMinutes');
        o.minSessionMinutes = m;
      }
      store.setOverrides(appId, o, now().toISOString());
      return { ok: true };
    },

    'POST /api/enrichment/retry': async () => {
      if (!worker.coverage().providerAvailable) throw new HttpError(409, 'No metadata provider configured.');
      return { queued: worker.retryLookups(), status: await status() };
    },

    // Write-only: keys can be set or removed, never read back.
    'POST /api/credentials': async (body) => {
      const patch: Partial<Record<CredentialKey, string | null>> = {};
      for (const k of ['steamApiKey', 'twitchClientId', 'twitchClientSecret'] as const) {
        if (!(k in body)) continue;
        const v = body[k];
        if (v !== null && typeof v !== 'string') throw new HttpError(400, `invalid ${k}`);
        patch[k] = v;
      }
      try {
        creds.update(patch);
      } catch (e) {
        if (e instanceof CredentialError) throw new HttpError(400, e.message);
        throw e;
      }
      leaveDemoIfKeyed();
      if ('steamApiKey' in patch && mode() === 'steam') activateAchievements();
      const twitchChanged = 'twitchClientId' in patch || 'twitchClientSecret' in patch;
      if (twitchChanged && mode() === 'steam') activateProvider();
      return await status();
    },

    'GET /api/hidden': () => store.hiddenGames(),

    'POST /api/unhide': (body) => {
      store.setHidden(parseAppId(body.appId), false, now().toISOString());
      return { ok: true };
    },
  };

  /** Resume enrichment on boot for whichever mode was active. */
  /** A Steam key means "use my real library": drop the demo and go back to setup. Keys are kept. */
  function leaveDemoIfKeyed(): void {
    if (mode() !== 'demo' || !steamLibrary()) return;
    worker.setProvider(null, null);
    achievements.setProvider(null);
    store.resetAll();
  }

  function boot(): void {
    leaveDemoIfKeyed();
    if (mode() !== 'none') activateProvider();
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const path = (req.url ?? '/').split('?')[0]!;
    if (!path.startsWith('/api/')) return false;
    const route = routes[`${req.method} ${path}`];
    try {
      if (!route) throw new HttpError(404, 'not found');
      guardLocalRequest(req);
      const body = req.method === 'POST' ? await readJson(req) : {};
      send(res, 200, await route(body));
    } catch (e) {
      if (e instanceof HttpError) send(res, e.status, { error: e.message });
      else {
        console.error(e);
        send(res, 500, { error: 'internal error' });
      }
    }
    return true;
  }

  return { handle, boot, status };
}
