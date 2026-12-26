import Redis from 'ioredis';
import { config } from '../config';

export interface PubSubBus {
  isRedisConnected: () => boolean;
  publish: (channel: string, payload: string) => Promise<void>;
  subscribe: (channel: string, handler: (message: string, actualChannel: string) => void) => Promise<() => Promise<void>>;
  acquireLock: (key: string, value: string, ttlMs: number) => Promise<boolean>;
  extendLock: (key: string, value: string, ttlMs: number) => Promise<boolean>;
  checkRateLimit: (
    key: string,
    maxCount: number,
    windowMs: number,
    options?: { record?: boolean },
  ) => Promise<{ allowed: boolean; retryAfterSec: number }>;
  recordRateLimit: (key: string, windowMs: number) => Promise<void>;
  close: () => Promise<void>;
}

const MATCH_CHANNEL_PREFIX = 'krikbuzz:match:';

export function matchChannel(matchId: string): string {
  return `${MATCH_CHANNEL_PREFIX}${matchId}`;
}

export function createPubSubBus(redisUrl = config.redisUrl): PubSubBus {
  // Keep local in-memory rate-limit & lock fallback for unit tests / no-redis dev
  const localLocks = new Map<string, { value: string; expiresAt: number }>();
  const localRateWindows = new Map<string, number[]>();
  const localListeners = new Map<string, Set<(msg: string, ch: string) => void>>();

  let pubClient: Redis | null = null;
  let subClient: Redis | null = null;
  let pubReady = false;
  let subReady = false;
  let psubscribed = false;

  const channelHandlers = new Map<string, Set<(msg: string, ch: string) => void>>();

  if (redisUrl) {
    const options = {
      maxRetriesPerRequest: 2,
      enableReadyCheck: true,
      lazyConnect: true,
      retryStrategy: (times: number) => Math.min(times * 250, 3000),
      ...(redisUrl.startsWith('rediss://') ? { tls: { rejectUnauthorized: false } } : {}),
    };

    pubClient = new Redis(redisUrl, options);
    subClient = new Redis(redisUrl, options);

    pubClient.on('ready', () => {
      pubReady = true;
    });
    pubClient.on('close', () => {
      pubReady = false;
    });
    pubClient.on('error', (err) => {
      console.warn('[redis:pub]', err.message);
    });

    subClient.on('ready', () => {
      subReady = true;
    });
    subClient.on('close', () => {
      subReady = false;
    });
    subClient.on('error', (err) => {
      console.warn('[redis:sub]', err.message);
    });

    subClient.on('pmessage', (_pattern, channel, message) => {
      const wildcardHandlers = channelHandlers.get('*');
      if (wildcardHandlers) {
        for (const h of wildcardHandlers) h(message, channel);
      }
      const exactHandlers = channelHandlers.get(channel);
      if (exactHandlers) {
        for (const h of exactHandlers) h(message, channel);
      }
    });

    subClient.on('message', (channel, message) => {
      const exactHandlers = channelHandlers.get(channel);
      if (exactHandlers) {
        for (const h of exactHandlers) h(message, channel);
      }
    });

    // Connect eagerly without crashing startup if temporarily unreachable
    void Promise.allSettled([pubClient.connect(), subClient.connect()]).then(async () => {
      if (subClient && subReady && !psubscribed && channelHandlers.has('*')) {
        await subClient.psubscribe(`${MATCH_CHANNEL_PREFIX}*`);
        psubscribed = true;
      }
    });
  }

  return {
    isRedisConnected: () => Boolean(pubClient && subClient && pubReady && subReady),

    async publish(channel: string, payload: string): Promise<void> {
      if (pubClient && pubReady) {
        await pubClient.publish(channel, payload);
        return;
      }
      const exact = localListeners.get(channel);
      if (exact) {
        for (const fn of exact) fn(payload, channel);
      }
      const all = localListeners.get('*');
      if (all) {
        for (const fn of all) fn(payload, channel);
      }
    },

    async subscribe(
      channel: string,
      handler: (message: string, actualChannel: string) => void,
    ): Promise<() => Promise<void>> {
      if (subClient) {
        if (!channelHandlers.has(channel)) {
          channelHandlers.set(channel, new Set());
        }
        channelHandlers.get(channel)!.add(handler);

        if (channel === '*') {
          if (subReady && !psubscribed) {
            await subClient.psubscribe(`${MATCH_CHANNEL_PREFIX}*`);
            psubscribed = true;
          } else if (!subReady) {
            subClient.once('ready', async () => {
              if (!psubscribed) {
                await subClient?.psubscribe(`${MATCH_CHANNEL_PREFIX}*`);
                psubscribed = true;
              }
            });
          }
        } else if (subReady) {
          await subClient.subscribe(channel);
        } else {
          subClient.once('ready', async () => {
            await subClient?.subscribe(channel);
          });
        }
      }

      if (!localListeners.has(channel)) {
        localListeners.set(channel, new Set());
      }
      localListeners.get(channel)!.add(handler);

      return async () => {
        channelHandlers.get(channel)?.delete(handler);
        localListeners.get(channel)?.delete(handler);
      };
    },

    async acquireLock(key: string, value: string, ttlMs: number): Promise<boolean> {
      if (pubClient && pubReady) {
        const res = await pubClient.set(key, value, 'PX', ttlMs, 'NX');
        return res === 'OK';
      }
      const now = Date.now();
      const existing = localLocks.get(key);
      if (!existing || existing.expiresAt <= now || existing.value === value) {
        localLocks.set(key, { value, expiresAt: now + ttlMs });
        return true;
      }
      return false;
    },

    async extendLock(key: string, value: string, ttlMs: number): Promise<boolean> {
      if (pubClient && pubReady) {
        const lua = `
          if redis.call("get", KEYS[1]) == ARGV[1] then
            return redis.call("pexpire", KEYS[1], ARGV[2])
          elseif redis.call("exists", KEYS[1]) == 0 then
            return redis.call("set", KEYS[1], ARGV[1], "PX", ARGV[2], "NX") and 1 or 0
          else
            return 0
          end
        `;
        const res = await pubClient.eval(lua, 1, key, value, String(ttlMs));
        return Number(res) === 1;
      }
      return this.acquireLock(key, value, ttlMs);
    },

    async checkRateLimit(
      key: string,
      maxCount: number,
      windowMs: number,
      options?: { record?: boolean },
    ): Promise<{ allowed: boolean; retryAfterSec: number }> {
      const record = options?.record !== false;
      const now = Date.now();
      const cutoff = now - windowMs;

      if (pubClient && pubReady) {
        const member = `${now}-${Math.random().toString(36).slice(2, 8)}`;
        const lua = `
          redis.call("zremrangebyscore", KEYS[1], "-inf", ARGV[1])
          local count = redis.call("zcard", KEYS[1])
          if count >= tonumber(ARGV[2]) then
            local oldest = redis.call("zrange", KEYS[1], 0, 0, "WITHSCORES")
            local oldestScore = tonumber(oldest[2]) or tonumber(ARGV[3])
            return {0, oldestScore}
          end
          if ARGV[6] == "1" then
            redis.call("zadd", KEYS[1], ARGV[3], ARGV[4])
            redis.call("pexpire", KEYS[1], ARGV[5])
          end
          return {1, 0}
        `;
        const res = (await pubClient.eval(
          lua,
          1,
          key,
          String(cutoff),
          String(maxCount),
          String(now),
          member,
          String(windowMs + 1000),
          record ? '1' : '0',
        )) as [number, number];

        if (Number(res[0]) === 1) {
          return { allowed: true, retryAfterSec: 0 };
        }
        const retryMs = Math.max(1000, Number(res[1]) + windowMs - now);
        return { allowed: false, retryAfterSec: Math.ceil(retryMs / 1000) };
      }

      const timestamps = (localRateWindows.get(key) ?? []).filter((ts) => ts > cutoff);
      if (timestamps.length >= maxCount) {
        localRateWindows.set(key, timestamps);
        const retryMs = Math.max(1000, timestamps[0] + windowMs - now);
        return { allowed: false, retryAfterSec: Math.ceil(retryMs / 1000) };
      }
      if (record) {
        timestamps.push(now);
      }
      localRateWindows.set(key, timestamps);
      return { allowed: true, retryAfterSec: 0 };
    },

    async recordRateLimit(key: string, windowMs: number): Promise<void> {
      const now = Date.now();
      if (pubClient && pubReady) {
        const member = `${now}-${Math.random().toString(36).slice(2, 8)}`;
        await pubClient
          .multi()
          .zadd(key, now, member)
          .pexpire(key, windowMs + 1000)
          .exec();
        return;
      }
      const cutoff = now - windowMs;
      const timestamps = (localRateWindows.get(key) ?? []).filter((ts) => ts > cutoff);
      timestamps.push(now);
      localRateWindows.set(key, timestamps);
    },

    async close(): Promise<void> {
      await Promise.allSettled([
        subClient ? subClient.quit().catch(() => subClient?.disconnect()) : Promise.resolve(),
        pubClient ? pubClient.quit().catch(() => pubClient?.disconnect()) : Promise.resolve(),
      ]);
    },
  };
}
