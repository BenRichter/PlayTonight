import { describe, expect, it } from 'vitest';
import { rank } from '../core/rank';
import { recommend } from '../core/recommend';
import { deriveSignals } from '../core/signals';
import type { Answers, GameRecord } from '../core/types';
import { ans, game } from './helpers';

const ids = (picks: { appId: number }[]) => picks.map((p) => p.appId);

function drain(records: GameRecord[], answers: Answers, allowTentative = false) {
  const shown: number[] = [];
  for (let i = 0; i < records.length + 5; i++) {
    const r = recommend({ records, answers, shown, allowTentative, seed: 's' });
    if (r.kind !== 'pick') return { shown, end: r.kind };
    expect(shown).not.toContain(r.pick.appId);
    shown.push(r.pick.appId);
  }
  throw new Error('did not terminate');
}

describe('signals', () => {
  it('separates facts, hints and unknowns', () => {
    const s = deriveSignals(game({ playtime: 120, genres: ['Strategy'], modes: ['solo', 'coop'] }));
    expect(s.facts.playedBefore).toEqual({ value: true, source: 'steam' });
    expect(s.facts.modes?.value).toEqual(['solo', 'coop']);
    expect(s.hints.genres).toEqual(['Strategy']);
    expect(s.unknowns).toEqual(['stop_behavior', 'session_length']);
  });
  it('treats a missing playtime field as unknown, not unplayed', () => {
    expect(deriveSignals(game({ playtime: null })).facts.playedBefore).toBeNull();
  });
  it('treats pending metadata as unknown modes', () => {
    const s = deriveSignals(game({ status: 'pending' }));
    expect(s.facts.modes).toBeNull();
    expect(s.unknowns).toContain('metadata');
  });
});

describe('constraints', () => {
  it('excludes hidden titles everywhere', () => {
    const g = game({ hidden: true, playtime: 500, genres: ['Puzzle'] });
    for (const a of [ans('60', 'none', 'unwind'), ans('interruptible', 'learn', 'rush')]) {
      expect(rank({ records: [g], answers: a, shown: [] }).excluded.get(g.game.appId)).toBe('hidden');
    }
  });

  it('never repeats a title within a round and stops when exhausted', () => {
    const records = Array.from({ length: 6 }, (_, i) => game({ playtime: i * 10, genres: ['Puzzle'] }));
    const { shown, end } = drain(records, ans('60', 'none', 'unwind'));
    expect(new Set(shown).size).toBe(6);
    expect(end).toBe('exhausted');
  });

  it('requires multiplayer/co-op evidence for "play with someone"', () => {
    const solo = game({ modes: ['solo'], playtime: 100 });
    const unknown = game({ status: 'pending', playtime: 100 });
    const unmatched = game({ status: 'unmatched', playtime: 100 });
    const coop = game({ modes: ['solo', 'coop'] });
    const mp = game({ modes: ['multiplayer'] });
    const out = rank({ records: [solo, unknown, unmatched, coop, mp], answers: ans('60', 'some', 'social'), shown: [] });
    expect(ids(out.confirmed)).toEqual([coop.game.appId, mp.game.appId]);
    expect(out.excluded.get(solo.game.appId)).toBe('no_multiplayer_evidence');
    expect(out.excluded.get(unknown.game.appId)).toBe('no_multiplayer_evidence');
    expect(out.confirmed[0]!.mode).toBe('coop');
    // Multiplayer alone doesn't establish "invite a friend".
    expect(out.confirmed[1]!.caveats).toContain('multiplayer_not_coop');
  });

  it('excludes a title whose known minimum session exceeds the budget', () => {
    const long = game({ playtime: 100, overrides: { minSessionMinutes: 60 } });
    const out = rank({ records: [long], answers: ans('30', 'none', 'unwind'), shown: [] });
    expect(out.excluded.get(long.game.appId)).toBe('session_too_long');
    expect(rank({ records: [long], answers: ans('60', 'none', 'unwind'), shown: [] }).confirmed).toHaveLength(1);
  });
});

