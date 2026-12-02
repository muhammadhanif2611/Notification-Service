import { Redis } from 'ioredis';
import { buildRedisConnection } from './redis.js';

const IDEMPOTENCY_KEY_REGEX = /^[A-Za-z0-9._:-]{8,128}$/;
const memoryStore = new Map();
let redisClient = null;

function getIdempotencyRedis() {
  if (!redisClient) {
    try {
      redisClient = new Redis({
        ...buildRedisConnection(),
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        connectTimeout: 1000,
        enableOfflineQueue: false,
        retryStrategy: () => null,
      });
      redisClient.on('error', () => {
        // Degrade silently to in-memory fallback when Redis is unavailable.
      });
    } catch {
      return null;
    }
  }
  return redisClient;
}

export async function closeIdempotencyRedis() {
  if (redisClient) {
    try {
      redisClient.disconnect();
    } catch {
      // Ignore disconnect errors.
    }
    redisClient = null;
  }
}

/**
 * Validates the `Idempotency-Key` header format (8–128 chars, alphanumeric/._:-).
 * @param {string} key
 * @returns {boolean}
 */
export function isValidIdempotencyKey(key) {
  return typeof key === 'string' && IDEMPOTENCY_KEY_REGEX.test(key.trim());
}

/**
 * Retrieves a previously cached idempotent response for `(projectId, key)`.
 * @param {string} projectId
 * @param {string} key
 * @returns {Promise<object|null>}
 */
export async function getIdempotentResponse(projectId, key) {
  if (!projectId || !key) return null;
  const cacheKey = `idemp:${projectId}:${key.trim()}`;

  const memEntry = memoryStore.get(cacheKey);
  if (memEntry) {
    if (memEntry.expiresAt > Date.now()) return memEntry.value;
    memoryStore.delete(cacheKey);
  }

  const redis = getIdempotencyRedis();
  if (!redis) return null;
  try {
    if (redis.status === 'wait') await redis.connect();
    const raw = await redis.get(cacheKey);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/**
 * Caches an API response under `(projectId, key)` for `ttlSec` (default 24 hours).
 * @param {string} projectId
 * @param {string} key
 * @param {object} response
 * @param {number} [ttlSec=86400]
 * @returns {Promise<void>}
 */
export async function setIdempotentResponse(projectId, key, response, ttlSec = 86400) {
  if (!projectId || !key || !response) return;
  const cacheKey = `idemp:${projectId}:${key.trim()}`;
  memoryStore.set(cacheKey, { value: response, expiresAt: Date.now() + ttlSec * 1000 });

  if (memoryStore.size > 5000) {
    const now = Date.now();
    for (const [k, v] of memoryStore.entries()) {
      if (v.expiresAt <= now) memoryStore.delete(k);
    }
  }

  const redis = getIdempotencyRedis();
  if (!redis) return;
  try {
    if (redis.status === 'wait') await redis.connect();
    await redis.set(cacheKey, JSON.stringify(response), 'EX', ttlSec);
  } catch {
    // In-memory store already cached this key.
  }
}
