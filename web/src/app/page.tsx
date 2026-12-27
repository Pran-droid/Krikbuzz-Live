'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import {
  Bell,
  BellOff,
  LogOut,
  Play,
  RefreshCw,
  Shield,
  User as UserIcon,
} from 'lucide-react';
import { AskMatchPanel } from '@/components/AskMatchPanel';
import { AuthModal } from '@/components/AuthModal';
import { BallFeed } from '@/components/BallFeed';
import { FanChatPanel } from '@/components/FanChatPanel';
import { LeaderboardPanel } from '@/components/LeaderboardPanel';
import { PredictionsPanel } from '@/components/PredictionsPanel';
import { ScoreboardHeader } from '@/components/ScoreboardHeader';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api } from '@/lib/api';
import {
  clearAuthSession,
  loadAuthSession,
  loadOfflineMatchCache,
  saveAuthSession,
  saveOfflineMatchCache,
} from '@/lib/offlineStore';
import {
  disableWicketPushNotifications,
  enableWicketPushNotifications,
  getAlertsEnabledState,
  isPushSupported,
  notifyWicketFromLiveBall,
  registerServiceWorker,
} from '@/lib/pushClient';
import {
  AuthUser,
  BallMessage,
  ChatMessage,
  LeaderboardEntry,
  MatchSnapshot,
  PredictionBucket,
  PredictionRecord,
} from '@/lib/types';
import { MatchWsClient, WsEvent, WsStatus } from '@/lib/wsClient';

const DEFAULT_MATCH_ID = 'demo';

