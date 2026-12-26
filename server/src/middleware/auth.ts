import { NextFunction, Request, Response } from 'express';
import { AuthUser, getUserById, verifyToken } from '../services/authService';

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header) return null;
  const [scheme, token] = header.split(' ');
  if (!scheme || scheme.toLowerCase() !== 'bearer' || !token) {
    return null;
  }
  return token.trim();
}

export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Authentication required (Bearer token missing).' });
      return;
    }
    const claims = verifyToken(token);
    const dbUser = await getUserById(claims.sub);
    if (!dbUser) {
      res.status(401).json({ error: 'User session is no longer valid.' });
      return;
    }
    req.user = dbUser;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired authentication token.' });
  }
}

export async function optionalAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const token = extractBearerToken(req);
    if (token) {
      const claims = verifyToken(token);
      const dbUser = await getUserById(claims.sub);
      if (dbUser) req.user = dbUser;
    }
  } catch {
    // Ignore optional invalid tokens
  }
  next();
}

export function requireAdmin(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (req.user.role !== 'admin') {
    res.status(403).json({ error: 'Admin role required.' });
    return;
  }
  next();
}
