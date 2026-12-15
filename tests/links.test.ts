import { describe, expect, it } from 'vitest';
import { steamClientLink, steamStoreLink } from '../web/src/links';

describe('Steam links', () => {
  it('builds client and store links from the App ID', () => {
    expect(steamClientLink(413150)).toBe('steam://nav/games/details/413150');
    expect(steamStoreLink(413150)).toBe('https://store.steampowered.com/app/413150/');
  });
});
