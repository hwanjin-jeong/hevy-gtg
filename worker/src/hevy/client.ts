import { decryptToken, encryptToken } from '../lib/crypto';

export interface TokenEnv {
  DB: D1Database;
  HEVY_CLIENT_ID: string;
  HEVY_CLIENT_SECRET: string;
  TOKEN_ENC_KEY: string;
}

interface Tokens {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

interface LoginTokens extends Tokens {
  user_id: string;
  username: string;
  profile_pic: string | null;
}

interface TokenRow {
  access_token_enc: string | null;
  refresh_token_enc: string | null;
  access_expires_at: number | null;
  token_version: number;
  reauth_required: number;
  refresh_lock_until: number;
}

export class HevyApiError extends Error {
  constructor(public readonly status: number, public readonly code: string) {
    super(code);
  }
}

export class ReauthRequired extends HevyApiError {
  constructor() {
    super(401, 'reauth_required');
  }
}

export class HevyRateLimited extends HevyApiError {
  constructor(public readonly retryAfter: string | null) {
    super(429, 'hevy_429');
  }
}

export function tokenExpiry(expiresIn: number): number {
  return Date.now() + expiresIn * 1000 - 60_000;
}

function hasTokens<T extends Partial<Tokens>>(value: T): value is T & Tokens {
  return typeof value.access_token === 'string' && Boolean(value.access_token) &&
    typeof value.refresh_token === 'string' && Boolean(value.refresh_token) &&
    typeof value.expires_in === 'number' && Number.isFinite(value.expires_in) && value.expires_in > 0;
}

function retryAfterMs(value: string | null): number {
  if (!value) return 0;
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) ? Math.max(0, ms) : 0;
}

async function requestTokens(env: TokenEnv, grant: Record<string, string>): Promise<Partial<LoginTokens>> {
  try {
    const response = await fetch('https://hevy.com/api/token', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(8_000),
      body: new URLSearchParams({
        ...grant,
        client_id: env.HEVY_CLIENT_ID,
        client_secret: env.HEVY_CLIENT_SECRET,
      }),
    });
    if (response.status === 429) throw new HevyRateLimited(response.headers.get('Retry-After'));
    if (!response.ok) throw new HevyApiError(response.status, 'hevy_token_exchange');
    const value: unknown = await response.json();
    if (!value || typeof value !== 'object') throw new HevyApiError(502, 'hevy_token_response');
    return value as Partial<LoginTokens>;
  } catch (error) {
    if (error instanceof HevyApiError) throw error;
    throw new HevyApiError(502, 'hevy_token_response');
  }
}

export async function exchangeAuthorizationCode(env: TokenEnv, code: string): Promise<LoginTokens> {
  const value = await requestTokens(env, { grant_type: 'authorization_code', code });
  if (!hasTokens(value) || typeof value.user_id !== 'string' || !value.user_id ||
    typeof value.username !== 'string' || (value.profile_pic !== null && typeof value.profile_pic !== 'string')) {
    throw new HevyApiError(502, 'hevy_token_response');
  }
  return value as LoginTokens;
}

async function readTokens(env: TokenEnv, id: string): Promise<TokenRow> {
  const row = await env.DB.prepare(
    'SELECT access_token_enc, refresh_token_enc, access_expires_at, token_version, reauth_required, refresh_lock_until FROM users WHERE id = ?',
  ).bind(id).first<TokenRow>();
  if (!row || row.reauth_required || !row.access_token_enc || !row.refresh_token_enc) throw new ReauthRequired();
  return row;
}

function reusable(row: TokenRow, rejectedVersion?: number) {
  if (rejectedVersion !== undefined) return row.token_version !== rejectedVersion;
  return (row.access_expires_at ?? 0) > Date.now() + 300_000;
}

