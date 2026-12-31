import { afterEach, describe, expect, it, vi } from 'vitest';
import { decryptToken, encryptToken } from '../lib/crypto';
import { getValidAccessToken, hevyFetch, type TokenEnv } from './client';

const key = btoa('0'.repeat(32));

async function setup(expiresAt = 0, failRotationWrite = false) {
  const row = {
    access_token_enc: await encryptToken('previous-access', key) as string | null,
    refresh_token_enc: await encryptToken('previous-refresh', key) as string | null,
    access_expires_at: expiresAt as number | null,
    refresh_lock_until: 0,
    reauth_required: 0,
    token_version: 0,
  };
  const DB = {
    prepare(sql: string) {
      return {
        bind(...args: Array<string | number>) {
          return {
            first: async () => ({ ...row }),
            async run() {
              let changes = 1;
              if (sql.includes('refresh_lock_until <= ?')) {
                if (row.refresh_lock_until <= Number(args[2])) row.refresh_lock_until = Number(args[0]);
                else changes = 0;
              } else if (sql.includes('reauth_required = 1')) {
                row.reauth_required = 1;
                row.refresh_token_enc = row.access_token_enc = row.access_expires_at = null;
              } else if (sql.includes('token_version + 1')) {
                if (failRotationWrite) throw new Error('D1 write failed');
                row.access_token_enc = String(args[0]);
                row.access_expires_at = Number(args[1]);
                row.refresh_token_enc = String(args[2]);
                row.token_version++;
              } else if (sql.includes('SET refresh_lock_until')) {
                if (row.refresh_lock_until === args[2]) row.refresh_lock_until = Number(args[0]);
              } else throw new Error(`Unexpected query: ${sql}`);
              return { meta: { changes } };
            },
          };
        },
      };
    },
  } as unknown as D1Database;
  const env: TokenEnv = { DB, HEVY_CLIENT_ID: 'client', HEVY_CLIENT_SECRET: 'secret', TOKEN_ENC_KEY: key };
  return { env, row };
}

const rotated = () => Response.json({ access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600 });

afterEach(() => vi.unstubAllGlobals());

describe('rotating Hevy tokens', () => {
  it('makes one refresh request for concurrent callers and persists the new encrypted refresh token', async () => {
    const { env, row } = await setup();
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(init.method).toBe('POST');
      expect((init.body as URLSearchParams).get('grant_type')).toBe('refresh_token');
      expect((init.body as URLSearchParams).get('refresh_token')).toBe('previous-refresh');
      return rotated();
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(Promise.all([getValidAccessToken(env, 'user'), getValidAccessToken(env, 'user')]))
      .resolves.toEqual(['new-access', 'new-access']);
    expect(fetchMock.mock.calls[0][0]).toBe('https://hevy.com/api/token');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(row.refresh_token_enc).not.toContain('new-refresh');
    await expect(decryptToken(row.refresh_token_enc!, key)).resolves.toBe('new-refresh');
    expect(row.token_version).toBe(1);
    expect(row.refresh_lock_until).toBe(0);
  });

  it.each([
    ['timeout', () => { throw new DOMException('timeout', 'TimeoutError'); }],
    ['5xx', () => new Response(null, { status: 503 })],
    ['invalid grant', () => new Response(null, { status: 400 })],
  ])('requires reconnect after %s and never retries the old token', async (_label, handler) => {
    const { env, row } = await setup();
    const fetchMock = vi.fn(handler);
    vi.stubGlobal('fetch', fetchMock);
    await expect(getValidAccessToken(env, 'user')).rejects.toMatchObject({ code: 'reauth_required' });
    await expect(getValidAccessToken(env, 'user')).rejects.toMatchObject({ code: 'reauth_required' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(row).toMatchObject({ reauth_required: 1, access_token_enc: null, refresh_token_enc: null, refresh_lock_until: 0 });
  });

  it('requires reconnect if D1 cannot persist the rotated token', async () => {
    const { env, row } = await setup(0, true);
    const fetchMock = vi.fn(rotated);
    vi.stubGlobal('fetch', fetchMock);
    await expect(getValidAccessToken(env, 'user')).rejects.toMatchObject({ code: 'reauth_required' });
    await expect(getValidAccessToken(env, 'user')).rejects.toMatchObject({ code: 'reauth_required' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(row).toMatchObject({ reauth_required: 1, refresh_token_enc: null });
  });

  it('respects Retry-After without rotating or clearing the refresh token', async () => {
    const { env, row } = await setup();
    const fetchMock = vi.fn(() => new Response(null, { status: 429, headers: { 'Retry-After': '30' } }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(getValidAccessToken(env, 'user')).rejects.toMatchObject({ status: 429, retryAfter: '30' });
    expect(row.refresh_lock_until).toBeGreaterThan(Date.now() + 25_000);
    expect(row.refresh_token_enc).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('refreshes once on a Hevy API 401 and does not retry a second 401', async () => {
    const { env } = await setup(Date.now() + 3600_000);
    const authorization: Array<string | null> = [];
    const fetchMock = vi.fn((url: string | URL, init: RequestInit) => {
      if (String(url) === 'https://hevy.com/api/token') return rotated();
      authorization.push(new Headers(init.headers).get('Authorization'));
      return new Response(null, { status: 401 });
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(hevyFetch(env, 'user', '/v1/workouts')).rejects.toMatchObject({ status: 401, code: 'hevy_401' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(authorization).toEqual(['Bearer previous-access', 'Bearer new-access']);
  });
});