describe('interruptible and short sessions', () => {
  const unknownStop = game({ playtime: 400, genres: ['Puzzle'] });

  it('an unknown save/stop behaviour is not a verified fit', () => {
    const r = recommend({ records: [unknownStop], answers: ans('interruptible', 'none', 'unwind'), shown: [], allowTentative: false });
    expect(r).toEqual({ kind: 'no_confirmed_fit', tentativeAvailable: true });
  });

  it('a tentative pick is clearly labelled and never claims it is safe to interrupt', () => {
    const r = recommend({ records: [unknownStop], answers: ans('interruptible', 'none', 'unwind'), shown: [], allowTentative: true });
    expect(r.kind).toBe('pick');
    if (r.kind !== 'pick') return;
    expect(r.pick.tentative).toBe(true);
    expect(r.pick.caveats).toEqual(expect.arrayContaining(['tentative', 'unknown_stop_behavior']));
    expect(r.pick.askEasyToStop).toBe(true);
    expect(r.reasonText.join(' ').toLowerCase()).not.toMatch(/easy to (stop|pause)|save|quick|installed/);
    expect(r.caveatText).toContain('Not known if easy to stop');
  });

  it('the same for 15 minutes with unknown session length', () => {
    const r = recommend({ records: [unknownStop], answers: ans('15', 'none', 'unwind'), shown: [], allowTentative: false });
    expect(r.kind).toBe('no_confirmed_fit');
  });

  it('a user-confirmed "easy to stop" makes it a verified fit', () => {
    const g = game({ playtime: 400, genres: ['Puzzle'], overrides: { easyToStop: true } });
    const r = recommend({ records: [g, unknownStop], answers: ans('interruptible', 'none', 'unwind'), shown: [], allowTentative: false });
    expect(r.kind === 'pick' && r.pick.appId).toBe(g.game.appId);
    if (r.kind === 'pick') {
      expect(r.pick.tentative).toBe(false);
      expect(r.reasonText).toContain('You said: easy to stop');
    }
  });

  it('confirmed picks come first; tentative ones only after explicit request', () => {
    const ok = game({ overrides: { easyToStop: true }, genres: ['Puzzle'] });
    const { shown, end } = drain([ok, unknownStop], ans('interruptible', 'some', 'unwind'));
    expect(shown).toEqual([ok.game.appId]);
    expect(end).toBe('no_confirmed_fit');
  });

  it('"Too hard to stop" excludes the game for interrupted sessions only', () => {
    const g = game({
      playtime: 900,
      genres: ['Strategy'],
      feedback: [{ kind: 'too_hard_to_stop', answers: ans('60', 'some', 'absorbed'), mode: 'solo' }],
    });
    expect(rank({ records: [g], answers: ans('interruptible', 'none', 'absorbed'), shown: [] }).excluded.get(g.game.appId)).toBe(
      'hard_to_stop',
    );
    const long = rank({ records: [g], answers: ans('60', 'some', 'absorbed'), shown: [] });
    expect(ids(long.confirmed)).toEqual([g.game.appId]);
  });
});

