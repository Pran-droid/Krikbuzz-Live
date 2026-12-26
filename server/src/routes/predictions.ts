import { Router } from 'express';
import { requireAuth } from '../middleware/auth';
import {
  getLeaderboard,
  getUserPredictions,
  placePrediction,
  PredictionError,
} from '../services/predictionService';

export function createPredictionsRouter() {
  const router = Router({ mergeParams: true });

  router.post('/:id/predictions', requireAuth, async (req, res, next) => {
    try {
      const matchId = String(req.params.id);
      const { innings, over, bucket } = req.body ?? {};
      const prediction = await placePrediction({
        matchId,
        userId: req.user!.id,
        innings: Number(innings),
        over: Number(over),
        bucket: String(bucket ?? ''),
      });
      res.status(201).json({ prediction });
    } catch (err) {
      if (err instanceof PredictionError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.get('/:id/predictions/me', requireAuth, async (req, res, next) => {
    try {
      const matchId = String(req.params.id);
      const predictions = await getUserPredictions(matchId, req.user!.id);
      res.json({ predictions });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/leaderboard', async (req, res, next) => {
    try {
      const matchId = String(req.params.id);
      const leaderboard = await getLeaderboard(matchId);
      res.json({ leaderboard });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
