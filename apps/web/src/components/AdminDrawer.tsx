import { useState } from 'react';
import { X, Play, Square, SkipForward, Flame, Zap, Shield } from 'lucide-react';
import { api, ApiError } from '../api';

interface AdminDrawerProps {
  open: boolean;
  onClose: () => void;
  matchId: string;
  token: string;
}

export function AdminDrawer({ open, onClose, matchId, token }: AdminDrawerProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  if (!open) return null;

  const trigger = async (action: 'step' | 'start' | 'stop' | 'wicket' | 'boundary', label: string) => {
    setBusy(action);
    setFeedback(null);
    try {
      const res = await api.simulate(matchId, action, token);
      if (action === 'start' || action === 'stop') {
        setFeedback(`Simulator ${res.status}`);
      } else {
        setFeedback(`${label}: seq #${res.seq} (${res.outcome}) — ${res.runs}/${res.wickets} (${res.overs})`);
      }
    } catch (err) {
      setFeedback(err instanceof ApiError ? err.message : 'Action failed');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 backdrop-blur-sm sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-panel-title"
    >
      <div className="w-full max-w-md rounded-2xl border border-amber-500/40 bg-stadium-900 p-5 shadow-2xl">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Shield className="h-5 w-5 text-amber-400" />
            <h2 id="admin-panel-title" className="text-base font-bold text-white">
              Admin Match Controls
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close admin panel"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-stadium-800 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <p className="mt-1 text-xs text-slate-400">
          Manually step deliveries, force drama, or pause/resume the auto-simulator for <code className="text-amber-300">{matchId}</code>.
        </p>

        <div className="mt-4 grid grid-cols-2 gap-2.5">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => trigger('step', 'Bowled ball')}
            className="flex items-center justify-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3 py-2.5 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-50"
          >
            <SkipForward className="h-4 w-4" /> Step 1 Ball
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => trigger('boundary', 'Forced boundary')}
            className="flex items-center justify-center gap-2 rounded-xl border border-sky-500/40 bg-sky-500/15 px-3 py-2.5 text-xs font-semibold text-sky-200 transition hover:bg-sky-500/25 disabled:opacity-50"
          >
            <Zap className="h-4 w-4" /> Force Boundary
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => trigger('wicket', 'Forced wicket')}
            className="flex items-center justify-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/15 px-3 py-2.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/25 disabled:opacity-50"
          >
            <Flame className="h-4 w-4" /> Force Wicket
          </button>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => trigger('start', 'Start')}
              className="flex items-center justify-center gap-1 rounded-xl border border-stadium-700 bg-stadium-800 px-2 py-2.5 text-xs font-semibold text-emerald-300 hover:bg-stadium-700 disabled:opacity-50"
              aria-label="Start simulator"
            >
              <Play className="h-3.5 w-3.5" /> Start
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => trigger('stop', 'Stop')}
              className="flex items-center justify-center gap-1 rounded-xl border border-stadium-700 bg-stadium-800 px-2 py-2.5 text-xs font-semibold text-rose-300 hover:bg-stadium-700 disabled:opacity-50"
              aria-label="Stop simulator"
            >
              <Square className="h-3.5 w-3.5" /> Stop
            </button>
          </div>
        </div>

        {feedback && (
          <div className="mt-3 rounded-xl border border-stadium-700 bg-stadium-950 px-3 py-2 text-xs text-slate-200" aria-live="polite">
            {feedback}
          </div>
        )}
      </div>
    </div>
  );
}
