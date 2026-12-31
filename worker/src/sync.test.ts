import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from './db/test-db';
import { encryptToken } from './lib/crypto';
import { syncDay } from './sync';

const date = '2027-01-01';
const user = { id: 'local-id', is_private: 1 };
const tokenKey = btoa('k'.repeat(32));
const time = Date.parse('2027-01-01T08:00:00Z');
let db: ReturnType<typeof createTestDb>;
let env: Parameters<typeof syncDay>[0];
let hevy: ReturnType<typeof vi.fn>;

function logSet(id: string, at: number, reps = 2) {
  db.sql.prepare(`INSERT INTO gtg_sets
    (id,user_id,exercise_id,exercise_template_id,reps,logged_at,local_date,created_at)
    VALUES (?,?,'exercise','TPL',?,?,?,?)`).run(id, user.id, reps, at, date, time);
  db.sql.prepare(`INSERT INTO daily_workouts (user_id,local_date,revision,first_set_at,last_set_at)
    VALUES (?,?,1,?,?) ON CONFLICT(user_id,local_date)
    DO UPDATE SET revision=revision+1,last_set_at=excluded.last_set_at`).run(user.id, date, at, at);
}

function reply(payload: unknown, status = 200) {
  return Response.json(payload, { status });
}

beforeEach(async () => {
  db = createTestDb();
  env = { DB: db.db, HEVY_CLIENT_ID: 'client', HEVY_CLIENT_SECRET: 'secret', TOKEN_ENC_KEY: tokenKey };
  db.sql.prepare(`INSERT INTO users
    (id,hevy_user_id,access_token_enc,refresh_token_enc,access_expires_at,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?)`).run(
    user.id, 'hevy', await encryptToken('access', tokenKey), await encryptToken('refresh', tokenKey),
    Date.now() + 3600_000, time, time,
  );
  db.sql.prepare(`INSERT INTO gtg_exercises
    (id,user_id,exercise_template_id,title,default_reps) VALUES ('exercise',?,'TPL','Pull Up',2)`).run(user.id);
  hevy = vi.fn();
  vi.stubGlobal('fetch', hevy);
});

afterEach(() => {
  vi.unstubAllGlobals();
  db.sql.close();
});

