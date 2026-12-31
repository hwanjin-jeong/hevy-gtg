import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { exchangeAuthorizationCode, tokenExpiry } from "../hevy/client";
import { encryptToken, randomToken, sha256, timingSafeEqual } from "../lib/crypto";
import { type AppEnv, cookieOptions, sessionCookie, sessionDuration } from "../lib/session";

const stateCookie = "gtg_oauth_state";
export const oauth = new Hono<AppEnv>();

oauth.get("/start", (c) => {
  const state = randomToken();
  setCookie(c, stateCookie, state, { ...cookieOptions(c.env.APP_BASE_URL), maxAge: 600 });
  const authorize = new URL("https://hevy.com/oauth/authorize");
  authorize.searchParams.set("client_id", c.env.HEVY_CLIENT_ID);
  authorize.searchParams.set("redirect_uri", new URL("/oauth/callback", c.env.APP_BASE_URL).href);
  authorize.searchParams.set("state", state);
  return c.redirect(authorize.href);
});

oauth.get("/callback", async (c) => {
  const options = cookieOptions(c.env.APP_BASE_URL);
  const expected = getCookie(c, stateCookie);
  const state = c.req.query("state");
  const code = c.req.query("code");
  deleteCookie(c, stateCookie, options);

  if (c.req.query("error") === "access_denied") return c.redirect("/?error=denied");
  if (!expected || !state || !code || !(await timingSafeEqual(state, expected))) {
    return c.json({ error: "invalid_oauth_callback" }, 400);
  }

  const env = c.env;
  try {
    const tokens = await exchangeAuthorizationCode(env, code);
    const session = randomToken();
    const [access, refresh, hash] = await Promise.all([
      encryptToken(tokens.access_token, env.TOKEN_ENC_KEY),
      encryptToken(tokens.refresh_token, env.TOKEN_ENC_KEY),
      sha256(session),
    ]);
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO users (
           id, hevy_user_id, username, profile_pic, access_token_enc, access_expires_at,
           refresh_token_enc, token_version, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT(hevy_user_id) DO UPDATE SET
           username = excluded.username, profile_pic = excluded.profile_pic,
           access_token_enc = excluded.access_token_enc, access_expires_at = excluded.access_expires_at,
           refresh_token_enc = excluded.refresh_token_enc, token_version = users.token_version + 1,
           reauth_required = 0, updated_at = excluded.updated_at`,
      ).bind(
        crypto.randomUUID(), tokens.user_id, tokens.username, tokens.profile_pic, access,
        tokenExpiry(tokens.expires_in), refresh, now, now,
      ),
      env.DB.prepare(
        `INSERT INTO sessions (token_hash, user_id, expires_at, created_at)
         VALUES (?, (SELECT id FROM users WHERE hevy_user_id = ?), ?, ?)`,
      ).bind(hash, tokens.user_id, now + sessionDuration * 1_000, now),
    ]);
    setCookie(c, sessionCookie, session, { ...options, maxAge: sessionDuration });
    return c.redirect("/");
  } catch {
    return c.redirect("/?error=connection_failed");
  }
});
