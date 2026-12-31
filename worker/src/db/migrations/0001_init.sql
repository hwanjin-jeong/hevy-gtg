CREATE TABLE users (
  id TEXT PRIMARY KEY,
  hevy_user_id TEXT NOT NULL UNIQUE,
  username TEXT,
  profile_pic TEXT,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  is_private INTEGER NOT NULL DEFAULT 1,
  gap_min INTEGER NOT NULL DEFAULT 60,
  access_token_enc TEXT,
  access_expires_at INTEGER,
  refresh_token_enc TEXT,
  token_version INTEGER NOT NULL DEFAULT 0,
  reauth_required INTEGER NOT NULL DEFAULT 0,
  refresh_lock_until INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE gtg_exercises (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exercise_template_id TEXT NOT NULL,
  title TEXT NOT NULL,
  default_reps INTEGER NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  UNIQUE(user_id, exercise_template_id)
);

CREATE TABLE gtg_sets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exercise_id TEXT NOT NULL REFERENCES gtg_exercises(id),
  exercise_template_id TEXT NOT NULL,
  reps INTEGER NOT NULL CHECK (reps > 0),
  logged_at INTEGER NOT NULL,
  local_date TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX gtg_sets_live_by_day ON gtg_sets(user_id, local_date) WHERE deleted = 0;

CREATE TABLE daily_workouts (
  user_id TEXT NOT NULL,
  local_date TEXT NOT NULL,
  hevy_workout_id TEXT,
  revision INTEGER NOT NULL DEFAULT 0,
  synced_revision INTEGER NOT NULL DEFAULT 0,
  first_set_at INTEGER,
  last_set_at INTEGER,
  last_synced_at INTEGER,
  last_error TEXT,
  PRIMARY KEY (user_id, local_date)
);

CREATE TABLE sync_locks (
  user_id TEXT PRIMARY KEY,
  lock_until INTEGER NOT NULL
);

CREATE TABLE exercise_templates_cache (
  hevy_user_id TEXT PRIMARY KEY,
  fetched_at INTEGER NOT NULL,
  payload_json TEXT NOT NULL
);
