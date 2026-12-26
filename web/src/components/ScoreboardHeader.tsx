'use client';

import { useState } from 'react';
import { ChevronDown, ChevronUp, Radio, WifiOff } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { BallMessage, InningsState, MatchSnapshot } from '@/lib/types';
import { WsStatus } from '@/lib/wsClient';

interface ScoreboardHeaderProps {
  match: MatchSnapshot | null;
  balls: BallMessage[];
  wsStatus: WsStatus;
  loading: boolean;
  offlineSavedAt: string | null;
}

function formatBallBadge(ball: BallMessage): { label: string; className: string } {
  if (ball.isWicket) {
    return {
      label: 'W',
      className: 'bg-red-500/20 text-red-300 border-red-500/40',
    };
  }
  if (ball.extraType === 'wide') {
    return {
      label: `${ball.totalRuns}wd`,
      className: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
    };
  }
  if (ball.extraType === 'noball') {
    return {
      label: `${ball.totalRuns}nb`,
      className: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
    };
  }
  if (ball.runsBatter === 6) {
    return {
      label: '6',
      className: 'bg-amber-500/25 text-amber-300 border-amber-400/50',
    };
  }
  if (ball.runsBatter === 4) {
    return {
      label: '4',
      className: 'bg-emerald-500/25 text-emerald-300 border-emerald-400/50',
    };
  }
  if (ball.extraType === 'bye' || ball.extraType === 'legbye') {
    return {
      label: `${ball.runsExtras}${ball.extraType === 'bye' ? 'b' : 'lb'}`,
      className: 'bg-slate-700/60 text-slate-200 border-slate-600',
    };
  }
  return {
    label: String(ball.totalRuns),
    className:
      ball.totalRuns === 0
        ? 'bg-slate-800/90 text-slate-400 border-slate-700'
        : 'bg-slate-700/70 text-slate-100 border-slate-600',
  };
}

