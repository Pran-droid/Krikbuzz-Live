'use client';

import { useState } from 'react';
import { Lock, Target } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  AuthUser,
  MatchSnapshot,
  PredictionBucket,
  PredictionRecord,
} from '@/lib/types';

interface PredictionsPanelProps {
  match: MatchSnapshot | null;
  user: AuthUser | null;
  myPredictions: PredictionRecord[];
  onPredict: (innings: number, over: number, bucket: PredictionBucket) => Promise<void>;
  onOpenAuth: () => void;
}

const BUCKETS: Array<{ value: PredictionBucket; label: string; hint: string }> = [
  { value: '0-5', label: '0–5 runs', hint: 'Tight over' },
  { value: '6-10', label: '6–10 runs', hint: 'Balanced' },
  { value: '11+', label: '11+ runs', hint: 'Big over' },
];

export function PredictionsPanel({
  match,
  user,
  myPredictions,
  onPredict,
  onOpenAuth,
}: PredictionsPanelProps) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const targetOver = match?.nextPredictableOver ?? null;

  const existingForNext = targetOver
    ? myPredictions.find(
        (p) =>
          p.cycle === match?.cycle &&
          p.innings === targetOver.innings &&
          p.over === targetOver.over,
      )
    : undefined;

  const handleVote = async (bucket: PredictionBucket) => {
    if (!targetOver) return;
    if (!user) {
      onOpenAuth();
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onPredict(targetOver.innings, targetOver.over, bucket);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card className="border-border/80 bg-card/90 shadow-lg">
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <Target className="h-4 w-4 text-emerald-400" />
            Over Run Predictor
          </CardTitle>
          <Badge variant="secondary" className="text-[11px] font-mono">
            +10 exact · +3 adjacent
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="pt-0 space-y-4">
        {!match ? (
          <p className="text-sm text-muted-foreground">Loading match state…</p>
        ) : !targetOver ? (
          <div className="rounded-lg border border-border/70 bg-slate-950/40 p-3 text-xs text-slate-300 flex items-center gap-2">
            <Lock className="h-4 w-4 text-amber-400 shrink-0" />
            <span>
              All overs in this match are locked or complete. Predictions open when the next
              match cycle starts.
            </span>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-300">
                Predict <strong className="text-white">Innings {targetOver.innings} · Over {targetOver.over}</strong>
              </span>
              <span className="text-emerald-400 font-medium">
                {existingForNext ? 'Submitted' : 'Open until 1st ball'}
              </span>
            </div>

            {existingForNext ? (
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-200 flex items-center justify-between">
                <span>
                  Locked in <strong>{existingForNext.bucket} runs</strong> for Inn{' '}
                  {existingForNext.innings} Over {existingForNext.over}
                </span>
                <Badge className="bg-emerald-500/20 text-emerald-200">
                  {existingForNext.pointsAwarded !== null
                    ? `+${existingForNext.pointsAwarded} pts`
                    : 'Pending'}
                </Badge>
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-2">
                {BUCKETS.map((b) => (
                  <Button
                    key={b.value}
                    type="button"
                    variant="secondary"
                    disabled={submitting}
                    onClick={() => void handleVote(b.value)}
                    className="h-auto py-2.5 px-2 flex flex-col items-center gap-0.5 border border-border/80 hover:border-emerald-400/60 hover:bg-emerald-500/15"
                  >
                    <span className="font-mono text-sm font-bold text-white">{b.label}</span>
                    <span className="text-[10px] text-slate-400">{b.hint}</span>
                  </Button>
                ))}
              </div>
            )}

            {!user && (
              <p className="text-xs text-slate-400">
                <button
                  type="button"
                  onClick={onOpenAuth}
                  className="text-emerald-400 underline underline-offset-2 hover:text-emerald-300"
                >
                  Sign in as a fan
                </button>{' '}
                to lock predictions and climb the leaderboard.
              </p>
            )}
          </div>
        )}

        {error && (
          <Alert variant="destructive" className="py-2">
            <AlertDescription className="text-xs">{error}</AlertDescription>
          </Alert>
        )}

        {myPredictions.length > 0 && (
          <div className="space-y-1.5 pt-2 border-t border-border/60">
            <div className="text-[11px] uppercase tracking-wider text-slate-400">
              Your Cycle Picks
            </div>
            <div className="space-y-1 max-h-32 overflow-y-auto pr-1">
              {[...myPredictions].reverse().map((p) => (
                <div
                  key={p.id}
                  className="flex items-center justify-between text-xs rounded-md bg-slate-950/50 px-2.5 py-1.5"
                >
                  <span className="font-mono text-slate-300">
                    Inn {p.innings} Ov {p.over}: <strong className="text-white">{p.bucket}</strong>
                  </span>
                  <span
                    className={`font-mono font-semibold ${
                      p.pointsAwarded === 10
                        ? 'text-emerald-400'
                        : p.pointsAwarded === 3
                          ? 'text-amber-300'
                          : p.pointsAwarded === 0
                            ? 'text-slate-500'
                            : 'text-sky-300'
                    }`}
                  >
                    {p.pointsAwarded !== null ? `+${p.pointsAwarded} pts` : 'Pending'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
