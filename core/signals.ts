// Pure derivation of recommendation signals from stored data.
// Separates known facts (Steam, provider metadata, things the user told us),
// inferred hints (genre/theme), and explicit unknowns.
import type { EnrichmentStatus, GameRecord, PlayMode, TimeAnswer } from './types';

export type Source = 'steam' | 'metadata' | 'you';

export interface Known<T> {
  value: T;
  source: Source;
}

export interface Signals {
  appId: number;
  title: string;
  facts: {
    playedBefore: Known<boolean> | null;
    playedRecently: Known<boolean> | null;
    /** Whole days since Steam last saw it played. `null` without a date or without a clock. */
    daysSinceLastPlayed: Known<number> | null;
    modes: Known<PlayMode[]> | null;
    easyToStop: Known<boolean> | null;
    minSessionMinutes: Known<number> | null;
    /** Time answers for which the user marked this game a good fit. */
    confirmedTimes: TimeAnswer[];
    hidden: boolean;
  };
  hints: { genres: string[]; themes: string[] };
  unknowns: Array<'stop_behavior' | 'session_length' | 'metadata'>;
  metadataStatus: EnrichmentStatus | 'missing';
}

const DAY_MS = 86_400_000;

/** `now` (ms) is only used for day counts; omit it and time-based facts stay unknown. */
export function deriveSignals(rec: GameRecord, now?: number): Signals {
  const { game, metadata, user } = rec;

  const playedBefore: Known<boolean> | null =
    game.playtimeForever === null ? null : { value: game.playtimeForever > 0, source: 'steam' };
  const playedRecently: Known<boolean> | null =
    game.playtime2Weeks === null ? null : { value: game.playtime2Weeks > 0, source: 'steam' };
  const daysSinceLastPlayed: Known<number> | null =
    now === undefined || game.lastPlayedAt === null
      ? null
      : { value: Math.max(0, Math.floor((now - game.lastPlayedAt * 1000) / DAY_MS)), source: 'steam' };

  const enriched = metadata?.status === 'enriched';
  // Modes are only a fact when the provider actually lists some.
  const modes: Known<PlayMode[]> | null =
    enriched && metadata.modes.length > 0 ? { value: [...metadata.modes], source: 'metadata' } : null;

  let easyToStop: Known<boolean> | null = null;
  if (user.overrides.easyToStop !== undefined) {
    easyToStop = { value: user.overrides.easyToStop, source: 'you' };
  } else if (user.feedback.some((f) => f.kind === 'too_hard_to_stop')) {
    easyToStop = { value: false, source: 'you' };
  }

  const minSessionMinutes: Known<number> | null =
    user.overrides.minSessionMinutes !== undefined
      ? { value: user.overrides.minSessionMinutes, source: 'you' }
      : null;

  const confirmedTimes = [
    ...new Set(user.feedback.filter((f) => f.kind === 'good_fit').map((f) => f.answers.time)),
  ];

  const unknowns: Signals['unknowns'] = [];
  if (!easyToStop) unknowns.push('stop_behavior');
  if (!minSessionMinutes) unknowns.push('session_length');
  if (!enriched) unknowns.push('metadata');

  return {
    appId: game.appId,
    title: game.title,
    facts: {
      playedBefore,
      playedRecently,
      daysSinceLastPlayed,
      modes,
      easyToStop,
      minSessionMinutes,
      confirmedTimes,
      hidden: user.hidden,
    },
    hints: {
      genres: enriched ? metadata.genres : [],
      themes: enriched ? metadata.themes : [],
    },
    unknowns,
    metadataStatus: metadata?.status ?? 'missing',
  };
}
