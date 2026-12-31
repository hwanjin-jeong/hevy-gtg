import { Hono } from "hono";
import { deleteCookie } from "hono/cookie";
import { HevyApiError, HevyRateLimited, hevyFetch } from "../hevy/client";
import { avgGapMin, cooldownRemaining, localDate, offsetDate, spreadScore, streakDays, weekSummary } from "../lib/gtg";
import { type AppEnv, type Env, type SessionUser, cookieOptions, requireSameOriginJson, requireSession, sessionCookie } from "../lib/session";
import { syncDay } from "../sync";

interface Exercise {
  id: string;
  exercise_template_id: string;
  title: string;
  default_reps: number;
}
interface SetRow {
  id: string;
  exercise_id: string;
  title: string;
  local_date: string;
  logged_at: number;
  reps: number;
}
interface DailyRow {
  local_date: string;
  revision: number;
  synced_revision: number;
  hevy_workout_id: string | null;
  last_synced_at: number | null;
  last_error: string | null;
}
interface Template {
  id: string;
  title: string;
  primary_muscle_group?: string;
  equipment?: string;
}

export const api = new Hono<AppEnv>();
const write = [requireSameOriginJson, requireSession] as const;

const readBody = async (request: Request): Promise<Record<string, unknown>> => {
  const data: unknown = await request.json().catch(() => null);
  return data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : {};
};
const integerBetween = (value: unknown, low: number, high: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= low && value <= high;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

async function getExercises(db: D1Database, userId: string) {
  return (await db.prepare(
    "SELECT id, exercise_template_id, title, default_reps FROM gtg_exercises WHERE user_id = ? AND active = 1 ORDER BY sort_order",
  ).bind(userId).all<Exercise>()).results;
}
async function getSets(db: D1Database, userId: string, start: string, end: string) {
  return (await db.prepare(
    `SELECT s.id, s.exercise_id, e.title, s.local_date, s.logged_at, s.reps
     FROM gtg_sets s JOIN gtg_exercises e ON e.id = s.exercise_id
     WHERE s.user_id = ? AND s.deleted = 0 AND s.local_date BETWEEN ? AND ?
     ORDER BY s.logged_at, s.created_at, s.id`,
  ).bind(userId, start, end).all<SetRow>()).results;
}
function syncStatus(row: DailyRow | null | undefined) {
  const pending = row && row.revision > row.synced_revision;
  return {
    state: pending ? row.last_error ? "error" : "pending" : "synced",
    hevy_workout_id: row?.hevy_workout_id ?? null,
    last_synced_at: row?.last_synced_at ?? null,
    last_error: row?.last_error ?? null,
  };
}
function summarize(sets: SetRow[], exercises: Pick<Exercise, "id" | "title">[]) {
  const times = sets.map(set => set.logged_at);
  const per_exercise = exercises.map(({ id, title }) => {
    const matching = sets.filter(set => set.exercise_id === id);
    return {
      exercise_id: id,
      title,
      sets: matching.length,
      reps: matching.reduce((sum, set) => sum + set.reps, 0),
      last_set_at: matching.at(-1)?.logged_at ?? null,
    };
  });
  return { total_sets: sets.length, total_reps: sets.reduce((sum, set) => sum + set.reps, 0),
    avg_gap_min: avgGapMin(times), per_exercise };
}
function todaySummary(date: string, sets: SetRow[], exercises: Exercise[], gap: number) {
  const last = sets.at(-1);
  return {
    local_date: date,
    ...summarize(sets, exercises),
    logged_sets: sets.map(({ id, exercise_id, reps, logged_at }) => ({ id, exercise_id, reps, logged_at })),
    last_set_at: last?.logged_at ?? null,
    last_set_id: last?.id ?? null,
    spread_score: spreadScore(sets.map(set => set.logged_at)),
    cooldown_remaining_sec: last ? Math.ceil(cooldownRemaining(last.logged_at, gap, Date.now()) / 1000) : 0,
  };
}
async function currentToday(db: D1Database, user: SessionUser) {
  const date = localDate(Date.now(), user.timezone);
  const [sets, exercises] = await Promise.all([getSets(db, user.id, date, date), getExercises(db, user.id)]);
  return todaySummary(date, sets, exercises, user.gap_min);
}

api.get("/me", requireSession, async (c) => {
  const user = c.get("user");
  const { id, timezone, gap_min, is_private, username, profile_pic, reauth_required } = user;
  const db = c.env.DB;
  const date = localDate(Date.now(), timezone);
  const [sets, dates, exercises, daily] = await Promise.all([
    getSets(db, id, offsetDate(date, -6), date),
    db.prepare("SELECT DISTINCT local_date FROM gtg_sets WHERE user_id = ? AND deleted = 0 AND local_date <= ?")
      .bind(id, date).all<{ local_date: string }>(),
    getExercises(db, id),
    db.prepare("SELECT * FROM daily_workouts WHERE user_id = ? AND local_date = ?").bind(id, date).first<DailyRow>(),
  ]);
  return c.json({
    connected: true,
    user: { id, username, profile_pic },
    reauth_required: Boolean(reauth_required),
    settings: { timezone, gap_min, is_private: Boolean(is_private) },
    exercises,
    today: todaySummary(date, sets.filter(set => set.local_date === date), exercises, gap_min),
    week: weekSummary(sets, date),
    streak_days: streakDays(new Set(dates.results.map(row => row.local_date)), date),
    sync: syncStatus(daily),
  });
});

async function templates(env: Env, user: SessionUser): Promise<Template[]> {
  const cached = await env.DB.prepare("SELECT fetched_at, payload_json FROM exercise_templates_cache WHERE hevy_user_id = ?")
    .bind(user.hevy_user_id).first<{ fetched_at: number; payload_json: string }>();
  if (cached && Date.now() - cached.fetched_at < 86_400_000) return JSON.parse(cached.payload_json);
  const results: Template[] = [];
  let pages = 1;
  for (let page = 1; page <= pages; page += 1) {
    const response = await hevyFetch(env, user.id, `/v1/exercise_templates?page=${page}&pageSize=100`);
    const data = await response.json<{ page_count: number; exercise_templates: Template[] }>();
    if (!Number.isInteger(data.page_count) || !Array.isArray(data.exercise_templates)) {
      throw new HevyApiError(502, "hevy_templates_response");
    }
    pages = data.page_count;
    results.push(...data.exercise_templates.map(({ id, title, primary_muscle_group, equipment }) =>
      ({ id, title, primary_muscle_group, equipment })));
  }
  await env.DB.prepare(
    `INSERT INTO exercise_templates_cache (hevy_user_id, fetched_at, payload_json) VALUES (?, ?, ?)
     ON CONFLICT(hevy_user_id) DO UPDATE SET fetched_at = excluded.fetched_at, payload_json = excluded.payload_json`,
  ).bind(user.hevy_user_id, Date.now(), JSON.stringify(results)).run();
  return results;
}

api.get("/templates", requireSession, async (c) => {
  const query = c.req.query("q")?.trim().toLowerCase();
  const shortlist = ["pull up", "push up", "chin up", "dip", "squat", "sit up"];
  const all = await templates(c.env, c.get("user"));
  const filtered = query ? all.filter(item => item.title.toLowerCase().includes(query)) :
    shortlist.flatMap(title => all.find(item => item.title.toLowerCase() === title) ?? []);
  return c.json(filtered.slice(0, 20));
});

api.put("/exercises", ...write, async (c) => {
  const { exercises } = await readBody(c.req.raw);
  if (!Array.isArray(exercises) || exercises.length < 1 || exercises.length > 3) {
    return c.json({ error: "invalid_exercises" }, 400);
  }
  const user = c.get("user");
  const unique = new Set<string>();
  for (const item of exercises) {
    if (!item || typeof item.exercise_template_id !== "string" || !item.exercise_template_id ||
      typeof item.title !== "string" || !integerBetween(item.default_reps, 1, 100) || unique.has(item.exercise_template_id)) {
      return c.json({ error: "invalid_exercises" }, 400);
    }
    unique.add(item.exercise_template_id);
  }
  const catalog = new Map((await templates(c.env, user)).map(item => [item.id, item.title]));
  if (exercises.some(item => catalog.get(item.exercise_template_id) !== item.title)) {
    return c.json({ error: "invalid_exercises" }, 400);
  }
  const db = c.env.DB;
  await db.batch([
    db.prepare("UPDATE gtg_exercises SET active = 0 WHERE user_id = ?").bind(user.id),
    ...exercises.map(({ exercise_template_id, title, default_reps }, index) => db.prepare(
      `INSERT INTO gtg_exercises (id, user_id, exercise_template_id, title, default_reps, sort_order) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, exercise_template_id) DO UPDATE SET title = excluded.title, default_reps = excluded.default_reps,
       sort_order = excluded.sort_order, active = 1`,
    ).bind(crypto.randomUUID(), user.id, exercise_template_id, title, default_reps, index)),
  ]);
  return c.json(await getExercises(db, user.id));
});

api.put("/settings", ...write, async (c) => {
  const { timezone, gap_min, is_private } = await readBody(c.req.raw);
  if (typeof timezone !== "string" || !integerBetween(gap_min, 15, 240) || typeof is_private !== "boolean") {
    return c.json({ error: "invalid_settings" }, 400);
  }
  let date: string;
  try {
    // Offset identifiers are accepted by some Intl runtimes but are not IANA names.
    if (/^[+-]/.test(timezone)) throw new RangeError("invalid timezone");
    date = localDate(Date.now(), timezone);
  } catch {
    return c.json({ error: "invalid_timezone" }, 400);
  }
  const { id } = c.get("user");
  const db = c.env.DB;
  await db.batch([
    db.prepare(`UPDATE daily_workouts SET revision = revision + 1
      WHERE user_id = ? AND local_date = ? AND EXISTS (
        SELECT 1 FROM users WHERE id = ? AND (timezone <> ? OR is_private <> ?)
      )`).bind(id, date, id, timezone, Number(is_private)),
    db.prepare("UPDATE users SET timezone = ?, gap_min = ?, is_private = ?, updated_at = ? WHERE id = ?")
      .bind(timezone, gap_min, Number(is_private), Date.now(), id),
  ]);
  return c.json({ timezone, gap_min, is_private });
});

// In a D1 batch, changes() is scoped to the preceding set mutation on the same connection.
function markChangedDay(db: D1Database, userId: string, date: string) {
  return db.prepare(
    `INSERT INTO daily_workouts (user_id, local_date, revision, first_set_at, last_set_at)
     SELECT ?, ?, 1,
       (SELECT MIN(logged_at) FROM gtg_sets WHERE user_id = ? AND local_date = ? AND deleted = 0),
       (SELECT MAX(logged_at) FROM gtg_sets WHERE user_id = ? AND local_date = ? AND deleted = 0)
     WHERE changes() = 1
     ON CONFLICT(user_id, local_date) DO UPDATE SET revision = daily_workouts.revision + 1,
       first_set_at = excluded.first_set_at, last_set_at = excluded.last_set_at`,
  ).bind(userId, date, userId, date, userId, date);
}

api.post("/sets", ...write, async (c) => {
  const { id, exercise_id, reps, logged_at } = await readBody(c.req.raw);
  if (typeof id !== "string" || !uuid.test(id) || typeof exercise_id !== "string" ||
    !integerBetween(reps, 1, 500) || !integerBetween(logged_at, 0, Date.now() + 300_000)) {
    return c.json({ error: "invalid_set" }, 400);
  }
  const user = c.get("user");
  const db = c.env.DB;
  const date = localDate(logged_at, user.timezone);
  const exercise = await db.prepare("SELECT exercise_template_id FROM gtg_exercises WHERE id = ? AND user_id = ?")
    .bind(exercise_id, user.id).first<{ exercise_template_id: string }>();
  if (!exercise) return c.json({ error: "exercise_not_found" }, 404);
  await db.batch([
    db.prepare(`INSERT INTO gtg_sets (id, user_id, exercise_id, exercise_template_id, reps, logged_at, local_date, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`)
      .bind(id, user.id, exercise_id, exercise.exercise_template_id, reps, logged_at, date, Date.now()),
    markChangedDay(db, user.id, date),
  ]);
  const stored = await db.prepare("SELECT local_date, exercise_id, reps, logged_at FROM gtg_sets WHERE id = ? AND user_id = ?")
    .bind(id, user.id).first<{ local_date: string; exercise_id: string; reps: number; logged_at: number }>();
  if (!stored || stored.exercise_id !== exercise_id || stored.reps !== reps || stored.logged_at !== logged_at) {
    return c.json({ error: "set_id_conflict" }, 409);
  }
  const defer = c.req.query("deferSync") === "1" && stored.local_date >= offsetDate(localDate(Date.now(), user.timezone), -13) &&
    stored.local_date <= localDate(Date.now(), user.timezone);
  const sync = defer ? syncStatus(await db.prepare("SELECT * FROM daily_workouts WHERE user_id = ? AND local_date = ?")
    .bind(user.id, stored.local_date).first<DailyRow>()) : await syncDay(c.env, user, stored.local_date);
  return c.json({ today: await currentToday(db, user), sync });
});

api.delete("/sets/:id", ...write, async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const db = c.env.DB;
  const row = await db.prepare("SELECT local_date FROM gtg_sets WHERE id = ? AND user_id = ?").bind(id, user.id)
    .first<{ local_date: string }>();
  if (!row) return c.json({ error: "set_not_found" }, 404);
  await db.batch([
    db.prepare("UPDATE gtg_sets SET deleted = 1 WHERE id = ? AND user_id = ? AND deleted = 0").bind(id, user.id),
    markChangedDay(db, user.id, row.local_date),
  ]);
  const sync = await syncDay(c.env, user, row.local_date);
  return c.json({ today: await currentToday(db, user), sync });
});

