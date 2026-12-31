import { hevyFetch, HevyApiError, type TokenEnv } from './hevy/client';
import { avgGapMin } from './lib/gtg';

interface Day {
  hevy_workout_id: string | null;
  revision: number;
  synced_revision: number;
  last_synced_at: number | null;
  last_error: string | null;
  is_private: number;
}

interface SetRow {
  exercise_template_id: string;
  reps: number;
  logged_at: number;
}

export interface SyncResult {
  state: 'pending' | 'synced' | 'error';
  hevy_workout_id: string | null;
  last_synced_at: number | null;
  last_error: string | null;
}

const recentWorkouts = '/v1/workouts?page=1&pageSize=10';

function status(state: SyncResult['state'], day?: Day | null): SyncResult {
  return {
    state,
    hevy_workout_id: day?.hevy_workout_id ?? null,
    last_synced_at: day?.last_synced_at ?? null,
    last_error: day?.last_error ?? null,
  };
}

function workoutSnapshot(localDate: string, rows: SetRow[], isPrivate: boolean) {
  const exercises = new Map<string, Array<{ type: 'normal'; reps: number; weight_kg: null; rpe: null }>>();
  let reps = 0;
  for (const row of rows) {
    const sets = exercises.get(row.exercise_template_id) ?? [];
    sets.push({ type: 'normal', reps: row.reps, weight_kg: null, rpe: null });
    exercises.set(row.exercise_template_id, sets);
    reps += row.reps;
  }
  const gap = avgGapMin(rows.map((row) => row.logged_at));
  return {
    title: `Daily GTG — ${localDate}`,
    description: `Grease the Groove · ${rows.length} ${rows.length === 1 ? 'set' : 'sets'} · ${reps} ${reps === 1 ? 'rep' : 'reps'}${gap == null ? '' : ` · avg gap ${gap}m`}`,
    start_time: new Date(rows[0].logged_at).toISOString(),
    end_time: new Date(rows[rows.length - 1].logged_at).toISOString(),
    is_private: isPrivate,
    exercises: Array.from(exercises, ([exercise_template_id, sets]) => ({
      exercise_template_id, superset_id: null, notes: null, sets,
    })),
  };
}

function errorCode(error: unknown): string {
  if (error instanceof HevyApiError) {
    if (error.code === 'network') return 'network';
    if (error.status >= 500) return 'hevy_5xx';
    return `hevy_${error.status}`;
  }
  return 'network';
}

export async function syncDay(env: TokenEnv, user: { id: string; is_private: number | boolean }, localDate: string): Promise<SyncResult> {
  const { DB } = env;
  const userId = user.id;
  const now = Date.now();
  let lease = now + 20_000;
  const lock = await DB.prepare(
    `INSERT INTO sync_locks (user_id, lock_until) VALUES (?, ?)
     ON CONFLICT(user_id) DO UPDATE SET lock_until = excluded.lock_until WHERE lock_until <= ?`,
  ).bind(userId, lease, now).run();

  const readDay = () => DB.prepare(
    `SELECT daily_workouts.*, users.is_private FROM daily_workouts
     JOIN users ON users.id = daily_workouts.user_id WHERE user_id = ? AND local_date = ?`,
  ).bind(userId, localDate).first<Day>();
  if (lock.meta.changes !== 1) return status('pending', await readDay());

  const writeDay = (assignments: string, ...values: (string | number | null)[]) => DB.prepare(
    `UPDATE daily_workouts SET ${assignments} WHERE user_id = ? AND local_date = ?
     AND EXISTS (SELECT 1 FROM sync_locks WHERE user_id = ? AND lock_until = ? AND lock_until > ?)`,
  ).bind(...values, userId, localDate, userId, lease, Date.now()).run();

  async function request(path: string, method: 'GET' | 'POST' | 'PUT', body?: string) {
    const time = Date.now();
    const renewed = Math.max(lease + 1, time + 20_000);
    const result = await DB.prepare(
      'UPDATE sync_locks SET lock_until = ? WHERE user_id = ? AND lock_until = ? AND lock_until > ?',
    ).bind(renewed, userId, lease, time).run();
    if (result.meta.changes !== 1) throw new Error('sync_lease_expired');
    lease = renewed;
    const deadline = lease - Date.now() - 1_000;
    if (deadline <= 0) throw new Error('sync_lease_expired');
    return hevyFetch(env, userId, path, {
      method,
      signal: AbortSignal.timeout(Math.min(8_000, deadline)),
      ...(body === undefined ? {} : { body, headers: { 'Content-Type': 'application/json' } }),
    });
  }

  try {
    const day = await readDay();
    if (!day || day.synced_revision >= day.revision) return status('synced', day);
    const { results: rows } = await DB.prepare(
      `SELECT gtg_sets.exercise_template_id, gtg_sets.reps, gtg_sets.logged_at FROM gtg_sets
       JOIN gtg_exercises ON gtg_exercises.id = gtg_sets.exercise_id
       WHERE gtg_sets.user_id = ? AND gtg_sets.local_date = ? AND gtg_sets.deleted = 0
       ORDER BY gtg_sets.logged_at, gtg_exercises.sort_order, gtg_sets.id`,
    ).bind(userId, localDate).all<SetRow>();

    if (rows.length) {
      const workout = workoutSnapshot(localDate, rows, Boolean(day.is_private));
      const payload = JSON.stringify({ workout });

      async function reconcile(missingId?: string) {
        const response = await request(recentWorkouts, 'GET');
        const { workouts } = await response.json<{ workouts: { id: string; title: string }[] }>();
        let id = workouts.find((candidate) => candidate.title === workout.title && candidate.id !== missingId)?.id;
        if (!id) {
          const created = await request('/v1/workouts', 'POST', payload);
          const result = await created.json<{ id?: string; workout?: { id: string } }>();
          id = result.id ?? result.workout?.id;
        }
        if (typeof id !== 'string' || !id) throw new Error('missing_workout_id');
        const persisted = await writeDay('hevy_workout_id = ?', id);
        if (persisted.meta.changes !== 1) throw new Error('sync_lease_expired');
        return id;
      }

      const id = day.hevy_workout_id ?? await reconcile();
      const put = (workoutId: string) => request(`/v1/workouts/${encodeURIComponent(workoutId)}`, 'PUT', payload);
      try {
        await put(id);
      } catch (error) {
        if (!(error instanceof HevyApiError) || (error.status !== 404 && error.code !== 'hevy_workout_not_found')) throw error;
        await writeDay('hevy_workout_id = NULL');
        await put(await reconcile(id));
      }
    }
    // Hevy has no delete-workout endpoint. Leave an existing workout intact after the final local Undo.
    await writeDay('synced_revision = ?, last_synced_at = ?, last_error = NULL', day.revision, Date.now());
    const updated = await readDay();
    return status(updated && updated.synced_revision < updated.revision ? 'pending' : 'synced', updated);
  } catch (error) {
    await writeDay('last_error = ?', errorCode(error));
    return status('pending', await readDay());
  } finally {
    await DB.prepare('DELETE FROM sync_locks WHERE user_id = ? AND lock_until = ?').bind(userId, lease).run();
  }
}
