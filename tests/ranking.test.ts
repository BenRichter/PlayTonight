import { describe, expect, it } from 'vitest';
import { rank } from '../core/rank';
import { recommend } from '../core/recommend';
import { breakPhrase } from '../core/explain';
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
    expect(r.explanation.toLowerCase()).not.toMatch(/easy to (stop|pause)|save|quick|installed/);
    expect(r.caveatText.join(' ')).toMatch(/don't know whether it's easy to stop/);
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
      expect(r.explanation).toMatch(/you told us it is easy to stop/);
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
    if (r.kind === 'pick') expect(r.explanation).toMatch(/good fit for a similar evening/);
  });

  it('is deterministic for the same input', () => {
    const records = Array.from({ length: 30 }, (_, i) => game({ playtime: i % 3, genres: ['Puzzle'] }));
    const a = rank({ records, answers: ans('60', 'some', 'unwind'), shown: [], seed: 'x' });
    const b = rank({ records, answers: ans('60', 'some', 'unwind'), shown: [], seed: 'x' });
    expect(ids(a.confirmed)).toEqual(ids(b.confirmed));
  });
});

describe('explanations', () => {
  it('mentions only the signals that were used', () => {
    const g = game({ playtime: 300, genres: ['Strategy'], modes: ['solo', 'multiplayer'] });
    const r = recommend({ records: [g], answers: ans('60', 'none', 'social'), shown: [], allowTentative: false });
    expect(r.kind).toBe('pick');
    if (r.kind !== 'pick') return;
    expect(r.explanation).toBe("You've played this before, and it lists a multiplayer mode.");
    expect(r.caveatText.join(' ')).toMatch(/doesn't confirm you can invite a friend/);
  });

  it('flags missing metadata as a caveat', () => {
    const g = game({ playtime: 300, status: 'pending' });
    const r = recommend({ records: [g], answers: ans('60', 'none', 'unwind'), shown: [], allowTentative: false });
    expect(r.kind === 'pick' && r.pick.caveats).toContain('metadata_pending');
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

describe('re-entry cost after a long break', () => {
  const NOW = Date.parse('2026-12-15T00:00:00Z');
  const playedDaysAgo = (d: number) => Math.floor((NOW - d * 86_400_000) / 1000);
  const tired = ans('60', 'none', 'unwind');

  it('derives days since last played from Steam, only with a clock', () => {
    const g = game({ playtime: 600, lastPlayed: playedDaysAgo(200) });
    expect(deriveSignals(g, NOW).facts.daysSinceLastPlayed).toEqual({ value: 200, source: 'steam' });
    expect(deriveSignals(g).facts.daysSinceLastPlayed).toBeNull();
    expect(deriveSignals(game({ playtime: 600 }), NOW).facts.daysSinceLastPlayed).toBeNull();
  });

  it('familiarity fades with the break: full when fresh, floored when stale', () => {
    const score = (days: number) => {
      const g = game({ playtime: 600, lastPlayed: playedDaysAgo(days) });
      return rank({ records: [g], answers: tired, shown: [], now: NOW }).confirmed[0]!.score;
    };
    expect(score(10)).toBe(1.0);
    expect(score(30)).toBe(1.0);
    expect(score(365)).toBeCloseTo(0.3);
    expect(score(2000)).toBeCloseTo(0.3);
    expect(score(197.5)).toBeCloseTo(0.65, 1);
  });

  it('on a tired evening a recently played game beats one left for a year', () => {
    const stale = game({ appId: 1, playtime: 3000, lastPlayed: playedDaysAgo(400) });
    const fresh = game({ appId: 2, playtime: 30, lastPlayed: playedDaysAgo(20) });
    const out = rank({ records: [stale, fresh], answers: tired, shown: [], now: NOW, seed: 'x' });
    expect(ids(out.confirmed)).toEqual([2, 1]);
  });

  it('a long break is a caveat with a rough date, never a reason', () => {
    const g = game({ playtime: 600, genres: ['Puzzle'], lastPlayed: playedDaysAgo(270) });
    const r = recommend({ records: [g], answers: tired, shown: [], allowTentative: false, now: NOW });
    expect(r.kind).toBe('pick');
    if (r.kind !== 'pick') return;
    expect(r.pick.caveats).toContain('long_break');
    expect(r.pick.daysSinceLastPlayed).toBe(270);
    expect(r.caveatText).toContain('Last played about 9 months ago, so getting back in may take a moment.');
    expect(r.explanation).toMatch(/^You've played this before/);
  });

  it('no caveat for short breaks, unknown dates, missing clock or a "learn" evening', () => {
    const caveats = (rec: GameRecord, a = tired, now: number | null = NOW) =>
      rank({ records: [rec], answers: a, shown: [], now: now ?? undefined }).confirmed[0]!.caveats;
    const stale = game({ playtime: 600, genres: ['Puzzle'], lastPlayed: playedDaysAgo(200) });
    expect(caveats(game({ playtime: 600, genres: ['Puzzle'], lastPlayed: playedDaysAgo(60) }))).not.toContain('long_break');
    expect(caveats(game({ playtime: 600, genres: ['Puzzle'] }))).not.toContain('long_break');
    expect(caveats(stale, tired, null)).not.toContain('long_break');
    expect(caveats(stale, ans('60', 'learn', 'unwind'))).not.toContain('long_break');
    expect(caveats(stale, ans('60', 'some', 'unwind'))).toContain('long_break');
  });

  it('play in the last two weeks wins over a contradicting old date', () => {
    const g = game({ playtime: 600, recent: 45, genres: ['Puzzle'], lastPlayed: playedDaysAgo(500) });
    const r = recommend({ records: [g], answers: tired, shown: [], allowTentative: false, now: NOW });
    expect(r.kind === 'pick' && r.pick.caveats).not.toContain('long_break');
    expect(r.kind === 'pick' && r.pick.reasons.map((x) => x.code)).toContain('played_recently');
  });

  it('phrases the break roughly', () => {
    expect(breakPhrase(95)).toBe('about 3 months');
    expect(breakPhrase(400)).toBe('over a year');
    expect(breakPhrase(1100)).toBe('over 3 years');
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
