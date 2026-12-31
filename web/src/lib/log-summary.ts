import type { Session, Sync, Today } from './api';

export function updateDayTotals(session: Session, baseline: Today | undefined, sets: number, reps: number) {
  const dayDelta = Number(sets > 0) - Number((baseline?.total_sets ?? 0) > 0);
  return {
    week: {
      ...session.week,
      days_trained: Math.max(0, session.week.days_trained + dayDelta),
      total_sets: Math.max(0, session.week.total_sets + sets - (baseline?.total_sets ?? 0)),
      total_reps: Math.max(0, session.week.total_reps + reps - (baseline?.total_reps ?? 0)),
    },
    streak_days: Math.max(0, session.streak_days + dayDelta),
  };
}

export function withUpdatedToday(session: Session, today: Today, sync?: Sync): Session {
  const sameDate = session.today.local_date === today.local_date;
  return {
    ...session,
    ...(sameDate ? updateDayTotals(session, session.today, today.total_sets, today.total_reps) : {}),
    today,
    sync: sync && sameDate ? { ...session.sync, ...sync } : session.sync,
  };
}
