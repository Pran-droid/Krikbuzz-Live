import { BallMessage, ChatMessage, InningsSummary, LeaderboardEntry } from './types';

export type WsStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';

export type WsEvent =
  | BallMessage
  | { type: 'commentary'; matchId: string; seq: number; commentary: string }
  | { type: 'chat'; matchId: string; message: ChatMessage }
  | { type: 'leaderboard'; matchId: string; leaderboard: LeaderboardEntry[] }
  | ({ type: 'innings_summary'; matchId: string } & InningsSummary)
  | { type: 'match_reset'; matchId: string; cycle: number; seq: number };

export function buildWsUrl(matchId: string, sinceSeq: number): string {
  if (typeof window === 'undefined') return '';
  // In local Next dev mode (:3000), connect directly to local Express WS (:4000) unless overridden
  const customBase = process.env.NEXT_PUBLIC_WS_URL;
  if (customBase) {
    return `${customBase.replace(/\/$/, '')}/ws?matchId=${encodeURIComponent(matchId)}&since=${sinceSeq}`;
  }
  const isLocalNextDev =
    window.location.port === '3000' && window.location.hostname === 'localhost';
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const host = isLocalNextDev ? 'localhost:4000' : window.location.host;
  return `${proto}//${host}/ws?matchId=${encodeURIComponent(matchId)}&since=${sinceSeq}`;
}

export class MatchWsClient {
  private matchId: string;
  private lastSeq: number;
  private ws: WebSocket | null = null;
  private closed = false;
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private onEvent: (ev: WsEvent) => void;
  private onStatus: (status: WsStatus) => void;

  constructor(options: {
    matchId: string;
    initialSince: number;
    onEvent: (ev: WsEvent) => void;
    onStatus: (status: WsStatus) => void;
  }) {
    this.matchId = options.matchId;
    this.lastSeq = options.initialSince;
    this.onEvent = options.onEvent;
    this.onStatus = options.onStatus;
  }

  updateLastSeq(seq: number) {
    if (seq > this.lastSeq) {
      this.lastSeq = seq;
    }
  }

  connect() {
    if (this.closed || typeof window === 'undefined') return;
    if (!navigator.onLine) {
      this.onStatus('offline');
      return;
    }

    this.onStatus(this.attempt === 0 ? 'connecting' : 'reconnecting');
    const url = buildWsUrl(this.matchId, this.lastSeq);
    const socket = new WebSocket(url);
    this.ws = socket;

    socket.onopen = () => {
      this.attempt = 0;
      this.onStatus('live');
    };

    socket.onmessage = (evt) => {
      try {
        const msg = JSON.parse(String(evt.data)) as WsEvent;
        if (msg.type === 'ball' && typeof msg.seq === 'number') {
          if (msg.seq <= this.lastSeq) return;
          this.lastSeq = msg.seq;
        }
        this.onEvent(msg);
      } catch {
        // Ignore malformed frame
      }
    };

    socket.onclose = () => {
      if (this.closed) return;
      this.scheduleReconnect();
    };

    socket.onerror = () => {
      socket.close();
    };
  }

  private scheduleReconnect() {
    if (this.closed) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      this.onStatus('offline');
      return;
    }
    this.onStatus('reconnecting');
    const baseDelay = Math.min(1000 * Math.pow(1.6, this.attempt), 10000);
    const jitter = Math.floor(Math.random() * 400);
    this.attempt += 1;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      this.connect();
    }, baseDelay + jitter);
  }

  forceReconnectNow() {
    if (this.closed) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.attempt = 0;
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
    this.connect();
  }

  destroy() {
    this.closed = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
    this.ws = null;
  }
}
