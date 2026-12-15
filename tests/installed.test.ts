import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultSteamRoots, installedAppId, libraryPaths, parseVdf, SteamClientInstallSource } from '../server/installed';

const manifest = (appid: number, flags: number) => `"AppState"
{
\t"appid"\t\t"${appid}"
\t"name"\t\t"Game {${appid}}"
\t"StateFlags"\t\t"${flags}"
}
`;

describe('VDF parsing', () => {
  it('parses nested objects, comments and escaped Windows paths', () => {
    const v = parseVdf(`// comment
"libraryfolders"
{
\t"0" { "path" "C:\\\\Program Files (x86)\\\\Steam" "apps" { "620" "123" } }
\t"1" { "path" "D:\\\\SteamLibrary" }
}`);
    expect(libraryPaths(v)).toEqual(['C:\\Program Files (x86)\\Steam', 'D:\\SteamLibrary']);
  });

  it('supports the old libraryfolders format', () => {
    const v = parseVdf(`"LibraryFolders" { "TimeNextStatsReport" "1" "ContentStatsID" "-1" "1" "/mnt/games/SteamLibrary" }`);
    expect(libraryPaths(v)).toEqual(['/mnt/games/SteamLibrary']);
  });

  it('treats only StateFlags with the FullyInstalled bit as installed', () => {
    expect(installedAppId(parseVdf(manifest(620, 4)))).toBe(620);
    expect(installedAppId(parseVdf(manifest(620, 6)))).toBe(620); // installed, update pending
    expect(installedAppId(parseVdf(manifest(620, 1026)))).toBeNull(); // updating, not playable
    expect(installedAppId(parseVdf(manifest(620, 2)))).toBeNull();
    expect(installedAppId(parseVdf('"AppState" { "appid" "x" }'))).toBeNull();
  });
});

describe('Steam client scan', () => {
  function steamTree() {
    const base = mkdtempSync(join(tmpdir(), 'pt-steam-'));
    const root = join(base, 'Steam');
    const ext = join(base, 'External', 'SteamLibrary');
    const missing = join(base, 'Unplugged');
    mkdirSync(join(root, 'steamapps'), { recursive: true });
    mkdirSync(join(ext, 'steamapps'), { recursive: true });
    writeFileSync(
      join(root, 'steamapps', 'libraryfolders.vdf'),
      `"libraryfolders" { "0" { "path" "${root}" } "1" { "path" "${ext}" } "2" { "path" "${missing}" } }`,
    );
    writeFileSync(join(root, 'steamapps', 'appmanifest_620.acf'), manifest(620, 4));
    writeFileSync(join(root, 'steamapps', 'appmanifest_730.acf'), manifest(730, 1026));
    writeFileSync(join(ext, 'steamapps', 'appmanifest_413150.acf'), manifest(413150, 4));
    writeFileSync(join(ext, 'steamapps', 'notes.txt'), 'ignore me');
    return { base, root };
  }

  it('finds installed games across library folders and notes unreachable ones', async () => {
    const { base, root } = steamTree();
    const scan = await new SteamClientInstallSource([join(base, 'nope'), root]).scan();
    expect(scan.available).toBe(true);
    expect(scan.steamRoot).toBe(root);
    expect([...scan.installed].sort((a, b) => a - b)).toEqual([620, 413150]);
    expect(scan.libraries).toHaveLength(2);
    expect(scan.note).toMatch(/1 library folder/);
  });

  it('caches results briefly', async () => {
    const { root } = steamTree();
    let t = 0;
    const src = new SteamClientInstallSource([root], 1000, () => t);
    expect((await src.scan()).installed.has(1145360)).toBe(false);
    writeFileSync(join(root, 'steamapps', 'appmanifest_1145360.acf'), manifest(1145360, 4));
    expect((await src.scan()).installed.has(1145360)).toBe(false);
    t = 1000;
    expect((await src.scan()).installed.has(1145360)).toBe(true);
  });

  it('reports unavailable when no client is found', async () => {
    const scan = await new SteamClientInstallSource([join(tmpdir(), 'definitely-not-steam')]).scan();
    expect(scan).toMatchObject({ available: false, installed: new Set() });
    expect(scan.note).toMatch(/STEAM_PATH/);
  });

  it('knows the default locations per OS', () => {
    expect(defaultSteamRoots('darwin', '/Users/me', {})).toEqual(['/Users/me/Library/Application Support/Steam']);
    expect(defaultSteamRoots('linux', '/home/me', {})[0]).toBe('/home/me/.steam/steam');
    expect(defaultSteamRoots('darwin', '/Users/me', { STEAM_PATH: '/x' })).toEqual(['/x']);
  });
});
