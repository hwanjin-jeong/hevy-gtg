// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import type { LoggedSet, Session } from './lib/api';

const account = 'user-1';
let home: Session;
let submitted: LoggedSet[];
let failUpload: boolean;
let fetchMock: ReturnType<typeof vi.fn<(path: string, init?: RequestInit) => Promise<Response>>>;

function response(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status });
}

function updateSummaries() {
  const latest = submitted.at(-1);
  const totals = { total_sets: submitted.length, total_reps: submitted.reduce((sum, set) => sum + set.reps, 0) };
  home.today = {
    ...home.today, ...totals, logged_sets: [...submitted], last_set_at: latest?.logged_at ?? null,
    last_set_id: latest?.id ?? null,
    per_exercise: home.exercises.map((exercise) => {
      const sets = submitted.filter((set) => set.exercise_id === exercise.id);
      return { exercise_id: exercise.id, title: exercise.title, sets: sets.length,
        reps: sets.reduce((sum, set) => sum + set.reps, 0), last_set_at: sets.at(-1)?.logged_at ?? null };
    }),
  };
  home.week = { ...home.week, ...totals, days_trained: Number(Boolean(latest)) };
  home.streak_days = Number(Boolean(latest));
}

function addPushExercise() {
  home.exercises.push({ id: 'push', exercise_template_id: 'hevy-push', title: 'Push Up', default_reps: 3 });
}

function exerciseCard(name: string) {
  return within(screen.getByRole('heading', { name }).closest('article')!);
}

function removeButton(name: string) {
  return screen.getByRole<HTMLButtonElement>('button', { name: `Remove last ${name} set` });
}

