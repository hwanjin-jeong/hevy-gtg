import { useEffect, useState, type FormEvent } from 'react';
import { t } from './i18n/en';
import { getHistory, getTemplates, saveSetup, type ExerciseChoice, type HistoryDay, type Session, type Template } from './lib/api';
import type { Change } from './lib/queue';

interface LogProps {
  home: Session;
  queue: Change[];
  working: boolean;
  syncFailed: boolean;
  onLog: (id: string, reps: number) => void;
  onUndo: (id: string) => void;
  onSync: () => void;
}

function cooldown(last: number | null, gap: number, now: number) {
  if (last === null) return t('ready');
  const elapsed = Math.max(0, now - last);
  const remaining = Math.ceil((gap * 60_000 - elapsed) / 1000);
  if (remaining <= 0) return t('elapsed', { count: Math.floor(elapsed / 60_000) });
  const time = [Math.floor(remaining / 60), remaining % 60].map((part) => String(part).padStart(2, '0')).join(':');
  return t('countdown', { time });
}

export function Log({ home, queue, working, syncFailed, onLog, onUndo, onSync }: LogProps) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: home.settings.timezone,
    year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const today = date.format(now);
  const hidden = new Set(queue.flatMap((change) => change.kind === 'undo' ? [change.id] : []));
  const pending = queue.flatMap((change) =>
    change.kind === 'add' && !hidden.has(change.set.id) && date.format(change.set.logged_at) === today ? [change.set] : []);
  const serverToday = today === home.today.local_date;
  const serverUndo = serverToday && home.today.last_set_id && hidden.has(home.today.last_set_id);
  const removed = queue.find((change) => change.kind === 'undo' && serverUndo && change.id === home.today.last_set_id);
  const removedSet = removed?.kind === 'undo' ? removed.set : undefined;
  const last = pending.at(-1)?.id ?? (serverToday && !serverUndo ? home.today.last_set_id : null);
  const state = working ? 'syncing' : queue.length ? 'pending' : syncFailed || home.sync.last_error ? 'error' : home.sync.state;
  const totalSets = Math.max(0, (serverToday ? home.today.total_sets : 0) + pending.length - Number(Boolean(serverUndo)));
  const totalReps = Math.max(0, (serverToday ? home.today.total_reps : 0) + pending.reduce((sum, set) => sum + set.reps, 0) - (removedSet?.reps ?? 0));
  return (
    <>
      <div className="heading">
        <div><h1>{t('today')}</h1><time dateTime={today}>{today}</time></div>
        <div className="badges">
          <span className="badge">{t('streak', { count: !home.today.total_sets && pending.length ? home.streak_days + 1 : home.streak_days })}</span>
          <button className={`badge ${state}`} onClick={onSync} disabled={working}>{t(state)}</button>
        </div>
      </div>
      {!home.exercises.length && <p>{t('pick')}</p>}
      {home.exercises.map((exercise) => {
        const server = serverToday ? home.today.per_exercise.find((item) => item.exercise_id === exercise.id) : undefined;
        const local = pending.filter((set) => set.exercise_id === exercise.id);
        const undo = removedSet?.exercise_id === exercise.id ? removedSet : undefined;
        const lastAt = Math.max(server?.last_set_at === undo?.logged_at ? 0 : server?.last_set_at ?? 0, local.at(-1)?.logged_at ?? 0) || null;
        return (
          <article className="card exercise" key={exercise.id}>
            <div className="heading">
              <h2>{exercise.title}</h2>
              <small>{t('totals', {
                sets: Math.max(0, (server?.sets ?? 0) + local.length - Number(Boolean(undo))),
                reps: Math.max(0, (server?.reps ?? 0) + local.reduce((sum, set) => sum + set.reps, 0) - (undo?.reps ?? 0)),
              })}</small>
            </div>
            <button className="primary log-button" onClick={() => onLog(exercise.id, exercise.default_reps)}>
              {t('add', { count: exercise.default_reps })}
            </button>
            <p className="cooldown">{cooldown(lastAt, home.settings.gap_min, now)}</p>
          </article>
        );
      })}
      {last && <button className="quiet" onClick={() => onUndo(last)}>{t('undo')}</button>}
      <div className="stats">
        <section className="card"><h2>{t('today')}</h2><p>{t('totals', { sets: totalSets, reps: totalReps })}</p></section>
        <section className="card"><h2>{t('week')}</h2><p>{t('weekTotals', {
          days: home.week.days_trained + Number(!home.today.total_sets && pending.length > 0),
          sets: home.week.total_sets + totalSets - home.today.total_sets,
          reps: home.week.total_reps + totalReps - home.today.total_reps,
        })}</p></section>
      </div>
    </>
  );
}

