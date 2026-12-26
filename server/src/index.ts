import http from 'http';
import { createExpressApp } from './app';
import { config } from './config';
import { pool, runMigrations } from './db/pool';
import { createPubSubBus } from './redis/client';
import { ensureSeededAdminAndDemoMatch } from './services/authService';
import { ensureVapidKeys } from './services/pushService';
import { startDemoSimulator } from './services/simulator';
import { createMatchWsHub, MatchWsHub } from './ws/hub';

async function main() {
  await runMigrations();
  await ensureSeededAdminAndDemoMatch();
  await ensureVapidKeys().catch((err) => {
    console.warn('[push] VAPID init skipped:', (err as Error).message);
  });

  const bus = createPubSubBus(config.redisUrl);
  let hub: MatchWsHub | undefined;

  const app = createExpressApp(bus, () => hub);
  const httpServer = http.createServer(app);
  hub = await createMatchWsHub(httpServer, bus);

  const stopSimulator = config.disableSimulator
    ? () => {}
    : startDemoSimulator(hub, bus);

  httpServer.listen(config.port, () => {
    console.log(
      `[server:${config.instanceId}] Listening on port ${config.port} (redis=${config.redisUrl ? 'enabled' : 'local-bus'})`,
    );
  });

  const shutdown = async (signal: string) => {
    console.log(`[server:${config.instanceId}] Received ${signal}, shutting down...`);
    stopSimulator();
    await hub?.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await bus.close();
    await pool.end();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[server] Fatal startup error:', err);
  process.exit(1);
});
