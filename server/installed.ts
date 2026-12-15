// Which games are installed? The Steam Web API can't say, but the local Steam client
// keeps a manifest per installed app. Read-only: we only list and parse these files.
//
//   <steam>/steamapps/libraryfolders.vdf        → all library folders (incl. external drives)
//   <library>/steamapps/appmanifest_<id>.acf    → StateFlags; bit 4 = fully installed
import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface InstallScan {
  /** A Steam client installation was found and read. */
  available: boolean;
  steamRoot: string | null;
  libraries: string[];
  installed: Set<number>;
  note: string | null;
}

export interface InstallSource {
  scan(): Promise<InstallScan>;
}

// ---------- Minimal KeyValues (VDF) parser ----------
export type Vdf = { [key: string]: string | Vdf };

export function parseVdf(text: string): Vdf {
  const tokens: Array<string | '{' | '}'> = [];
  const quoted = new Set<number>();
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '{' || c === '}') {
      tokens.push(c);
      i++;
    } else if (c === '"') {
      let s = '';
      i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\' && i + 1 < text.length) {
          const n = text[i + 1]!;
          s += n === 'n' ? '\n' : n === 't' ? '\t' : n;
          i += 2;
        } else s += text[i++];
      }
      i++;
      quoted.add(tokens.length);
      tokens.push(s);
    } else if (/\s/.test(c)) {
      i++;
    } else {
      let s = '';
      while (i < text.length && !/[\s{}"]/.test(text[i]!)) s += text[i++];
      tokens.push(s);
    }
  }
  let pos = 0;
  const isBrace = (k: number) => !quoted.has(k) && (tokens[k] === '{' || tokens[k] === '}');
  function obj(): Vdf {
    const out: Vdf = {};
    while (pos < tokens.length) {
      if (isBrace(pos) && tokens[pos] === '}') {
        pos++;
        return out;
      }
      const key = tokens[pos++]!;
      if (pos >= tokens.length) break;
      if (isBrace(pos) && tokens[pos] === '{') {
        pos++;
        out[key] = obj();
      } else out[key] = tokens[pos++]!;
    }
    return out;
  }
  return obj();
}

/** Case-insensitive child lookup (Valve isn't consistent: LibraryFolders vs libraryfolders). */
function child(v: Vdf | string | undefined, key: string): Vdf | string | undefined {
  if (!v || typeof v === 'string') return undefined;
  const k = Object.keys(v).find((x) => x.toLowerCase() === key.toLowerCase());
  return k === undefined ? undefined : v[k];
}

/** Library paths from libraryfolders.vdf. Supports the current and the pre-2021 format. */
export function libraryPaths(vdf: Vdf): string[] {
  const root = child(vdf, 'libraryfolders');
  if (!root || typeof root === 'string') return [];
  const out: string[] = [];
  for (const [key, val] of Object.entries(root)) {
    if (!/^\d+$/.test(key)) continue; // skip contentstatsid etc.
    const path = typeof val === 'string' ? val : child(val, 'path');
    if (typeof path === 'string' && path) out.push(path);
  }
  return out;
}

const FULLY_INSTALLED = 4;

/** App ID if the manifest says fully installed, else null. */
export function installedAppId(manifest: Vdf): number | null {
  const state = child(manifest, 'AppState');
  const appId = Number(child(state, 'appid'));
  const flags = Number(child(state, 'StateFlags'));
  if (!Number.isInteger(appId) || appId <= 0 || !Number.isFinite(flags)) return null;
  return (flags & FULLY_INSTALLED) !== 0 ? appId : null;
}

export function defaultSteamRoots(platform = process.platform, home = homedir(), env = process.env): string[] {
  if (env.STEAM_PATH) return [env.STEAM_PATH];
  if (platform === 'darwin') return [join(home, 'Library', 'Application Support', 'Steam')];
  if (platform === 'win32') {
    return [
      join(env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Steam'),
      join(env.ProgramFiles ?? 'C:\\Program Files', 'Steam'),
    ];
  }
  return [
    join(home, '.steam', 'steam'),
    join(home, '.local', 'share', 'Steam'),
    join(home, '.var', 'app', 'com.valvesoftware.Steam', '.local', 'share', 'Steam'),
  ];
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return null;
  }
}

/** Scans the local Steam client's manifests. Results are cached briefly. */
export class SteamClientInstallSource implements InstallSource {
  private cache: { at: number; scan: InstallScan } | null = null;

  constructor(
    private readonly roots: string[] = defaultSteamRoots(),
    private readonly ttlMs = 30_000,
    private readonly clock: () => number = Date.now,
  ) {}

  async scan(): Promise<InstallScan> {
    if (this.cache && this.clock() - this.cache.at < this.ttlMs) return this.cache.scan;
    const scan = await this.doScan();
    this.cache = { at: this.clock(), scan };
    return scan;
  }

  private async doScan(): Promise<InstallScan> {
    for (const root of this.roots) {
      const text = await readText(join(root, 'steamapps', 'libraryfolders.vdf'));
      if (text === null) continue;
      const libraries = [...new Set([root, ...libraryPaths(parseVdf(text))])];
      const installed = new Set<number>();
      const readable: string[] = [];
      for (const lib of libraries) {
        const dir = join(lib, 'steamapps');
        let files: string[];
        try {
          files = await readdir(dir);
        } catch {
          continue; // e.g. external drive not mounted
        }
        readable.push(lib);
        for (const f of files) {
          if (!/^appmanifest_\d+\.acf$/.test(f)) continue;
          const m = await readText(join(dir, f));
          const id = m === null ? null : installedAppId(parseVdf(m));
          if (id !== null) installed.add(id);
        }
      }
      const missing = libraries.length - readable.length;
      return {
        available: true,
        steamRoot: root,
        libraries: readable,
        installed,
        note: missing > 0 ? `${missing} library folder(s) not reachable (drive not connected?).` : null,
      };
    }
    return {
      available: false,
      steamRoot: null,
      libraries: [],
      installed: new Set(),
      note: 'No Steam client found on this computer. Set STEAM_PATH if it is installed elsewhere.',
    };
  }
}

/** Demo: a fixed list of "installed" App IDs. */
export class FixtureInstallSource implements InstallSource {
  constructor(private readonly appIds: number[]) {}
  async scan(): Promise<InstallScan> {
    return { available: true, steamRoot: null, libraries: ['demo'], installed: new Set(this.appIds), note: null };
  }
}
