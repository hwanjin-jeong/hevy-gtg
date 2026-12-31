import { expect, it } from 'vitest';
import { decryptToken, encryptToken } from './crypto';

const key = btoa('0'.repeat(32));

it('round-trips tokens and uses a fresh nonce', async () => {
  const first = await encryptToken('test token', key);
  const second = await encryptToken('test token', key);
  expect(first).toMatch(/^v1\.[\w-]+\.[\w-]+$/);
  expect(first).not.toBe(second);
  await expect(decryptToken(first, key)).resolves.toBe('test token');
});

it('rejects modified ciphertext', async () => {
  const [version, nonce, ciphertext] = (await encryptToken('test token', key)).split('.');
  const modified = (ciphertext.startsWith('A') ? 'B' : 'A') + ciphertext.slice(1);
  await expect(decryptToken(`${version}.${nonce}.${modified}`, key)).rejects.toThrow();
});