async function refreshToken(env: TokenEnv, id: string, rejectedVersion?: number) {
  const current = await readTokens(env, id);
  const access = async (row: TokenRow) => ({
    token: await decryptToken(row.access_token_enc!, env.TOKEN_ENC_KEY),
    version: row.token_version,
  });
  if (reusable(current, rejectedVersion)) return access(current);

  const now = Date.now();
  const lease = now + 20_000;
  const acquired = await env.DB.prepare(
    'UPDATE users SET refresh_lock_until = ? WHERE id = ? AND refresh_lock_until <= ?',
  ).bind(lease, id, now).run();
  if (acquired.meta.changes !== 1) {
    const deadline = now + 3000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const row = await readTokens(env, id);
      if (row.token_version !== current.token_version) return access(row);
      if (row.refresh_lock_until <= Date.now()) break;
    }
    throw new HevyApiError(409, 'refresh_in_progress');
  }

  let unlockAt = 0;
  try {
    const row = await readTokens(env, id);
    if (row.token_version !== current.token_version || reusable(row, rejectedVersion)) return access(row);
    try {
      const token = await decryptToken(row.refresh_token_enc!, env.TOKEN_ENC_KEY);
      const value = await requestTokens(env, { grant_type: 'refresh_token', refresh_token: token });
      if (!hasTokens(value)) throw new HevyApiError(502, 'hevy_token_response');
      const [encryptedAccess, encryptedRefresh] = await Promise.all([
        encryptToken(value.access_token, env.TOKEN_ENC_KEY), encryptToken(value.refresh_token, env.TOKEN_ENC_KEY),
      ]);
      const result = await env.DB.prepare(
        'UPDATE users SET access_token_enc = ?, access_expires_at = ?, refresh_token_enc = ?, token_version = token_version + 1, updated_at = ? WHERE id = ? AND token_version = ? AND refresh_lock_until = ?',
      ).bind(encryptedAccess, tokenExpiry(value.expires_in), encryptedRefresh, Date.now(), id, row.token_version, lease).run();
      if (result.meta.changes !== 1) {
        const latest = await readTokens(env, id);
        if (latest.token_version !== row.token_version) return access(latest);
        throw new ReauthRequired();
      }
      return { token: value.access_token, version: row.token_version + 1 };
    } catch (error) {
      if (error instanceof HevyRateLimited) {
        const delay = retryAfterMs(error.retryAfter);
        unlockAt = delay ? Date.now() + delay : 0;
        throw error;
      }
      // Keep the current lease if D1 also fails to record the uncertain rotation.
      unlockAt = lease;
      await env.DB.prepare(
        'UPDATE users SET reauth_required = 1, access_token_enc = NULL, refresh_token_enc = NULL, access_expires_at = NULL, updated_at = ? WHERE id = ? AND token_version = ? AND refresh_lock_until = ?',
      ).bind(Date.now(), id, row.token_version, lease).run();
      unlockAt = 0;
      throw new ReauthRequired();
    }
  } finally {
    await env.DB.prepare(
      'UPDATE users SET refresh_lock_until = ? WHERE id = ? AND refresh_lock_until = ?',
    ).bind(unlockAt, id, lease).run();
  }
}

export async function getValidAccessToken(env: TokenEnv, id: string): Promise<string> {
  return (await refreshToken(env, id)).token;
}

export async function hevyFetch(env: TokenEnv, id: string, path: string, init?: RequestInit): Promise<Response> {
  const origin = 'https://api.hevyapp.com';
  const url = new URL(path, origin);
  if (url.origin !== origin || !path.startsWith('/v1/')) throw new HevyApiError(400, 'invalid_hevy_path');
  const headers = new Headers(init?.headers);
  const send = async (token: string) => {
    headers.set('Authorization', `Bearer ${token}`);
    try {
      return await fetch(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(8000), headers, redirect: 'error' });
    } catch {
      throw new HevyApiError(502, 'network');
    }
  };
  const access = await refreshToken(env, id);
  let response = await send(access.token);
  if (response.status === 401) response = await send((await refreshToken(env, id, access.version)).token);
  if (response.status === 429) throw new HevyRateLimited(response.headers.get('Retry-After'));
  if (response.status === 400 && init?.method === 'PUT' && url.pathname.startsWith('/v1/workouts/')) {
    const message = await response.text().catch(() => '');
    if (/not[ _-]found|does not exist/i.test(message)) throw new HevyApiError(400, 'hevy_workout_not_found');
  }
  if (!response.ok) throw new HevyApiError(response.status, `hevy_${response.status}`);
  return response;
}
