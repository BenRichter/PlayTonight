// Shared domain types. Used by the server, the ranking core and the web client.

export type TimeAnswer = '15' | '30' | '60' | 'interruptible';
export type EffortAnswer = 'none' | 'some' | 'learn';
export type MoodAnswer = 'unwind' | 'absorbed' | 'rush' | 'social';

export interface Answers {
  time: TimeAnswer;
  effort: EffortAnswer;
  mood: MoodAnswer;
}

/** Game-level play modes we can establish from metadata. Never invented named in-game modes. */
export type PlayMode = 'solo' | 'coop' | 'multiplayer';

export type EnrichmentStatus = 'pending' | 'enriched' | 'unmatched' | 'error';

/** What Steam says I own. */
export interface OwnedGame {
  appId: number;
  title: string;
  /** Minutes. `null` = Steam did not supply the field. */
  playtimeForever: number | null;
  playtime2Weeks: number | null;
  /** Unix seconds; `null` when not supplied or 0. */
  lastPlayedAt: number | null;
  lastImportedAt: string;
}

/** What a metadata provider says the game is like. */
export interface GameMetadata {
  appId: number;
  provider: 'igdb' | 'fixture';
  providerId: number | null;
  genres: string[];
  themes: string[];
  /** Normalised from provider game modes. Empty + status enriched = provider lists no modes. */
  modes: PlayMode[];
  /** Raw provider mode labels, for transparency. */
  rawModes: string[];
  summary: string | null;
  /** IGDB cover image id, used for a small preview. */
  coverImageId: string | null;
  status: EnrichmentStatus;
  attempts: number;
  lastError: string | null;
  updatedAt: string | null;
}

export type FeedbackKind = 'good_fit' | 'too_much_effort' | 'wrong_mood' | 'too_hard_to_stop' | 'hide';

export interface FeedbackEvent {
  appId: number;
  kind: FeedbackKind;
  answers: Answers;
  /** Mode of the pick the feedback was given on, when known. */
  mode: PlayMode | null;
  createdAt: string;
}

/** Facts the user told us about a game. Each field optional — absent means unknown. */
export interface GameOverrides {
  easyToStop?: boolean;
  /** Minimum minutes a meaningful session needs. */
  minSessionMinutes?: number;
}

export interface UserState {
  appId: number;
  hidden: boolean;
  overrides: GameOverrides;
  feedback: FeedbackEvent[];
}

/** My Steam achievements for one game. Facts from Steam. */
export interface AchievementStats {
  total: number;
  unlocked: number;
  /** Global unlock rate (%) of the rarest achievement I have; null when none unlocked or unknown. */
  rarestPercent: number | null;
}

/** Everything the ranking function needs about one game. */
export interface GameRecord {
  game: OwnedGame;
  metadata: GameMetadata | null;
  user: UserState;
  /** From the local Steam client's manifests. `null`/absent = unknown (no client found). */
  installed?: boolean | null;
  /** From Steam. `null`/absent = not checked, no achievements, or not visible. */
  achievements?: AchievementStats | null;
}

export type ReasonCode =
  | 'played_before'
  | 'played_recently'
  | 'mood_genre'
  | 'mood_theme'
  | 'has_coop'
  | 'has_multiplayer'
  | 'you_said_easy_to_stop'
  | 'you_said_session_fits'
  | 'good_fit_before'
  | 'good_fit_similar'
  | 'achievements';

export type CaveatCode =
  | 'unknown_stop_behavior'
  | 'unknown_session_length'
  | 'no_metadata'
  | 'metadata_pending'
  | 'multiplayer_not_coop'
  | 'tentative'
  | 'hard_to_stop'
  | 'long_break';

export interface Reason {
  code: ReasonCode;
  /** e.g. the genre or theme that matched. */
  detail?: string;
}

export interface Pick {
  appId: number;
  title: string;
  mode: PlayMode | null;
  score: number;
  reasons: Reason[];
  caveats: CaveatCode[];
  tentative: boolean;
  /** Known install state, or null when the local Steam client couldn't be read. */
  installed: boolean | null;
  /** My unlocks, shown as a neutral badge whether or not they counted; null when none or unknown. */
  achievements: { unlocked: number; total: number } | null;
  /** True when the card should offer a one-tap "Easy to stop?" correction. */
  askEasyToStop: boolean;
  /** True when the card should offer a one-tap session-length correction. */
  askSessionLength: boolean;
  /** Days since Steam last saw it played; set only with the `long_break` caveat. */
  daysSinceLastPlayed?: number;
}

/** Candidate preview images, best first. The client falls back down the list if one fails to load. */
export interface PreviewImage {
  url: string;
  kind: 'capsule' | 'cover';
}

export type RecommendResult =
  | {
      kind: 'pick';
      pick: Pick;
      /** Short reasons for the list on the card. */
      reasonText: string[];
      caveatText: string[];
      remaining: number;
      images?: PreviewImage[];
    }
  | { kind: 'no_confirmed_fit'; tentativeAvailable: boolean }
  | { kind: 'exhausted' }
  | { kind: 'empty_library' };

export interface CoverageReport {
  total: number;
  pending: number;
  enriched: number;
  unmatched: number;
  error: number;
  running: boolean;
  providerAvailable: boolean;
  providerNote: string | null;
}

export interface AchievementReport {
  /** Played games (only those are checked). */
  played: number;
  /** Checked, with or without achievements. */
  checked: number;
  withAchievements: number;
  pending: number;
  errors: number;
  running: boolean;
  available: boolean;
  /** Steam hides the achievements because the profile's game details aren't public. */
  privateProfile: boolean;
  note: string | null;
}

export interface SyncReport {
  ok: boolean;
  at: string;
  received: number;
  added: number;
  updated: number;
  message: string;
}

export interface AppStatus {
  mode: 'none' | 'demo' | 'steam';
  steamId: string | null;
  gameCount: number;
  lastSync: SyncReport | null;
  coverage: CoverageReport;
  achievements: AchievementReport;
  install: { available: boolean; installedCount: number; libraries: number; note: string | null };
  steamKeyConfigured: boolean;
  igdbConfigured: boolean;
  /** Where each key comes from. Values are never exposed. */
  credentials: Record<'steamApiKey' | 'twitchClientId' | 'twitchClientSecret', 'env' | 'app' | 'none'>;
}
