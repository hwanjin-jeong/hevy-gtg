import { useEffect, useState, type FormEvent } from 'react';
import { t } from './i18n/en';
import { getHistory, getTemplates, saveSetup, type ExerciseChoice, type HistoryDay, type Session, type Template } from './lib/api';
import type { Change } from './lib/queue';

const timelineHours = [0, 6, 12, 18, 24];

function GrooveTimeline({ home, queue }: { home: Session; queue: Change[] }) {
  const timezone = home.settings.timezone;
  const calendar = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  const today = calendar.format(Date.now());
  const current = today === home.today.local_date ? home.today : null;
  const hidden = new Set(queue.flatMap((change) => change.kind === 'undo' ? [change.id] : []));
  const points = new Map<string, { at: number; exercise?: string }>();
  const names = new Map(home.exercises.map(({ id, title }) => [id, title]));
  for (const { exercise_id, title } of current?.per_exercise ?? []) names.set(exercise_id, title);

  const records = current?.logged_sets;
  const serverUndo = Boolean(current?.last_set_id && hidden.has(current.last_set_id));
  if (records) {
    for (const { id, logged_at, exercise_id } of records) {
      if (!hidden.has(id)) points.set(id, { at: logged_at, exercise: names.get(exercise_id) });
    }
  } else {
    // Older cached responses only contain the latest timestamps.
    for (const exercise of current?.per_exercise ?? []) {
      const at = exercise.last_set_at;
      if (at == null || (serverUndo && at === current?.last_set_at)) continue;
      points.set(`${exercise.exercise_id}:${at}`, { at, exercise: exercise.title });
    }
    const latest = current?.last_set_at;
    if (latest != null && !serverUndo && ![...points.values()].some(({ at }) => at === latest)) {
      points.set(`latest:${latest}`, { at: latest });
    }
  }

  let additions = 0;
  for (const change of queue) {
    if (change.kind !== 'add' || hidden.has(change.set.id) || calendar.format(change.set.logged_at) !== today) continue;
    const { id, exercise_id, logged_at } = change.set;
    if (id === current?.last_set_id || points.has(id) || points.has(`${exercise_id}:${logged_at}`)) continue;
    points.set(id, { at: logged_at, exercise: names.get(exercise_id) });
    additions += 1;
  }
  const setCount = records ? points.size : (current?.total_sets ?? 0) + additions - Number(serverUndo);
  const markers = [...points.entries()].sort(([, a], [, b]) => a.at - b.at).map(([id, point]) => {
    const time = clock.format(point.at);
    const [hour, minute, second] = time.split(':').map(Number);
    const labelTime = time.slice(0, 5);
    return {
      id,
      hour: hour + minute / 60 + second / 3600,
      label: point.exercise ? t('timelineMarker', { time: labelTime, exercise: point.exercise }) : labelTime,
    };
  });
  const note = setCount === 0 ? t('timelineEmpty')
    : markers.length < setCount ? t('timelineCoverage', { count: markers.length, total: setCount }) : '';
  const x = (hour: number) => 15 + hour / 24 * 270;
  return (
    <section className="card groove-timeline" aria-labelledby="groove-timeline-title">
      <h2 id="groove-timeline-title">{t('timeline')}</h2>
      <svg className="timeline-plot" viewBox="0 0 300 39" role="img"
        aria-label={[t('timeline'), ...timelineHours.map((hour) => `${hour}h`)].join(', ')}>
        <line className="timeline-line" x1={x(0)} y1="13" x2={x(24)} y2="13" />
        {timelineHours.map((hour) => {
          const tick = x(hour);
          return <g key={hour}>
            <line className="timeline-tick" x1={tick} x2={tick} y1="8" y2="18" />
            <text className="timeline-label" x={tick} y="33" textAnchor="middle">{hour}h</text>
          </g>;
        })}
        {markers.map(({ id, hour, label }) => (
          <circle key={id} className="timeline-dot" cx={x(hour)} cy="13" r="4">
            <title>{label}</title>
          </circle>
        ))}
      </svg>
      {markers.length > 0 && (
        <ul className="timeline-chips">
          {markers.map(({ id, label }) => <li key={id}>{label}</li>)}
        </ul>
      )}
      {note && <p className="timeline-note">{note}</p>}
    </section>
  );
}

