// Deterministic ranking. Pure: same input → same output.
import {
  MOOD_GENRES,
  MOOD_THEMES,
  REQUIRES_VERIFIED_FIT,
  TIME_BUDGET_MINUTES,
  WEIGHTS,
} from './config';
import { deriveSignals, type Signals } from './signals';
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
  | 'already_shown'
  | 'no_multiplayer_evidence'
  | 'hard_to_stop'
  | 'session_too_long'
  | 'nothing_in_favour';

export interface RankInput {
  records: GameRecord[];
  answers: Answers;
  /** App IDs already shown in this round. */
  shown: number[];
  /** Tie-break seed, e.g. a round id. Ties are broken by a hash of seed + App ID. */
  seed?: string;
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

function evaluate(rec: GameRecord, answers: Answers): Evaluated | ExclusionCode {
  const s = deriveSignals(rec);
  const { facts } = s;
  const { time, effort, mood } = answers;

  // ---- Constraints (before scoring) ----
  if (facts.hidden) return 'hidden';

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

  if (facts.playedBefore?.value) {
    const w = WEIGHTS.familiarity[effort];
    if (w > 0) {
      score += w;
      reasons.push({ code: 'played_before' });
      if (facts.playedRecently?.value) {
        score += WEIGHTS.recentPlay[effort];
        reasons.push({ code: 'played_recently' });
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

  // Feedback from similar sessions.
  const goodFits = feedback.filter((f) => f.kind === 'good_fit');
  if (goodFits.some((f) => f.answers.mood === mood)) {
    score += WEIGHTS.goodFitSameMood;
    reasons.push({ code: 'good_fit_similar' });
  } else if (goodFits.length > 0) {
    score += WEIGHTS.goodFitOther;
    reasons.push({ code: 'good_fit_before' });
  }
  // "Too much effort" only counts when tonight I want the same or less effort than then.
  if (
    feedback.some((f) => f.kind === 'too_much_effort' && EFFORT_RANK[effort] <= EFFORT_RANK[f.answers.effort])
  ) {
    score += WEIGHTS.tooMuchEffort;
  }
  if (feedback.some((f) => f.kind === 'wrong_mood' && f.answers.mood === mood)) {
    score += WEIGHTS.wrongMood;
  }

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
      askEasyToStop: !facts.easyToStop,
      askSessionLength: !facts.minSessionMinutes && (time === '15' || time === '30'),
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
    const r = evaluate(rec, input.answers);
    if (typeof r === 'string') excluded.set(rec.game.appId, r);
    else (r.verified ? confirmed : tentative).push(r.pick);
  }

  const order = (a: Pick, b: Pick) =>
    b.score - a.score || hash(seed + a.appId) - hash(seed + b.appId) || a.appId - b.appId;
  confirmed.sort(order);
  tentative.sort(order);
  return { confirmed, tentative, excluded };
}
