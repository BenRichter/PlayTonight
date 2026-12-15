// Turns reason/caveat codes into short list items. Only mentions what the ranking actually used.
import { familiarityTier } from './signals';
import type { CaveatCode, MoodAnswer, Pick, Reason } from './types';

function hoursText(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const h = minutes / 60;
  return `${h < 10 ? Math.round(h * 10) / 10 : Math.round(h)} h`;
}

/** "today", "3 days ago", "5 weeks ago", "2 months ago". */
export function agoText(days: number): string {
  if (days < 1) return 'today';
  if (days < 2) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  return `${Math.round(days / 30)} months ago`;
}

function percentText(p: number): string {
  return `${p < 1 ? Math.round(p * 10) / 10 : Math.round(p)}%`;
}

const TIER_LABEL = { tried: 'Tried it', familiar: 'Familiar', veteran: 'Veteran' } as const;

const MOOD_PHRASE: Record<MoodAnswer, string> = {
  unwind: 'unwinding',
  absorbed: 'getting absorbed',
  rush: 'a rush',
  social: 'playing together',
};

function reasonLine(r: Reason, mood: MoodAnswer): string {
  switch (r.code) {
    case 'played_before': {
      const minutes = Number(r.detail);
      const tier = Number.isFinite(minutes) ? familiarityTier(minutes) : null;
      return tier ? `${TIER_LABEL[tier]}: ${hoursText(minutes)} played` : 'Played before';
    }
    case 'played_recently':
      return r.detail === undefined ? 'Played in the last 2 weeks' : `Last played ${agoText(Number(r.detail))}`;
    case 'mood_genre':
      return `Genre often fits ${MOOD_PHRASE[mood]}: ${r.detail}`;
    case 'mood_theme':
      return `Themes lean to ${MOOD_PHRASE[mood]}: ${r.detail}`;
    case 'has_coop':
      return 'Has a co-op mode';
    case 'has_multiplayer':
      return 'Has a multiplayer mode';
    case 'you_said_easy_to_stop':
      return 'You said: easy to stop';
    case 'you_said_session_fits':
      return `You said: about ${r.detail} min per session`;
    case 'good_fit_similar':
      return 'Good fit on a similar evening';
    case 'good_fit_before':
      return 'You rated it a good fit';
    case 'achievements': {
      const [unlocked, total, rarest] = (r.detail ?? '').split('/');
      const base = `Achievements: ${unlocked}/${total}`;
      return rarest ? `${base}, incl. one only ${percentText(Number(rarest))} of players have` : base;
    }
  }
}

/** Short, list-ready reasons, in ranking order. */
export function reasonLines(pick: Pick, mood: MoodAnswer): string[] {
  return pick.reasons.map((r) => reasonLine(r, mood));
}

export const CAVEAT_TEXT: Record<CaveatCode, string> = {
  tentative: 'Tentative: not confirmed for this time',
  unknown_stop_behavior: 'Not known if easy to stop',
  unknown_session_length: 'Session length unknown',
  metadata_pending: 'Game details still loading',
  no_metadata: 'No genre/mode info: mood match unchecked',
  multiplayer_not_coop: 'Multiplayer listed; playing with a friend not confirmed',
  hard_to_stop: 'You said: hard to stop',
  long_break: 'Last played over a year ago',
};

/** Rough on purpose: Steam's last-played date is the only source. */
function breakPhrase(days: number): string {
  const years = Math.floor(days / 365);
  return years >= 2 ? `over ${years} years` : 'over a year';
}

export function caveatText(pick: Pick): string[] {
  return pick.caveats.map((c) =>
    c === 'long_break' && pick.daysSinceLastPlayed !== undefined
      ? `Last played ${breakPhrase(pick.daysSinceLastPlayed)} ago`
      : CAVEAT_TEXT[c],
  );
}
