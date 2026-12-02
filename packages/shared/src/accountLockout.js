import { Redis } from 'ioredis';
import { buildRedisConnection } from './redis.js';

// In-memory fallback stores for environments without Redis (local/unit tests).
const memoryCounts = new Map();
const memoryLocks = new Map();
let redisClient = null;

function getLockoutRedis() {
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

export async function closeAccountLockoutRedis() {
  if (redisClient) {
    try {
      redisClient.disconnect();
    } catch {
      // Ignore disconnect errors.
    }
    redisClient = null;
  }
}

function getMemoryLock(key) {
  const expiresAt = memoryLocks.get(key);
  if (!expiresAt) return 0;
  const remaining = Math.ceil((expiresAt - Date.now()) / 1000);
  if (remaining <= 0) {
    memoryLocks.delete(key);
    return 0;
  }
  return remaining;
}

function getMemoryCount(key) {
  const entry = memoryCounts.get(key);
  if (!entry) return 0;
  if (entry.expiresAt <= Date.now()) {
    memoryCounts.delete(key);
    return 0;
  }
  return entry.count;
}

/**
 * Checks whether an account/challenge key is temporarily locked due to failed attempts.
 * Independent of client IP so rotating IPs/proxies cannot bypass the lockout.
 * @param {string} key
 * @returns {Promise<{ locked: boolean, retryAfterSec: number, attempts: number }>}
 */
export async function checkAccountLockout(key) {
  if (!key) return { locked: false, retryAfterSec: 0, attempts: 0 };

  const memTtl = getMemoryLock(key);
  if (memTtl > 0) {
    return { locked: true, retryAfterSec: memTtl, attempts: getMemoryCount(key) };
  }

  const redis = getLockoutRedis();
  if (!redis) {
    return { locked: false, retryAfterSec: 0, attempts: getMemoryCount(key) };
  }

  try {
    if (redis.status === 'wait') await redis.connect();
    const lockTtl = await redis.ttl(`lockout:lock:${key}`);
    const attemptsRaw = await redis.get(`lockout:cnt:${key}`);
    const attempts = Number(attemptsRaw || 0);
    if (lockTtl > 0) {
      return { locked: true, retryAfterSec: lockTtl, attempts };
    }
    return { locked: false, retryAfterSec: 0, attempts };
  } catch {
    return { locked: false, retryAfterSec: 0, attempts: getMemoryCount(key) };
  }
}

/**
 * Records a failed authentication/MFA attempt and locks the key once `maxAttempts` is reached.
 * @param {string} key
 * @param {{ maxAttempts?: number, windowSec?: number, lockDurationSec?: number }} [options]
 * @returns {Promise<{ locked: boolean, retryAfterSec: number, attempts: number }>}
 */
export async function recordFailedAttempt(
  key,
  { maxAttempts = 5, windowSec = 900, lockDurationSec = 900 } = {}
) {
  if (!key) return { locked: false, retryAfterSec: 0, attempts: 0 };

  const now = Date.now();
  const prev = getMemoryCount(key);
  const memAttempts = prev + 1;
  const prevEntry = memoryCounts.get(key);
  memoryCounts.set(key, {
    count: memAttempts,
    expiresAt: prevEntry && prevEntry.expiresAt > now ? prevEntry.expiresAt : now + windowSec * 1000,
  });

  if (memAttempts >= maxAttempts) {
    memoryLocks.set(key, now + lockDurationSec * 1000);
  }

  const redis = getLockoutRedis();
  if (!redis) {
    const locked = memAttempts >= maxAttempts;
    return { locked, retryAfterSec: locked ? lockDurationSec : 0, attempts: memAttempts };
  }

  try {
    if (redis.status === 'wait') await redis.connect();
    const cntKey = `lockout:cnt:${key}`;
    const lockKey = `lockout:lock:${key}`;
    const attempts = await redis.incr(cntKey);
    if (attempts === 1) {
      await redis.expire(cntKey, windowSec);
    }
    if (attempts >= maxAttempts) {
      await redis.set(lockKey, '1', 'EX', lockDurationSec);
      return { locked: true, retryAfterSec: lockDurationSec, attempts };
    }
    return { locked: false, retryAfterSec: 0, attempts };
  } catch {
    const locked = memAttempts >= maxAttempts;
    return { locked, retryAfterSec: locked ? lockDurationSec : 0, attempts: memAttempts };
  }
}

/**
 * Clears failed-attempt counters and any active lock after successful verification.
 * @param {string} key
 * @returns {Promise<void>}
 */
export async function clearFailedAttempts(key) {
  if (!key) return;
  memoryCounts.delete(key);
  memoryLocks.delete(key);

  const redis = getLockoutRedis();
  if (!redis) return;
  try {
    if (redis.status === 'wait') await redis.connect();
    await redis.del(`lockout:cnt:${key}`, `lockout:lock:${key}`);
  } catch {
    // In-memory state already cleared.
  }
}
