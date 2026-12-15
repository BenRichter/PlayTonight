// HTTP API. Provider calls and secrets stay here; the client only sees results.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { recommend } from '../core/recommend';
import type { Answers, AppStatus, FeedbackKind, PlayMode } from '../core/types';
import type { EnrichmentWorker } from './enrichment';
import type { MetadataProvider } from './igdb';
import { STEAM_ID64, syncLibrary, type LibraryProvider } from './steam';
import type { Store } from './store';

export interface AppDeps {
  store: Store;
  worker: EnrichmentWorker;
  /** Library source for demo mode. */
  demoLibrary: LibraryProvider;
  demoMetadata: MetadataProvider;
  /** Real Steam provider, or null when STEAM_API_KEY is missing. */
  steamLibrary: LibraryProvider | null;
  /** Real IGDB provider, or null when Twitch credentials are missing. */
  igdb: MetadataProvider | null;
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

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

export function createApi(deps: AppDeps) {
  const { store, worker } = deps;
  const now = deps.now ?? (() => new Date());

  const mode = () => (store.getSetting('mode') as AppStatus['mode'] | null) ?? 'none';

  function activateProvider(): void {
    if (mode() === 'demo') worker.setProvider(deps.demoMetadata, null);
    else if (deps.igdb) worker.setProvider(deps.igdb, null);
    else
      worker.setProvider(
        null,
        'IGDB credentials are not configured, so genres and modes are unknown. Recommendations still work from Steam data and your feedback.',
      );
    worker.start();
  }

  function status(): AppStatus {
    return {
      mode: mode(),
      steamId: store.getSetting('steamId'),
      gameCount: store.countGames(),
      lastSync: store.lastSync(),
      coverage: worker.coverage(),
      steamKeyConfigured: deps.steamLibrary !== null,
      igdbConfigured: deps.igdb !== null,
    };
  }

  async function sync() {
    const m = mode();
    if (m === 'none') throw new HttpError(409, 'choose demo or Steam first');
    const provider = m === 'demo' ? deps.demoLibrary : deps.steamLibrary;
    if (!provider) throw new HttpError(409, 'STEAM_API_KEY is not configured on the server');
    const report = await syncLibrary(store, provider, store.getSetting('steamId') ?? 'demo', now);
    worker.start();
    return report;
  }

  const routes: Record<string, (body: Record<string, unknown>, param?: string) => Promise<unknown> | unknown> = {
    'GET /api/status': () => status(),

    'POST /api/setup': async (body) => {
      if (body.mode === 'demo') {
        if (mode() === 'steam' && store.countGames() > 0 && body.confirmReset !== true) {
          throw new HttpError(409, 'Switching to the demo clears your imported library and feedback. Confirm to continue.');
        }
        store.resetAll();
        store.setSetting('mode', 'demo');
      } else if (body.mode === 'steam') {
        const steamId = String(body.steamId ?? '').trim();
        if (!STEAM_ID64.test(steamId)) throw new HttpError(400, 'That does not look like a SteamID64 (17 digits starting with 7656119).');
        if (!deps.steamLibrary) throw new HttpError(409, 'STEAM_API_KEY is not configured on the server. See README.');
        // Leaving the demo clears demo data; a real library is never wiped here.
        if (mode() === 'demo') store.resetAll();
        store.setSetting('mode', 'steam');
        store.setSetting('steamId', steamId);
      } else throw new HttpError(400, 'mode must be demo or steam');
      activateProvider();
      const report = await sync();
      return { report, status: status() };
    },

    'POST /api/sync': async () => ({ report: await sync(), status: status() }),

    'POST /api/reset': () => {
      worker.setProvider(null, null);
      store.resetAll();
      return status();
    },

    'POST /api/recommend': (body) => {
      const answers = parseAnswers(body.answers);
      const shown = Array.isArray(body.shown) ? body.shown.map(parseAppId) : [];
      return recommend({
        records: store.allRecords(),
        answers,
        shown,
        allowTentative: body.allowTentative === true,
        seed: typeof body.seed === 'string' ? body.seed.slice(0, 64) : undefined,
        now: now().getTime(),
      });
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

    'POST /api/enrichment/retry': () => {
      if (!worker.coverage().providerAvailable) throw new HttpError(409, 'No metadata provider configured.');
      return { queued: worker.retryLookups(), status: status() };
    },

    'GET /api/hidden': () => store.hiddenGames(),

    'POST /api/unhide': (body) => {
      store.setHidden(parseAppId(body.appId), false, now().toISOString());
      return { ok: true };
    },
  };

  /** Resume enrichment on boot for whichever mode was active. */
  function boot(): void {
    if (mode() !== 'none') activateProvider();
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const path = (req.url ?? '/').split('?')[0]!;
    if (!path.startsWith('/api/')) return false;
    const route = routes[`${req.method} ${path}`];
    try {
      if (!route) throw new HttpError(404, 'not found');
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
