import type { Answers, FeedbackEvent, GameMetadata, GameOverrides, GameRecord, PlayMode } from '../core/types';

let nextId = 1000;

export function game(opts: {
  appId?: number;
  title?: string;
  playtime?: number | null;
  recent?: number | null;
  /** Unix seconds Steam last saw it played. */
  lastPlayed?: number | null;
  genres?: string[];
  themes?: string[];
  modes?: PlayMode[];
  status?: GameMetadata['status'] | 'none';
  hidden?: boolean;
  overrides?: GameOverrides;
  feedback?: Array<Omit<FeedbackEvent, 'appId' | 'createdAt'>>;
} = {}): GameRecord {
  const appId = opts.appId ?? nextId++;
  const status = opts.status ?? 'enriched';
  return {
    game: {
      appId,
      title: opts.title ?? `Game ${appId}`,
      playtimeForever: opts.playtime === undefined ? 0 : opts.playtime,
      playtime2Weeks: opts.recent === undefined ? null : opts.recent,
      lastPlayedAt: opts.lastPlayed ?? null,
      lastImportedAt: '2026-01-01T00:00:00Z',
    },
    metadata:
      status === 'none'
        ? null
        : {
            appId,
            provider: 'igdb',
            providerId: status === 'enriched' ? appId : null,
            genres: status === 'enriched' ? (opts.genres ?? []) : [],
            themes: status === 'enriched' ? (opts.themes ?? []) : [],
            modes: status === 'enriched' ? (opts.modes ?? ['solo']) : [],
            rawModes: [],
            summary: null,
            coverImageId: null,
            status,
            attempts: 0,
            lastError: null,
            updatedAt: null,
          },
    user: {
      appId,
      hidden: opts.hidden ?? false,
      overrides: opts.overrides ?? {},
      feedback: (opts.feedback ?? []).map((f) => ({ ...f, appId, createdAt: '2026-01-01T00:00:00Z' })),
    },
  };
}

export const ans = (time: Answers['time'], effort: Answers['effort'], mood: Answers['mood']): Answers => ({
  time,
  effort,
  mood,
});
