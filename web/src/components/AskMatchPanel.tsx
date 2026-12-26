'use client';

import { FormEvent, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Bot, Mic, MicOff, Send, Volume2, VolumeX } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';

interface AskMatchPanelProps {
  onAsk: (question: string) => Promise<string>;
}

interface QaItem {
  id: string;
  question: string;
  answer: string;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

const QUICK_PROMPTS = [
  'Who is the top scorer?',
  'Who took the most wickets?',
  'What is the current run rate?',
];

const subscribeNoop = () => () => {};
function getVoiceSupportedSnapshot(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return Boolean(win.SpeechRecognition || win.webkitSpeechRecognition);
}

export function AskMatchPanel({ onAsk }: AskMatchPanelProps) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<QaItem[]>([]);
  const [listening, setListening] = useState(false);
  const voiceSupported = useSyncExternalStore(
    subscribeNoop,
    getVoiceSupportedSnapshot,
    () => false,
  );
  const [speakReplies, setSpeakReplies] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
    };
  }, []);

  const submitQuestion = async (rawQ: string) => {
    const clean = rawQ.trim();
    if (!clean) return;
    setLoading(true);
    setError(null);
    try {
      const answer = await onAsk(clean);
      setHistory((prev) => [
        { id: `${Date.now()}`, question: clean, answer },
        ...prev.slice(0, 7),
      ]);
      setQuestion('');

      if (speakReplies && typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(answer);
        utterance.rate = 1.05;
        window.speechSynthesis.speak(utterance);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submitQuestion(question);
  };

  const toggleVoice = () => {
    if (typeof window === 'undefined') return;
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }

    const win = window as unknown as {
      SpeechRecognition?: SpeechRecognitionCtor;
      webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    const Ctor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!Ctor) {
      setError('Voice recognition is not supported in this browser.');
      return;
    }

    setError(null);
    const rec = new Ctor();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    recognitionRef.current = rec;

    rec.onresult = (ev) => {
      const transcript = ev.results?.[0]?.[0]?.transcript?.trim() ?? '';
      if (transcript) {
        setQuestion(transcript);
        void submitQuestion(transcript);
      }
    };
    rec.onerror = (ev) => {
      setError(
        ev?.error === 'not-allowed'
          ? 'Microphone permission denied.'
          : 'Could not capture voice input. Try typing your question.',
      );
      setListening(false);
    };
    rec.onend = () => {
      setListening(false);
    };

    try {
      setListening(true);
      rec.start();
    } catch {
      setListening(false);
      setError('Unable to start microphone.');
    }
  };

  return (
    <Card className="border-border/80 bg-card/90 shadow-lg">
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <Bot className="h-4 w-4 text-emerald-400" />
            Ask the Match (Grounded AI)
          </CardTitle>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={speakReplies ? 'Mute voice answers' : 'Speak answers aloud'}
            title={speakReplies ? 'Voice readout on' : 'Voice readout off'}
            onClick={() => setSpeakReplies((v) => !v)}
            className="text-slate-400 hover:text-white"
          >
            {speakReplies ? (
              <Volume2 className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <VolumeX className="h-3.5 w-3.5" />
            )}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="pt-0 space-y-3">
        <div className="flex flex-wrap gap-1.5">
          {QUICK_PROMPTS.map((q) => (
            <button
              key={q}
              type="button"
              disabled={loading}
              onClick={() => void submitQuestion(q)}
              className="rounded-full border border-border/80 bg-slate-900/70 px-2.5 py-1 text-[11px] text-slate-300 hover:border-emerald-500/50 hover:text-white transition-colors"
            >
              {q}
            </button>
          ))}
        </div>

        <form onSubmit={handleSubmit} className="flex gap-2">
          <Input
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask stats from this match…"
            aria-label="Ask the match question"
            maxLength={350}
            disabled={loading}
            className="text-sm bg-slate-950/60"
          />
          {voiceSupported && (
            <Button
              type="button"
              variant={listening ? 'destructive' : 'secondary'}
              size="icon"
              onClick={toggleVoice}
              disabled={loading}
              aria-label={listening ? 'Stop voice input' : 'Ask with voice'}
              title="Voice Ask the Match"
            >
              {listening ? <MicOff className="h-4 w-4 animate-pulse" /> : <Mic className="h-4 w-4" />}
            </Button>
          )}
          <Button
            type="submit"
            size="icon"
            disabled={loading || !question.trim()}
            aria-label="Submit question"
          >
            <Send className="h-4 w-4" />
          </Button>
        </form>

        {error && (
          <Alert variant="destructive" className="py-2">
            <AlertDescription className="text-xs">{error}</AlertDescription>
          </Alert>
        )}

        {history.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            Answers strictly from persisted delivery data. External stats and predictions are
            refused.
          </p>
        ) : (
          <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
            {history.map((item) => (
              <div
                key={item.id}
                className="rounded-lg border border-border/60 bg-slate-950/50 p-2.5 text-xs space-y-1"
              >
                <div className="font-medium text-emerald-300">Q: {item.question}</div>
                <p className="text-slate-100 leading-relaxed">{item.answer}</p>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
