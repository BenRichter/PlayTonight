// Deterministic ranking. Pure: same input → same output.
import {
  FEEDBACK_DECAY,
  MOOD_GENRES,
  RECENCY_DAYS,
  MOOD_THEMES,
  NOT_GAMES,
  REENTRY_TIME_SHARE,
  REQUIRES_VERIFIED_FIT,
  TIME_BUDGET_MINUTES,
  WEIGHTS,
} from './config';
import { deriveSignals, familiarityTier, masteryTier, type Signals } from './signals';
import type {
  Answers,
  CaveatCode,
  EffortAnswer,
  FeedbackEvent,
  GameRecord,
  Pick,
  PlayMode,
  Reason,
} from './types';

export type ExclusionCode =
  | 'hidden'
  | 'not_a_game'
  | 'already_shown'
  | 'no_multiplayer_evidence'
  | 'hard_to_stop'
  | 'session_too_long'
  | 'nothing_in_favour'
  | 'not_installed';

export interface RankInput {
  records: GameRecord[];
  answers: Answers;
  /** App IDs already shown in this round. */
  shown: number[];
  /** Tie-break seed, e.g. a round id. Ties are broken by a hash of seed + App ID. */
  seed?: string;
  /** Current time (ms) for feedback decay. Omitted → feedback does not decay. */
  now?: number;
  /** Only games known to be installed. Unknown install state counts as not installed. */
  onlyInstalled?: boolean;
}

export interface RankOutput {
  /** Verified fits, best first. */
  confirmed: Pick[];
  /** Pass every constraint except a required verification. Only shown on explicit request. */
  tentative: Pick[];
  excluded: Map<number, ExclusionCode>;
}

const EFFORT_RANK: Record<EffortAnswer, number> = { none: 0, some: 1, learn: 2 };

export function pickMode(s: Signals, answers: Answers): PlayMode | null {
  const modes = s.facts.modes?.value ?? [];
  if (answers.mood === 'social') {
    if (modes.includes('coop')) return 'coop';
    if (modes.includes('multiplayer')) return 'multiplayer';
    return null;
  }
  return modes.includes('solo') ? 'solo' : null;
}

/** Feedback given on one mode says nothing about a different, known mode. */
export function feedbackModeCompatible(ev: FeedbackEvent, mode: PlayMode | null): boolean {
  return ev.mode === null || mode === null || ev.mode === mode;
}

const DAY_MS = 86_400_000;

/** 1 for fresh feedback, halving every FEEDBACK_DECAY.halfLifeDays; 0 once below minWeight. */
export function feedbackWeight(ev: FeedbackEvent, now: number | undefined): number {
  if (now === undefined) return 1;
  const created = Date.parse(ev.createdAt);
  if (Number.isNaN(created)) return 1;
  const ageDays = Math.max(0, (now - created) / DAY_MS);
  const w = 0.5 ** (ageDays / FEEDBACK_DECAY.halfLifeDays);
  return w < FEEDBACK_DECAY.minWeight ? 0 : w;
}

/** Strongest (freshest) matching event's weight. */
function strongest(events: FeedbackEvent[], match: (f: FeedbackEvent) => boolean, now: number | undefined): number {
  return events.filter(match).reduce((m, f) => Math.max(m, feedbackWeight(f, now)), 0);
}

