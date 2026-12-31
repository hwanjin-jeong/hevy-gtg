const minute = 60_000;

export function localDate(timestamp: number, timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(timestamp));
}

export function offsetDate(date: string, days: number): string {
  const value = new Date(date + 'T00:00:00Z');
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function cooldownRemaining(lastSetAt: number | null, gapMin: number, now: number): number {
  return lastSetAt === null ? 0 : Math.max(0, gapMin * minute - (now - lastSetAt));
}

function gaps(times: readonly number[]): number[] {
  const ordered = [...times].sort((a, b) => a - b);
  return ordered.slice(1).map((time, index) => (time - ordered[index]) / minute);
}

function mean(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0) / values.length;
}

export function avgGapMin(times: readonly number[]): number | null {
  return times.length < 2 ? null : Math.round(mean(gaps(times)) * 10) / 10;
}

export function spreadScore(times: readonly number[]): number | null {
  if (times.length < 3) return null;
  const intervals = gaps(times);
  const average = mean(intervals);
  if (average === 0) return 0;
  const deviation = Math.sqrt(mean(intervals.map((gap) => (gap - average) ** 2)));
  return Math.round(100 * Math.max(0, 1 - deviation / average));
}

export function streakDays(dates: ReadonlySet<string>, today: string): number {
  let day = dates.has(today) ? today : offsetDate(today, -1);
  let count = 0;
  while (dates.has(day)) {
    count++;
    day = offsetDate(day, -1);
  }
  return count;
}

interface SummarySet {
  local_date: string;
  logged_at: number;
  reps: number;
}

export function weekSummary(sets: readonly SummarySet[], today: string) {
  const start = offsetDate(today, -6);
  const byDay = new Map<string, number[]>();
  let totalSets = 0;
  let totalReps = 0;
  for (const set of sets) {
    if (set.local_date < start || set.local_date > today) continue;
    const times = byDay.get(set.local_date) ?? [];
    times.push(set.logged_at);
    byDay.set(set.local_date, times);
    totalSets++;
    totalReps += set.reps;
  }
  const intervals = [...byDay.values()].flatMap(gaps);
  return {
    days_trained: byDay.size,
    total_sets: totalSets,
    total_reps: totalReps,
    avg_gap_min: intervals.length ? Math.round(mean(intervals) * 10) / 10 : null,
  };
}