describe('daily Hevy sync', () => {
  it('uses singular set and rep in the workout description for one set of one rep', async () => {
    logSet('one', time, 1);
    hevy.mockResolvedValueOnce(reply({ workouts: [] }))
      .mockResolvedValueOnce(reply({ id: 'stable' }, 201))
      .mockResolvedValueOnce(reply({}));

    expect(await syncDay(env, user, date)).toMatchObject({ state: 'synced' });
    const writes = hevy.mock.calls.filter(([, init]) => ['POST', 'PUT'].includes(init.method));
    expect(writes.map(([, init]) => JSON.parse(init.body).workout.description)).toEqual([
      'Grease the Groove · 1 set · 1 rep',
      'Grease the Groove · 1 set · 1 rep',
    ]);
  });

  it('creates once, then sends the full day to the same workout and skips an unchanged revision', async () => {
    logSet('one', time);
    hevy.mockResolvedValueOnce(reply({ workouts: [] }))
      .mockResolvedValueOnce(reply({ workout: { id: 'stable' } }, 201))
      .mockResolvedValueOnce(reply({}));
    expect(await syncDay(env, user, date)).toMatchObject({ state: 'synced', hevy_workout_id: 'stable' });
    logSet('two', time + 60_000);
    hevy.mockResolvedValueOnce(reply({}));
    expect(await syncDay(env, user, date)).toMatchObject({ state: 'synced', hevy_workout_id: 'stable' });
    expect(await syncDay(env, user, date)).toMatchObject({ state: 'synced' });
    expect(hevy.mock.calls.map(([url, init]) => [String(url), init.method])).toEqual([
      ['https://api.hevyapp.com/v1/workouts?page=1&pageSize=10', 'GET'],
      ['https://api.hevyapp.com/v1/workouts', 'POST'],
      ['https://api.hevyapp.com/v1/workouts/stable', 'PUT'],
      ['https://api.hevyapp.com/v1/workouts/stable', 'PUT'],
    ]);
    const { workout } = JSON.parse(hevy.mock.calls[3][1].body);
    expect(workout).toMatchObject({
      title: 'Daily GTG — 2027-01-01', is_private: true,
      description: 'Grease the Groove · 2 sets · 4 reps · avg gap 1m',
      start_time: '2027-01-01T08:00:00.000Z',
      end_time: '2027-01-01T08:01:00.000Z',
      exercises: [{ exercise_template_id: 'TPL', sets: Array(2).fill({ reps: 2, weight_kg: null, rpe: null, type: 'normal' }) }],
    });
  });

  it('reconciles by exact title after the POST response is lost', async () => {
    logSet('one', time);
    hevy.mockResolvedValueOnce(reply({ workouts: [] })).mockRejectedValueOnce(new Error('lost'));
    expect(await syncDay(env, user, date)).toMatchObject({ state: 'pending', last_error: 'network' });
    hevy.mockResolvedValueOnce(reply({ workouts: [{ id: 'recovered', title: `Daily GTG — ${date}` }] }))
      .mockResolvedValueOnce(reply({}));
    expect(await syncDay(env, user, date)).toMatchObject({ state: 'synced', hevy_workout_id: 'recovered', last_error: null });
    expect(hevy.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
  });

  it.each([404, 400])('recreates once if the saved workout is missing (%s)', async (code) => {
    logSet('one', time);
    db.sql.exec("UPDATE daily_workouts SET hevy_workout_id = 'deleted'");
    hevy.mockResolvedValueOnce(reply({ error: 'Workout not found' }, code))
      .mockResolvedValueOnce(reply({ workouts: [{ id: 'deleted', title: `Daily GTG — ${date}` }] }))
      .mockResolvedValueOnce(reply({ id: 'replacement' }, 201))
      .mockResolvedValueOnce(reply({}));
    expect(await syncDay(env, user, date)).toMatchObject({ state: 'synced', hevy_workout_id: 'replacement' });
    expect(hevy.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
  });

  it('never sends an empty workout when the final set is removed', async () => {
    logSet('one', time);
    db.sql.exec("UPDATE gtg_sets SET deleted = 1; UPDATE daily_workouts SET hevy_workout_id = 'existing'");
    expect(await syncDay(env, user, date)).toMatchObject({ state: 'synced', hevy_workout_id: 'existing' });
    expect(hevy).not.toHaveBeenCalled();
  });

  it('preserves a newer revision logged during the remote write', async () => {
    logSet('one', time);
    db.sql.exec("UPDATE daily_workouts SET hevy_workout_id = 'existing'");
    hevy.mockImplementationOnce(async () => {
      logSet('two', time + 60_000);
      return reply({});
    }).mockResolvedValueOnce(reply({}));
    expect(await syncDay(env, user, date)).toMatchObject({ state: 'pending' });
    expect(await syncDay(env, user, date)).toMatchObject({ state: 'synced' });
    expect(JSON.parse(hevy.mock.calls[0][1].body).workout.exercises[0].sets).toHaveLength(1);
    expect(JSON.parse(hevy.mock.calls[1][1].body).workout.exercises[0].sets).toHaveLength(2);
  });

  it('leaves a second sync pending while the first owns the lease', async () => {
    logSet('one', time);
    let finish!: () => void;
    let started!: () => void;
    const ready = new Promise<void>((resolve) => { started = resolve; });
    const release = new Promise<void>((resolve) => { finish = resolve; });
    hevy.mockImplementationOnce(async () => {
      started();
      await release;
      return reply({ workouts: [] });
    }).mockResolvedValueOnce(reply({ id: 'stable' }, 201)).mockResolvedValueOnce(reply({}));
    const current = syncDay(env, user, date);
    await ready;
    try {
      expect(await syncDay(env, user, date)).toMatchObject({ state: 'pending' });
      expect(hevy).toHaveBeenCalledTimes(1);
    } finally {
      finish();
    }
    expect(await current).toMatchObject({ state: 'synced' });
  });
});
