import { useEffect, useRef, useState } from 'react';
import type {
  Answers,
  EffortAnswer,
  FeedbackKind,
  MoodAnswer,
  Pick,
  PreviewImage,
  RecommendResult,
  TimeAnswer,
} from '../../core/types';
import { api } from './api';
import { Icon, type IconName } from './Icon';
import { steamClientLink, steamStoreLink } from './links';

const TIME: Array<[TimeAnswer, string]> = [
  ['15', '15 min'],
  ['30', '30 min'],
  ['60', '60+ min'],
  ['interruptible', 'Might be interrupted'],
];
const EFFORT: Array<[EffortAnswer, string]> = [
  ['none', 'No learning'],
  ['some', 'Some focus'],
  ['learn', 'Happy to learn'],
];
const MOOD: Array<[MoodAnswer, string]> = [
  ['unwind', 'Unwind'],
  ['absorbed', 'Get absorbed'],
  ['rush', 'Get a rush'],
  ['social', 'Play with someone'],
];
const FEEDBACK_ICON: Record<FeedbackKind, IconName> = {
  good_fit: 'check',
  too_much_effort: 'battery',
  wrong_mood: 'frown',
  too_hard_to_stop: 'hourglass',
  hide: 'eyeOff',
};
const FEEDBACK: Array<[FeedbackKind, string]> = [
  ['good_fit', 'Good fit'],
  ['too_much_effort', 'Too much effort'],
  ['wrong_mood', 'Wrong mood'],
  ['too_hard_to_stop', 'Too hard to stop'],
  ['hide', 'Hide this game'],
];
const MODE_LABEL = { solo: 'Solo', coop: 'Co-op', multiplayer: 'Multiplayer' } as const;

