import { Sparkles, Trophy } from 'lucide-react';
import type { BallEvent, InningsSummary } from '../types';

interface LiveFeedTabProps {
  balls: BallEvent[];
  inningsSummary1: InningsSummary | null;
  inningsSummary2: InningsSummary | null;
  loading: boolean;
}

function outcomeStyle(outcome: string, isWicket: boolean): string {
  if (isWicket || outcome === 'W') {
    return 'bg-rose-500 text-white border-rose-400 shadow-rose-500/30';
  }
  if (outcome === '6') {
    return 'bg-amber-400 text-stadium-950 border-amber-300 shadow-amber-400/30';
  }
  if (outcome === '4') {
    return 'bg-sky-500 text-stadium-950 border-sky-400 shadow-sky-500/30';
  }
  if (outcome.startsWith('wd') || outcome.startsWith('nb')) {
    return 'bg-purple-500/25 text-purple-200 border-purple-400/50';
  }
  if (outcome.startsWith('b') || outcome.startsWith('lb')) {
    return 'bg-teal-500/25 text-teal-200 border-teal-400/50';
  }
  if (outcome === '0') {
    return 'bg-stadium-800 text-slate-400 border-stadium-700';
  }
  return 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40';
}

function SummaryCard({ summary }: { summary: InningsSummary }) {
  return (
    <div className="rounded-2xl border border-amber-500/35 bg-gradient-to-br from-amber-500/10 via-stadium-900 to-stadium-900 p-4 shadow-lg">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Trophy className="h-4 w-4 text-amber-400" />
          <h3 className="text-sm font-bold text-white">
            Innings {summary.innings} Summary — {summary.battingTeam}
          </h3>
        </div>
        <span className="font-mono text-xs font-bold text-amber-300 tabular-nums">
          {summary.runs}/{summary.wickets} ({summary.overs})
        </span>
      </div>
      <ul className="mt-2.5 space-y-1.5 text-xs text-slate-200">
        {summary.highlights.map((h, i) => (
          <li key={i} className="flex items-start gap-2">
            <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" />
            <span>{h}</span>
          </li>
        ))}
      </ul>
      <p className="mt-2.5 text-[10px] text-slate-500">
        AI highlights grounded in DB stats · {summary.generatedBy}
      </p>
    </div>
  );
}

export function LiveFeedTab({ balls, inningsSummary1, inningsSummary2, loading }: LiveFeedTabProps) {
  // Show newest first; recent pill strip shows latest 12 chronological
  const recentStrip = [...balls].slice(-12);
  const newestFirst = [...balls].reverse().slice(0, 40);

  return (
    <div className="space-y-3">
      {/* Recent Balls Horizontal Pill Strip */}
      <div className="rounded-2xl border border-stadium-800 bg-stadium-900/90 p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Recent Deliveries
          </span>
          <span className="font-mono text-[10px] text-slate-500">{balls.length} balls cached</span>
        </div>
        {recentStrip.length === 0 ? (
          <p className="py-1 text-xs text-slate-500">Waiting for first delivery...</p>
        ) : (
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {recentStrip.map((ball) => (
              <span
                key={ball.seq}
                title={`Over ${ball.over}.${ball.ballInOver} · ${ball.batter} vs ${ball.bowler}`}
                className={`inline-flex h-8 min-w-[2rem] shrink-0 items-center justify-center rounded-full border px-2 font-mono text-xs font-extrabold shadow-sm ${outcomeStyle(
                  ball.outcome,
                  ball.isWicket,
                )}`}
              >
                {ball.outcome}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* G2 Innings Summaries */}
      {inningsSummary2 && <SummaryCard summary={inningsSummary2} />}
      {inningsSummary1 && <SummaryCard summary={inningsSummary1} />}

      {/* Ball-by-Ball Commentary Feed */}
      <div className="space-y-2.5">
        {loading && newestFirst.length === 0 && (
          <>
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-20 rounded-2xl border border-stadium-800 bg-stadium-900 p-4">
                <div className="h-4 w-32 rounded shimmer" />
                <div className="mt-3 h-3 w-full rounded shimmer" />
              </div>
            ))}
          </>
        )}

        {!loading && newestFirst.length === 0 && (
          <div className="rounded-2xl border border-stadium-800 bg-stadium-900 p-8 text-center">
            <p className="text-sm font-semibold text-slate-200">No deliveries yet</p>
            <p className="mt-1 text-xs text-slate-500">The live match simulator will bowl the opening ball shortly.</p>
          </div>
        )}

        {newestFirst.map((ball) => (
          <article
            key={ball.seq}
            className={`animate-ball-in rounded-2xl border p-3.5 transition ${
              ball.isWicket
                ? 'border-rose-500/45 bg-rose-950/20'
                : ball.runsOffBat === 6
                  ? 'border-amber-500/35 bg-amber-950/10'
                  : ball.runsOffBat === 4
                    ? 'border-sky-500/30 bg-sky-950/10'
                    : 'border-stadium-800 bg-stadium-900/90'
            }`}
          >
            <div className="flex items-start gap-3">
              <div className="flex shrink-0 flex-col items-center gap-1">
                <span
                  className={`inline-flex h-9 min-w-[2.25rem] items-center justify-center rounded-xl border px-1.5 font-mono text-xs font-extrabold shadow-sm ${outcomeStyle(
                    ball.outcome,
                    ball.isWicket,
                  )}`}
                >
                  {ball.outcome}
                </span>
                <span className="font-mono text-[10px] font-semibold text-slate-400 tabular-nums">
                  {ball.over}.{ball.ballInOver}
                </span>
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-white">
                    {ball.bowler} <span className="font-normal text-slate-400">to</span> {ball.batter}
                  </p>
                  <span className="font-mono text-[11px] font-bold text-slate-300 tabular-nums">
                    {ball.runs}/{ball.wickets}
                    <span className="ml-1.5 text-[10px] font-normal text-slate-500">#{ball.seq}</span>
                  </span>
                </div>

                {ball.commentary ? (
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-300">{ball.commentary}</p>
                ) : (
                  <div className="mt-1.5 inline-flex items-center gap-1.5 rounded-full bg-stadium-800/80 px-2.5 py-1 text-[11px] text-slate-400">
                    <Sparkles className="h-3 w-3 animate-pulse text-emerald-400" />
                    <span className="italic">Generating commentary...</span>
                  </div>
                )}
              </div>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
