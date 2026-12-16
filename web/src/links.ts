// Links to Steam pages. Game links are built from the App ID only.

/** Privacy settings of whoever is signed in to Steam in the browser ("Game details" is set there). */
export const STEAM_PRIVACY_SETTINGS = 'https://steamcommunity.com/my/edit/settings?snr=100601___';

/** Opens the game's page in the local Steam client's library (Play / Install button there). */
export function steamClientLink(appId: number): string {
  return `steam://nav/games/details/${appId}`;
}

/** Store page in the browser; works without the Steam client. */
export function steamStoreLink(appId: number): string {
  return `https://store.steampowered.com/app/${appId}/`;
}