describe('scoring', () => {
  it('"No learning" boosts played games; unplayed backlog gets no bonus', () => {
    const played = game({ playtime: 300, genres: ['Puzzle'] });
    const unplayed = game({ playtime: 0, genres: ['Puzzle'] });
    const none = rank({ records: [unplayed, played], answers: ans('60', 'none', 'unwind'), shown: [] });
    expect(ids(none.confirmed)).toEqual([played.game.appId, unplayed.game.appId]);
    expect(none.confirmed[1]!.score).toBeLessThan(none.confirmed[0]!.score);
    const learn = rank({ records: [unplayed, played], answers: ans('60', 'learn', 'unwind'), shown: [] });
    expect(learn.confirmed[0]!.score).toBe(learn.confirmed[1]!.score);
    expect(learn.confirmed.every((p) => !p.reasons.some((r) => r.code === 'played_before'))).toBe(true);
  });

  it('familiarity is weak: a strong mood match beats mere playtime', () => {
    const played = game({ playtime: 9000, genres: ['Shooter'] });
    const match = game({ playtime: 0, genres: ['Puzzle', 'Simulator'], themes: ['Sandbox'] });
    const out = rank({ records: [played, match], answers: ans('60', 'none', 'unwind'), shown: [] });
    expect(out.confirmed[0]!.appId).toBe(match.game.appId);
  });

  it('a game with nothing in its favour is not offered', () => {
    const blank = game({ playtime: 0, status: 'unmatched' });
    const out = rank({ records: [blank], answers: ans('60', 'learn', 'absorbed'), shown: [] });
    expect(out.excluded.get(blank.game.appId)).toBe('nothing_in_favour');
  });

  it('"Too much effort" on a tired evening does not blacklist it for a challenge', () => {
    const fb = { kind: 'too_much_effort' as const, answers: ans('30', 'none', 'absorbed'), mode: null };
    const g = game({ playtime: 100, genres: ['Strategy'], feedback: [fb] });
    const twin = game({ playtime: 100, genres: ['Strategy'] });
    const tired = rank({ records: [g, twin], answers: ans('60', 'none', 'absorbed'), shown: [] });
    expect(tired.confirmed[0]!.appId).toBe(twin.game.appId);
    const challenge = rank({ records: [g, twin], answers: ans('60', 'learn', 'absorbed'), shown: [] });
    expect(challenge.confirmed.find((p) => p.appId === g.game.appId)!.score).toBe(
      challenge.confirmed.find((p) => p.appId === twin.game.appId)!.score,
    );
  });

  it('"Wrong mood" only counts for that mood', () => {
    const fb = { kind: 'wrong_mood' as const, answers: ans('60', 'some', 'unwind'), mode: null };
    const g = game({ genres: ['Puzzle', 'Shooter'], feedback: [fb] });
    const twin = game({ genres: ['Puzzle', 'Shooter'] });
    const unwind = rank({ records: [g, twin], answers: ans('60', 'some', 'unwind'), shown: [] });
    expect(unwind.confirmed[0]!.appId).toBe(twin.game.appId);
    const rush = rank({ records: [g, twin], answers: ans('60', 'some', 'rush'), shown: [] });
    expect(rush.confirmed[0]!.score).toBe(rush.confirmed[1]!.score);
  });

  it('feedback on a multiplayer pick does not apply to a solo pick of the same game', () => {
    const fb = { kind: 'wrong_mood' as const, answers: ans('60', 'some', 'rush'), mode: 'multiplayer' as const };
    const g = game({ genres: ['Shooter'], modes: ['solo', 'multiplayer'], feedback: [fb] });
    const twin = game({ genres: ['Shooter'], modes: ['solo', 'multiplayer'] });
    const out = rank({ records: [g, twin], answers: ans('60', 'some', 'rush'), shown: [] });
    expect(out.confirmed[0]!.mode).toBe('solo');
    expect(out.confirmed[0]!.score).toBe(out.confirmed[1]!.score);
  });

  it('"Good fit" in a similar session boosts and verifies that time slot', () => {
    const g = game({ playtime: 50, genres: ['Puzzle'], feedback: [{ kind: 'good_fit', answers: ans('15', 'none', 'unwind'), mode: null }] });
    const r = recommend({ records: [g], answers: ans('15', 'none', 'unwind'), shown: [], allowTentative: false });
    expect(r.kind).toBe('pick');
    if (r.kind === 'pick') expect(r.reasonText).toContain('Good fit on a similar evening');
  });

  it('is deterministic for the same input', () => {
    const records = Array.from({ length: 30 }, (_, i) => game({ playtime: i % 3, genres: ['Puzzle'] }));
    const a = rank({ records, answers: ans('60', 'some', 'unwind'), shown: [], seed: 'x' });
    const b = rank({ records, answers: ans('60', 'some', 'unwind'), shown: [], seed: 'x' });
    expect(ids(a.confirmed)).toEqual(ids(b.confirmed));
  });
});