export function History({ home, queue }: { home: Session; queue: Change[] }) {
  const [history, setHistory] = useState<HistoryDay[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let mounted = true;
    getHistory().then((days) => {
      if (mounted) {
        setHistory(days);
        setFailed(false);
      }
    }).catch(() => { if (mounted) setFailed(true); });
    return () => { mounted = false; };
  }, [home]);
  const spread = home.today.spread_score;
  const gap = (value: number | null | undefined) => value == null ? t('unavailable') : t('minutes', { count: value });
  return (
    <>
      <h1>{t('history')}</h1>
      <div className="stats">
        <section className="card metric-card"><h2>{t('avgGap')}</h2><p className="metric-value">{gap(home.today.avg_gap_min)}</p></section>
        <section className="card metric-card">
          <h2>{t('spread')}</h2>
          <p className="metric-value">{spread ?? t('unavailable')}</p>
          {spread !== null && <small className="metric-note">{t(spread >= 80 ? 'great' : spread >= 50 ? 'okay' : 'clustered')}</small>}
        </section>
      </div>
      <GrooveTimeline home={home} queue={queue} />
      <section className="card">
        <h2>{t('week')}</h2>
        <p>{t('weekTotals', { days: home.week.days_trained, sets: home.week.total_sets, reps: home.week.total_reps })}</p>
        <p>{t('avgGap')} {gap(home.week.avg_gap_min)}</p>
      </section>
      {failed && <p role="alert">{t('historyFailed')}</p>}
      {history?.length === 0 && <p>{t('historyEmpty')}</p>}
      {history?.length ? (
        <ul className="history-list card">
          {history.map((day) => <li className="history-row" key={day.local_date}>
            <time className="history-day" dateTime={day.local_date}>{day.local_date}</time>
            <span className="history-totals">{t('totals', { sets: day.total_sets, reps: day.total_reps })}</span>
            <span className="history-gap" title={t('avgGap')}>{t('avgGapShort')} {gap(day.avg_gap_min)}</span>
            <span className="history-status">
              <span className={`dot ${day.synced ? 'synced' : 'pending'}`} aria-hidden="true" />
              {t(day.synced ? 'synced' : 'pending')}
            </span>
          </li>)}
        </ul>
      ) : null}
      <section className="card">
        <h2>{t('guide')}</h2>
        <p>{t('guide1')}</p><p>{t('guide2')}</p><p>{t('guide3')}</p>
      </section>
    </>
  );
}

interface SetupProps {
  home: Session;
  onSave: (first: boolean) => Promise<void>;
  onSync: () => void;
  onLogout: () => void;
}

