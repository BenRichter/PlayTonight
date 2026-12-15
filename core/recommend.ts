import { caveatText, reasonLines } from './explain';
import { rank, type RankInput } from './rank';
import type { RecommendResult } from './types';

export interface RecommendInput extends RankInput {
  /** The user explicitly asked for a tentative pick this round. */
  allowTentative: boolean;
}

/** Picks one card. Never silently relaxes a verification requirement. */
export function recommend(input: RecommendInput): RecommendResult {
  if (input.records.length === 0) return { kind: 'empty_library' };
  const { confirmed, tentative } = rank(input);

  const pool = confirmed.length > 0 ? confirmed : input.allowTentative ? tentative : [];
  const pick = pool[0];
  if (!pick) {
    return tentative.length > 0
      ? { kind: 'no_confirmed_fit', tentativeAvailable: true }
      : { kind: 'exhausted' };
  }
  return {
    kind: 'pick',
    pick,
    reasonText: reasonLines(pick, input.answers.mood),
    caveatText: caveatText(pick),
    /** More cards available in the current pool (confirmed, or tentative once asked for). */
    remaining: pool.length - 1,
  };
}