describe('explanations', () => {
  it('lists mood hints as hints, with the matching tags', () => {
    const g = game({ playtime: 5, recent: 5, genres: ['Puzzle', 'Simulator'], themes: ['Sandbox'] });
    const r = recommend({ records: [g], answers: ans('60', 'none', 'unwind'), shown: [], allowTentative: false });
    expect(r.kind === 'pick' && r.reasonText).toEqual([
      'Tried it: 5 min played',
      'Played in the last 2 weeks',
      'Genre often fits unwinding: Puzzle, Simulator',
      'Themes lean to unwinding: Sandbox',
    ]);
  });

  it('mentions only the signals that were used', () => {
    const g = game({ playtime: 300, genres: ['Strategy'], modes: ['solo', 'multiplayer'] });
    const r = recommend({ records: [g], answers: ans('60', 'none', 'social'), shown: [], allowTentative: false });
    expect(r.kind).toBe('pick');
    if (r.kind !== 'pick') return;
    expect(r.reasonText).toEqual(['Familiar: 5 h played', 'Has a multiplayer mode']);
    expect(r.caveatText.join(' ')).toMatch(/playing with a friend not confirmed/);
  });

  it('flags missing metadata as a caveat', () => {
    const g = game({ playtime: 300, status: 'pending' });
    const r = recommend({ records: [g], answers: ans('60', 'none', 'unwind'), shown: [], allowTentative: false });
    expect(r.kind === 'pick' && r.pick.caveats).toContain('metadata_pending');
  });
});

