'use client';

import { FormEvent, useEffect, useRef, useState } from 'react';
import { MessageSquare, Send, ShieldAlert } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { AuthUser, ChatMessage } from '@/lib/types';

interface FanChatPanelProps {
  messages: ChatMessage[];
  user: AuthUser | null;
  onSend: (text: string) => Promise<void>;
  onOpenAuth: () => void;
}

export function FanChatPanel({
  messages,
  user,
  onSend,
  onOpenAuth,
}: FanChatPanelProps) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [messages.length]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!user) {
      onOpenAuth();
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) return;

    setSending(true);
    setError(null);
    try {
      await onSend(trimmed);
      setText('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSending(false);
    }
  };

  return (
    <Card className="border-border/80 bg-card/90 shadow-lg flex flex-col">
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <MessageSquare className="h-4 w-4 text-emerald-400" />
            Fan Chat
          </CardTitle>
          <span className="text-[11px] text-slate-400">AI Moderated · 5/10s</span>
        </div>
      </CardHeader>
      <CardContent className="pt-0 space-y-3">
        <ScrollArea className="h-56 rounded-lg border border-border/60 bg-slate-950/40 p-2.5">
          {messages.length === 0 ? (
            <div className="h-44 flex items-center justify-center text-xs text-muted-foreground text-center px-4">
              No messages yet. Cheer on the match!
            </div>
          ) : (
            <div className="space-y-2">
              {messages.map((m) => (
                <div
                  key={m.id}
                  className="rounded-lg bg-slate-900/70 px-2.5 py-1.5 text-xs space-y-0.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-emerald-300">{m.userName}</span>
                    <span className="text-[10px] text-slate-500">
                      {new Date(m.createdAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                  <p className="text-slate-100 break-words">{m.text}</p>
                </div>
              ))}
              <div ref={endRef} />
            </div>
          )}
        </ScrollArea>

        {error && (
          <Alert variant="destructive" className="py-2">
            <ShieldAlert className="h-3.5 w-3.5" />
            <AlertDescription className="text-xs">{error}</AlertDescription>
          </Alert>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="flex gap-2">
          <Input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={user ? 'Say something to the crowd…' : 'Sign in to join fan chat'}
            aria-label="Fan chat message"
            maxLength={500}
            disabled={sending}
            className="text-sm bg-slate-950/60"
          />
          <Button
            type="submit"
            size="icon"
            disabled={sending}
            aria-label="Send chat message"
          >
            <Send className="h-4 w-4" />
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