function Choice<T extends string>(props: {
  name: string;
  legend: string;
  options: Array<[T, string]>;
  value: T | undefined;
  onChange: (v: T) => void;
}) {
  return (
    <fieldset className="choice">
      <legend>{props.legend}</legend>
      <div className="options">
        {props.options.map(([v, label]) => (
          <label key={v} className={props.value === v ? 'opt selected' : 'opt'}>
            <input
              type="radio"
              name={props.name}
              value={v}
              checked={props.value === v}
              onChange={() => props.onChange(v)}
            />
            <span>{label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

interface Round {
  seed: string;
  shown: number[];
  allowTentative: boolean;
  onlyInstalled: boolean;
}

// A UI preference, not a secret: fine in localStorage.
const ONLY_INSTALLED_KEY = 'playtonight.onlyInstalled';

type Phase = 'ask' | 'result';

export function Picker({ installAvailable }: { installAvailable: boolean }) {
  const [answers, setAnswers] = useState<Partial<Answers>>({});
  const [onlyInstalledPref, setOnlyInstalledPref] = useState(() => localStorage.getItem(ONLY_INSTALLED_KEY) === '1');
  const onlyInstalled = installAvailable && onlyInstalledPref;
  const [phase, setPhase] = useState<Phase>('ask');
  const [round, setRound] = useState<Round | null>(null);
  const [result, setResult] = useState<RecommendResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resultHeading = useRef<HTMLHeadingElement>(null);

  const complete = answers.time && answers.effort && answers.mood ? (answers as Answers) : null;

  useEffect(() => {
    if (phase === 'result' && result) resultHeading.current?.focus();
  }, [phase, result]);

  async function fetchPick(r: Round) {
    if (!complete) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.recommend({ answers: complete, ...r });
      setResult(res);
      setRound(res.kind === 'pick' ? { ...r, shown: [...r.shown, res.pick.appId] } : r);
      setPhase('result');
    } catch {
      setError('Couldn’t get a pick. Is the server running?');
    } finally {
      setBusy(false);
    }
  }

  function start() {
    void fetchPick({ seed: `${Date.now()}`, shown: [], allowTentative: false, onlyInstalled });
  }

  function changeAnswers() {
    setPhase('ask');
    setResult(null);
    setRound(null);
  }

  if (phase === 'ask' || !result || !round || !complete) {
    return (
      <form
        className="questions"
        onSubmit={(e) => {
          e.preventDefault();
          start();
        }}
      >
        <Choice name="time" legend="How much time?" options={TIME} value={answers.time} onChange={(time) => setAnswers({ ...answers, time })} />
        <Choice name="effort" legend="How much effort?" options={EFFORT} value={answers.effort} onChange={(effort) => setAnswers({ ...answers, effort })} />
        <Choice name="mood" legend="What do you want from it?" options={MOOD} value={answers.mood} onChange={(mood) => setAnswers({ ...answers, mood })} />
        {installAvailable && (
          <label className="toggle">
            <input
              type="checkbox"
              checked={onlyInstalledPref}
              onChange={(e) => {
                setOnlyInstalledPref(e.target.checked);
                localStorage.setItem(ONLY_INSTALLED_KEY, e.target.checked ? '1' : '0');
              }}
            />
            <span>Only installed games</span>
          </label>
        )}
        {error && (
          <p role="alert" className="notice error">
            {error}
          </p>
        )}
        <button type="submit" className="primary big" disabled={!complete || busy}>
          {busy ? 'Picking…' : 'Pick a game'}
        </button>
      </form>
    );
  }

  const summary = `${TIME.find(([v]) => v === complete.time)![1]} · ${EFFORT.find(([v]) => v === complete.effort)![1]} · ${MOOD.find(([v]) => v === complete.mood)![1]}${round.onlyInstalled ? ' · installed only' : ''}`;

  return (
    <section aria-live="polite">
      <p className="muted small answers-line">
        {summary}{' '}
        <button type="button" className="linklike" onClick={changeAnswers}>
          Change
        </button>
      </p>

      {result.kind === 'pick' && (
        <PickCard
          key={result.pick.appId}
          headingRef={resultHeading}
          pick={result.pick}
          images={result.images ?? []}
          reasons={result.reasonText}
          caveats={result.caveatText}
          answers={complete}
        />
      )}

      {result.kind === 'no_confirmed_fit' && (
        <div className="card">
          <h2 ref={resultHeading} tabIndex={-1}>
            No confirmed fit
          </h2>
          <p>
            {complete.time === 'interruptible'
              ? 'None of your games is known to be easy to stop at any moment.'
              : 'None of your games is known to fit a session this short.'}{' '}
            You can teach the app by answering “Easy to stop?” on a pick.
          </p>
          <div className="actions">
            <button type="button" className="primary" disabled={busy} onClick={() => void fetchPick({ ...round, allowTentative: true })}>
              Show a tentative pick
            </button>
          </div>
        </div>
      )}

      {(result.kind === 'exhausted' || result.kind === 'empty_library') && (
        <div className="card">
          <h2 ref={resultHeading} tabIndex={-1}>
            {round.shown.length > 0 ? 'That’s everything that fits' : 'Nothing fits tonight'}
          </h2>
          <p>
            {round.shown.length > 0
              ? `No other ${round.onlyInstalled ? 'installed ' : ''}games match these answers. Rather than repeat a card, we’ll stop here.`
              : `Nothing ${round.onlyInstalled ? 'installed ' : 'in your library '}matches these answers with what we know so far.`}
          </p>
          <div className="actions">
            {round.onlyInstalled && (
              <button type="button" className="primary" disabled={busy} onClick={() => void fetchPick({ ...round, onlyInstalled: false })}>
                Include games that aren’t installed
              </button>
            )}
            <button type="button" className={round.onlyInstalled ? 'ghost' : 'primary'} onClick={changeAnswers}>
              Change answers
            </button>
          </div>
        </div>
      )}

      {result.kind === 'pick' && (
        <div className="actions">
          <button type="button" className="primary" disabled={busy} onClick={() => void fetchPick(round)}>
            {busy ? 'Picking…' : 'Another pick'}
          </button>
          {installAvailable && (
            <a className="button-link primary-link with-icon" href={steamClientLink(result.pick.appId)}>
              <Icon name={result.pick.installed === false ? 'download' : 'play'} />
              {result.pick.installed === true
                ? 'Play in Steam'
                : result.pick.installed === false
                  ? 'Install in Steam'
                  : 'Open in Steam'}
            </a>
          )}
        </div>
      )}
    </section>
  );
}

/** Tries each candidate image in turn; renders nothing if none loads (e.g. offline). */
function Thumb({ images }: { images: PreviewImage[] }) {
  const [index, setIndex] = useState(0);
  const img = images[index];
  if (!img) return null;
  return (
    <img
      className={`thumb ${img.kind}`}
      src={img.url}
      alt=""
      loading="eager"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setIndex((i) => i + 1)}
    />
  );
}

function PickCard(props: {
  pick: Pick;
  images: PreviewImage[];
  reasons: string[];
  caveats: string[];
  answers: Answers;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
}) {
  const { pick, answers, reasons, caveats, headingRef, images } = props;
  const [given, setGiven] = useState<FeedbackKind | null>(null);
  const [easyAnswered, setEasyAnswered] = useState<boolean | null>(null);
  const [sessionAnswered, setSessionAnswered] = useState<number | null>(null);

  async function feedback(kind: FeedbackKind) {
    setGiven(kind);
    await api.feedback({ appId: pick.appId, kind, answers, mode: pick.mode }).catch(() => setGiven(null));
  }
  async function easy(v: boolean) {
    setEasyAnswered(v);
    await api.facts({ appId: pick.appId, easyToStop: v }).catch(() => setEasyAnswered(null));
  }
  async function session(m: number) {
    setSessionAnswered(m);
    await api.facts({ appId: pick.appId, minSessionMinutes: m }).catch(() => setSessionAnswered(null));
  }

  return (
    <article className={pick.tentative ? 'card pick tentative' : 'card pick'} aria-labelledby="pick-title">
      <div className="pick-head">
        <Thumb images={images} />
        <div>
          {pick.tentative && <p className="badge warn">Tentative pick</p>}
          <div className="title-row">
            <h2 id="pick-title" ref={headingRef} tabIndex={-1}>
              {pick.title}
            </h2>
            <a
              className="icon-button"
              href={steamStoreLink(pick.appId)}
              target="_blank"
              rel="noreferrer"
              aria-label={`${pick.title} on the Steam Store (opens in a new tab)`}
              title="Steam Store page"
            >
              <Icon name="external" size={18} />
            </a>
          </div>
          <p className="badges">
            {pick.installed === true && <span className="badge installed">Installed</span>}
            {pick.installed === false && <span className="badge muted-badge">Not installed</span>}
            {pick.mode && <span className="badge">{MODE_LABEL[pick.mode]}</span>}
            {pick.achievements && (
              <span className="badge">
                Achievements {pick.achievements.unlocked}/{pick.achievements.total}
              </span>
            )}
          </p>
        </div>
      </div>
      {(reasons.length > 0 || caveats.length > 0) && (
        <ul className="why" aria-label="Why this pick">
          {reasons.map((r) => (
            <li key={r} className="why-reason">
              <Icon name="tick" />
              {r}
            </li>
          ))}
          {caveats.map((c) => (
            <li key={c} className="why-caveat">
              <Icon name="question" />
              <span>
                <span className="visually-hidden">Unknown: </span>
                {c}
              </span>
            </li>
          ))}
        </ul>
      )}

      {(pick.askEasyToStop || pick.askSessionLength) && given !== 'too_hard_to_stop' && (
        <div className="facts">
          {pick.askEasyToStop && (
            <div className="fact-row" role="group" aria-label="Is this game easy to stop at any moment?">
              <span>Easy to stop?</span>
              {easyAnswered === null ? (
                <>
                  <button type="button" className="chip" onClick={() => void easy(true)}>
                    Yes
                  </button>
                  <button type="button" className="chip" onClick={() => void easy(false)}>
                    No
                  </button>
                </>
              ) : (
                <span className="muted">Noted: {easyAnswered ? 'easy to stop' : 'hard to stop'}.</span>
              )}
            </div>
          )}
          {pick.askSessionLength && (
            <div className="fact-row" role="group" aria-label="How long does a session usually need?">
              <span>A session needs about</span>
              {sessionAnswered === null ? (
                [15, 30, 60].map((m) => (
                  <button key={m} type="button" className="chip" onClick={() => void session(m)}>
                    {m === 60 ? '60+ min' : `${m} min`}
                  </button>
                ))
              ) : (
                <span className="muted">Noted: about {sessionAnswered} min.</span>
              )}
            </div>
          )}
        </div>
      )}

      <div className="feedback" role="group" aria-label="Optional feedback">
        {given ? (
          <p className="muted small">
            {given === 'hide' ? 'Hidden. It won’t be suggested again (undo in settings).' : 'Thanks — noted for next time.'}
          </p>
        ) : (
          FEEDBACK.map(([k, label]) => (
            <button key={k} type="button" className="chip subtle with-icon" onClick={() => void feedback(k)}>
              <Icon name={FEEDBACK_ICON[k]} />
              {label}
            </button>
          ))
        )}
      </div>
    </article>
  );
}
