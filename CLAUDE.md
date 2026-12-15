# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Play Tonight: a local-first, single-user web app that picks **one** game from the user's Steam library for tonight from three answers (time, effort, mood). "Nothing fits tonight" is a valid result. No accounts, cloud, LLM calls or scraping. User-facing docs live in `README.md`.

## Commands

Requires Node ≥ 22.13 (built-in `node:sqlite`, no native modules).

```bash
npm run dev          # one process: API + Vite middleware, http://localhost:8787
npm run check        # lint + typecheck + tests — run before every commit
npm test -- tests/ranking.test.ts            # one test file
npm test -- tests/ranking.test.ts -t "decay" # tests matching a name
npm run build && npm start                   # production: server serves dist/
```

Tests never need credentials; Steam, Twitch/IGDB and the Steam client are mocked or faked. The demo (fixtures in `fixtures/`) must keep working with no keys at all; it is disabled whenever a Steam key is configured (`leaveDemoIfKeyed` in `server/app.ts`).

## Architecture

- **`core/`** is pure TypeScript, shared by the server and the web client: no I/O, no clock unless passed in. Data flows `GameRecord` → `deriveSignals` (signals.ts) → `rank` (rank.ts: constraints first, then score, then reason/caveat codes) → `recommend` (one card: confirmed vs. tentative) → `explain` (codes → text). **All weights and mood/mode mappings live in `core/config.ts`.**
- **`server/`**: `app.ts` holds the JSON API and builds providers lazily from `credentials.ts` (`.env` takes precedence over `data/secrets.json`, mode 0600). Adapters `steam.ts` (GetOwnedGames + safe sync), `igdb.ts` (plus a fixture provider for the demo) `installed.ts` (local Steam client manifests) and `achievements.ts` (player + global achievement rates; its own worker, queue in the `achievements` table) produce normalised data only. `enrichment.ts` is the background worker; its queue state lives in `game_metadata`, so it resumes after a restart. `store.ts` is the SQLite schema and queries. `index.ts` is wiring only.
- **`web/src/`**: React UI. `Setup` → `Picker` (questions, card, feedback) and `Settings` (the "Library" tab). Import status and settings stay off the picker screen.
- The client calls `/api/*` on the same origin; it never talks to Steam or IGDB, and only receives preview image URLs.

## Rules the design depends on

- **Known facts vs. hints vs. unknowns stay separate.** Steam data, IGDB game modes, local install state and facts the user told us are facts; genres and themes are only mood hints, never facts about difficulty or relaxation. Text on the card may state only facts the ranking actually used. Never claim "easy to pause", "installed" or "a quick run" without a source.
- **Short (`15`) and `interruptible` sessions require positive evidence** (`REQUIRES_VERIFIED_FIT`). Without it the result is `no_confirmed_fit` with an explicit, labelled tentative pick; never relax the constraint silently.
- "Play with someone" requires an IGDB co-op or multiplayer mode. Multiplayer alone carries the caveat that it doesn't confirm inviting a friend.
- `rank` must stay deterministic: ties are broken by a hash of `seed` + App ID, and feedback decay uses the `now` passed in (none in unit tests). Never reward unplayed/backlog games.
- Feedback tied to a known mode doesn't apply to a different known mode. Explicit facts (hidden, easy to stop, session length) never decay.
- **Steam sync** upserts by App ID, keeps previous values for omitted fields, never deletes games, and keeps the last good library on failed or empty responses (empty usually means private game details, not "owns nothing").
- **IGDB** resolves App IDs via `external_games` filtered by `external_game_source`. Don't use the deprecated `category`, and never match by title. Unmatched results are cached and re-checked after 30 days.
- **Secrets:** keys are write-only from the browser and never returned in any response or error message (the Steam key sits in the request URL, so never log it). Every new `/api/*` route goes through `guardLocalRequest` (local Host, same Origin, JSON POSTs only).
- **Schema changes are additive**: add `CREATE TABLE IF NOT EXISTS` / `ALTER TABLE ADD COLUMN` in `Store.migrate()`, because users have existing databases.
- `node:sqlite` prints an ExperimentalWarning; the npm scripts suppress it via `NODE_OPTIONS`.

Out of scope (v1): backlog goals, time-to-beat, launching Steam, social accounts, admin tagging, more metadata providers (SteamSpy, Store API).
