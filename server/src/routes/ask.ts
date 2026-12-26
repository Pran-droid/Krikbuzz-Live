import { Router } from 'express';
import { optionalAuth } from '../middleware/auth';
import { PubSubBus } from '../redis/client';
import { answerMatchQuestion } from '../services/aiService';
import { getMatchFactsById, MatchError } from '../services/matchService';

export function createAskRouter(bus: PubSubBus) {
  const router = Router();

  router.post('/:id/ask', optionalAuth, async (req, res, next) => {
    try {
      const matchId = String(req.params.id);
      const question = String(req.body?.question ?? '').trim();
      if (!question || question.length > 350) {
        res.status(400).json({ error: 'Question must be between 1 and 350 characters.' });
        return;
      }

      const actorKey = req.user?.id || req.ip || 'anon';
      const rl = await bus.checkRateLimit(`ratelimit:ask:${actorKey}`, 20, 60_000);
      if (!rl.allowed) {
        res.status(429).json({
          error: `Too many questions. Try again in ${rl.retryAfterSec}s.`,
        });
        return;
      }

      const { facts } = await getMatchFactsById(matchId);
      const answer = await answerMatchQuestion(facts, question);
      res.json({ answer });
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