describe('familiarity and last played', () => {
  const NOW = Date.parse('2026-12-15T12:00:00Z');
  const secAgo = (days: number) => Math.floor(NOW / 1000) - days * 86_400;
  const scoreOf = (g: GameRecord, effort: Answers['effort'] = 'none') =>
    rank({ records: [g], answers: ans('60', effort, 'unwind'), shown: [], now: NOW }).confirmed[0]?.score ?? 0;

  it('ranks veterans above familiar above tried on a no-learning evening', () => {
    const tried = game({ playtime: 45, genres: ['Puzzle'] });
    const familiar = game({ playtime: 6 * 60, genres: ['Puzzle'] });
    const veteran = game({ playtime: 40 * 60, genres: ['Puzzle'] });
    const out = rank({ records: [tried, familiar, veteran], answers: ans('60', 'none', 'unwind'), shown: [], now: NOW });
    expect(ids(out.confirmed)).toEqual([veteran, familiar, tried].map((g) => g.game.appId));
  });

  it('gives no familiarity bonus when happy to learn', () => {
    expect(scoreOf(game({ playtime: 40 * 60, genres: ['Puzzle'] }), 'learn')).toBe(
      scoreOf(game({ playtime: 0, genres: ['Puzzle'] }), 'learn'),
    );
  });

  it('rewards recent play, less so a few weeks back, and shrinks familiarity after a long break', () => {
    const at = (days: number) => game({ playtime: 40 * 60, genres: ['Puzzle'], lastPlayed: secAgo(days) });
    const s = [3, 40, 200, 500].map((d) => scoreOf(at(d)));
    expect(s[0]).toBeGreaterThan(s[1]!);
    expect(s[1]).toBeGreaterThan(s[2]!);
    expect(s[2]).toBeGreaterThan(s[3]!);
  });

  it('states playtime and last-played as facts on the card', () => {
    const g = game({ playtime: 40 * 60, genres: ['Puzzle'], lastPlayed: secAgo(3) });
    const r = recommend({ records: [g], answers: ans('60', 'none', 'unwind'), shown: [], now: NOW, allowTentative: false });
    expect(r.kind === 'pick' && r.reasonText.slice(0, 2)).toEqual(['Veteran: 40 h played', 'Last played 3 days ago']);
    const old = game({ playtime: 40 * 60, genres: ['Puzzle'], lastPlayed: secAgo(500) });
    const r2 = recommend({ records: [old], answers: ans('60', 'none', 'unwind'), shown: [], now: NOW, allowTentative: false });
    expect(r2.kind === 'pick' && r2.caveatText).toContain('Last played over a year ago');
    const ancient = game({ playtime: 40 * 60, genres: ['Puzzle'], lastPlayed: secAgo(3 * 365 + 10) });
    const r3 = recommend({ records: [ancient], answers: ans('60', 'none', 'unwind'), shown: [], now: NOW, allowTentative: false });
    expect(r3.kind === 'pick' && r3.caveatText).toContain('Last played over 3 years ago');
  });

  it('a long break costs more on a short evening, and more for deeper progress', () => {
    const score = (playtime: number, time: Answers['time'], days: number) =>
      rank({
        records: [game({ playtime, genres: ['Puzzle'], lastPlayed: secAgo(days), overrides: { easyToStop: true } })],
        answers: ans(time, 'none', 'unwind'),
        shown: [],
        now: NOW,
      }).confirmed[0]!.score;
    // What having played adds, compared with the same game unplayed.
    const familiarity = (playtime: number, time: Answers['time'], days = 500) =>
      Math.round((score(playtime, time, days) - score(0, time, days)) * 100) / 100;
    const vet = 40 * 60;
    expect([familiarity(vet, '60'), familiarity(vet, '30'), familiarity(vet, '15')]).toEqual([0.7, 0.3, -0.1]);
    expect(familiarity(vet, 'interruptible')).toBe(familiarity(vet, '15'));
    expect([familiarity(6 * 60, '60'), familiarity(6 * 60, '15')]).toEqual([0.5, 0.1]);
    // "Tried" is close to a fresh start: no re-entry cost.
    expect(familiarity(45, '15')).toBe(familiarity(45, '60'));
    // Without a long break the evening's length doesn't matter.
    expect(familiarity(vet, '15', 3)).toBe(familiarity(vet, '60', 3));
  });

  it('after a long break, playtime that now counts against a game is not listed as a reason', () => {
    const g = game({ playtime: 40 * 60, genres: ['Puzzle'], lastPlayed: secAgo(500), overrides: { easyToStop: true } });
    const r = recommend({ records: [g], answers: ans('15', 'none', 'unwind'), shown: [], now: NOW, allowTentative: false });
    expect(r.kind).toBe('pick');
    if (r.kind !== 'pick') return;
    expect(r.pick.reasons.map((x) => x.code)).not.toContain('played_before');
    expect(r.caveatText).toContain('Last played over a year ago');
    // With nothing else in its favour it isn't offered at all.
    const bare = game({ playtime: 40 * 60, lastPlayed: secAgo(500), overrides: { easyToStop: false } });
    const out = rank({ records: [bare], answers: ans('15', 'none', 'unwind'), shown: [], now: NOW });
    expect(out.excluded.get(bare.game.appId)).toBe('nothing_in_favour');
  });

  it('ignores last-played dates without a clock', () => {
    const g = game({ playtime: 40 * 60, genres: ['Puzzle'], lastPlayed: 1 });
    const r = rank({ records: [g], answers: ans('60', 'none', 'unwind'), shown: [] });
    expect(r.confirmed[0]!.caveats).not.toContain('long_break');
  });
});

