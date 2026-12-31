import { useEffect, useState } from 'react';
import { t } from './i18n/en';
import type { LoggedSet, Session } from './lib/api';
import { updateDayTotals } from './lib/log-summary';
import type { Change } from './lib/queue';

interface LogProps {
  home: Session;
  queue: Change[];
  working: boolean;
  syncFailed: boolean;
  onLog: (id: string, reps: number) => void;
  onUndo: (set: LoggedSet, finalSyncedSet: boolean) => void;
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
  const baseline = today === home.today.local_date ? home.today : undefined;
  const cachedWithoutSetIds = baseline && !baseline.logged_sets ? baseline : undefined;
  const sets = new Map((baseline?.logged_sets ?? []).map((set) => [set.id, set]));
  for (const change of queue) {
    if (change.kind === 'undo') sets.delete(change.id);
    else if (date.format(change.set.logged_at) === today) sets.set(change.set.id, change.set);
  }
  const visibleSets = [...sets.values()].sort((a, b) => a.logged_at - b.logged_at);
  const syncState = working ? 'syncing' : queue.length ? 'pending' : syncFailed || home.sync.last_error ? 'error' : home.sync.state;
  const state = online ? syncState : 'offline';
  const totalSets = (cachedWithoutSetIds?.total_sets ?? 0) + visibleSets.length;
  const totalReps = (cachedWithoutSetIds?.total_reps ?? 0) + visibleSets.reduce((sum, set) => sum + set.reps, 0);
  const periods = updateDayTotals(home, baseline, totalSets, totalReps);
  const summaries = [
    { label: t('today'), sets: totalSets, reps: totalReps },
    { label: t('week'), days: periods.week.days_trained, sets: periods.week.total_sets, reps: periods.week.total_reps },
  ];
  return (
    <>
      <div className="heading log-heading">
        <div><h1>{t('today')}</h1><time dateTime={today}>{today}</time></div>
        <div className="badges">
          <span className="badge">{t('streak', { count: periods.streak_days })}</span>
          <button className={`badge log-sync ${state}`} onClick={onSync} disabled={working}>
            <span className="status-dot" aria-hidden="true" />{t(state)}
          </button>
        </div>
      </div>
      {!home.exercises.length && <p>{t('pick')}</p>}
      {Boolean(cachedWithoutSetIds?.total_sets) && <small>{t('removalNeedsSession')}</small>}
      {home.exercises.map((exercise) => {
        const fallback = cachedWithoutSetIds?.per_exercise.find((item) => item.exercise_id === exercise.id);
        const exerciseSets = visibleSets.filter((set) => set.exercise_id === exercise.id);
        const latest = exerciseSets.at(-1);
        const lastAt = Math.max(fallback?.last_set_at ?? 0, latest?.logged_at ?? 0) || null;
        const delay = cooldown(lastAt, home.settings.gap_min, now);
        const ready = delay.progress === 100;
        const add = t('add', { count: exercise.default_reps });
        return (
          <article className={`card exercise log-exercise ${ready ? 'is-ready' : 'is-cooling'}`} key={exercise.id}>
            <div className="heading">
              <h2>{exercise.title}</h2>
              <small>{t('totals', {
                sets: (fallback?.sets ?? 0) + exerciseSets.length,
                reps: (fallback?.reps ?? 0) + exerciseSets.reduce((sum, set) => sum + set.reps, 0),
              })}</small>
            </div>
            <div className="log-actions">
              <button type="button" className="log-remove" disabled={!latest}
                aria-label={t('removeSet', { exercise: exercise.title })}
                onClick={() => { if (latest) onUndo(latest, totalSets === 1 && Boolean(home.sync.hevy_workout_id)); }}>
                <span aria-hidden="true">−</span>
              </button>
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
            </div>
            <div className="cooldown-line">
              <p className="cooldown">{delay.label}</p>
              {!ready && (
                <svg className="cooldown-track" viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true">
                  <rect width="100" height="4" />
                  <rect className="cooldown-fill" width={Math.max(1.35, delay.progress)} height="4" />
                </svg>
              )}
            </div>
          </article>
        );
      })}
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
