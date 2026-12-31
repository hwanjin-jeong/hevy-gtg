import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index";
import { createTestDb } from "../db/test-db";
import { sha256 } from "../lib/crypto";
import type { Env } from "../lib/session";

const userTokens = {
  access_token: "plain-access",
  refresh_token: "plain-refresh",
  token_type: "Bearer",
  expires_in: 3600,
  user_id: "hevy-user",
  username: "janedoe",
  profile_pic: null,
};
const origin = "https://gtg.example";
let sql: DatabaseSync;
let env: Env;

function request(path: string, init?: RequestInit) {
  return app.request(new Request(origin + path, init), undefined, env);
}

async function start() {
  const response = await request("/oauth/start");
  expect(response.status).toBe(302);
  const url = new URL(response.headers.get("location")!);
  const cookie = response.headers.get("set-cookie")!;
  const state = url.searchParams.get("state")!;
  expect(url.origin + url.pathname).toBe("https://hevy.com/oauth/authorize");
  expect(url.searchParams.get("redirect_uri")).toBe(origin + "/oauth/callback");
  expect(cookie).toContain("Max-Age=600");
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("Secure");
  expect(cookie).toContain("SameSite=Lax");
  expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
  return { state, cookie: cookie.split(";")[0]! };
}

beforeEach(() => {
  const testDb = createTestDb();
  sql = testDb.sql;
  env = {
    APP_BASE_URL: origin,
    HEVY_CLIENT_ID: "hevy-client",
    HEVY_CLIENT_SECRET: "hevy-secret",
    TOKEN_ENC_KEY: btoa("g".repeat(32)),
    ASSETS: { fetch: async () => new Response("<html></html>", {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    }) } as unknown as Fetcher,
    DB: testDb.db,
  };
});

afterEach(() => {
  sql.close();
  vi.unstubAllGlobals();
});

describe("Hevy OAuth and sessions", () => {
  it("clears the state and skips token exchange on invalid state or authorization denial", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { state, cookie } = await start();
    for (const path of ["/oauth/callback?code=abc", "/oauth/callback?code=abc&state=wrong"]) {
      const response = await request(path, { headers: { Cookie: cookie } });
      expect(response.status).toBe(400);
      expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
    }
    const missingCookie = await request("/oauth/callback?code=abc&state=" + state);
    expect(missingCookie.status).toBe(400);

    const denial = await request("/oauth/callback?error=access_denied", { headers: { Cookie: cookie } });
    expect(denial.status).toBe(302);
    expect(denial.headers.get("location")).toBe("/?error=denied");
    expect(denial.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("persists encrypted OAuth credentials and uses a hashed session for me and logout", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => Response.json(userTokens));
    vi.stubGlobal("fetch", fetchMock);
    const { state, cookie } = await start();
    const callback = await request("/oauth/callback?code=provider-code&state=" + state, {
      headers: { Cookie: cookie },
    });

    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe("/");
    expect(callback.headers.get("referrer-policy")).toBe("no-referrer");
    expect(callback.headers.get("cache-control")).toBe("no-store");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://hevy.com/api/token");
    expect(Object.fromEntries(new URLSearchParams(String(init.body)))).toEqual({
      grant_type: "authorization_code",
      code: "provider-code",
      client_id: "hevy-client",
      client_secret: "hevy-secret",
    });
    const user = sql.prepare("SELECT * FROM users").get()!;
    expect(user.hevy_user_id).toBe("hevy-user");
    expect(user.access_token_enc).toMatch(/^v1\./);
    expect(user.refresh_token_enc).toMatch(/^v1\./);
    expect(JSON.stringify(user)).not.toContain("plain-");

    const sessionHeader = callback.headers.getSetCookie().find((value) => value.startsWith("gtg_session="))!;
    expect(sessionHeader).toContain("Max-Age=2592000");
    expect(sessionHeader).toContain("HttpOnly");
    const session = sessionHeader.split(";")[0]!;
    const stored = sql.prepare("SELECT token_hash FROM sessions").get()!;
    expect(stored.token_hash).toBe(await sha256(session.slice("gtg_session=".length)));

    const headers = { Cookie: session, Origin: origin, "Content-Type": "application/json" };
    const me = await request("/api/me", { headers });
    expect(await me.json()).toMatchObject({
      connected: true,
      user: { username: "janedoe", profile_pic: null },
      reauth_required: false,
    });
    expect((await request("/api/logout", { method: "POST", headers: { ...headers, Origin: "https://other.example" } })).status).toBe(403);
    expect((await request("/api/logout", { method: "POST", headers: { ...headers, "Content-Type": "text/plain" } })).status).toBe(403);
    const logout = await request("/api/logout", { method: "POST", headers });
    expect(logout.status).toBe(204);
    expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await request("/api/me", { headers })).status).toBe(401);
  });

  it("sets security headers on the web shell and keeps unknown API routes out of it", async () => {
    const shell = await request("/");
    expect(shell.status).toBe(200);
    expect(shell.headers.get("content-security-policy")).toBe("default-src 'self'; frame-ancestors 'none'");
    expect(shell.headers.get("x-content-type-options")).toBe("nosniff");
    expect(shell.headers.get("referrer-policy")).toBe("no-referrer");
    expect((await request("/api/missing")).status).toBe(404);
  });

  it("rejects missing and expired sessions", async () => {
    expect((await request("/api/me")).status).toBe(401);
    const token = "f".repeat(43);
    sql.prepare("INSERT INTO users (id, hevy_user_id, created_at, updated_at) VALUES ('u', 'h', 0, 0)").run();
    sql.prepare("INSERT INTO sessions VALUES (?, 'u', 0, 0)").run(await sha256(token));
    expect((await request("/api/me", { headers: { Cookie: "gtg_session=" + token } })).status).toBe(401);
  });
});
