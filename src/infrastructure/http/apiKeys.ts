import { createHash, randomBytes } from 'node:crypto';

/** SHA-256 hash of each API key, mapped to the client it belongs to. */
export type ApiKeys = ReadonlyMap<string, string>;

const ENTRY_REGEX = /^([A-Za-z0-9_-]{1,64}):([0-9a-f]{64})$/;

// A fast hash is enough here: keys are 256 random bits, so they cannot be guessed from it.
function hashApiKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

/** A new key to hand to the client, and the API_KEYS entry that accepts it. */
export function createApiKey(client: string): { readonly key: string; readonly entry: string } {
  const key = `pk_${randomBytes(32).toString('base64url')}`;
  const entry = `${client}:${hashApiKey(key)}`;
  if (!ENTRY_REGEX.test(entry)) {
    throw new Error('Client name must be 1 to 64 letters, digits, hyphens or underscores.');
  }
  return { key, entry };
}

/** Parses API_KEYS: comma-separated `client:sha256` entries. A client may have several keys. */
export function parseApiKeys(value: string): ApiKeys {
  const entries = value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (entries.length === 0) throw new Error('API_KEYS has no entries.');

  const keys = new Map<string, string>();
  entries.forEach((entry, index) => {
    // Errors give the position only: a malformed entry may hold a real key.
    const match = ENTRY_REGEX.exec(entry);
    if (!match) {
      throw new Error(
        `API_KEYS entry ${index + 1} is not "client:sha256-hash". Create one with "npm run keys:create -- <client>".`,
      );
    }
    const [, client, hash] = match;
    if (keys.has(hash!)) throw new Error(`API_KEYS entry ${index + 1} repeats an earlier key.`);
    keys.set(hash!, client!);
  });
  return keys;
}

export function findClient(keys: ApiKeys, key: string): string | undefined {
  return keys.get(hashApiKey(key));
}
