import type { MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { sha256 } from "./crypto";

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  APP_BASE_URL: string;
  HEVY_CLIENT_ID: string;
  HEVY_CLIENT_SECRET: string;
  TOKEN_ENC_KEY: string;
}

export interface SessionUser {
  id: string;
  hevy_user_id: string;
  timezone: string;
  gap_min: number;
  is_private: number;
  username: string | null;
  profile_pic: string | null;
  reauth_required: number;
}

export interface AppEnv {
  Bindings: Env;
  Variables: { user: SessionUser; sessionHash: string };
}

export const sessionCookie = "gtg_session";
export const sessionDuration = 30 * 24 * 60 * 60;

export function cookieOptions(baseUrl: string) {
  const url = new URL(baseUrl);
  const local = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  return { httpOnly: true, secure: !local, sameSite: "Lax", path: "/" } as const;
}

export const requireSession: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = getCookie(c, sessionCookie);
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    return c.json({ error: "not_authenticated" }, 401);
  }

  const hash = await sha256(token);
  const user = await c.env.DB.prepare(
    `SELECT users.id, users.hevy_user_id, users.timezone, users.gap_min, users.is_private, users.username, users.profile_pic, users.reauth_required
     FROM sessions JOIN users ON users.id = sessions.user_id
     WHERE sessions.token_hash = ? AND sessions.expires_at > ?`,
  ).bind(hash, Date.now()).first<SessionUser>();
  if (!user) return c.json({ error: "not_authenticated" }, 401);
  c.set("user", user);
  c.set("sessionHash", hash);
  await next();
};

export const requireSameOriginJson: MiddlewareHandler<AppEnv> = async (c, next) => {
  const origin = c.req.header("Origin");
  const contentType = c.req.header("Content-Type")?.split(";")[0]?.trim().toLowerCase();
  if (origin !== new URL(c.env.APP_BASE_URL).origin || contentType !== "application/json") {
    return c.json({ error: "forbidden" }, 403);
  }
  await next();
};
