import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index";
import { createTestDb } from "../db/test-db";
import { sha256 } from "../lib/crypto";
import { localDate } from "../lib/gtg";
import type { Env } from "../lib/session";

vi.mock("../sync", () => ({
  syncDay: vi.fn(async () => ({
    state: "pending",
    hevy_workout_id: null,
    last_synced_at: null,
    last_error: null,
  })),
}));

import { syncDay } from "../sync";

const origin = "https://gtg.example";
const token = "x".repeat(43);
const auth = { Cookie: "gtg_session=" + token, Origin: origin, "Content-Type": "application/json" };
let store: ReturnType<typeof createTestDb>;
let env: Env;

beforeEach(async () => {
  store = createTestDb();
  env = {
    DB: store.db,
    ASSETS: {} as Fetcher,
    APP_BASE_URL: origin,
    HEVY_CLIENT_ID: "",
    HEVY_CLIENT_SECRET: "",
    TOKEN_ENC_KEY: "",
  };
  const now = Date.now();
  store.sql.prepare("INSERT INTO users (id, hevy_user_id, created_at, updated_at) VALUES ('u', 'h', ?, ?)").run(now, now);
  store.sql.prepare("INSERT INTO sessions VALUES (?, 'u', ?, ?)").run(await sha256(token), now + 60_000, now);
  store.sql.prepare("INSERT INTO gtg_exercises (id, user_id, exercise_template_id, title, default_reps) VALUES ('e', 'u', 'pull', 'Pull Up', 3)").run();
});
afterEach(() => {
  store.sql.close();
  vi.clearAllMocks();
});

function request(path: string, method = "GET", body?: unknown) {
  return app.request(origin + path, { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) }, env);
}

describe("GTG routes", () => {
  it("log retry is idempotent and Undo soft-deletes and syncs only the owned set", async () => {
    const item = { id: crypto.randomUUID(), exercise_id: "e", reps: 3, logged_at: Date.now() };
    for (let i = 0; i < 2; i += 1) {
      const response = await request("/api/sets", "POST", item);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ today: { total_sets: 1, total_reps: 3, last_set_id: item.id } });
    }
    expect(store.sql.prepare("SELECT revision FROM daily_workouts").get()).toMatchObject({ revision: 1 });
    expect(syncDay).toHaveBeenCalledWith(env, expect.objectContaining({ id: "u" }), localDate(item.logged_at, "UTC"));
    expect((await request("/api/sets", "POST", { ...item, reps: 4 })).status).toBe(409);
    expect((await request("/api/sets/another-users-set", "DELETE")).status).toBe(404);
    vi.mocked(syncDay).mockClear();
    const undo = await request("/api/sets/" + item.id, "DELETE");
    expect(await undo.json()).toMatchObject({ today: { total_sets: 0, last_set_id: null } });
    expect(store.sql.prepare("SELECT deleted FROM gtg_sets WHERE id = ?").get(item.id)).toMatchObject({ deleted: 1 });
    expect(store.sql.prepare("SELECT revision FROM daily_workouts").get()).toMatchObject({ revision: 2 });
    expect(syncDay).toHaveBeenCalledTimes(1);
    expect((await request("/api/sets", "POST", item)).status).toBe(200);
    expect(store.sql.prepare("SELECT deleted FROM gtg_sets WHERE id = ?").get(item.id)).toMatchObject({ deleted: 1 });
  });

  it("rejects more than three exercises and rejects an invalid timezone", async () => {
    expect((await request("/api/exercises", "PUT", { exercises: [1, 2, 3, 4] })).status).toBe(400);
    expect((await request("/api/settings", "PUT", { timezone: "Mars/Base", gap_min: 60, is_private: true })).status).toBe(400);
  });

  it("uses cached template titles, returns history, and syncs deferred sets", async () => {
    store.sql.prepare("INSERT INTO exercise_templates_cache VALUES ('h', ?, ?)").run(Date.now(), JSON.stringify([
      { id: "pull", title: "Pull Up" }, { id: "dip", title: "Dip" },
    ]));
    expect(await (await request("/api/templates?q=pu")).json()).toEqual([{ id: "pull", title: "Pull Up" }]);
    expect((await request("/api/exercises", "PUT", { exercises: [
      { exercise_template_id: "pull", title: "Rename", default_reps: 4 },
    ] })).status).toBe(400);
    const config = await request("/api/exercises", "PUT", { exercises: [
      { exercise_template_id: "pull", title: "Pull Up", default_reps: 4 },
    ] });
    expect(await config.json()).toMatchObject([{ id: "e", default_reps: 4 }]);
    const item = { id: crypto.randomUUID(), exercise_id: "e", reps: 4, logged_at: Date.now() };
    expect((await request("/api/sets?deferSync=1", "POST", item)).status).toBe(200);
    expect(syncDay).not.toHaveBeenCalled();
    expect(await (await request("/api/history?days=14")).json()).toMatchObject([{
      total_sets: 1, total_reps: 4, sync_state: "pending", per_exercise: [{ title: "Pull Up", sets: 1, reps: 4 }],
    }]);
    expect((await request("/api/sync", "POST", {})).status).toBe(200);
    expect(syncDay).toHaveBeenCalledTimes(1);
  });
});
