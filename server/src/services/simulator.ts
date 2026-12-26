import { config } from '../config';
import { pool } from '../db/pool';
import { PubSubBus } from '../redis/client';
import { MatchWsHub } from '../ws/hub';
import { emitSimulatedBall, resetMatchCycle } from './matchService';

export function startDemoSimulator(hub: MatchWsHub, bus: PubSubBus): () => void {
  const lockKey = 'simulator:lock:demo';
  const lockTtl = Math.max(6000, config.demoBallIntervalMs * 2.5);
  let stopped = false;
  let runningTick = false;
  let cooldownUntil = 0;

  const tick = async () => {
    if (stopped || runningTick) return;
    runningTick = true;
    try {
      const hasLock = await bus.extendLock(lockKey, config.instanceId, lockTtl);
      if (!hasLock) return;

      const res = await pool.query(`SELECT status FROM matches WHERE id = 'demo'`);
      if (res.rowCount === 0) return;

      const status = res.rows[0].status;
      if (status === 'completed') {
        const now = Date.now();
        if (cooldownUntil === 0) {
          // Pause briefly on final result before starting next cycle
          cooldownUntil = now + Math.max(3000, config.demoBallIntervalMs);
          return;
        }
        if (now < cooldownUntil) return;
        cooldownUntil = 0;
        await resetMatchCycle('demo', hub);
      }

      await emitSimulatedBall({ matchId: 'demo', hub });
    } catch (err) {
      console.warn('[simulator] Tick error:', (err as Error).message);
    } finally {
      runningTick = false;
    }
  };

  // Emit first ball promptly on cold boot if demo has 0 balls, then loop at configured interval
  const initialTimer = setTimeout(() => {
    void tick();
  }, 800);

  const timer = setInterval(() => {
    void tick();
  }, config.demoBallIntervalMs);

  return () => {
    stopped = true;
    clearTimeout(initialTimer);
    clearInterval(timer);
  };
}
