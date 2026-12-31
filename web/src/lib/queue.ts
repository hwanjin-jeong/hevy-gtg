import type { LoggedSet, Session } from './api';

export type Change =
  | { kind: 'add'; set: LoggedSet }
  | { kind: 'undo'; id: string; set?: LoggedSet };

const sessionKey = 'hevy-gtg:offline-session';
const queueKey = (user: string) => `hevy-gtg:changes:${user}`;

function read<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as T ?? fallback;
  } catch {
    return fallback;
  }
}

export function readQueue(user: string): Change[] {
  return read(queueKey(user), []);
}

export function writeQueue(user: string, changes: Change[]): boolean {
  try {
    localStorage.setItem(queueKey(user), JSON.stringify(changes));
    return true;
  } catch {
    return false;
  }
}

export function cachedSession(): Session | null {
  return read(sessionKey, null);
}

export function cacheSession(session: Session | null): void {
  try {
    if (session) localStorage.setItem(sessionKey, JSON.stringify(session));
    else localStorage.removeItem(sessionKey);
  } catch {
    // The app remains usable online if storage is unavailable.
  }
}