function InningsTable({ innings }: { innings: InningsState }) {
  return (
    <div className="space-y-3 text-xs">
      <div className="flex items-center justify-between font-medium text-slate-300">
        <span>
          {innings.battingTeam} — {innings.runs}/{innings.wickets} ({innings.overs} ov)
        </span>
        <span className="text-slate-400">
          Extras {innings.extras.total} (wd {innings.extras.wide}, nb {innings.extras.noball}, b{' '}
          {innings.extras.bye}, lb {innings.extras.legbye})
        </span>
      </div>

      <div className="overflow-x-auto rounded-lg border border-border/70">
        <table className="w-full text-left">
          <thead className="bg-slate-900/80 text-[11px] uppercase tracking-wider text-slate-400">
            <tr>
              <th className="px-2.5 py-1.5">Batter</th>
              <th className="px-2 py-1.5 text-right">R</th>
              <th className="px-2 py-1.5 text-right">B</th>
              <th className="px-2 py-1.5 text-right">4s</th>
              <th className="px-2 py-1.5 text-right">6s</th>
              <th className="px-2.5 py-1.5 text-right">SR</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/50">
            {innings.batters.map((b) => (
              <tr key={b.name} className="bg-slate-950/30">
                <td className="px-2.5 py-1.5">
                  <div className="font-medium text-slate-100">
                    {b.name}
                    {!b.out && b.name === innings.striker ? ' *' : ''}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {b.out ? b.dismissal : 'not out'}
                  </div>
                </td>
                <td className="px-2 py-1.5 text-right font-mono font-semibold text-white">
                  {b.runs}
                </td>
                <td className="px-2 py-1.5 text-right font-mono text-slate-300">{b.balls}</td>
                <td className="px-2 py-1.5 text-right font-mono text-slate-300">{b.fours}</td>
                <td className="px-2 py-1.5 text-right font-mono text-slate-300">{b.sixes}</td>
                <td className="px-2.5 py-1.5 text-right font-mono text-slate-300">
                  {b.strikeRate.toFixed(1)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {innings.bowlers.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-border/70">
          <table className="w-full text-left">
            <thead className="bg-slate-900/80 text-[11px] uppercase tracking-wider text-slate-400">
              <tr>
                <th className="px-2.5 py-1.5">Bowler</th>
                <th className="px-2 py-1.5 text-right">O</th>
                <th className="px-2 py-1.5 text-right">M</th>
                <th className="px-2 py-1.5 text-right">R</th>
                <th className="px-2 py-1.5 text-right">W</th>
                <th className="px-2.5 py-1.5 text-right">Econ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {innings.bowlers.map((bw) => (
                <tr key={bw.name} className="bg-slate-950/30">
                  <td className="px-2.5 py-1.5 font-medium text-slate-100">{bw.name}</td>
                  <td className="px-2 py-1.5 text-right font-mono text-slate-300">{bw.overs}</td>
                  <td className="px-2 py-1.5 text-right font-mono text-slate-300">{bw.maidens}</td>
                  <td className="px-2 py-1.5 text-right font-mono text-slate-300">{bw.runs}</td>
                  <td className="px-2 py-1.5 text-right font-mono font-semibold text-emerald-400">
                    {bw.wickets}
                  </td>
                  <td className="px-2.5 py-1.5 text-right font-mono text-slate-300">
                    {bw.economy.toFixed(2)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function ScoreboardHeader({
  match,
  balls,
  wsStatus,
  loading,
  offlineSavedAt,
}: ScoreboardHeaderProps) {
  const [showFullCard, setShowFullCard] = useState(false);

  if (loading && !match) {
    return (
      <Card className="border-border/80 bg-card/90 shadow-lg">
        <CardContent className="p-4 sm:p-5 space-y-3">
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-4 w-full" />
        </CardContent>
      </Card>
    );
  }

  if (!match) {
    return (
      <Card className="border-border/80 bg-card/90">
        <CardContent className="p-5 text-sm text-muted-foreground">
          No active match data available yet.
        </CardContent>
      </Card>
    );
  }

  const inn1 = match.facts.innings1;
  const inn2 = match.facts.innings2;
  const active = match.currentInnings === 2 && inn2 ? inn2 : inn1;
  const recentSix = balls.filter((b) => b.cycle === match.cycle).slice(-6);

  const strikerStats = active.batters.find((b) => b.name === active.striker);
  const nonStrikerStats = active.batters.find((b) => b.name === active.nonStriker);
  const bowlerStats = active.bowlers.find((b) => b.name === active.currentBowler);

  return (
    <Card className="border-emerald-500/20 bg-gradient-to-br from-[#0f172a] via-[#0e1525] to-[#0a131f] shadow-xl">
      <CardContent className="p-4 sm:p-5 space-y-4">
        {/* Top bar */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {wsStatus === 'live' ? (
              <Badge className="bg-emerald-500/15 text-emerald-300 border border-emerald-500/40 gap-1.5">
                <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                LIVE · Cycle #{match.cycle}
              </Badge>
            ) : wsStatus === 'offline' ? (
              <Badge className="bg-amber-500/15 text-amber-300 border border-amber-500/40 gap-1.5">
                <WifiOff className="h-3 w-3" />
                OFFLINE SNAPSHOT
              </Badge>
            ) : (
              <Badge className="bg-sky-500/15 text-sky-300 border border-sky-500/40 gap-1.5">
                <Radio className="h-3 w-3 animate-pulse" />
                {wsStatus === 'reconnecting' ? 'RECONNECTING…' : 'CONNECTING…'}
              </Badge>
            )}
            <span className="text-xs font-medium text-slate-400">{match.title}</span>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setShowFullCard((v) => !v)}
            aria-expanded={showFullCard}
            className="h-7 px-2.5 text-xs text-slate-300 hover:text-white"
          >
            {showFullCard ? (
              <>
                Hide Scorecard <ChevronUp className="ml-1 h-3.5 w-3.5" />
              </>
            ) : (
              <>
                Full Scorecard <ChevronDown className="ml-1 h-3.5 w-3.5" />
              </>
            )}
          </Button>
        </div>

        {/* Live accessible score region */}
        <div aria-live="polite" className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
          <div className="space-y-1.5">
            {inn2 && (
              <div className="text-xs text-slate-400 font-mono">
                {inn1.battingTeam}: {inn1.runs}/{inn1.wickets} ({inn1.overs} ov) · Target{' '}
                {match.target}
              </div>
            )}
            <div className="flex flex-wrap items-baseline gap-3">
              <span className="text-lg sm:text-xl font-bold tracking-tight text-white">
                {active.battingTeam}
              </span>
              <span className="text-3xl sm:text-4xl font-extrabold font-mono tracking-tight text-emerald-400">
                {active.runs}/{active.wickets}
              </span>
              <span className="text-sm sm:text-base font-mono text-slate-300">
                ({active.overs} / {match.maxOvers} ov)
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-300">
              <span>
                CRR: <strong className="font-mono text-white">{active.runRate.toFixed(2)}</strong>
              </span>
              {match.requiredRuns !== null && match.currentInnings === 2 && !match.resultText && (
                <span>
                  Need <strong className="font-mono text-amber-300">{match.requiredRuns}</strong>{' '}
                  runs · RRR{' '}
                  <strong className="font-mono text-amber-300">
                    {(match.requiredRunRate ?? 0).toFixed(2)}
                  </strong>
                </span>
              )}
              {match.resultText && (
                <span className="font-semibold text-amber-300">{match.resultText}</span>
              )}
            </div>
          </div>

          {/* Last 6 balls strip */}
          <div className="flex flex-col sm:items-end gap-1">
            <span className="text-[11px] uppercase tracking-wider text-slate-400">
              Recent Balls
            </span>
            <div className="flex flex-wrap gap-1.5">
              {recentSix.length === 0 ? (
                <span className="text-xs text-slate-500">Waiting for first ball…</span>
              ) : (
                recentSix.map((ball) => {
                  const style = formatBallBadge(ball);
                  return (
                    <span
                      key={ball.seq}
                      title={`${ball.overNum - 1}.${ball.ballInOver} ${ball.batter}`}
                      className={`inline-flex h-7 min-w-7 items-center justify-center rounded-full border px-2 font-mono text-xs font-bold ${style.className}`}
                    >
                      {style.label}
                    </span>
                  );
                })
              )}
            </div>
          </div>
        </div>

        {/* Crease & bowler strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 rounded-lg bg-slate-950/50 border border-border/60 p-2.5 text-xs">
          <div className="flex items-center justify-between sm:block">
            <span className="text-slate-400">Striker: </span>
            <span className="font-medium text-white">
              {active.striker}
              {strikerStats ? ` ${strikerStats.runs}(${strikerStats.balls})` : ''} *
            </span>
          </div>
          <div className="flex items-center justify-between sm:block">
            <span className="text-slate-400">Non-striker: </span>
            <span className="font-medium text-slate-200">
              {active.nonStriker}
              {nonStrikerStats ? ` ${nonStrikerStats.runs}(${nonStrikerStats.balls})` : ''}
            </span>
          </div>
          <div className="flex items-center justify-between sm:block">
            <span className="text-slate-400">Bowler: </span>
            <span className="font-medium text-emerald-300">
              {active.currentBowler}
              {bowlerStats
                ? ` ${bowlerStats.wickets}-${bowlerStats.runs} (${bowlerStats.overs})`
                : ''}
            </span>
          </div>
        </div>

        {wsStatus === 'offline' && offlineSavedAt && (
          <div className="rounded-md bg-amber-500/10 border border-amber-500/30 px-3 py-1.5 text-xs text-amber-200">
            Offline PWA mode active — showing last synced scorecard from{' '}
            {new Date(offlineSavedAt).toLocaleTimeString()}.
          </div>
        )}

        {showFullCard && (
          <div className="pt-2 space-y-5 border-t border-border/60">
            <InningsTable innings={inn1} />
            {inn2 && <InningsTable innings={inn2} />}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
