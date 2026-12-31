import { useEffect, useState } from 'react';
import { t } from './i18n/en';
import type { Session } from './lib/api';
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
  if (last === null) return { label: t('ready'), progress: 100 };
  const elapsed = Math.max(0, now - last);
  const duration = gap * 60_000;
  const remaining = Math.ceil((duration - elapsed) / 1000);
  if (remaining <= 0) return { label: t('elapsed', { count: Math.floor(elapsed / 60_000) }), progress: 100 };
  const time = [Math.floor(remaining / 60), remaining % 60].map((part) => String(part).padStart(2, '0')).join(':');
  return { label: t('countdown', { time }), progress: Math.min(100, 100 * elapsed / duration) };
}

export function Log({ home, queue, working, syncFailed, onLog, onUndo, onSync }: LogProps) {
  const [now, setNow] = useState(Date.now);
  const [online, setOnline] = useState(() => navigator.onLine);
  const [pulse, setPulse] = useState<{ exerciseId: string; count: number }>();
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    const updateOnline = () => setOnline(navigator.onLine);
    window.addEventListener('online', updateOnline);
    window.addEventListener('offline', updateOnline);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', updateOnline);
      window.removeEventListener('offline', updateOnline);
    };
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
  const syncState = working ? 'syncing' : queue.length ? 'pending' : syncFailed || home.sync.last_error ? 'error' : home.sync.state;
  const state = online ? syncState : 'offline';
  const totalSets = Math.max(0, (serverToday ? home.today.total_sets : 0) + pending.length - Number(Boolean(serverUndo)));
  const totalReps = Math.max(0, (serverToday ? home.today.total_reps : 0) + pending.reduce((sum, set) => sum + set.reps, 0) - (removedSet?.reps ?? 0));
  const summaries = [
    { label: t('today'), sets: totalSets, reps: totalReps },
    {
      label: t('week'),
      days: home.week.days_trained + Number(!home.today.total_sets && pending.length > 0),
      sets: home.week.total_sets + totalSets - home.today.total_sets,
      reps: home.week.total_reps + totalReps - home.today.total_reps,
    },
  ];
  return (
    <>
      <div className="heading log-heading">
        <div><h1>{t('today')}</h1><time dateTime={today}>{today}</time></div>
        <div className="badges">
          <span className="badge">{t('streak', { count: !home.today.total_sets && pending.length ? home.streak_days + 1 : home.streak_days })}</span>
          <button className={`badge log-sync ${state}`} onClick={onSync} disabled={working}>
            <span className="status-dot" aria-hidden="true" />{t(state)}
          </button>
        </div>
      </div>
      {!home.exercises.length && <p>{t('pick')}</p>}
      {home.exercises.map((exercise) => {
        const server = serverToday ? home.today.per_exercise.find((item) => item.exercise_id === exercise.id) : undefined;
        const local = pending.filter((set) => set.exercise_id === exercise.id);
        const undo = removedSet?.exercise_id === exercise.id ? removedSet : undefined;
        const lastAt = Math.max(server?.last_set_at === undo?.logged_at ? 0 : server?.last_set_at ?? 0, local.at(-1)?.logged_at ?? 0) || null;
        const delay = cooldown(lastAt, home.settings.gap_min, now);
        const ready = delay.progress === 100;
        const add = t('add', { count: exercise.default_reps });
        return (
          <article className={`card exercise log-exercise ${ready ? 'is-ready' : 'is-cooling'}`} key={exercise.id}>
            <div className="heading">
              <h2>{exercise.title}</h2>
              <small>{t('totals', {
                sets: Math.max(0, (server?.sets ?? 0) + local.length - Number(Boolean(undo))),
                reps: Math.max(0, (server?.reps ?? 0) + local.reduce((sum, set) => sum + set.reps, 0) - (undo?.reps ?? 0)),
              })}</small>
            </div>
            <button className="primary log-button" aria-label={add} onClick={() => {
              onLog(exercise.id, exercise.default_reps);
              setPulse(previous => ({ exerciseId: exercise.id, count: (previous?.count ?? 0) + 1 }));
            }}>
              <span className="log-button-copy">
                <span className="log-button-kicker">{t('tap')}</span>
                <span>{add}</span>
              </span>
              {pulse?.exerciseId === exercise.id && (
                <span className="log-pulse" aria-hidden="true" key={pulse.count}>+{exercise.default_reps}</span>
              )}
            </button>
            <div className="cooldown-line">
              <p className="cooldown">{delay.label}</p>
              {!ready && (
                <svg className="cooldown-track" viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true">
                  <rect width="100" height="4" />
                  <rect className="cooldown-fill" width={delay.progress} height="4" />
                </svg>
              )}
            </div>
          </article>
        );
      })}
      {last && <button className="quiet" onClick={() => onUndo(last)}>{t('undo')}</button>}
      <div className="stats log-metrics">
        {summaries.map(({ label, sets, reps, days }) => (
          <section className="card" key={label}>
            <h2>{label}</h2>
            <dl className="log-metric-grid">
              <div className="log-metric"><dt className="log-metric-label">{t('setsLabel')}</dt><dd className="log-metric-value">{sets}</dd></div>
              <div className="log-metric"><dt className="log-metric-label">{t('repsLabel')}</dt><dd className="log-metric-value">{reps}</dd></div>
            </dl>
            {days !== undefined && <small>{t('dayTotal', { days })}</small>}
          </section>
        ))}
      </div>
    </>
  );
}
