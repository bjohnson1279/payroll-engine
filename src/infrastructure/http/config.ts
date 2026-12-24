import { parseApiKeys, type ApiKeys } from './apiKeys.js';

export const DEFAULT_RATE_LIMIT_PER_MINUTE = 120;

/** A full batch takes most of a second of CPU, so far fewer are allowed than other requests. */
export function batchLimitPerMinute(rateLimitPerMinute: number): number {
  return Math.ceil(rateLimitPerMinute / 10);
}

export interface ServerConfig {
  readonly auth: ApiKeys | 'off';
  readonly rateLimitPerMinute: number;
}

/** Reads the server settings, and throws rather than start an API that is open by accident. */
export function loadServerConfig(env: Readonly<Record<string, string | undefined>>): ServerConfig {
  return { auth: readAuth(env), rateLimitPerMinute: readRateLimit(env['RATE_LIMIT_PER_MINUTE']) };
}

function readAuth(env: Readonly<Record<string, string | undefined>>): ApiKeys | 'off' {
  const mode = env['API_AUTH'] || 'on';
  const apiKeys = env['API_KEYS']?.trim();
  if (mode !== 'on' && mode !== 'off') throw new Error('API_AUTH must be "on" or "off".');
  if (mode === 'off') {
    if (apiKeys) throw new Error('API_AUTH is "off" but API_KEYS is set. Remove one of them.');
    return 'off';
  }
  if (!apiKeys) {
    throw new Error(
      'API_KEYS is not set. Create a key with "npm run keys:create -- <client>", or set API_AUTH=off for local use.',
    );
  }
  return parseApiKeys(apiKeys);
}

function readRateLimit(value: string | undefined): number {
  if (!value) return DEFAULT_RATE_LIMIT_PER_MINUTE;
  const limit = Number(value);
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new Error('RATE_LIMIT_PER_MINUTE must be a positive integer.');
  }
  return limit;
}
