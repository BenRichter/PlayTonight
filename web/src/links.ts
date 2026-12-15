// Links to a game's Steam pages. Built from the App ID only.

/** Opens the game's page in the local Steam client's library (Play / Install button there). */
export function steamClientLink(appId: number): string {
  return `steam://nav/games/details/${appId}`;
}

/** Store page in the browser; works without the Steam client. */
export function steamStoreLink(appId: number): string {
  return `https://store.steampowered.com/app/${appId}/`;
}
