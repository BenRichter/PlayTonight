// Entry point: one local process serving the API and the web client.
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import type { Connect } from 'vite';
import { AchievementWorker, FixtureAchievementProvider, SteamAchievementsClient } from './achievements';
import { createApi } from './app';
import { CredentialStore } from './credentials';
import { EnrichmentWorker } from './enrichment';
import { FixtureMetadataProvider, IgdbClient } from './igdb';
import { FixtureInstallSource, SteamClientInstallSource } from './installed';
import { FixtureLibraryProvider, SteamApiClient } from './steam';
import { Store } from './store';

const root = resolve(import.meta.dirname, '..');
if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));

const env = process.env;
const port = Number(env.PORT) || 8787;
const host = '127.0.0.1'; // single-user, local only
const prod = env.NODE_ENV === 'production';

const dbPath = env.DB_PATH || join(root, 'data', 'playtonight.db');
const store = new Store(dbPath);
const credentials = new CredentialStore(env.SECRETS_PATH || join(dirname(dbPath), 'secrets.json'), {
  steamApiKey: env.STEAM_API_KEY,
  twitchClientId: env.TWITCH_CLIENT_ID,
  twitchClientSecret: env.TWITCH_CLIENT_SECRET,
});
const worker = new EnrichmentWorker(store, null, null, { log: (m) => console.warn(`[enrichment] ${m}`) });
const achievements = new AchievementWorker(store, null, { log: (m) => console.warn(`[achievements] ${m}`) });
const api = createApi({
  achievements,
  demoAchievements: new FixtureAchievementProvider(join(root, 'fixtures', 'demo-achievements.json')),
  makeAchievements: (key, steamId) => new SteamAchievementsClient(key, steamId),
  store,
  worker,
  credentials,
  demoLibrary: new FixtureLibraryProvider(join(root, 'fixtures', 'demo-owned-games.json'), () => new Date()),
  demoMetadata: new FixtureMetadataProvider(join(root, 'fixtures', 'demo-igdb.json')),
  installSource: new SteamClientInstallSource(),
  demoInstall: new FixtureInstallSource(
    (JSON.parse(readFileSync(join(root, 'fixtures', 'demo-installed.json'), 'utf8')) as { installed: number[] }).installed,
  ),
  makeSteam: (key) => new SteamApiClient(key),
  makeIgdb: (clientId, clientSecret) => new IgdbClient({ clientId, clientSecret }),
});
api.boot();

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};

let viteMiddleware: Connect.Server | null = null;
if (!prod) {
  const { createServer: createVite } = await import('vite');
  const vite = await createVite({
    configFile: join(root, 'vite.config.ts'),
    server: { middlewareMode: true },
    appType: 'spa',
  });
  viteMiddleware = vite.middlewares;
}

const distDir = join(root, 'dist');
const server = createServer(async (req, res) => {
  if (await api.handle(req, res)) return;
  if (viteMiddleware) {
    viteMiddleware(req, res, () => {
      res.statusCode = 404;
      res.end();
    });
    return;
  }
  const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0]!);
  let file = resolve(distDir, '.' + urlPath);
  if (!file.startsWith(distDir) || !existsSync(file) || extname(file) === '') file = join(distDir, 'index.html');
  if (!existsSync(file)) {
    res.writeHead(500).end('Run `npm run build` first.');
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
});

server.listen(port, host, () => {
  console.log(`Play Tonight → http://localhost:${port}${prod ? '' : '  (dev)'}`);
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    worker.stop();
    achievements.stop();
    server.close();
    store.close();
    process.exit(0);
  });
}
