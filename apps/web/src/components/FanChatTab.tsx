import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Send, ShieldAlert, Clock, MessageSquare } from 'lucide-react';
import { api, ApiError } from '../api';
import type { AuthUser, ChatMessage } from '../types';

interface FanChatTabProps {
  matchId: string;
  messages: ChatMessage[];
  user: AuthUser | null;
  token: string | null;
  onRequireAuth: () => void;
  onMessageSent: (msg: ChatMessage) => void;
}

const MAX_LEN = 400;

export function FanChatTab({
  matchId,
  messages,
  user,
  token,
  onRequireAuth,
  onMessageSent,
}: FanChatTabProps) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [errorBanner, setErrorBanner] = useState<{ kind: '422' | '429' | 'other'; message: string } | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = window.setInterval(() => {
      setCooldown((c) => {
        if (c <= 1) {
          setErrorBanner((prev) => (prev?.kind === '429' ? null : prev));
          return 0;
        }
        return c - 1;
      });
    }, 1000);
    return () => clearInterval(t);
  }, [cooldown]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!user || !token) {
      onRequireAuth();
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) return;

    setSending(true);
    setErrorBanner(null);
    try {
      const res = await api.sendChat(matchId, trimmed, token);
      onMessageSent(res.message);
      setText('');
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 422) {
          const reason = err.data?.reason ? `: ${err.data.reason}` : '';
          setErrorBanner({
            kind: '422',
            message: `Message blocked by moderation${reason}`,
          });
        } else if (err.status === 429) {
          const secs = err.retryAfter ?? 10;
          setCooldown(secs);
          setErrorBanner({
            kind: '429',
            message: `Slow down! Rate limit reached (5 msgs / 10s). Retry in ${secs}s.`,
          });
        } else {
          setErrorBanner({ kind: 'other', message: err.message });
        }
      } else {
        setErrorBanner({ kind: 'other', message: 'Failed to send message. Please retry.' });
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="flex h-[520px] flex-col rounded-2xl border border-stadium-800 bg-stadium-900">
      <div className="flex items-center justify-between border-b border-stadium-800 px-4 py-3">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-emerald-400" />
          <h2 className="text-sm font-bold text-white">Fan Chat</h2>
        </div>
        <span className="text-[10px] text-slate-400">AI moderated · 5 msgs / 10s</span>
      </div>

      <div className="flex-1 space-y-2.5 overflow-y-auto p-3.5">
        {messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <p className="text-xs font-medium text-slate-400">No messages yet</p>
            <p className="mt-1 text-[11px] text-slate-500">Say hello and cheer for your side!</p>
          </div>
        ) : (
          messages.map((m) => {
            const isMine = user?.id === m.userId;
            return (
              <div
                key={m.id}
                className={`rounded-xl px-3 py-2 text-xs ${
                  isMine
                    ? 'ml-8 border border-emerald-500/30 bg-emerald-500/15 text-emerald-50'
                    : 'mr-8 border border-stadium-800 bg-stadium-950/90 text-slate-200'
                }`}
              >
                <div className="mb-0.5 flex items-center justify-between gap-2">
                  <span className={`font-semibold ${isMine ? 'text-emerald-300' : 'text-sky-300'}`}>
                    {m.userName}
                  </span>
                  <span className="font-mono text-[10px] text-slate-500">
                    {new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
                <p className="break-words leading-relaxed">{m.text}</p>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      {errorBanner && (
        <div
          role="alert"
          aria-live="assertive"
          className={`mx-3 mb-2 flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${
            errorBanner.kind === '422'
              ? 'border-rose-500/45 bg-rose-500/15 text-rose-200'
              : 'border-amber-500/45 bg-amber-500/15 text-amber-200'
          }`}
        >
          {errorBanner.kind === '422' ? (
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          ) : (
            <Clock className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          )}
          <span>
            {errorBanner.kind === '429' && cooldown > 0
              ? `Rate limit reached (5 msgs / 10s). Retry in ${cooldown}s.`
              : errorBanner.message}
          </span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="border-t border-stadium-800 p-3">
        <div className="flex items-center gap-2">
          <label htmlFor="chat-input" className="sr-only">
            Fan chat message
          </label>
          <input
            id="chat-input"
            type="text"
            maxLength={MAX_LEN}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={user ? 'Cheer the team or react to the ball...' : 'Sign in to send a chat message...'}
            className="min-w-0 flex-1 rounded-xl border border-stadium-700 bg-stadium-950 px-3 py-2.5 text-xs text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
          />
          <button
            type="submit"
            disabled={sending || cooldown > 0 || (Boolean(user) && text.trim().length === 0)}
            aria-label="Send chat message"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500 text-stadium-950 transition hover:bg-emerald-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Send className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-1.5 flex items-center justify-between text-[10px] text-slate-500">
          <span>Keep it respectful — abusive messages are blocked pre-save.</span>
          <span className="font-mono tabular-nums">
            {text.length}/{MAX_LEN}
          </span>
        </div>
      </form>
    </section>
  );
}
