import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { config } from '../config';
import { pool } from '../db/pool';

export type UserRole = 'fan' | 'admin';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  createdAt?: string;
}

export interface JwtClaims {
  sub: string;
  email: string;
  name: string;
  role: UserRole;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

export function signToken(user: AuthUser): string {
  const claims: JwtClaims = {
    sub: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
  };
  return jwt.sign(claims, config.jwtSecret, { expiresIn: '7d' });
}

export function verifyToken(token: string): JwtClaims {
  const decoded = jwt.verify(token, config.jwtSecret) as jwt.JwtPayload;
  if (!decoded || typeof decoded.sub !== 'string' || typeof decoded.role !== 'string') {
    throw new Error('Invalid token payload');
  }
  return {
    sub: decoded.sub,
    email: String(decoded.email ?? ''),
    name: String(decoded.name ?? ''),
    role: decoded.role === 'admin' ? 'admin' : 'fan',
  };
}

export class AuthError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function signupFan(input: {
  email: string;
  password: string;
  name: string;
}): Promise<{ token: string; user: AuthUser }> {
  const email = String(input.email ?? '').trim().toLowerCase();
  const password = String(input.password ?? '');
  const name = String(input.name ?? '').trim();

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new AuthError(400, 'Please enter a valid email address.');
  }
  if (password.length < 6) {
    throw new AuthError(400, 'Password must be at least 6 characters.');
  }
  if (name.length < 1 || name.length > 80) {
    throw new AuthError(400, 'Name must be between 1 and 80 characters.');
  }

  const id = crypto.randomUUID();
  const passwordHash = hashPassword(password);

  try {
    // Role is hardcoded to 'fan' regardless of any request body fields
    const res = await pool.query(
      `INSERT INTO users (id, email, password_hash, name, role)
       VALUES ($1, $2, $3, $4, 'fan')
       RETURNING id, email, name, role, created_at`,
      [id, email, passwordHash, name],
    );
    const row = res.rows[0];
    const user: AuthUser = {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      createdAt: row.created_at?.toISOString?.(),
    };
    return { token: signToken(user), user };
  } catch (err: unknown) {
    const pgErr = err as { code?: string };
    if (pgErr.code === '23505') {
      throw new AuthError(409, 'An account with this email already exists.');
    }
    throw err;
  }
}

export async function loginUser(input: {
  email: string;
  password: string;
}): Promise<{ token: string; user: AuthUser }> {
  const email = String(input.email ?? '').trim().toLowerCase();
  const password = String(input.password ?? '');

  if (!email || !password) {
    throw new AuthError(400, 'Email and password are required.');
  }

  const res = await pool.query(
    `SELECT id, email, password_hash, name, role, created_at FROM users WHERE email = $1`,
    [email],
  );
  if (res.rowCount === 0) {
    throw new AuthError(401, 'Invalid email or password.');
  }

  const row = res.rows[0];
  if (!verifyPassword(password, row.password_hash)) {
    throw new AuthError(401, 'Invalid email or password.');
  }

  const user: AuthUser = {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    createdAt: row.created_at?.toISOString?.(),
  };
  return { token: signToken(user), user };
}

export async function getUserById(userId: string): Promise<AuthUser | null> {
  const res = await pool.query(
    `SELECT id, email, name, role, created_at FROM users WHERE id = $1`,
    [userId],
  );
  if (res.rowCount === 0) return null;
  const row = res.rows[0];
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    createdAt: row.created_at?.toISOString?.(),
  };
}

export async function ensureSeededAdminAndDemoMatch(): Promise<void> {
  const adminHash = hashPassword(config.adminPassword);
  await pool.query(
    `INSERT INTO users (id, email, password_hash, name, role)
     VALUES ($1, $2, $3, $4, 'admin')
     ON CONFLICT (email) DO UPDATE
       SET role = 'admin',
           password_hash = EXCLUDED.password_hash,
           name = EXCLUDED.name`,
    [crypto.randomUUID(), config.adminEmail, adminHash, config.adminName],
  );

  await pool.query(
    `INSERT INTO matches (
       id, title, team_a, team_b, max_overs, status, cycle, next_seq,
       current_innings, innings1_team, innings2_team
     )
     VALUES (
       'demo', 'India vs Australia — Live T20', 'India', 'Australia', $1,
       'live', 1, 1, 1, 'India', 'Australia'
     )
     ON CONFLICT (id) DO NOTHING`,
    [config.demoMaxOvers],
  );
}
