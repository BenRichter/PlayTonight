# Play Tonight

Pick **one game you already own** for tonight, based on how much time and energy you
have and what you want from playing. Not a backlog manager, not a store.
“Nothing fits tonight” is a valid answer.

Local-first, single user: one Node process, one SQLite file, no accounts, no cloud,
no LLM calls, no scraping.

## Quick start

Requires Node ≥ 22.13 (uses the built-in `node:sqlite`; no native modules).

```bash
npm install
```

```bash
npm run dev
```

Open http://localhost:8787 and click **Try demo**. The demo needs no credentials:
a 22-game fixture library is imported through the same code path as Steam, and
metadata is “enriched” from an IGDB-shaped fixture with an artificial delay, so you
can watch progress in *Library & settings* while the picker already works.

Production-style run:

```bash
npm run build && npm start
```

Checks:

```bash
npm run check
```

(`lint` + `typecheck` + `test`; tests never need live credentials.)

### Real Steam library + IGDB metadata

1. **Steam Web API key:** https://steamcommunity.com/dev/apikey (needs Steam Guard and a
   non-limited account; enter `localhost` as domain).
2. **SteamID64:** shown on https://store.steampowered.com/account/ (“Steam-ID: 7656119…”).
3. **Privacy:** Steam Profile > Edit > [Privacy Settings](https://steamcommunity.com/my/edit/settings?snr=100601___) >
   Game details: "Public".
4. *Optional, for genres/modes:* a Twitch application at https://dev.twitch.tv/console/apps
   (free Twitch account with 2FA; redirect URL `http://localhost` → *Add*; category *Application
   Integration*; **Client Type: Confidential**, otherwise there is no secret) → *Manage* →
   Client ID + *New Secret*.

Enter the keys **in the app** (setup screen, or *Library → API keys*), or put them in `.env`.
Once a Steam key is set, the demo is closed (its data is discarded, keys are kept) and
unavailable until the key is removed; the app asks for your SteamID instead.

```bash
cp .env.example .env
```

| Variable | Needed for |
| --- | --- |
| `STEAM_API_KEY` | Importing your library (`IPlayerService/GetOwnedGames`). |
| `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET` | IGDB lookups (client-credentials flow). |
| `PORT`, `DB_PATH`, `SECRETS_PATH` | Optional. Defaults: `8787`, `data/playtonight.db`, `data/secrets.json`. |

**How keys are handled**

- Keys live only in the local Node server: `.env` (takes precedence, read-only in the UI) or
  `data/secrets.json`, written with permissions `0600`. Both are git-ignored.
- The API is write-only for keys: the browser can set or remove them, never read them back.
  Nothing is kept in LocalStorage.
- The server listens on `127.0.0.1` only and rejects foreign `Host` headers (DNS rebinding),
  cross-site `Origin`s and non-JSON POSTs, so other websites open in your browser can't
  change keys or data.
- The Steam key travels only in the request to Steam and never appears in error messages.
- Leaked? Revoke it on the same Steam page and save a new one.

Without Twitch credentials the app still works from Steam data and your feedback; it just
knows less about each game.

## How it works

1. **Setup** – *Try demo* or enter a SteamID64. The whole library is imported; nothing to tag.
2. **Three questions** – time (15 / 30 / 60+ / might be interrupted), effort, mood.
3. **One card** – a small preview image (Steam store capsule, falling back to the header or
   the IGDB cover; loaded by the browser straight from the CDN, hidden when offline), title, a reason built only from signals the ranking actually used,
   and visible caveats for important unknowns.
4. **Another pick** keeps the answers and never repeats a title in the round; when
   nothing suitable is left it says so instead of recycling. Next to it, **Play / Install in
   Steam** opens the game in the local client; the ↗ button by the title opens the store page.
5. **Optional feedback** – Good fit / Too much effort / Wrong mood / Too hard to stop /
   Hide this game – plus one-tap facts (“Easy to stop?”, “A session needs about …”)
   when those are unknown. This is how the app learns what APIs can't tell it.

### Installed games

The Steam Web API can't tell what's installed, so the local server reads the Steam client's own
files on this computer (read-only, nothing uploaded):
`steamapps/libraryfolders.vdf` for all library folders (including external drives) and each
`appmanifest_<AppID>.acf`; a game counts as installed when its `StateFlags` has the
*fully installed* bit. Default locations: macOS `~/Library/Application Support/Steam`,
Windows `C:\Program Files (x86)\Steam`, Linux `~/.steam/steam` / `~/.local/share/Steam` /
Flatpak; override with `STEAM_PATH`. Results are cached for 30 s.

- The card shows **Installed** / **Not installed** when this is known (nothing when no client is found).
- **Only installed games** (checkbox under the questions) excludes everything not known to be
  installed. When nothing installed fits, one tap widens the round to the whole library.
- Install state does not change the score.
- The card links to the game: **Play / Install / Open in Steam** next to *Another pick*
  (`steam://nav/games/details/<AppID>`, opens the library page in the local client; shown only when
  a client was found) and a ↗ button by the title for the **Steam Store page**. Nothing launches by itself.
- The demo uses `fixtures/demo-installed.json`.

Import status, sync and hidden games live under **Library & settings**, not on the picker.

### Sync safety

- *Sync library* is explicit. Upsert by Steam App ID; re-imports never duplicate games or
  touch overrides/feedback.
- Fields Steam omits keep their previous value. Games missing from a later response are not deleted.
- A failed request or a response with no visible games keeps the last good library and
  explains that Steam may be hiding game details (private profile) rather than claiming
  the account owns nothing.

### Enrichment (IGDB)

- Steam App IDs → `external_games` filtered by `external_game_source` (the Steam source id is
  looked up from `external_game_sources`, falling back to `1`; the deprecated `category`
  field is not used) → `games` in batches of 100 with genres, themes, game modes, summary.
  No title matching.
- Runs in the background; previously played games first. Status per game:
  `pending` / `enriched` / `unmatched` / `error` (temporary). Unmatched IDs are cached
  for 30 days, then looked up again (IGDB adds Steam mappings over time); *Library → Retry lookups*
  requeues unmatched and failed games immediately. Bounded concurrency (2 batches), ~4 req/s throttle, exponential
  backoff on temporary errors, one token refresh on 401. Pending work resumes on restart.

## Known vs. inferred vs. unknown

| Kind | Examples | Source | How it's used |
| --- | --- | --- | --- |
| **Known fact** | Owned, total playtime, played in last 2 weeks, last played date | Steam | Familiarity by tier (tried < 2 h, familiar 2–20 h, veteran ≥ 20 h; a *weak* boost, only for low/some effort), a recency boost (≤ 14 days full, ≤ 90 days half) and a smaller familiarity boost after more than a year away. After such a break, getting back in costs extra on short evenings (15 min / might be interrupted full, 30 min half), more for veterans than familiar games; “tried” games carry no re-entry cost |
| **Known fact** | Achievements unlocked, and how rare they are among all players | Steam | Mastery bonus (expert / experienced), only for low/some effort |
| **Known fact** | Installed (fully installed per local manifest) | Steam client files | Card hint; optional “only installed” filter |
| **Known fact** | Lists single-player / co-op / multiplayer | IGDB game modes | Hard requirement for “Play with someone” |
| **Known fact** | Easy to stop, minimum session length, good fit for a time slot | **You** (one-tap facts, feedback) | Verifies short/interruptible fits; excludes too-long sessions |
| **Hint** | Genres, themes | IGDB | Mood match only, via editable mappings in `core/config.ts`. Never treated as difficulty or “relaxing” facts |
| **Unknown** | Pause/save behaviour, session length (unless you said so), anything for unmatched games | – | Shown as caveats; never claimed |

Hard rules:

- For **15 min** and **Might be interrupted**, an unknown stop behaviour/session length is
  **not** a verified fit. If no verified candidate exists you get “No confirmed fit” and can
  explicitly ask for a clearly labelled *tentative pick*. The constraint is never relaxed silently.
- “Multiplayer” is not treated as “you can invite a friend”; such picks carry a caveat.
- No reward for being unplayed / in the backlog. No time-to-beat.
- Known tools that Steam lists as games (Wallpaper Engine, SteamVR, OBS…) are never picked
  (`NOT_GAMES` in `core/config.ts`, by App ID).
- The app never says “easy to pause”, “installed” or “a quick run” unless it knows.
- “Too hard to stop” removes the game from interrupted sessions (and slightly lowers it for
  15/30 min) but not elsewhere. “Hide this game” removes it everywhere (undo in settings).
- “Too much effort” only applies when you want the same or less effort than when you said it.
  Feedback given on a known mode (e.g. multiplayer) doesn't apply to a different known mode.
- Feedback fades: Good fit / Too much effort / Wrong mood lose half their weight every 90 days
  and are ignored once below 15 % (`FEEDBACK_DECAY` in `core/config.ts`). Explicit facts — hidden,
  easy to stop, session length, and a time slot you confirmed as a good fit — don't decay.

### Achievements (Steam)

- For played games only: `ISteamUserStats/GetPlayerAchievements` (your unlocks, same Steam key)
  and `GetGlobalAchievementPercentagesForApp` (how many players have each one; no key).
- Stored per game as total, unlocked and the global rate of your **rarest** unlock. A game is
  re-checked whenever its playtime changed since the last check.
- Mastery, relative to everyone who plays that game: **expert** if you hold an achievement at most
  10% of players have, **experienced** at ≤ 30% or with half of all achievements (`MASTERY` in `config.ts`).
  On “no learning” / “some focus” evenings this adds a small bonus on top of familiarity; the card says
  e.g. “Achievements: 30/40, incl. one only 4% of players have”.
- Any game with at least one unlock also gets a neutral “Achievements 12/40” badge on the card, whatever
  you answered. It's information only and doesn't affect the ranking.
- One game at a time, ~3 per second. A private profile (“Game details” not public) stops the
  checks with a note in *Library*; failed checks back off and keep earlier numbers.

## Code map

```
core/          pure, shared by server and client
  types.ts     domain types (OwnedGame, GameMetadata, UserState, Pick…)
  config.ts    ALL weights and mood/mode mappings
  signals.ts   GameRecord → facts / hints / unknowns
  rank.ts      constraints → score → ranked candidates with reason codes
  explain.ts   reason/caveat codes → text
  recommend.ts one card, confirmed vs. tentative
server/
  store.ts     SQLite schema + queries (owned_games, game_metadata, achievements, user_game_state, feedback_events, sync_log)
  steam.ts     GetOwnedGames adapter + safe sync
  igdb.ts      IGDB adapter (+ fixture provider for the demo)
  enrichment.ts background worker
  credentials.ts API keys (.env or 0600 secrets file), write-only
  installed.ts local Steam client scan (VDF/ACF), install state
  achievements.ts Steam achievements adapter (+ demo fixture) and background worker
  images.ts    preview image URLs
  app.ts       JSON API (+ local-only request guard)
  index.ts     HTTP server (Vite middleware in dev, static dist in prod)
web/src/       React UI (Setup, Picker, Settings)
fixtures/      demo library + IGDB-shaped demo metadata
tests/         Vitest: ranking, Steam import, IGDB + worker, API flow
```

## Out of scope (v1)

Backlog goals, time-to-beat, launching Steam, social accounts, admin tagging, other
metadata providers (SteamSpy, Store API).