export default function MatchCentrePage() {
  const [match, setMatch] = useState<MatchSnapshot | null>(null);
  const [balls, setBalls] = useState<BallMessage[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [myPredictions, setMyPredictions] = useState<PredictionRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [wsStatus, setWsStatus] = useState<WsStatus>('connecting');
  const [offlineSavedAt, setOfflineSavedAt] = useState<string | null>(null);

  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const [pushSupported, setPushSupported] = useState(false);
  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushNotice, setPushNotice] = useState<string | null>(null);
  const [wicketToast, setWicketToast] = useState<string | null>(null);
  const [simBusy, setSimBusy] = useState(false);

  const wsRef = useRef<MatchWsClient | null>(null);
  const matchRef = useRef<MatchSnapshot | null>(null);
  const tokenRef = useRef<string | null>(null);
  const pushEnabledRef = useRef<boolean>(false);
  const wicketTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    matchRef.current = match;
  }, [match]);

  useEffect(() => {
    tokenRef.current = token;
  }, [token]);

  useEffect(() => {
    pushEnabledRef.current = pushEnabled;
  }, [pushEnabled]);

  const refreshMatchMeta = useCallback(async (activeToken?: string | null) => {
    try {
      const [{ matches }, lbRes] = await Promise.all([
        api.getMatches(),
        api.getLeaderboard(DEFAULT_MATCH_ID),
      ]);
      const primary = matches.find((m) => m.id === DEFAULT_MATCH_ID) || matches[0] || null;
      if (primary) {
        setMatch(primary);
      }
      setLeaderboard(lbRes.leaderboard);
      if (activeToken) {
        const predRes = await api.getMyPredictions(DEFAULT_MATCH_ID, activeToken);
        setMyPredictions(predRes.predictions);
      }
    } catch {
      // Non-fatal background refresh
    }
  }, []);

  const bootstrap = useCallback(async (activeToken: string | null) => {
    setLoading(true);
    setError(null);
    try {
      const [matchesRes, ballsRes, lbRes, chatRes] = await Promise.all([
        api.getMatches(),
        api.getBallsSince(DEFAULT_MATCH_ID, 0),
        api.getLeaderboard(DEFAULT_MATCH_ID),
        api.getChat(DEFAULT_MATCH_ID),
      ]);

      const primary =
        matchesRes.matches.find((m) => m.id === DEFAULT_MATCH_ID) ||
        matchesRes.matches[0] ||
        null;

      const sortedBalls = [...ballsRes.balls].sort((a, b) => a.seq - b.seq);
      const currentCycleBalls = primary
        ? sortedBalls.filter((b) => b.cycle === primary.cycle)
        : sortedBalls;

      setMatch(primary);
      setBalls(currentCycleBalls);
      setLeaderboard(lbRes.leaderboard);
      setChatMessages(chatRes.messages);
      setOfflineSavedAt(null);

      if (primary) {
        saveOfflineMatchCache(primary.id, primary, currentCycleBalls);
      }

      if (activeToken) {
        const predRes = await api.getMyPredictions(DEFAULT_MATCH_ID, activeToken).catch(() => ({
          predictions: [],
        }));
        setMyPredictions(predRes.predictions);
      }

      const maxSeq = sortedBalls.length
        ? sortedBalls[sortedBalls.length - 1].seq
        : primary?.latestSeq ?? 0;
      return maxSeq;
    } catch (err) {
      const cached = loadOfflineMatchCache(DEFAULT_MATCH_ID);
      if (cached) {
        setMatch(cached.match);
        setBalls(cached.balls);
        setOfflineSavedAt(cached.savedAt);
        setWsStatus('offline');
      } else {
        setError((err as Error).message || 'Unable to connect to match server.');
      }
      return 0;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    let initialToken: string | null = null;

    async function start() {
      const saved = loadAuthSession();
      if (saved.token && saved.userRaw) {
        try {
          initialToken = saved.token;
          const parsedUser = JSON.parse(saved.userRaw) as AuthUser;
          if (!cancelled) {
            setToken(saved.token);
            setUser(parsedUser);
          }
        } catch {
          clearAuthSession();
        }
      }

      void registerServiceWorker();
      if (!cancelled) {
        setPushSupported(isPushSupported());
      }
      void getAlertsEnabledState()
        .then((enabled) => {
          if (!cancelled) setPushEnabled(enabled);
        })
        .catch(() => {});

      const initialSeq = await bootstrap(initialToken);
      if (cancelled) return;

      const client = new MatchWsClient({
        matchId: DEFAULT_MATCH_ID,
        initialSince: initialSeq,
        onStatus: (status) => setWsStatus(status),
        onEvent: (ev: WsEvent) => {
          if (ev.type === 'ball') {
            setBalls((prev) => {
              if (prev.some((b) => b.seq === ev.seq)) return prev;
              const sameCycle = prev.filter((b) => b.cycle === ev.cycle);
              const next = [...sameCycle, ev].sort((a, b) => a.seq - b.seq);
              if (matchRef.current) {
                saveOfflineMatchCache(matchRef.current.id, matchRef.current, next);
              }
              return next;
            });

            // Immediately reflect live score, batters, bowlers, and extras on the scoreboard header
            setMatch((prev) => {
              if (!prev) return prev;
              const isInn2 = ev.innings === 2;
              const currentFacts = prev.facts;
              const baseInn = isInn2 ? currentFacts.innings2 : currentFacts.innings1;

              const patchInnings = (inn: NonNullable<typeof baseInn>) => {
                const nextBatters = [...inn.batters];
                const findOrAddBatter = (name: string) => {
                  const idx = nextBatters.findIndex((b) => b.name === name);
                  if (idx !== -1) return idx;
                  nextBatters.push({
                    name,
                    runs: 0,
                    balls: 0,
                    fours: 0,
                    sixes: 0,
                    strikeRate: 0,
                    out: false,
                    dismissal: null,
                    order: nextBatters.length + 1,
                  });
                  return nextBatters.length - 1;
                };

                const batIdx = findOrAddBatter(ev.batter);
                findOrAddBatter(ev.nonStriker);
                const bat = { ...nextBatters[batIdx] };
                if (ev.extraType !== 'wide') {
                  bat.balls += 1;
                  bat.runs += ev.runsBatter;
                  if (ev.runsBatter === 4) bat.fours += 1;
                  if (ev.runsBatter === 6) bat.sixes += 1;
                  bat.strikeRate =
                    bat.balls > 0 ? Number(((bat.runs * 100) / bat.balls).toFixed(2)) : 0;
                }
                if (ev.isWicket) {
                  const outName = ev.dismissedBatter || ev.batter;
                  if (outName === bat.name) {
                    bat.out = true;
                    bat.dismissal = ev.wicketType || 'out';
                  } else {
                    const outIdx = findOrAddBatter(outName);
                    nextBatters[outIdx] = {
                      ...nextBatters[outIdx],
                      out: true,
                      dismissal: ev.wicketType || 'out',
                    };
                  }
                }
                nextBatters[batIdx] = bat;

                const nextBowlers = [...inn.bowlers];
                let bowlIdx = nextBowlers.findIndex((bw) => bw.name === ev.bowler);
                if (bowlIdx === -1) {
                  nextBowlers.push({
                    name: ev.bowler,
                    balls: 0,
                    overs: '0.0',
                    maidens: 0,
                    runs: 0,
                    wickets: 0,
                    economy: 0,
                  });
                  bowlIdx = nextBowlers.length - 1;
                }
                const bw = { ...nextBowlers[bowlIdx] };
                const conceded =
                  ev.extraType === 'bye' || ev.extraType === 'legbye'
                    ? ev.runsBatter
                    : ev.totalRuns;
                bw.runs += conceded;
                if (ev.isLegal) bw.balls += 1;
                if (ev.isWicket && ev.wicketType !== 'run out') bw.wickets += 1;
                bw.overs = `${Math.floor(bw.balls / 6)}.${bw.balls % 6}`;
                bw.economy =
                  bw.balls > 0 ? Number(((bw.runs * 6) / bw.balls).toFixed(2)) : 0;
                nextBowlers[bowlIdx] = bw;

                const nextExtras = { ...inn.extras };
                if (ev.extraType) {
                  nextExtras.total += ev.runsExtras;
                  nextExtras[ev.extraType] += ev.runsExtras;
                }

                return {
                  ...inn,
                  runs: ev.teamRuns,
                  wickets: ev.teamWickets,
                  legalBalls: ev.legalBalls,
                  overs: ev.overs,
                  runRate: ev.runRate,
                  striker: ev.batter,
                  nonStriker: ev.nonStriker,
                  currentBowler: ev.bowler,
                  extras: nextExtras,
                  batters: nextBatters,
                  bowlers: nextBowlers,
                };
              };

              const updatedInnings = baseInn ? patchInnings(baseInn) : null;

              return {
                ...prev,
                cycle: ev.cycle,
                latestSeq: ev.seq,
                currentInnings: ev.innings,
                currentOver: ev.overNum,
                facts: {
                  innings1: !isInn2 && updatedInnings ? updatedInnings : currentFacts.innings1,
                  innings2: isInn2 && updatedInnings ? updatedInnings : currentFacts.innings2,
                },
              };
            });

            // Refresh full batting/bowling tables on wicket, over completion, or innings switch
            if (
              ev.isWicket ||
              (ev.isLegal && ev.legalBalls % 6 === 0) ||
              (matchRef.current && ev.innings !== matchRef.current.currentInnings) ||
              ev.legalBalls === 1
            ) {
              void refreshMatchMeta(tokenRef.current);
            }

            // Trigger deduplicated browser/SW wicket notification + visual banner if alerts are enabled
            if (ev.isWicket && pushEnabledRef.current) {
              void notifyWicketFromLiveBall(ev);
              setWicketToast(
                `WICKET! ${ev.dismissedBatter || ev.batter} OUT (${ev.wicketType || 'out'}) · ${ev.teamRuns}/${ev.teamWickets} (${ev.overs} ov)`,
              );
              if (wicketTimerRef.current) clearTimeout(wicketTimerRef.current);
              wicketTimerRef.current = setTimeout(() => setWicketToast(null), 6000);
            }
          } else if (ev.type === 'commentary') {
            setBalls((prev) =>
              prev.map((b) => (b.seq === ev.seq ? { ...b, commentary: ev.commentary } : b)),
            );
          } else if (ev.type === 'chat') {
            setChatMessages((prev) => {
              if (prev.some((m) => m.id === ev.message.id)) return prev;
              return [...prev.slice(-79), ev.message];
            });
          } else if (ev.type === 'leaderboard') {
            setLeaderboard(ev.leaderboard);
            void refreshMatchMeta(tokenRef.current);
          } else if (ev.type === 'innings_summary') {
            setMatch((prev) => {
              if (!prev) return prev;
              const filtered = prev.inningsSummaries.filter(
                (s) => !(s.cycle === ev.cycle && s.innings === ev.innings),
              );
              return {
                ...prev,
                inningsSummaries: [
                  ...filtered,
                  {
                    innings: ev.innings,
                    cycle: ev.cycle,
                    summaryText: ev.summaryText,
                    highlights: ev.highlights,
                  },
                ],
              };
            });
          } else if (ev.type === 'match_reset') {
            setBalls([]);
            setMyPredictions([]);
            void refreshMatchMeta(tokenRef.current);
          }
        },
      });

      wsRef.current = client;
      client.connect();
    }

    void start();

    const handleOnline = () => {
      setOfflineSavedAt(null);
      void refreshMatchMeta(tokenRef.current);
      wsRef.current?.forceReconnectNow();
    };
    const handleOffline = () => {
      setWsStatus('offline');
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      cancelled = true;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      if (wicketTimerRef.current) clearTimeout(wicketTimerRef.current);
      wsRef.current?.destroy();
    };
  }, [bootstrap, refreshMatchMeta]);

  // Persist offline cache whenever match or balls update
  useEffect(() => {
    if (match && balls.length > 0) {
      saveOfflineMatchCache(match.id, match, balls);
    }
  }, [match, balls]);

  const handleAuthSuccess = (newToken: string, newUser: AuthUser) => {
    setToken(newToken);
    setUser(newUser);
    saveAuthSession(newToken, JSON.stringify(newUser));
    void refreshMatchMeta(newToken);
  };

  const handleLogout = () => {
    setToken(null);
    setUser(null);
    setMyPredictions([]);
    clearAuthSession();
  };

  const handlePredict = async (
    innings: number,
    over: number,
    bucket: PredictionBucket,
  ) => {
    if (!token) throw new Error('Sign in required.');
    const res = await api.placePrediction(DEFAULT_MATCH_ID, token, {
      innings,
      over,
      bucket,
    });
    setMyPredictions((prev) => [...prev, res.prediction]);
  };

  const handleSendChat = async (text: string) => {
    if (!token) throw new Error('Sign in required.');
    const res = await api.sendChat(DEFAULT_MATCH_ID, token, text);
    setChatMessages((prev) => {
      if (prev.some((m) => m.id === res.message.id)) return prev;
      return [...prev.slice(-79), res.message];
    });
  };

  const handleAsk = async (question: string) => {
    const res = await api.askMatch(DEFAULT_MATCH_ID, question, token);
    return res.answer;
  };

  const handleTogglePush = async () => {
    setPushNotice(null);
    try {
      if (pushEnabled) {
        await disableWicketPushNotifications();
        setPushEnabled(false);
        setPushNotice('Wicket push notifications turned off.');
      } else {
        const res = await enableWicketPushNotifications(token);
        setPushEnabled(true);
        setPushNotice(res.detail);
      }
    } catch (err) {
      setPushNotice((err as Error).message);
    }
  };

  const handleAdminSimulate = async (override?: {
    runsBatter?: number;
    isWicket?: boolean;
    wicketType?: string;
    reset?: boolean;
  }) => {
    if (!token) return;
    setSimBusy(true);
    try {
      await api.simulateBall(DEFAULT_MATCH_ID, token, override);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSimBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[radial-gradient(ellipse_at_top,_rgba(16,185,129,0.12),_transparent_55%)]">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-1.5 focus:text-primary-foreground"
      >
        Skip to match centre
      </a>

      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-border/70 bg-background/90 backdrop-blur-md">
        <div className="mx-auto max-w-7xl px-3 sm:px-6 h-14 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Image
              src="/icons/flaming-cricket-ball-logo.avif"
              alt="Krikbuzz Live logo"
              width={36}
              height={36}
              priority
              className="h-9 w-9 rounded-lg bg-white p-0.5 object-contain border border-emerald-400/40 shadow-sm"
            />
            <div>
              <h1 className="text-sm sm:text-base font-bold tracking-tight text-white leading-none">
                Krikbuzz Live
              </h1>
              <p className="text-[11px] text-slate-400 hidden sm:block">
                Real-time match centre · AI commentary & predictions
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {pushSupported && (
              <Button
                type="button"
                variant={pushEnabled ? 'secondary' : 'outline'}
                size="sm"
                onClick={() => void handleTogglePush()}
                aria-label={pushEnabled ? 'Disable wicket push alerts' : 'Enable wicket push alerts'}
                className="h-8 px-2.5 text-xs gap-1.5"
              >
                {pushEnabled ? (
                  <>
                    <Bell className="h-3.5 w-3.5 text-emerald-400" />
                    <span className="hidden sm:inline">Wicket Alerts On</span>
                  </>
                ) : (
                  <>
                    <BellOff className="h-3.5 w-3.5 text-slate-400" />
                    <span className="hidden sm:inline">Wicket Alerts</span>
                  </>
                )}
              </Button>
            )}

            {user ? (
              <div className="flex items-center gap-2">
                <Badge variant="secondary" className="gap-1.5 py-1 px-2.5 text-xs">
                  {user.role === 'admin' ? (
                    <Shield className="h-3 w-3 text-amber-400" />
                  ) : (
                    <UserIcon className="h-3 w-3 text-emerald-400" />
                  )}
                  <span className="max-w-[100px] truncate">{user.name}</span>
                </Badge>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={handleLogout}
                  aria-label="Sign out"
                >
                  <LogOut className="h-4 w-4" />
                </Button>
              </div>
            ) : (
              <Button type="button" size="sm" onClick={() => setAuthModalOpen(true)}>
                Sign In
              </Button>
            )}
          </div>
        </div>
      </header>

      <main
        id="main-content"
        className="flex-1 mx-auto w-full max-w-7xl px-3 sm:px-6 py-4 space-y-4"
      >
        {wicketToast && (
          <Alert className="border-red-500/50 bg-red-500/15 py-2.5 animate-in fade-in">
            <AlertDescription className="text-xs font-semibold text-red-200 flex items-center justify-between">
              <span>{wicketToast}</span>
              <button
                type="button"
                onClick={() => setWicketToast(null)}
                className="text-red-300 underline ml-3"
              >
                Dismiss
              </button>
            </AlertDescription>
          </Alert>
        )}

        {pushNotice && (
          <Alert className="border-emerald-500/30 bg-emerald-500/10 py-2">
            <AlertDescription className="text-xs text-emerald-200 flex items-center justify-between">
              <span>{pushNotice}</span>
              <button
                type="button"
                onClick={() => setPushNotice(null)}
                className="text-slate-300 underline ml-3"
              >
                Dismiss
              </button>
            </AlertDescription>
          </Alert>
        )}

        {error && (
          <Alert variant="destructive" className="py-2.5">
            <AlertDescription className="text-xs flex items-center justify-between gap-2">
              <span>{error}</span>
              <Button
                type="button"
                size="xs"
                variant="secondary"
                onClick={() => void bootstrap(token)}
              >
                <RefreshCw className="h-3 w-3 mr-1" /> Retry
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {user?.role === 'admin' && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-medium text-amber-200 flex items-center gap-1.5">
              <Shield className="h-4 w-4 text-amber-400" />
              Admin Match Simulator Controls
            </div>
            <div className="flex flex-wrap gap-1.5">
              <Button
                type="button"
                size="xs"
                disabled={simBusy}
                onClick={() => void handleAdminSimulate()}
              >
                <Play className="h-3 w-3 mr-1" /> Next Ball
              </Button>
              <Button
                type="button"
                size="xs"
                variant="secondary"
                disabled={simBusy}
                onClick={() => void handleAdminSimulate({ runsBatter: 4 })}
              >
                +4 Runs
              </Button>
              <Button
                type="button"
                size="xs"
                variant="secondary"
                disabled={simBusy}
                onClick={() => void handleAdminSimulate({ runsBatter: 6 })}
              >
                +6 Runs
              </Button>
              <Button
                type="button"
                size="xs"
                variant="destructive"
                disabled={simBusy}
                onClick={() =>
                  void handleAdminSimulate({ isWicket: true, wicketType: 'bowled' })
                }
              >
                Wicket
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={simBusy}
                onClick={() => void handleAdminSimulate({ reset: true })}
              >
                Reset Cycle
              </Button>
            </div>
          </div>
        )}

        {/* Always-visible Live Scoreboard */}
        <ScoreboardHeader
          match={match}
          balls={balls}
          wsStatus={wsStatus}
          loading={loading}
          offlineSavedAt={offlineSavedAt}
        />

        {/* Mobile Tabbed View (< lg) */}
        <div className="lg:hidden">
          <Tabs defaultValue="feed" className="space-y-3">
            <TabsList className="grid w-full grid-cols-4 bg-card border border-border/70">
              <TabsTrigger value="feed" className="text-xs">
                Feed
              </TabsTrigger>
              <TabsTrigger value="predict" className="text-xs">
                Predict
              </TabsTrigger>
              <TabsTrigger value="chat" className="text-xs">
                Chat
              </TabsTrigger>
              <TabsTrigger value="ask" className="text-xs">
                Ask AI
              </TabsTrigger>
            </TabsList>

            <TabsContent value="feed" className="mt-0">
              <BallFeed
                balls={balls}
                summaries={match?.inningsSummaries ?? []}
                loading={loading}
              />
            </TabsContent>

            <TabsContent value="predict" className="mt-0 space-y-4">
              <PredictionsPanel
                match={match}
                user={user}
                myPredictions={myPredictions}
                onPredict={handlePredict}
                onOpenAuth={() => setAuthModalOpen(true)}
              />
              <LeaderboardPanel
                entries={leaderboard}
                loading={loading}
                currentUserId={user?.id}
              />
            </TabsContent>

            <TabsContent value="chat" className="mt-0">
              <FanChatPanel
                messages={chatMessages}
                user={user}
                onSend={handleSendChat}
                onOpenAuth={() => setAuthModalOpen(true)}
              />
            </TabsContent>

            <TabsContent value="ask" className="mt-0">
              <AskMatchPanel onAsk={handleAsk} />
            </TabsContent>
          </Tabs>
        </div>

        {/* Desktop 3-Column Match Centre (>= lg) */}
        <div className="hidden lg:grid lg:grid-cols-12 gap-4 items-start">
          <div className="lg:col-span-5">
            <BallFeed
              balls={balls}
              summaries={match?.inningsSummaries ?? []}
              loading={loading}
            />
          </div>
          <div className="lg:col-span-3 space-y-4">
            <PredictionsPanel
              match={match}
              user={user}
              myPredictions={myPredictions}
              onPredict={handlePredict}
              onOpenAuth={() => setAuthModalOpen(true)}
            />
            <LeaderboardPanel
              entries={leaderboard}
              loading={loading}
              currentUserId={user?.id}
            />
          </div>
          <div className="lg:col-span-4 space-y-4">
            <AskMatchPanel onAsk={handleAsk} />
            <FanChatPanel
              messages={chatMessages}
              user={user}
              onSend={handleSendChat}
              onOpenAuth={() => setAuthModalOpen(true)}
            />
          </div>
        </div>
      </main>

      <AuthModal
        open={authModalOpen}
        onOpenChange={setAuthModalOpen}
        onSuccess={handleAuthSuccess}
      />
    </div>
  );
}
