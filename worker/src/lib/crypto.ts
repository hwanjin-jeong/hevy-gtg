const encoder = new TextEncoder();

function encode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decode(value: string) {
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (char) => char.charCodeAt(0));
}

async function encryptionKey(value: string) {
  const raw = decode(value);
  if (raw.length !== 32) throw new Error('invalid_token_encryption_key');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export function randomToken(): string {
  return encode(crypto.getRandomValues(new Uint8Array(32)));
}

export async function sha256(value: string): Promise<string> {
  return encode(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))));
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index++) diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return diff === 0;
}

export async function encryptToken(token: string, key: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await encryptionKey(key), encoder.encode(token));
  return `v1.${encode(iv)}.${encode(new Uint8Array(encrypted))}`;
}

export async function decryptToken(value: string, key: string): Promise<string> {
  const [version, iv, ciphertext, ...extra] = value.split('.');
  if (version !== 'v1' || !iv || !ciphertext || extra.length || decode(iv).length !== 12) {
    throw new Error('invalid_encrypted_token');
  }
  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: decode(iv) }, await encryptionKey(key), decode(ciphertext),
  );
  return new TextDecoder().decode(decrypted);
}
