import { Radio, Bell, BellOff, WifiOff, User, LogOut, Shield } from 'lucide-react';
import type { AuthUser, ConnectionState, MatchSnapshot } from '../types';

interface ScoreboardHeaderProps {
  match: MatchSnapshot | null;
  connectionState: ConnectionState;
  highestSeq: number;
  user: AuthUser | null;
  pushEnabled: boolean;
  pushSubscribed: boolean;
  onTogglePush: () => void;
  onOpenAuth: () => void;
  onLogout: () => void;
  onOpenAdmin: () => void;
  resultText: string | null;
}

export function ScoreboardHeader({
  match,
  connectionState,
  highestSeq,
  user,
  pushEnabled,
  pushSubscribed,
  onTogglePush,
  onOpenAuth,
  onLogout,
  onOpenAdmin,
  resultText,
}: ScoreboardHeaderProps) {
  const statusConfig = {
    live: {
      dot: 'bg-emerald-400 animate-pulse',
      pill: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
      label: 'LIVE',
    },
    connecting: {
      dot: 'bg-amber-400 animate-pulse',
      pill: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
      label: 'CONNECTING',
    },
    reconnecting: {
      dot: 'bg-amber-400 animate-pulse',
      pill: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
      label: 'RECONNECTING',
    },
    offline: {
      dot: 'bg-rose-400',
      pill: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
      label: 'OFFLINE',
    },
  }[connectionState];

  const isOfflineBanner = connectionState === 'offline';

  return (
    <header className="sticky top-0 z-30 border-b border-stadium-800 bg-stadium-950/95 backdrop-blur-md">
      {isOfflineBanner && (
        <div
          className="flex items-center justify-center gap-2 border-b border-rose-500/30 bg-rose-950/80 px-4 py-1.5 text-xs font-medium text-rose-200"
          role="status"
          aria-live="polite"
        >
          <WifiOff className="h-3.5 w-3.5 text-rose-400" />
          <span>Offline — showing last known score</span>
        </div>
      )}

      <div className="mx-auto max-w-7xl px-3 py-2.5 sm:px-6 sm:py-3">
        {/* Top Row: Brand + Connection + Actions */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-emerald-400 to-teal-600 shadow-lg shadow-emerald-500/20">
              <Radio className="h-4 w-4 text-stadium-950" />
            </div>
            <span className="truncate text-sm font-extrabold tracking-tight text-white sm:text-base">
              Krikbuzz <span className="text-emerald-400">Live</span>
            </span>
            <span
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-bold tracking-wider ${statusConfig.pill}`}
              aria-live="polite"
            >
              <span className={`h-1.5 w-1.5 rounded-full ${statusConfig.dot}`} />
              <span>{statusConfig.label}</span>
              <span className="font-mono text-[9px] opacity-80">#{highestSeq}</span>
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={onTogglePush}
              aria-label={pushSubscribed ? 'Disable wicket push alerts' : 'Enable wicket push alerts'}
              title={pushSubscribed ? 'Wicket alerts enabled' : pushEnabled ? 'Enable wicket push alerts' : 'Wicket alerts'}
              className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                pushSubscribed
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-stadium-700 bg-stadium-900 text-slate-400 hover:border-stadium-600 hover:text-white'
              }`}
            >
              {pushSubscribed ? <Bell className="h-4 w-4" /> : <BellOff className="h-4 w-4" />}
            </button>

            {user?.role === 'admin' && (
              <button
                type="button"
                onClick={onOpenAdmin}
                aria-label="Open admin simulator controls"
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 text-xs font-semibold text-amber-300 transition hover:bg-amber-500/25 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
              >
                <Shield className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Admin</span>
              </button>
            )}

            {user ? (
              <div className="flex items-center gap-1">
                <span className="hidden max-w-[120px] truncate rounded-lg border border-stadium-700 bg-stadium-900 px-2.5 py-1 text-xs font-medium text-slate-200 sm:inline">
                  {user.name}
                </span>
                <button
                  type="button"
                  onClick={onLogout}
                  aria-label="Sign out"
                  title={`Signed in as ${user.name} — Click to sign out`}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-stadium-700 bg-stadium-900 text-slate-300 transition hover:border-rose-500/40 hover:text-rose-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                >
                  <LogOut className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={onOpenAuth}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-emerald-500 px-2.5 text-xs font-bold text-stadium-950 transition hover:bg-emerald-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
              >
                <User className="h-3.5 w-3.5" />
                <span>Sign In</span>
              </button>
            )}
          </div>
        </div>

        {/* Main Scoreboard Strip */}
        <div
          className="mt-2.5 rounded-xl border border-stadium-800 bg-gradient-to-r from-stadium-900 via-stadium-850 to-stadium-900 px-3 py-2.5 sm:px-4"
          aria-live="polite"
        >
          {!match ? (
            <div className="flex items-center justify-between gap-4">
              <div className="h-5 w-40 rounded shimmer" />
              <div className="h-7 w-24 rounded shimmer" />
            </div>
          ) : (
            <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-400">
                  <span className="truncate font-semibold text-white">{match.battingTeam}</span>
                  <span>vs</span>
                  <span className="truncate">{match.bowlingTeam}</span>
                  <span className="rounded bg-stadium-800 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-300">
                    Inn {match.currentInnings}
                  </span>
                  {match.status === 'innings_break' && (
                    <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-300">
                      Innings Break
                    </span>
                  )}
                  {match.status === 'completed' && (
                    <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-bold uppercase text-sky-300">
                      Completed
                    </span>
                  )}
                </div>

                {resultText ? (
                  <p className="mt-0.5 text-xs font-semibold text-amber-300">{resultText}</p>
                ) : (
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-400">
                    {match.currentStriker && (
                      <span>
                        Bat: <strong className="text-slate-200">{match.currentStriker}</strong>
                      </span>
                    )}
                    {match.currentBowler && (
                      <span>
                        Bowl: <strong className="text-slate-200">{match.currentBowler}</strong>
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="flex items-baseline justify-between gap-4 sm:justify-end">
                <div className="flex items-baseline gap-2">
                  <span className="font-mono text-2xl font-extrabold tracking-tight text-white tabular-nums sm:text-3xl">
                    {match.runs}/{match.wickets}
                  </span>
                  <span className="font-mono text-xs font-semibold text-emerald-400 tabular-nums sm:text-sm">
                    ({match.overs}/{match.maxOvers})
                  </span>
                </div>

                <div className="flex flex-col items-end text-[10px] leading-tight text-slate-400 sm:text-[11px]">
                  <span>
                    CRR <strong className="font-mono text-slate-100 tabular-nums">{match.runRate.toFixed(2)}</strong>
                  </span>
                  {match.target !== null && (
                    <span className="text-amber-300">
                      TGT <strong className="font-mono tabular-nums">{match.target}</strong>
                      {match.requiredRunRate !== null && (
                        <>
                          {' '}· RRR <strong className="font-mono tabular-nums">{match.requiredRunRate.toFixed(2)}</strong>
                        </>
                      )}
                    </span>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
