// Turns reason/caveat codes into text. Only mentions what the ranking actually used.
import type { CaveatCode, MoodAnswer, Pick, Reason } from './types';

const MOOD_PHRASE: Record<MoodAnswer, string> = {
  unwind: 'unwinding',
  absorbed: 'getting absorbed',
  rush: 'a rush',
  social: 'playing with someone',
};

function reasonPhrase(r: Reason, mood: MoodAnswer, all: Reason[]): string | null {
  switch (r.code) {
    case 'played_before':
      return all.some((x) => x.code === 'played_recently')
        ? "you've played this recently"
        : "you've played this before";
    case 'played_recently':
      return null; // folded into played_before
    case 'mood_genre':
      return `its genre (${r.detail}) is often a match for ${MOOD_PHRASE[mood]}`;
    case 'mood_theme':
      return `its themes (${r.detail}) lean towards ${MOOD_PHRASE[mood]}`;
    case 'has_coop':
      return 'it lists a co-op mode';
    case 'has_multiplayer':
      return 'it lists a multiplayer mode';
    case 'you_said_easy_to_stop':
      return 'you told us it is easy to stop';
    case 'you_said_session_fits':
      return `you said a session takes about ${r.detail} min`;
    case 'good_fit_similar':
      return 'you rated it a good fit for a similar evening';
    case 'good_fit_before':
      return 'you rated it a good fit before';
  }
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function explain(pick: Pick, mood: MoodAnswer): string {
  const parts = pick.reasons
    .map((r) => reasonPhrase(r, mood, pick.reasons))
    .filter((p): p is string => p !== null);
  if (parts.length === 0) return '';
  const sentence =
    parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}`;
  return `${capitalize(sentence)}.`;
}

export const CAVEAT_TEXT: Record<CaveatCode, string> = {
  tentative: "Tentative: not a confirmed fit for tonight's time.",
  unknown_stop_behavior: "We don't know whether it's easy to stop or save mid-session.",
  unknown_session_length: "We don't know how long a session usually takes.",
  metadata_pending: 'Still looking up what kind of game this is.',
  no_metadata: 'No genre or mode info found for this game, so the mood match is unchecked.',
  multiplayer_not_coop: "Lists multiplayer, but that doesn't confirm you can invite a friend.",
  hard_to_stop: "You said it's hard to stop.",
  long_break: 'You haven\'t played it in a while, so getting back in may take a moment.',
};

/** "about 3 months", "over a year" — rough on purpose; Steam's date is the only source. */
export function breakPhrase(days: number): string {
  if (days >= 730) return `over ${Math.floor(days / 365)} years`;
  if (days >= 365) return 'over a year';
  const months = Math.max(1, Math.round(days / 30));
  return `about ${months} month${months === 1 ? '' : 's'}`;
}

export function caveatText(pick: Pick): string[] {
  return pick.caveats.map((c) =>
    c === 'long_break' && pick.daysSinceLastPlayed !== undefined
      ? `Last played ${breakPhrase(pick.daysSinceLastPlayed)} ago, so getting back in may take a moment.`
      : CAVEAT_TEXT[c],
  );
}