api.post("/sync", ...write, async (c) => {
  const user = c.get("user");
  const today = localDate(Date.now(), user.timezone);
  const { results } = await c.env.DB.prepare(
    `SELECT local_date FROM daily_workouts WHERE user_id = ? AND local_date BETWEEN ? AND ?
     AND revision > synced_revision ORDER BY local_date DESC`,
  ).bind(user.id, offsetDate(today, -13), today).all<{ local_date: string }>();
  const days = [];
  for (const { local_date } of results) days.push({ local_date, ...await syncDay(c.env, user, local_date) });
  return c.json({ days });
});

api.get("/history", requireSession, async (c) => {
  const user = c.get("user");
  const today = localDate(Date.now(), user.timezone);
  const count = Number(c.req.query("days") ?? "14");
  if (!integerBetween(count, 1, 14)) return c.json({ error: "invalid_days" }, 400);
  const start = offsetDate(today, 1 - count);
  const db = c.env.DB;
  const [sets, daily] = await Promise.all([
    getSets(db, user.id, start, today),
    db.prepare("SELECT * FROM daily_workouts WHERE user_id = ? AND local_date BETWEEN ? AND ?")
      .bind(user.id, start, today).all<DailyRow>(),
  ]);
  const days = [...new Set(sets.map(set => set.local_date))].sort().reverse();
  return c.json(days.map(local_date => {
    const day = sets.filter(set => set.local_date === local_date);
    const exercises = Array.from(new Map(day.map(set => [set.exercise_id, { id: set.exercise_id, title: set.title }])).values());
    const summary = summarize(day, exercises);
    const state = syncStatus(daily.results.find(row => row.local_date === local_date)).state;
    return { local_date, ...summary, per_exercise: summary.per_exercise.map(({ title, sets, reps }) => ({ title, sets, reps })),
      synced: state === "synced", sync_state: state };
  }));
});

api.post("/logout", ...write, async (c) => {
  await c.env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(c.get("sessionHash")).run();
  deleteCookie(c, sessionCookie, cookieOptions(c.env.APP_BASE_URL));
  return c.body(null, 204);
});

api.onError((error, c) => {
  if (!(error instanceof HevyApiError)) return c.json({ error: "internal_error" }, 500);
  if (error instanceof HevyRateLimited && error.retryAfter) c.header("Retry-After", error.retryAfter);
  const status = error.status === 401 || error.status === 409 || error.status === 429 ? error.status : 502;
  return c.json({ error: error.code }, status);
});
