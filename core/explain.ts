// Turns reason/caveat codes into short list items. Only mentions what the ranking actually used.
import type { CaveatCode, MoodAnswer, Pick, Reason } from './types';

const MOOD_PHRASE: Record<MoodAnswer, string> = {
  unwind: 'unwinding',
  absorbed: 'getting absorbed',
  rush: 'a rush',
  social: 'playing together',
};

function reasonLine(r: Reason, mood: MoodAnswer, all: Reason[]): string | null {
  switch (r.code) {
    case 'played_before':
      return all.some((x) => x.code === 'played_recently') ? 'Played recently' : 'Played before';
    case 'played_recently':
      return null; // folded into played_before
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
  }
}

/** Short, list-ready reasons, in ranking order. */
export function reasonLines(pick: Pick, mood: MoodAnswer): string[] {
  return pick.reasons.map((r) => reasonLine(r, mood, pick.reasons)).filter((l): l is string => l !== null);
}

export const CAVEAT_TEXT: Record<CaveatCode, string> = {
  tentative: 'Tentative: not confirmed for this time',
  unknown_stop_behavior: 'Not known if easy to stop',
  unknown_session_length: 'Session length unknown',
  metadata_pending: 'Game details still loading',
  no_metadata: 'No genre/mode info: mood match unchecked',
  multiplayer_not_coop: 'Multiplayer listed; playing with a friend not confirmed',
  hard_to_stop: 'You said: hard to stop',
};

export function caveatText(pick: Pick): string[] {
  return pick.caveats.map((c) => CAVEAT_TEXT[c]);
}
