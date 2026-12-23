import { useState } from 'react';
import { Trophy, Lock, CheckCircle2, AlertCircle, Target } from 'lucide-react';
import { api, ApiError } from '../api';
import type {
  AuthUser,
  LeaderboardEntry,
  MatchSnapshot,
  PredictionBucket,
  UserPrediction,
} from '../types';

interface PredictBoardTabProps {
  match: MatchSnapshot | null;
  user: AuthUser | null;
  token: string | null;
  leaderboard: LeaderboardEntry[];
  myPredictions: UserPrediction[];
  lastScoredToast: string | null;
  onPredictionSaved: (pred: UserPrediction) => void;
  onRequireAuth: () => void;
}

const BUCKETS: Array<{ value: PredictionBucket; label: string; hint: string }> = [
  { value: '0-5', label: '0–5 runs', hint: 'Tight over' },
  { value: '6-10', label: '6–10 runs', hint: 'Balanced over' },
  { value: '11+', label: '11+ runs', hint: 'Big hitting' },
];

export function PredictBoardTab({
  match,
  user,
  token,
  leaderboard,
  myPredictions,
  lastScoredToast,
  onPredictionSaved,
  onRequireAuth,
}: PredictBoardTabProps) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  if (!match) {
    return (
      <div className="rounded-2xl border border-stadium-800 bg-stadium-900 p-6">
        <div className="h-24 rounded-xl shimmer" />
      </div>
    );
  }

  // Next upcoming over that hasn't started yet
  const targetInnings =
    match.status === 'live' && match.currentOver + 1 < match.maxOvers
      ? match.currentInnings
      : match.currentInnings === 1
        ? 2
        : match.currentInnings;
  const targetOver =
    match.status === 'live' && match.currentOver + 1 < match.maxOvers
      ? match.currentOver + 1
      : 0;

  const isFinalOver =
    match.status === 'live' &&
    match.currentInnings === 2 &&
    match.currentOver + 1 >= match.maxOvers;
  const isWindowOpen = match.status === 'live' && !isFinalOver;

  const existingVote =
    isFinalOver || match.status === 'completed'
      ? undefined
      : myPredictions.find(
          (p) => p.innings === targetInnings && p.over === targetOver,
        );

  const handleVote = async (bucket: PredictionBucket) => {
    setError(null);
    setSuccess(null);
    if (!user || !token) {
      onRequireAuth();
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.submitPrediction(
        match.id,
        { innings: targetInnings, over: targetOver, bucket },
        token,
      );
      onPredictionSaved(res.prediction);
      setSuccess(`Locked in "${bucket}" for Innings ${targetInnings}, Over ${targetOver + 1}!`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save prediction');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      {lastScoredToast && (
        <div
          className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2.5 text-xs font-medium text-emerald-200"
          role="status"
          aria-live="polite"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          <span>{lastScoredToast}</span>
        </div>
      )}

      {/* Active Prediction Card */}
      <section className="rounded-2xl border border-stadium-700 bg-stadium-900 p-4 shadow-lg">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <Target className="h-4 w-4 text-emerald-400" />
              <h2 className="text-sm font-bold text-white">Predict Upcoming Over</h2>
            </div>
            <p className="mt-0.5 text-xs text-slate-400">
              {isFinalOver ? 'Final over in progress — predictions reopen next match' : match.status === 'completed' ? 'Match complete — predictions reopen next match' : `Innings ${targetInnings} · Over ${targetOver + 1} (Exact = +10 pts · Adjacent = +3 pts)`}
            </p>
          </div>
          <span
            className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase ${
              isWindowOpen && !existingVote
                ? 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                : 'border border-amber-500/40 bg-amber-500/15 text-amber-300'
            }`}
          >
            {existingVote ? (
              <>
                <CheckCircle2 className="h-3 w-3" /> Locked: {existingVote.bucket}
              </>
            ) : isWindowOpen ? (
              'Open'
            ) : (
              <>
                <Lock className="h-3 w-3" /> Locked
              </>
            )}
          </span>
        </div>

        <div className="mt-3.5 grid grid-cols-3 gap-2">
          {BUCKETS.map((b) => {
            const selected = existingVote?.bucket === b.value;
            return (
              <button
                key={b.value}
                type="button"
                disabled={submitting || !isWindowOpen || Boolean(existingVote)}
                onClick={() => handleVote(b.value)}
                className={`rounded-xl border px-2 py-3 text-center transition focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                  selected
                    ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/50'
                    : !isWindowOpen || existingVote
                      ? 'cursor-not-allowed border-stadium-800 bg-stadium-950/60 text-slate-500'
                      : 'border-stadium-700 bg-stadium-950 text-white hover:border-emerald-500/60 hover:bg-emerald-500/10'
                }`}
              >
                <div className="font-mono text-sm font-extrabold">{b.value}</div>
                <div className="mt-0.5 text-[10px] opacity-75">{b.hint}</div>
              </button>
            );
          })}
        </div>

        {!user && (
          <p className="mt-3 text-center text-xs text-slate-400">
            <button
              type="button"
              onClick={onRequireAuth}
              className="font-semibold text-emerald-400 underline underline-offset-2 hover:text-emerald-300"
            >
              Sign in
            </button>{' '}
            to lock in your prediction and climb the live board.
          </p>
        )}

        {error && (
          <div className="mt-3 flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200" role="alert">
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{error}</span>
          </div>
        )}
        {success && (
          <div className="mt-3 flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200" role="status">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
            <span>{success}</span>
          </div>
        )}

        {/* User's past predictions */}
        {myPredictions.length > 0 && (
          <div className="mt-4 border-t border-stadium-800 pt-3">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Your Predictions
            </h3>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {myPredictions.slice(0, 8).map((p) => {
                const badgeClass = !p.scored
                  ? 'border-stadium-700 bg-stadium-800 text-slate-300'
                  : p.points === 10
                    ? 'border-emerald-500/40 bg-emerald-500/20 text-emerald-300'
                    : p.points === 3
                      ? 'border-amber-500/40 bg-amber-500/20 text-amber-300'
                      : 'border-rose-500/30 bg-rose-500/15 text-rose-300';
                const badgeText = !p.scored
                  ? 'Pending'
                  : p.points === 10
                    ? '+10 Exact'
                    : p.points === 3
                      ? '+3 Close'
                      : '0';
                return (
                  <span
                    key={p.id}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-medium ${badgeClass}`}
                  >
                    <span className="font-mono text-[10px] opacity-80">
                      I{p.innings}·O{p.over + 1}
                    </span>
                    <strong className="font-mono">{p.bucket}</strong>
                    <span className="font-bold">{badgeText}</span>
                  </span>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* Live Leaderboard */}
      <section className="rounded-2xl border border-stadium-800 bg-stadium-900 p-4">
        <div className="mb-3 flex items-center gap-2">
          <Trophy className="h-4 w-4 text-amber-400" />
          <h2 className="text-sm font-bold text-white">Live Leaderboard</h2>
        </div>

        {leaderboard.length === 0 ? (
          <p className="py-4 text-center text-xs text-slate-500">
            No predictions yet — be the first to predict the next over!
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-stadium-800 text-[10px] uppercase tracking-wider text-slate-400">
                  <th className="py-2 pr-2">#</th>
                  <th className="py-2 pr-2">Fan</th>
                  <th className="py-2 pr-2 text-right">Exact</th>
                  <th className="py-2 pr-2 text-right">Votes</th>
                  <th className="py-2 text-right">Pts</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stadium-800/70">
                {leaderboard.map((entry) => {
                  const isMe = user?.id === entry.userId;
                  return (
                    <tr
                      key={entry.userId}
                      className={isMe ? 'bg-emerald-500/10 text-emerald-100' : 'text-slate-200'}
                    >
                      <td className="py-2.5 pr-2 font-mono font-bold text-amber-300 tabular-nums">
                        {entry.rank}
                      </td>
                      <td className="py-2.5 pr-2 font-medium">
                        {entry.name} {isMe && <span className="text-[10px] text-emerald-400">(you)</span>}
                      </td>
                      <td className="py-2.5 pr-2 text-right font-mono tabular-nums text-slate-400">
                        {entry.exactHits}
                      </td>
                      <td className="py-2.5 pr-2 text-right font-mono tabular-nums text-slate-400">
                        {entry.totalPredictions}
                      </td>
                      <td className="py-2.5 text-right font-mono font-extrabold text-emerald-400 tabular-nums">
                        {entry.points}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
