// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
    today: { local_date: date, total_sets: 0, total_reps: 0, per_exercise: [], last_set_id: null,
      last_set_at: null, avg_gap_min: null, spread_score: null },
    week: { days_trained: 0, total_sets: 0, total_reps: 0, avg_gap_min: null },
    streak_days: 0,
    sync: { state: 'synced', last_error: null },
  };
  submitted = [];
  failUpload = false;
  fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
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
      const last = submitted.at(-1);
      home.today = {
        ...home.today, total_sets: submitted.length, total_reps: submitted.length * 2,
        last_set_at: last?.logged_at ?? null, last_set_id: last?.id ?? null,
        per_exercise: last ? [{ exercise_id: 'pull', title: 'Pull Up', sets: submitted.length,
          reps: submitted.length * 2, last_set_at: last.logged_at }] : [],
      };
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
  vi.unstubAllGlobals();
});

describe('one-tap logging', () => {
  it('shows the optimistic set and countdown, then removes the set on Undo', async () => {
    render(<App />);
    const add = await screen.findByRole('button', { name: '+2 reps' });
    fireEvent.click(add);
    expect(screen.getAllByText('1 set · 2 reps').length).toBeGreaterThan(0);
    expect(screen.getByText('Next set in 60:00')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Undo last' }));
    expect(screen.getByRole('status').textContent).toBe('Set undone');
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
    fireEvent.click(screen.getByRole('button', { name: 'Undo last' }));
    await waitFor(() => expect(submitted).toHaveLength(0));
    const posts = fetchMock.mock.calls.filter(([path, init]) => path.startsWith('/api/sets') && init?.method === 'POST');
    expect(posts).toHaveLength(2);
    expect(posts[0][1]?.body).toBe(posts[1][1]?.body);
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
