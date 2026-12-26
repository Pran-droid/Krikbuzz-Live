'use client';

import { Award } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { LeaderboardEntry } from '@/lib/types';

interface LeaderboardPanelProps {
  entries: LeaderboardEntry[];
  loading: boolean;
  currentUserId?: string;
}

export function LeaderboardPanel({
  entries,
  loading,
  currentUserId,
}: LeaderboardPanelProps) {
  return (
    <Card className="border-border/80 bg-card/90 shadow-lg">
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold flex items-center gap-2">
          <Award className="h-4 w-4 text-amber-400" />
          Live Leaderboard
        </CardTitle>
      </CardHeader>
      <CardContent className="pt-0">
        {loading && entries.length === 0 ? (
          <div className="space-y-2">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
          </div>
        ) : entries.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
            No predictions scored yet. Pick the next over bucket to claim #1!
          </div>
        ) : (
          <div className="space-y-1.5">
            {entries.slice(0, 10).map((entry) => {
              const isMe = currentUserId === entry.userId;
              return (
                <div
                  key={entry.userId}
                  className={`flex items-center justify-between rounded-lg px-3 py-2 text-xs border ${
                    isMe
                      ? 'border-emerald-500/40 bg-emerald-500/10'
                      : 'border-border/60 bg-slate-950/40'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`font-mono font-bold w-5 text-center ${
                        entry.rank === 1
                          ? 'text-amber-300'
                          : entry.rank === 2
                            ? 'text-slate-200'
                            : entry.rank === 3
                              ? 'text-amber-600'
                              : 'text-slate-500'
                      }`}
                    >
                      #{entry.rank}
                    </span>
                    <div className="truncate">
                      <span className="font-medium text-slate-100">{entry.name}</span>
                      <span className="ml-2 text-[11px] text-slate-400">
                        {entry.exactHits} exact · {entry.predictionsCount} picks
                      </span>
                    </div>
                  </div>
                  <span className="font-mono font-bold text-emerald-400 shrink-0">
                    {entry.points} pts
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