function hash(str: string): number {
  // FNV-1a, 32-bit.
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

interface Evaluated {
  pick: Pick;
  verified: boolean;
}

function evaluate(
  rec: GameRecord,
  answers: Answers,
  now: number | undefined,
  onlyInstalled: boolean,
): Evaluated | ExclusionCode {
  const s = deriveSignals(rec);
  const { facts } = s;
  const { time, effort, mood } = answers;

  // ---- Constraints (before scoring) ----
  if (facts.hidden) return 'hidden';
  if (NOT_GAMES.has(s.appId)) return 'not_a_game';
  if (onlyInstalled && rec.installed !== true) return 'not_installed';

  if (mood === 'social') {
    const modes = facts.modes?.value ?? [];
    if (!modes.includes('coop') && !modes.includes('multiplayer')) return 'no_multiplayer_evidence';
  }

  if (time === 'interruptible' && facts.easyToStop?.value === false) return 'hard_to_stop';

  const budget = TIME_BUDGET_MINUTES[time];
  if (facts.minSessionMinutes && facts.minSessionMinutes.value > budget) return 'session_too_long';

  const mode = pickMode(s, answers);
  const feedback = rec.user.feedback.filter((f) => feedbackModeCompatible(f, mode));

  // Positive evidence that tonight's time works.
  const userSaysEasyToStop = facts.easyToStop?.value === true;
  const userSaysFits = facts.minSessionMinutes !== null && facts.minSessionMinutes.value <= budget;
  const confirmedForTime = feedback.some((f) => f.kind === 'good_fit' && f.answers.time === time);
  let verified: boolean;
  if (!REQUIRES_VERIFIED_FIT[time]) verified = true;
  else if (time === 'interruptible') verified = userSaysEasyToStop || confirmedForTime;
  else verified = userSaysEasyToStop || userSaysFits || confirmedForTime;

  // ---- Scoring ----
  let score = 0;
  const reasons: Reason[] = [];
  const caveats: CaveatCode[] = [];

  // Familiarity: how much you've played, and how long ago. Facts from Steam only.
  const minutes = facts.minutesPlayed?.value ?? 0;
  const tier = familiarityTier(minutes);
  const daysSince =
    now !== undefined && facts.lastPlayedAt
      ? Math.max(0, Math.floor((now / 1000 - facts.lastPlayedAt.value) / 86_400))
      : null;
  if (tier) {
    const w: number = WEIGHTS.familiarity[tier][effort];
    if (w > 0) {
      const stale = daysSince !== null && daysSince > RECENCY_DAYS.stale && !facts.playedRecently?.value;
      const fade = stale ? WEIGHTS.staleFamiliarity : 1;
      // Less familiar after a long break, and getting back in eats into a short session.
      let familiarity = w * fade;
      if (stale) {
        familiarity += WEIGHTS.staleReentry[tier] * REENTRY_TIME_SHARE[time];
        caveats.push('long_break');
      }
      score += familiarity;
      // Only a reason when it still counts in favour; the long-break caveat stays either way.
      if (familiarity > 0) reasons.push({ code: 'played_before', detail: String(minutes) });
      const ach = facts.achievements?.value;
      const mastery = ach ? masteryTier(ach) : null;
      if (ach && mastery) {
        score += WEIGHTS.mastery[mastery][effort] * fade;
        reasons.push({ code: 'achievements', detail: `${ach.unlocked}/${ach.total}/${ach.rarestPercent ?? ''}` });
      }
      const dateIsRecent = daysSince !== null && daysSince <= RECENCY_DAYS.recent;
      if (dateIsRecent || facts.playedRecently?.value) {
        score += WEIGHTS.recentPlay[effort];
        // Steam's two-week playtime wins over an older (stale) date.
        reasons.push({ code: 'played_recently', detail: dateIsRecent ? String(daysSince) : undefined });
      } else if (daysSince !== null && daysSince <= RECENCY_DAYS.warm) {
        score += WEIGHTS.recentPlay[effort] / 2;
        reasons.push({ code: 'played_recently', detail: String(daysSince) });
      }
    }
  }

  const genreHits = s.hints.genres.filter((g) => MOOD_GENRES[mood].includes(g));
  const themeHits = s.hints.themes.filter((t) => MOOD_THEMES[mood].includes(t));
  const moodScore = Math.min(
    WEIGHTS.moodCap,
    genreHits.length * WEIGHTS.moodGenreMatch + themeHits.length * WEIGHTS.moodThemeMatch,
  );
  score += moodScore;
  if (genreHits[0]) reasons.push({ code: 'mood_genre', detail: genreHits.slice(0, 2).join(', ') });
  if (themeHits[0]) reasons.push({ code: 'mood_theme', detail: themeHits.slice(0, 2).join(', ') });

  if (mood === 'social') {
    if (mode === 'coop') {
      score += WEIGHTS.coopForSocial;
      reasons.push({ code: 'has_coop' });
    } else {
      score += WEIGHTS.multiplayerForSocial;
      reasons.push({ code: 'has_multiplayer' });
      caveats.push('multiplayer_not_coop');
    }
  }

  // Feedback from similar sessions, weighted by age (old opinions fade).
  const goodSame = strongest(feedback, (f) => f.kind === 'good_fit' && f.answers.mood === mood, now);
  const goodAny = strongest(feedback, (f) => f.kind === 'good_fit', now);
  if (goodSame > 0 && WEIGHTS.goodFitSameMood * goodSame >= WEIGHTS.goodFitOther * goodAny) {
    score += WEIGHTS.goodFitSameMood * goodSame;
    reasons.push({ code: 'good_fit_similar' });
  } else if (goodAny > 0) {
    score += WEIGHTS.goodFitOther * goodAny;
    reasons.push({ code: 'good_fit_before' });
  }
  // "Too much effort" only counts when tonight I want the same or less effort than then.
  score +=
    WEIGHTS.tooMuchEffort *
    strongest(
      feedback,
      (f) => f.kind === 'too_much_effort' && EFFORT_RANK[effort] <= EFFORT_RANK[f.answers.effort],
      now,
    );
  score += WEIGHTS.wrongMood * strongest(feedback, (f) => f.kind === 'wrong_mood' && f.answers.mood === mood, now);

  if (time !== '60') {
    if (userSaysEasyToStop) {
      score += WEIGHTS.userSaidEasyToStop;
      reasons.push({ code: 'you_said_easy_to_stop' });
    }
    if (userSaysFits && time !== 'interruptible') {
      score += WEIGHTS.userSaidSessionFits;
      reasons.push({ code: 'you_said_session_fits', detail: String(facts.minSessionMinutes?.value) });
    }
    if (facts.easyToStop?.value === false) {
      score += WEIGHTS.hardToStopShort;
      caveats.push('hard_to_stop');
    }
  }

  // A pick must have at least one positive, known reason behind it.
  if (reasons.length === 0) return 'nothing_in_favour';

  // ---- Caveats for important unknowns ----
  if (time !== '60' && !facts.easyToStop) caveats.push('unknown_stop_behavior');
  if ((time === '15' || time === '30') && !facts.minSessionMinutes && !userSaysEasyToStop) {
    caveats.push('unknown_session_length');
  }
  if (s.metadataStatus === 'pending' || s.metadataStatus === 'missing') caveats.push('metadata_pending');
  else if (s.metadataStatus !== 'enriched') caveats.push('no_metadata');
  if (!verified) caveats.unshift('tentative');

  const stats = facts.achievements?.value;

  return {
    verified,
    pick: {
      appId: s.appId,
      title: s.title,
      mode,
      score: Math.round(score * 100) / 100,
      reasons,
      caveats,
      tentative: !verified,
      installed: rec.installed ?? null,
      achievements: stats && stats.unlocked > 0 ? { unlocked: stats.unlocked, total: stats.total } : null,
      askEasyToStop: !facts.easyToStop,
      askSessionLength: !facts.minSessionMinutes && (time === '15' || time === '30'),
      ...(caveats.includes('long_break') && daysSince !== null ? { daysSinceLastPlayed: daysSince } : {}),
    },
  };
}

export function rank(input: RankInput): RankOutput {
  const shown = new Set(input.shown);
  const seed = input.seed ?? '';
  const excluded = new Map<number, ExclusionCode>();
  const confirmed: Pick[] = [];
  const tentative: Pick[] = [];

  for (const rec of input.records) {
    if (shown.has(rec.game.appId)) {
      excluded.set(rec.game.appId, 'already_shown');
      continue;
    }
    const r = evaluate(rec, input.answers, input.now, input.onlyInstalled === true);
    if (typeof r === 'string') excluded.set(rec.game.appId, r);
    else (r.verified ? confirmed : tentative).push(r.pick);
  }

  const order = (a: Pick, b: Pick) =>
    b.score - a.score || hash(seed + a.appId) - hash(seed + b.appId) || a.appId - b.appId;
  confirmed.sort(order);
  tentative.sort(order);
  return { confirmed, tentative, excluded };
}