export function History({ home }: { home: Session }) {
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
  const gap = (value: number | null) => value === null ? t('unavailable') : t('minutes', { count: value });
  return (
    <>
      <h1>{t('history')}</h1>
      <div className="stats">
        <section className="card"><h2>{t('avgGap')}</h2><p>{gap(home.today.avg_gap_min)}</p></section>
        <section className="card"><h2>{t('spread')}</h2><p>{spread ?? t('unavailable')}{spread !== null && <small> {t(spread >= 80 ? 'great' : spread >= 50 ? 'okay' : 'clustered')}</small>}</p></section>
      </div>
      <section className="card">
        <h2>{t('week')}</h2>
        <p>{t('weekTotals', { days: home.week.days_trained, sets: home.week.total_sets, reps: home.week.total_reps })}</p>
        <p>{t('avgGap')} {gap(home.week.avg_gap_min)}</p>
      </section>
      <section className="card">
        <h2>{t('guide')}</h2>
        <p>{t('guide1')}</p><p>{t('guide2')}</p><p>{t('guide3')}</p>
      </section>
      {failed && <p role="alert">{t('historyFailed')}</p>}
      {history?.length === 0 && <p>{t('historyEmpty')}</p>}
      {history?.length ? (
        <ul className="history-list card">
          {history.map((day) => <li key={day.local_date}>
            <time dateTime={day.local_date}>{day.local_date}</time>
            <span>{t('totals', { sets: day.total_sets, reps: day.total_reps })}</span>
            <span className={`dot ${day.synced ? 'synced' : 'pending'}`} role="img" aria-label={t(day.synced ? 'synced' : 'pending')} />
          </li>)}
        </ul>
      ) : null}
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
      <h1>{t('setup')}</h1>
      <p>{home.user.username ? t('connectedAs', { name: home.user.username }) : t('connected')}</p>
      <form onSubmit={save}>
        <section className="card">
          <h2>{t('pick')}</h2>
          {selected.map((exercise) => (
            <div className="choice" key={exercise.exercise_template_id}>
              <strong>{exercise.title}</strong>
              <input type="number" min="1" max="100" value={exercise.default_reps || ''} required
                aria-label={t('repsFor', { exercise: exercise.title })}
                onChange={(event) => setSelected(selected.map((item) => item === exercise
                  ? { ...item, default_reps: Number(event.target.value) } : item))} />
              <button type="button" className="quiet remove-exercise" aria-label={t('remove', { exercise: exercise.title })}
                onClick={() => setSelected(selected.filter((item) => item !== exercise))}>×</button>
            </div>
          ))}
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
          <label htmlFor="gap">{t('interval')}</label>
          <select id="gap" value={gap} onChange={(event) => setGap(Number(event.target.value))}>
            {[...new Set([30, 45, 60, 90, 120, gap])].sort((a, b) => a - b).map((minutes) =>
              <option key={minutes} value={minutes}>{t('gapOption', { minutes })}</option>)}
          </select>
          <div>{t('timezone')} <strong>{timezone}</strong></div>
          <label className="checkbox"><input type="checkbox" checked={isPrivate} onChange={(event) => setPrivate(event.target.checked)} /> {t('privacy')}</label>
        </section>
        <button className="primary" disabled={!selected.length || saving}>{t(saving ? 'saving' : 'save')}</button>
        {saveState && <p role="status">{saveState}</p>}
      </form>
      <div className="actions">
        <button className="quiet" onClick={onSync}>{t('syncNow')}</button>
        <button className="quiet" onClick={onLogout}>{t('logout')}</button>
      </div>
    </>
  );
}
