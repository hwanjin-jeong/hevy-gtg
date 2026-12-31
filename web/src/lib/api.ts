export interface Exercise {
  id: string;
  exercise_template_id: string;
  title: string;
  default_reps: number;
}

export type ExerciseChoice = Omit<Exercise, 'id'>;

export interface Settings {
  timezone: string;
  gap_min: number;
  is_private: boolean;
}

export interface Sync {
  state: 'synced' | 'pending' | 'syncing' | 'error';
  last_error: string | null;
  hevy_workout_id?: string | null;
}

export interface Today {
  local_date: string;
  total_sets: number;
  total_reps: number;
  per_exercise: { exercise_id: string; title: string; sets: number; reps: number; last_set_at: number | null }[];
  logged_sets?: LoggedSet[];
  last_set_id: string | null;
  last_set_at: number | null;
  avg_gap_min: number | null;
  spread_score: number | null;
}

export interface Session {
  connected: boolean;
  user: { id: string; username: string | null; profile_pic: string | null };
  reauth_required: boolean;
  settings: Settings;
  exercises: Exercise[];
  today: Today;
  week: { days_trained: number; total_sets: number; total_reps: number; avg_gap_min: number | null };
  streak_days: number;
  sync: Sync;
}

export interface HistoryDay {
  local_date: string;
  total_sets: number;
  total_reps: number;
  avg_gap_min: number | null;
  synced: boolean;
}

export interface Template {
  id: string;
  title: string;
}

export interface LoggedSet {
  id: string;
  exercise_id: string;
  reps: number;
  logged_at: number;
}

export class ApiError extends Error {
  constructor(readonly status: number) {
    super('request_failed');
  }
}

async function request(path: string, method = 'GET', body?: unknown): Promise<Response> {
  const response = await fetch(path, {
    method,
    ...(method === 'GET' ? {} : {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    }),
  });
  if (!response.ok) throw new ApiError(response.status);
  return response;
}

export async function getSession(): Promise<Session | null> {
  try {
    return await (await request('/api/me')).json();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}

export async function logout(): Promise<void> {
  await request('/api/logout', 'POST');
}

export async function addSet(set: LoggedSet, deferSync: boolean): Promise<{ today: Today; sync: Sync }> {
  return (await request(deferSync ? '/api/sets?deferSync=1' : '/api/sets', 'POST', set)).json();
}

export async function deleteSet(id: string, deferSync: boolean): Promise<{ today: Today; sync: Sync }> {
  return (await request(`/api/sets/${encodeURIComponent(id)}${deferSync ? '?deferSync=1' : ''}`, 'DELETE')).json();
}

export async function syncNow(): Promise<void> {
  await request('/api/sync', 'POST');
}

export async function getHistory(): Promise<HistoryDay[]> {
  return (await request('/api/history?days=14')).json();
}

export async function getTemplates(query: string, signal: AbortSignal): Promise<Template[]> {
  const response = await fetch(`/api/templates?q=${encodeURIComponent(query)}`, { signal });
  if (!response.ok) throw new ApiError(response.status);
  return response.json();
}

export async function saveSetup(exercises: ExerciseChoice[], settings: Settings): Promise<void> {
  await request('/api/exercises', 'PUT', { exercises });
  await request('/api/settings', 'PUT', settings);
}