export function Setup({ home, onSave, onSync, onLogout }: SetupProps) {
  const [selected, setSelected] = useState<ExerciseChoice[]>(home.exercises);
  const [query, setQuery] = useState('');
  const [templates, setTemplates] = useState<Template[]>([]);
  const [templateError, setTemplateError] = useState(false);
  const [searched, setSearched] = useState(false);
  const [gap, setGap] = useState(home.settings.gap_min);
  const [isPrivate, setPrivate] = useState(home.settings.is_private);
  const [saving, setSaving] = useState(false);
  const [saveState, setSaveState] = useState('');
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const dirty = gap !== home.settings.gap_min || isPrivate !== home.settings.is_private ||
    timezone !== home.settings.timezone || selected.length !== home.exercises.length ||
    selected.some((exercise, index) => exercise.exercise_template_id !== home.exercises[index]?.exercise_template_id ||
      exercise.default_reps !== home.exercises[index]?.default_reps);

  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      getTemplates(query, controller.signal).then((result) => {
        if (controller.signal.aborted) return;
        setTemplates(result);
        setTemplateError(false);
        setSearched(true);
      }).catch(() => { if (!controller.signal.aborted) setTemplateError(true); });
    }, 250);
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [query]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setSaveState('');
    try {
      await saveSetup(selected.map(({ exercise_template_id, title, default_reps }) => ({
        exercise_template_id, title, default_reps,
      })), { timezone, gap_min: gap, is_private: isPrivate });
      await onSave(!home.exercises.length);
      setSaveState(t('saved'));
    } catch {
      setSaveState(t('saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="setup-heading">
        <div>
          <h1>{t('setup')}</h1>
          <p className="setup-account">{home.user.username ? t('connectedAs', { name: home.user.username }) : t('connected')}</p>
        </div>
        <button type="submit" form="gtg-setup" className={dirty ? 'primary save-button is-dirty' : 'save-button'}
          disabled={!selected.length || saving}>{t(saving ? 'saving' : 'save')}</button>
      </div>
      <form id="gtg-setup" onSubmit={save}>
        <section className="card">
          <h2>{t('pick')}</h2>
          <div className="choice-list">{selected.map((exercise) => (
            <div className="choice" key={exercise.exercise_template_id}>
              <strong>{exercise.title}</strong>
              <input type="number" min="1" max="100" value={exercise.default_reps || ''} required
                aria-label={t('repsFor', { exercise: exercise.title })}
                onChange={(event) => setSelected(selected.map((item) => item === exercise
                  ? { ...item, default_reps: Number(event.target.value) } : item))} />
              <button type="button" className="quiet remove-exercise" aria-label={t('remove', { exercise: exercise.title })}
                onClick={() => setSelected(selected.filter((item) => item !== exercise))}>×</button>
            </div>
          ))}</div>
          <label htmlFor="exercise-search">{t('search')}</label>
          <input id="exercise-search" type="search" value={query} onChange={(event) => { setQuery(event.target.value); setSearched(false); }} />
          {templateError && <p role="alert">{t('templatesFailed')}</p>}
          {searched && !templates.length && !templateError && <p>{t('noTemplates')}</p>}
          {templates.length > 0 && <ul className="results">
            {templates.map((item) => {
              const added = selected.some((exercise) => exercise.exercise_template_id === item.id);
              return <li key={item.id}>
                <button type="button" disabled={selected.length >= 3 || added}
                  onClick={() => setSelected([...selected, { exercise_template_id: item.id, title: item.title, default_reps: 2 }])}>
                  <span>{item.title}</span>
                  {added && <small className="added-badge">{t('added')}</small>}
                </button>
              </li>;
            })}
          </ul>}
        </section>
        <section className="card settings">
          <label className="privacy-row">
            <span>{t('privacy')}</span>
            <input className="privacy-switch" type="checkbox" checked={isPrivate}
              onChange={(event) => setPrivate(event.target.checked)} />
          </label>
          <label htmlFor="gap">{t('interval')}</label>
          <select id="gap" value={gap} onChange={(event) => setGap(Number(event.target.value))}>
            {[...new Set([30, 45, 60, 90, 120, gap])].sort((a, b) => a - b).map((minutes) =>
              <option key={minutes} value={minutes}>{t('gapOption', { minutes })}</option>)}
          </select>
          <div>{t('timezone')} <strong>{timezone}</strong></div>
        </section>
        {saveState && <p role="status">{saveState}</p>}
      </form>
      <div className="setup-actions">
        <button type="button" className="quiet setup-sync" onClick={onSync}>
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 7v5h-5M4 17v-5h5M20 12a8 8 0 0 0-14-5M4 12a8 8 0 0 0 14 5" />
          </svg>
          {t('syncNow')}
        </button>
        <button type="button" className="quiet setup-logout" onClick={onLogout}>
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <path d="M11 4H5v16h6m2-8h8m-4-4 4 4-4 4" />
          </svg>
          {t('logout')}
        </button>
      </div>
    </>
  );
}
