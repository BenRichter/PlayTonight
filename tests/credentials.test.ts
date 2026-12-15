import { mkdtempSync, readFileSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CredentialStore } from '../server/credentials';

const KEY = '0123456789abcdef0123456789ABCDEF';

describe('CredentialStore', () => {
  it('persists to a 0600 file and reloads', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'pt-')), 'sub', 'secrets.json');
    new CredentialStore(path).update({ steamApiKey: KEY });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ steamApiKey: KEY });
    const reloaded = new CredentialStore(path);
    expect(reloaded.get('steamApiKey')).toBe(KEY);
    expect(reloaded.source('steamApiKey')).toBe('app');
  });

  it('removes the file when the last key is cleared', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'pt-')), 'secrets.json');
    const s = new CredentialStore(path);
    s.update({ steamApiKey: KEY });
    s.update({ steamApiKey: null });
    expect(existsSync(path)).toBe(false);
    expect(s.get('steamApiKey')).toBeNull();
  });

  it('prefers .env values and refuses to override them', () => {
    const s = new CredentialStore(null, { steamApiKey: 'ENVKEY' });
    expect(s.get('steamApiKey')).toBe('ENVKEY');
    expect(() => s.update({ steamApiKey: KEY })).toThrow(/\.env/);
  });

  it('does not change anything when one value in a patch is invalid', () => {
    const s = new CredentialStore(null);
    expect(() => s.update({ steamApiKey: KEY, twitchClientId: 'x' })).toThrow();
    expect(s.get('steamApiKey')).toBeNull();
  });
});
