import { describe, expect, it } from 'vitest';
import { avgGapMin, cooldownRemaining, localDate, spreadScore, streakDays, weekSummary } from './gtg';

const min = 60_000;

describe('GTG metrics', () => {
  it('assigns sets to the selected local day at midnight', () => {
    const before = Date.parse('2026-12-31T14:59:00Z');
    const after = before + min;
    expect(localDate(before, 'Asia/Seoul')).toBe('2026-12-31');
    expect(localDate(after, 'Asia/Seoul')).toBe('2027-01-01');
    expect(localDate(after, 'UTC')).toBe('2026-12-31');
  });

  it('counts down and clamps the cooldown', () => {
    expect(cooldownRemaining(0, 60, 12 * min)).toBe(48 * min);
    expect(cooldownRemaining(0, 60, 61 * min)).toBe(0);
    expect(cooldownRemaining(null, 60, 0)).toBe(0);
  });

  it('measures gaps and spacing in chronological order', () => {
    expect(avgGapMin([10 * min, 0, 7 * min])).toBe(5);
    expect(avgGapMin([0])).toBeNull();
    expect(spreadScore([0, 10 * min, 20 * min])).toBe(100);
    expect(spreadScore([0, min, 20 * min])).toBe(10);
    expect(spreadScore([0, 0, 0])).toBe(0);
    expect(spreadScore([0, min])).toBeNull();
  });

  it('continues a streak from yesterday when today is empty', () => {
    expect(streakDays(new Set(['2027-01-01', '2026-12-31']), '2027-01-02')).toBe(2);
    expect(streakDays(new Set(['2026-12-31']), '2027-01-02')).toBe(0);
  });

  it('aggregates the last seven local days without overnight gaps', () => {
    expect(weekSummary([
      { local_date: '2026-12-31', logged_at: 0, reps: 100 },
      { local_date: '2027-01-01', logged_at: min, reps: 2 },
      { local_date: '2027-01-01', logged_at: 11 * min, reps: 3 },
      { local_date: '2027-01-07', logged_at: 6000 * min, reps: 4 },
    ], '2027-01-07')).toEqual({ days_trained: 2, total_sets: 3, total_reps: 9, avg_gap_min: 10 });
  });
});
