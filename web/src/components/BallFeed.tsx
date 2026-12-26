'use client';

import { Sparkles, Trophy } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Skeleton } from '@/components/ui/skeleton';
import { BallMessage, InningsSummary } from '@/lib/types';

interface BallFeedProps {
  balls: BallMessage[];
  summaries: InningsSummary[];
  loading: boolean;
}

function getOutcomeChip(ball: BallMessage): { text: string; style: string } {
  if (ball.isWicket) {
    return {
      text: 'WICKET',
      style: 'bg-red-500/20 text-red-300 border-red-500/40',
    };
  }
  if (ball.extraType === 'wide') {
    return {
      text: `${ball.totalRuns} WD`,
      style: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
    };
  }
  if (ball.extraType === 'noball') {
    return {
      text: `${ball.totalRuns} NB`,
      style: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
    };
  }
  if (ball.runsBatter === 6) {
    return {
      text: 'SIX',
      style: 'bg-amber-500/25 text-amber-300 border-amber-400/50',
    };
  }
  if (ball.runsBatter === 4) {
    return {
      text: 'FOUR',
      style: 'bg-emerald-500/25 text-emerald-300 border-emerald-400/50',
    };
  }
  if (ball.extraType === 'bye' || ball.extraType === 'legbye') {
    return {
      text: `${ball.runsExtras} ${ball.extraType.toUpperCase()}`,
      style: 'bg-slate-700/70 text-slate-200 border-slate-600',
    };
  }
  return {
    text: `${ball.totalRuns} RUN${ball.totalRuns === 1 ? '' : 'S'}`,
    style: 'bg-slate-800 text-slate-300 border-slate-700',
  };
}

export function BallFeed({ balls, summaries, loading }: BallFeedProps) {
  const ordered = [...balls].sort((a, b) => b.seq - a.seq);

  return (
    <Card className="border-border/80 bg-card/90 shadow-lg flex flex-col">
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            Ball-by-Ball Commentary
          </CardTitle>
          <span className="text-xs font-mono text-muted-foreground">
            {balls.length} {balls.length === 1 ? 'delivery' : 'deliveries'}
          </span>
        </div>
      </CardHeader>
      <CardContent className="pt-0 space-y-3">
        {/* G2: Innings Summaries */}
        {summaries.map((sum) => (
          <div
            key={`${sum.cycle}-${sum.innings}`}
            className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 space-y-2"
          >
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-amber-300">
              <Trophy className="h-3.5 w-3.5" />
              Innings {sum.innings} AI Summary
            </div>
            <p className="text-sm text-slate-100">{sum.summaryText}</p>
            <ul className="space-y-1 text-xs text-slate-300 list-disc pl-4">
              {sum.highlights.map((h, idx) => (
                <li key={idx}>{h}</li>
              ))}
            </ul>
          </div>
        ))}

        {loading && ordered.length === 0 ? (
          <div className="space-y-2.5">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : ordered.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
            Waiting for the opening delivery…
          </div>
        ) : (
          <ScrollArea className="h-[420px] pr-3">
            <div className="space-y-2.5">
              {ordered.map((ball) => {
                const chip = getOutcomeChip(ball);
                return (
                  <article
                    key={ball.seq}
                    className="rounded-xl border border-border/70 bg-slate-950/50 p-3 space-y-1.5 transition-colors hover:border-emerald-500/30"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-bold text-slate-300">
                          Inn {ball.innings} · {ball.overNum - 1}.{ball.ballInOver}
                        </span>
                        <Badge variant="outline" className={`text-[11px] font-bold ${chip.style}`}>
                          {chip.text}
                        </Badge>
                      </div>
                      <span className="font-mono text-xs text-slate-400">
                        {ball.teamRuns}/{ball.teamWickets} · #{ball.seq}
                      </span>
                    </div>

                    <div className="text-xs text-slate-400">
                      <span className="text-slate-200 font-medium">{ball.bowler}</span> to{' '}
                      <span className="text-slate-200 font-medium">{ball.batter}</span>
                    </div>

                    <p className="text-sm text-slate-100 leading-snug flex items-start gap-1.5">
                      <Sparkles className="h-3.5 w-3.5 text-emerald-400 shrink-0 mt-0.5" />
                      <span>
                        {ball.commentary || (
                          <span className="text-slate-400 italic">
                            Generating AI commentary…
                          </span>
                        )}
                      </span>
                    </p>
                  </article>
                );
              })}
            </div>
          </ScrollArea>
        )}
      </CardContent>
    </Card>
  );
}