beforeEach(() => {
  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(Date.now());
  home = {
    user: { id: account, username: 'athlete', profile_pic: null },
    connected: true,
    reauth_required: false,
    settings: { timezone: 'UTC', is_private: true, gap_min: 60 },
    exercises: [{ id: 'pull', exercise_template_id: 'hevy-pull', title: 'Pull Up', default_reps: 2 }],
    today: { local_date: date, total_sets: 0, total_reps: 0, per_exercise: [], logged_sets: [], last_set_id: null,
      last_set_at: null, avg_gap_min: null, spread_score: null },
    week: { days_trained: 0, total_sets: 0, total_reps: 0, avg_gap_min: null },
    streak_days: 0,
    sync: { state: 'synced', last_error: null },
  };
  submitted = [];
  failUpload = false;
  fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    if (!navigator.onLine) throw new TypeError('offline');
    if (path === '/api/me') return response(home);
    if (path === '/api/sync') return response({ days: [] });
    if (path.startsWith('/api/templates')) return response([]);
    if (path.startsWith('/api/sets')) {
      if (init?.method === 'POST') {
        if (failUpload) throw new TypeError('offline');
        const set = JSON.parse(String(init.body)) as LoggedSet;
        if (!submitted.some((item) => item.id === set.id)) submitted.push(set);
      } else {
        submitted = submitted.filter((set) => !path.endsWith(set.id));
      }
      updateSummaries();
      return response({ today: home.today, sync: home.sync });
    }
    throw new Error(path);
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('one-tap logging', () => {
  it('shows the optimistic set and countdown, then removes it from its exercise', async () => {
    render(<App />);
    const add = await screen.findByRole('button', { name: '+2 reps' });
    expect(removeButton('Pull Up').disabled).toBe(true);
    fireEvent.click(add);
    expect(screen.getAllByText('1 set · 2 reps').length).toBeGreaterThan(0);
    expect(screen.getByText('Next set in 60:00')).toBeTruthy();
    fireEvent.click(removeButton('Pull Up'));
    expect(screen.getByRole('status').textContent).toBe('Set removed');
    expect(removeButton('Pull Up').disabled).toBe(true);
    expect(screen.getByText('0-day streak')).toBeTruthy();
    expect(screen.getByText('0 days')).toBeTruthy();
    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(true));
    expect(submitted).toHaveLength(0);
  });

  it('keeps a failed upload queued and retries it on reconnect', async () => {
    failUpload = true;
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '+2 reps' }));
    const pending = screen.getByRole('button', { name: 'Pending' });
    fireEvent.click(pending);
    await waitFor(() => expect(fetchMock.mock.calls.some(([path]) => path.startsWith('/api/sets'))).toBe(true));
    await screen.findByRole('button', { name: 'Pending' });
    expect(JSON.parse(localStorage.getItem('hevy-gtg:changes:user-1') ?? '[]')).toHaveLength(1);
    failUpload = false;
    act(() => window.dispatchEvent(new Event('online')));
    await waitFor(() => expect(submitted).toHaveLength(1));
    await screen.findByRole('button', { name: 'Synced' });
    expect(JSON.parse(localStorage.getItem('hevy-gtg:changes:user-1') ?? '[]')).toHaveLength(0);
  });

  it('replays an ambiguously committed set before undoing it', async () => {
    const normalFetch = fetchMock.getMockImplementation()!;
    let responseLost = false;
    fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const result = await normalFetch(path, init);
      if (!responseLost && path.startsWith('/api/sets') && init?.method === 'POST') {
        responseLost = true;
        throw new TypeError('response lost');
      }
      return result;
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '+2 reps' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pending' }));
    await waitFor(() => expect(submitted).toHaveLength(1));
    await screen.findByRole('button', { name: 'Pending' });
    fireEvent.click(removeButton('Pull Up'));
    await waitFor(() => expect(submitted).toHaveLength(0));
    const posts = fetchMock.mock.calls.filter(([path, init]) => path.startsWith('/api/sets') && init?.method === 'POST');
    expect(posts).toHaveLength(2);
    expect(posts[0][1]?.body).toBe(posts[1][1]?.body);
  });

  it('removes only the most recent Pull Up when the newest set overall is Push Up', async () => {
    addPushExercise();
    const noon = Date.parse(`${home.today.local_date}T12:00:00Z`);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(noon - 75 * 60_000);
    render(<App />);
    const pull = await screen.findByRole('button', { name: '+2 reps' });
    const push = screen.getByRole('button', { name: '+3 reps' });
    fireEvent.click(pull);
    clock.mockReturnValue(noon - 10 * 60_000);
    fireEvent.click(pull);
    clock.mockReturnValue(noon);
    fireEvent.click(push);
    fireEvent.click(screen.getByRole('button', { name: 'Pending' }));
    await screen.findByRole('button', { name: 'Synced' });
    const [firstPull, lastPull, newestPush] = submitted;
    expect(submitted.map((set) => set.exercise_id)).toEqual(['pull', 'pull', 'push']);
    await waitFor(() => expect(exerciseCard('Pull Up').getByText('Next set in 50:00')).toBeTruthy(), { timeout: 2000 });

    fireEvent.click(removeButton('Pull Up'));
    expect(exerciseCard('Pull Up').getByText('1 set · 2 reps')).toBeTruthy();
    expect(exerciseCard('Pull Up').getByText(/^Ready/)).toBeTruthy();
    expect(exerciseCard('Push Up').getByText('1 set · 3 reps')).toBeTruthy();
    expect(exerciseCard('Push Up').getByText(/^Next set in/)).toBeTruthy();
    await waitFor(() => expect(submitted).toEqual([firstPull, newestPush]));
    await screen.findByRole('button', { name: 'Synced' });
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE').map(([path]) => path))
      .toEqual([`/api/sets/${lastPull.id}`]);
    expect(screen.getByText('1-day streak')).toBeTruthy();
    expect(within(screen.getByRole('heading', { name: 'Last 7 days' }).closest('section')!).getByText('5')).toBeTruthy();
  });

  it('keeps an offline exercise removal across reload and deletes that set once on reconnect', async () => {
    addPushExercise();
    const noon = Date.parse(`${home.today.local_date}T12:00:00Z`);
    vi.spyOn(Date, 'now').mockReturnValue(noon);
    submitted = [
      { id: 'pull-previous', exercise_id: 'pull', reps: 2, logged_at: noon - 3000 },
      { id: 'pull-latest', exercise_id: 'pull', reps: 4, logged_at: noon - 2000 },
      { id: 'push-latest', exercise_id: 'push', reps: 3, logged_at: noon - 1000 },
    ];
    updateSummaries();
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const first = render(<App />);
    await screen.findByText('2 sets · 6 reps');
    online.mockReturnValue(false);
    act(() => window.dispatchEvent(new Event('offline')));
    fireEvent.click(removeButton('Pull Up'));
    expect(exerciseCard('Pull Up').getByText('1 set · 2 reps')).toBeTruthy();
    expect(submitted).toHaveLength(3);
    first.unmount();

    render(<App />);
    await screen.findByRole('button', { name: 'Offline' });
    expect(exerciseCard('Pull Up').getByText('1 set · 2 reps')).toBeTruthy();
    expect(exerciseCard('Push Up').getByText('1 set · 3 reps')).toBeTruthy();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(0);
    online.mockReturnValue(true);
    act(() => window.dispatchEvent(new Event('online')));
    await screen.findByRole('button', { name: 'Synced' });
    expect(submitted.map((set) => set.id)).toEqual(['pull-previous', 'push-latest']);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE').map(([path]) => path))
      .toEqual(['/api/sets/pull-latest']);
  });

  it('explains why Hevy keeps the workout when its last synced set is removed', async () => {
    submitted = [{ id: 'only-set', exercise_id: 'pull', reps: 2, logged_at: Date.now() }];
    updateSummaries();
    home.sync.hevy_workout_id = 'hevy-existing-workout';
    render(<App />);
    await screen.findByText('1 set · 2 reps');
    fireEvent.click(removeButton('Pull Up'));
    expect(screen.getByRole('status').textContent).toBe('Last set removed. The workout stays in Hevy.');
    expect(screen.getByText('0-day streak')).toBeTruthy();
    expect(screen.getByText('0 days')).toBeTruthy();
    await waitFor(() => expect(submitted).toHaveLength(0));
    await screen.findByRole('button', { name: 'Synced' });
  });

  it('manually synchronizes from Setup', async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Setup' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/sync', expect.objectContaining({ method: 'POST' })));
  });

  it('preserves another account’s queue when authentication changes', async () => {
    localStorage.setItem('hevy-gtg:changes:user-1', JSON.stringify([{
      kind: 'add', set: { id: 'queued', exercise_id: 'pull', reps: 2, logged_at: Date.now() },
    }]));
    const initial = structuredClone(home);
    home.user = { ...home.user, id: 'user-2' };
    fetchMock.mockResolvedValueOnce(response(initial));
    render(<App />);
    await screen.findByRole('button', { name: 'Synced' });
    expect(fetchMock.mock.calls.some(([path]) => path.startsWith('/api/sets'))).toBe(false);
    expect(JSON.parse(localStorage.getItem('hevy-gtg:changes:user-1') ?? '[]')).toHaveLength(1);
  });
});
