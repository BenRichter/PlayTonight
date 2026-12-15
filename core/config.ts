// All ranking weights and editable mappings live here.
// Genres and themes are *hints* about mood — never facts about difficulty or pause-ability.
import type { MoodAnswer, TimeAnswer } from './types';

export const TIME_BUDGET_MINUTES: Record<TimeAnswer, number> = {
  '15': 15,
  '30': 30,
  '60': Number.POSITIVE_INFINITY,
  // Unknown length; the real constraint is "can stop at any moment".
  interruptible: Number.POSITIVE_INFINITY,
};

/**
 * Time answers where an unknown session length / stop behaviour is NOT a verified fit.
 * For these, only candidates with positive evidence are confirmed; everything else is
 * only offered behind an explicit "Show a tentative pick".
 */
export const REQUIRES_VERIFIED_FIT: Record<TimeAnswer, boolean> = {
  '15': true,
  interruptible: true,
  '30': false,
  '60': false,
};

/**
 * Familiarity tiers from Steam's total playtime (hours). Below `familiar` = "tried it".
 * Hours say nothing about how complex a game is, so tiers stay coarse.
 */
export const FAMILIARITY_HOURS = { familiar: 2, veteran: 20 } as const;

/**
 * Days since Steam's "last played". Up to `recent`: full recency bonus; up to `warm`: half.
 * Beyond `stale` the familiarity bonus shrinks (controls and rules fade after a long break).
 */
export const RECENCY_DAYS = { recent: 14, warm: 90, stale: 365 } as const;

/**
 * Mastery from Steam achievements, relative to all players of that game (so it accounts
 * for how hard a game is, which hours can't). "Expert": you hold an achievement at most
 * `expertRarestPercent`% of players have. "Experienced": `experiencedRarestPercent`%,
 * or at least `experiencedCompletion` of all achievements.
 */
export const MASTERY = { expertRarestPercent: 10, experiencedRarestPercent: 30, experiencedCompletion: 0.5 } as const;

export const WEIGHTS = {
  /**
   * Familiarity by tier and effort. Weak on purpose: having played doesn't prove a game
   * is easy to resume. Never rewards unplayed games; zero when you're happy to learn.
   */
  familiarity: {
    tried: { none: 0.3, some: 0.1, learn: 0 },
    familiar: { none: 1.0, some: 0.3, learn: 0 },
    veteran: { none: 1.4, some: 0.5, learn: 0 },
  },
  /** Extra when played lately (fresher in memory). Halved between `recent` and `warm`. */
  recentPlay: { none: 0.5, some: 0.2, learn: 0 },
  /** On top of familiarity. Zero when you're happy to learn. */
  mastery: {
    expert: { none: 0.6, some: 0.3, learn: 0 },
    experienced: { none: 0.3, some: 0.1, learn: 0 },
  },
  /** Multiplier on familiarity and mastery bonuses when last played more than `stale` days ago. */
  staleFamiliarity: 0.5,
  /**
   * Re-entry cost after a stale break, by tier: the more progress, the more to recall
   * (where you were, builds, quests, controls). A "tried" game is close to a fresh start,
   * so it carries none. Hours stay a coarse proxy, not a measure of complexity.
   * Scaled by `REENTRY_TIME_SHARE`: recalling weighs most when the whole session is short.
   */
  staleReentry: { tried: 0, familiar: -0.4, veteran: -0.8 },
  moodGenreMatch: 1.0,
  moodThemeMatch: 0.6,
  /** Cap on total mood score so a game with many matching tags doesn't dominate. */
  moodCap: 2.0,
  coopForSocial: 0.8,
  multiplayerForSocial: 0.3,
  goodFitSameMood: 1.2,
  goodFitOther: 0.3,
  tooMuchEffort: -2.0,
  wrongMood: -2.0,
  /** Known hard-to-stop on a short (but not interruptible) evening. */
  hardToStopShort: -1.0,
  /** Positive user facts for short sessions. */
  userSaidEasyToStop: 0.8,
  userSaidSessionFits: 0.8,
} as const;

/** Share of `WEIGHTS.staleReentry` applied for tonight's time. */
export const REENTRY_TIME_SHARE: Record<TimeAnswer, number> = {
  '15': 1,
  interruptible: 1,
  '30': 0.5,
  '60': 0,
};

/**
 * Steam App IDs that are tools or software, not games. GetOwnedGames returns them like
 * games and they rack up playtime. Matched by App ID only; edit freely. A game you
 * just don't want is better hidden from the card.
 */
export const NOT_GAMES: ReadonlySet<number> = new Set([
  431960, // Wallpaper Engine
  250820, // SteamVR
  993090, // Lossless Scaling
  1905180, // OBS Studio
  365670, // Blender
  431730, // Aseprite
  404790, // Godot Engine
  629520, // Soundpad
]);

/**
 * Feedback decay. Mood/effort/good-fit feedback loses half its weight every
 * `halfLifeDays`; below `minWeight` it is ignored. Facts you set explicitly
 * (hide, easy to stop, session length) never decay.
 */
export const FEEDBACK_DECAY = { halfLifeDays: 90, minWeight: 0.15 } as const;

/** Mood mappings, keyed by IGDB genre / theme names. Edit freely. */
export const MOOD_GENRES: Record<MoodAnswer, string[]> = {
  unwind: ['Puzzle', 'Simulator', 'Card & Board Game', 'Point-and-click', 'Music', 'Quiz/Trivia'],
  absorbed: [
    'Role-playing (RPG)',
    'Adventure',
    'Strategy',
    'Turn-based strategy (TBS)',
    'Real Time Strategy (RTS)',
    'Simulator',
    'Tactical',
  ],
  rush: [
    'Shooter',
    'Fighting',
    'Racing',
    'Platform',
    "Hack and slash/Beat 'em up",
    'Arcade',
    'Sport',
  ],
  social: [],
};

export const MOOD_THEMES: Record<MoodAnswer, string[]> = {
  unwind: ['Sandbox', 'Kids', 'Comedy'],
  absorbed: ['Fantasy', 'Science fiction', 'Open world', 'Mystery', 'Drama', 'Historical'],
  rush: ['Action', 'Horror', 'Survival', 'Warfare'],
  social: ['Party'],
};

/** IGDB game_mode slug/name → normalised mode. Unlisted modes are ignored (kept raw). */
export const MODE_MAP: Record<string, 'solo' | 'coop' | 'multiplayer'> = {
  'single-player': 'solo',
  'single player': 'solo',
  multiplayer: 'multiplayer',
  'co-operative': 'coop',
  'split-screen': 'multiplayer',
  'split screen': 'multiplayer',
  'massively-multiplayer-online-mmo': 'multiplayer',
  'massively multiplayer online (mmo)': 'multiplayer',
  'battle-royale': 'multiplayer',
  'battle royale': 'multiplayer',
};