describe('feedback decay', () => {
  const NOW = Date.parse('2026-12-15T00:00:00Z');
  const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();
  const withAge = (rec: GameRecord, days: number): GameRecord => ({
    ...rec,
    user: { ...rec.user, feedback: rec.user.feedback.map((f) => ({ ...f, createdAt: daysAgo(days) })) },
  });
  const wrongMood = { kind: 'wrong_mood' as const, answers: ans('60', 'some', 'unwind'), mode: null };

  it('fresh feedback counts fully, halves after the half-life, and fades out', () => {
    const twin = game({ genres: ['Puzzle'] });
    const score = (days: number) => {
      const g = withAge(game({ genres: ['Puzzle'], feedback: [wrongMood] }), days);
      const out = rank({ records: [g, twin], answers: ans('60', 'some', 'unwind'), shown: [], now: NOW });
      return out.confirmed.find((p) => p.appId === g.game.appId)!.score - out.confirmed.find((p) => p.appId === twin.game.appId)!.score;
    };
    expect(score(0)).toBeCloseTo(-2.0);
    expect(score(90)).toBeCloseTo(-1.0);
    expect(score(365)).toBe(0); // below the minimum weight → ignored
  });

  it('without a clock, feedback does not decay (deterministic tests)', () => {
    const g = withAge(game({ genres: ['Puzzle'], feedback: [wrongMood] }), 1000);
    const twin = game({ genres: ['Puzzle'] });
    const out = rank({ records: [g, twin], answers: ans('60', 'some', 'unwind'), shown: [] });
    expect(out.confirmed[0]!.appId).toBe(twin.game.appId);
  });

  it('a faded "good fit" no longer appears as a reason, but still verifies the time slot', () => {
    const goodFit = { kind: 'good_fit' as const, answers: ans('15', 'none', 'unwind'), mode: null };
    const g = withAge(game({ playtime: 10, genres: ['Puzzle'], feedback: [goodFit] }), 800);
    const r = recommend({ records: [g], answers: ans('15', 'none', 'unwind'), shown: [], allowTentative: false, now: NOW });
    expect(r.kind).toBe('pick');
    if (r.kind === 'pick') {
      expect(r.pick.tentative).toBe(false);
      expect(r.pick.reasons.map((x) => x.code)).not.toContain('good_fit_similar');
    }
  });

  it('a newer opinion outweighs an older contrary one', () => {
    const old = withAge(game({ genres: ['Puzzle'], feedback: [wrongMood] }), 200);
    const fresh = game({ genres: ['Puzzle'], feedback: [wrongMood] });
    const freshAged = withAge(fresh, 1);
    const out = rank({ records: [old, freshAged], answers: ans('60', 'some', 'unwind'), shown: [], now: NOW });
    expect(out.confirmed[0]!.appId).toBe(old.game.appId);
  });
});

describe('non-games', () => {
  it('excludes known tools by App ID, however much they were used', () => {
    const wallpaper = game({ appId: 431960, title: 'Wallpaper Engine', playtime: 3000, recent: 30 });
    const real = game({ playtime: 10, genres: ['Puzzle'] });
    const out = rank({ records: [wallpaper, real], answers: ans('60', 'none', 'unwind'), shown: [] });
    expect(ids(out.confirmed)).toEqual([real.game.appId]);
    expect(out.excluded.get(431960)).toBe('not_a_game');
  });
});

describe('only installed', () => {
  it('keeps installed games, drops not-installed and unknown ones', () => {
    const inst = { ...game({ playtime: 10, genres: ['Puzzle'] }), installed: true };
    const notInst = { ...game({ playtime: 10, genres: ['Puzzle'] }), installed: false };
    const unknown = game({ playtime: 10, genres: ['Puzzle'] });
    const out = rank({ records: [inst, notInst, unknown], answers: ans('60', 'none', 'unwind'), shown: [], onlyInstalled: true });
    expect(ids(out.confirmed)).toEqual([inst.game.appId]);
    expect(out.excluded.get(notInst.game.appId)).toBe('not_installed');
    expect(out.excluded.get(unknown.game.appId)).toBe('not_installed');
    expect(out.confirmed[0]!.installed).toBe(true);
  });

  it('without the filter, install state is only reported, not scored', () => {
    const inst = { ...game({ appId: 1, playtime: 10, genres: ['Puzzle'] }), installed: true };
    const notInst = { ...game({ appId: 2, playtime: 10, genres: ['Puzzle'] }), installed: false };
    const out = rank({ records: [inst, notInst], answers: ans('60', 'none', 'unwind'), shown: [] });
    expect(out.confirmed[0]!.score).toBe(out.confirmed[1]!.score);
    expect(out.confirmed.find((p) => p.appId === 2)!.installed).toBe(false);
  });
});
