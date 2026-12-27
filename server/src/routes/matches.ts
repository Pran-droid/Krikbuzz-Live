import { Router } from 'express';
import { SimulatedDeliveryInput } from '../domain/cricket';
import { requireAdmin, requireAuth } from '../middleware/auth';
import { markViewerActive } from '../services/aiService';
import {
  emitSimulatedBall,
  getBallsSince,
  getMatchFactsById,
  listMatchesWithSnapshot,
  MatchError,
  resetMatchCycle,
} from '../services/matchService';
import { MatchWsHub } from '../ws/hub';

export function createMatchesRouter(getHub: () => MatchWsHub | undefined) {
  const router = Router();

  router.get('/', async (_req, res, next) => {
    try {
      markViewerActive();
      const matches = await listMatchesWithSnapshot();
      res.json({ matches });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', async (req, res, next) => {
    try {
      markViewerActive();
      const id = String(req.params.id);
      const data = await getMatchFactsById(id);
      res.json(data);
    } catch (err) {
      if (err instanceof MatchError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.get('/:id/balls', async (req, res, next) => {
    try {
      markViewerActive();
      const id = String(req.params.id);
      const rawSince = req.query.since;
      const parsed = rawSince !== undefined ? Number(rawSince) : 0;
      const since = Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : 0;
      const balls = await getBallsSince(id, since);
      res.json({ balls });
    } catch (err) {
      if (err instanceof MatchError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.post('/:id/simulate', requireAuth, requireAdmin, async (req, res, next) => {
    try {
      const id = String(req.params.id);
      const body = req.body && typeof req.body === 'object' ? req.body : {};

      if (body.reset === true) {
        const reset = await resetMatchCycle(id, getHub());
        res.json({ reset });
        return;
      }

      const hasOverride =
        body.runsBatter !== undefined ||
        body.runsExtras !== undefined ||
        body.extraType !== undefined ||
        body.isWicket !== undefined ||
        body.wicketType !== undefined;

      const override: SimulatedDeliveryInput | undefined = hasOverride
        ? {
            runsBatter: body.runsBatter !== undefined ? Number(body.runsBatter) : 0,
            runsExtras: body.runsExtras !== undefined ? Number(body.runsExtras) : 0,
            extraType: body.extraType ?? null,
            isWicket: Boolean(body.isWicket),
            wicketType: body.wicketType ? String(body.wicketType) : null,
          }
        : undefined;

      const result = await emitSimulatedBall({
        matchId: id,
        override,
        hub: getHub(),
      });
      res.json(result);
    } catch (err) {
      if (err instanceof MatchError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  return router;
}
