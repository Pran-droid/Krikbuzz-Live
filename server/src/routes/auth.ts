import { Router } from 'express';
import { requireAuth } from '../middleware/auth';
import { AuthError, loginUser, signupFan } from '../services/authService';

export function createAuthRouter() {
  const router = Router();

  router.post('/signup', async (req, res, next) => {
    try {
      const { email, password, name } = req.body ?? {};
      const result = await signupFan({ email, password, name });
      res.status(201).json(result);
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.post('/login', async (req, res, next) => {
    try {
      const { email, password } = req.body ?? {};
      const result = await loginUser({ email, password });
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.get('/me', requireAuth, (req, res) => {
    res.json({ user: req.user });
  });

  return router;
}
