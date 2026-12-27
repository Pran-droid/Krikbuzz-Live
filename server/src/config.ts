import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';

// Load root .env if present (useful in local dev; no-op if vars are injected by Render/Docker)
for (const candidate of [
  path.resolve(process.cwd(), '.env'),
  path.resolve(process.cwd(), '../.env'),
  path.resolve(__dirname, '../../../.env'),
]) {
  if (fs.existsSync(candidate)) {
    dotenv.config({ path: candidate });
    break;
  }
}

function resolveStaticDir(): string {
  const candidates = [
    process.env.STATIC_DIR ? path.resolve(process.cwd(), process.env.STATIC_DIR) : '',
    path.resolve(process.cwd(), '../web/out'),
    path.resolve(process.cwd(), 'web/out'),
    path.resolve(__dirname, '../../../web/out'),
    path.resolve(__dirname, '../../web/out'),
  ].filter(Boolean);

  for (const dir of candidates) {
    if (fs.existsSync(dir)) {
      return dir;
    }
  }
  return candidates[0] || path.resolve(process.cwd(), '../web/out');
}

const rawInterval = Number(process.env.DEMO_BALL_INTERVAL_MS ?? 2500);
const rawMaxOvers = Number(process.env.DEMO_MAX_OVERS ?? 6);

export const config = {
  port: Number(process.env.PORT ?? 4000),
  nodeEnv: process.env.NODE_ENV ?? 'development',
  isProd: process.env.NODE_ENV === 'production',
  instanceId:
    process.env.INSTANCE_ID ||
    process.env.RENDER_INSTANCE_ID ||
    `node-${crypto.randomUUID().slice(0, 8)}`,
  staticDir: resolveStaticDir(),
  databaseUrl:
    process.env.DATABASE_URL ?? 'postgres://krikbuzz:krikbuzz@localhost:5433/krikbuzz',
  redisUrl: process.env.REDIS_URL || process.env.VALKEY_URL || '',
  jwtSecret:
    process.env.JWT_SECRET || 'krikbuzz-dev-only-jwt-secret-change-in-production',
  adminEmail: (process.env.ADMIN_EMAIL ?? 'admin@krikbuzz.live').toLowerCase(),
  adminPassword: process.env.ADMIN_PASSWORD ?? 'AdminPass123!',
  adminName: process.env.ADMIN_NAME ?? 'Match Admin',
  geminiApiKey: process.env.GEMINI_API_KEY ?? '',
  geminiModel:
    !process.env.GEMINI_MODEL || process.env.GEMINI_MODEL === 'gemini-2.5-flash'
      ? 'gemini-3.1-flash-lite'
      : process.env.GEMINI_MODEL,
  demoBallIntervalMs: Number.isFinite(rawInterval)
    ? Math.min(Math.max(rawInterval, 500), 3000)
    : 2500,
  demoMaxOvers: Number.isFinite(rawMaxOvers)
    ? Math.min(Math.max(Math.trunc(rawMaxOvers), 2), 20)
    : 6,
  vapidPublicKey: process.env.VAPID_PUBLIC_KEY ?? '',
  vapidPrivateKey: process.env.VAPID_PRIVATE_KEY ?? '',
  vapidSubject: process.env.VAPID_SUBJECT ?? 'mailto:admin@krikbuzz.live',
  disableSimulator: process.env.DISABLE_SIMULATOR === 'true',
};
