import { BallMessage, MatchSnapshot } from './types';

const SNAPSHOT_KEY_PREFIX = 'krikbuzz_snapshot_v1_';
const BALLS_KEY_PREFIX = 'krikbuzz_balls_v1_';
const TOKEN_KEY = 'krikbuzz_token_v1';
const USER_KEY = 'krikbuzz_user_v1';

export interface CachedMatchData {
  match: MatchSnapshot;
  balls: BallMessage[];
  savedAt: string;
}

export function saveAuthSession(token: string, userJson: string): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, userJson);
  } catch {
    // Ignore storage quota errors
  }
}

export function loadAuthSession(): { token: string | null; userRaw: string | null } {
  if (typeof window === 'undefined') return { token: null, userRaw: null };
  try {
    return {
      token: localStorage.getItem(TOKEN_KEY),
      userRaw: localStorage.getItem(USER_KEY),
    };
  } catch {
    return { token: null, userRaw: null };
  }
}

export function clearAuthSession(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  } catch {
    // Ignore
  }
}

export function saveOfflineMatchCache(
  matchId: string,
  match: MatchSnapshot,
  balls: BallMessage[],
): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(
      `${SNAPSHOT_KEY_PREFIX}${matchId}`,
      JSON.stringify({ match, savedAt: new Date().toISOString() }),
    );
    // Keep most recent 150 balls to remain compact in localStorage
    localStorage.setItem(
      `${BALLS_KEY_PREFIX}${matchId}`,
      JSON.stringify(balls.slice(-150)),
    );
  } catch {
    // Ignore quota errors
  }
}

export function loadOfflineMatchCache(matchId: string): CachedMatchData | null {
  if (typeof window === 'undefined') return null;
  try {
    const rawSnap = localStorage.getItem(`${SNAPSHOT_KEY_PREFIX}${matchId}`);
    if (!rawSnap) return null;
    const parsedSnap = JSON.parse(rawSnap) as { match: MatchSnapshot; savedAt: string };
    const rawBalls = localStorage.getItem(`${BALLS_KEY_PREFIX}${matchId}`);
    const parsedBalls = rawBalls ? (JSON.parse(rawBalls) as BallMessage[]) : [];
    return {
      match: parsedSnap.match,
      balls: parsedBalls,
      savedAt: parsedSnap.savedAt,
    };
  } catch {
    return null;
  }
}
