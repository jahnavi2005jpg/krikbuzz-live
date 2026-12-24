import { useCallback, useEffect, useRef, useState } from 'react';
import { Radio, Target, MessageSquare, Sparkles, RefreshCw, AlertTriangle } from 'lucide-react';
import { api } from './api';
import { useMatchSocket } from './hooks/useMatchSocket';
import { ScoreboardHeader } from './components/ScoreboardHeader';
import { LiveFeedTab } from './components/LiveFeedTab';
import { PredictBoardTab } from './components/PredictBoardTab';
import { FanChatTab } from './components/FanChatTab';
import { AskMatchTab } from './components/AskMatchTab';
import { AuthModal } from './components/AuthModal';
import { AdminDrawer } from './components/AdminDrawer';
import type {
  AuthUser,
  BallEvent,
  ChatMessage,
  InningsSummary,
  LeaderboardEntry,
  MatchSnapshot,
  UserPrediction,
} from './types';

type TabKey = 'feed' | 'predict' | 'chat' | 'ask';

const MATCH_ID = 'demo';
const SNAPSHOT_KEY = 'krikbuzz:snapshot:demo';
const AUTH_KEY = 'krikbuzz:auth';

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<TabKey>('feed');
  const [match, setMatch] = useState<MatchSnapshot | null>(() => {
    try {
      const cached = localStorage.getItem(SNAPSHOT_KEY);
      return cached ? (JSON.parse(cached) as MatchSnapshot) : null;
    } catch {
      return null;
    }
  });
  const [ballsMap, setBallsMap] = useState<Map<number, BallEvent>>(() => {
    const map = new Map<number, BallEvent>();
    if (match?.recentBalls) {
      for (const b of match.recentBalls) map.set(b.seq, b);
    }
    return map;
  });
  const [loading, setLoading] = useState(!match);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [auth, setAuth] = useState<{ token: string; user: AuthUser } | null>(() => {
    try {
      const saved = localStorage.getItem(AUTH_KEY);
      return saved ? (JSON.parse(saved) as { token: string; user: AuthUser }) : null;
    } catch {
      return null;
    }
  });
  const [authOpen, setAuthOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);

  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [myPredictions, setMyPredictions] = useState<UserPrediction[]>([]);
  const [lastScoredToast, setLastScoredToast] = useState<string | null>(null);
  const [wicketAlertText, setWicketAlertText] = useState<string>('');
  const [resultText, setResultText] = useState<string | null>(null);
  const [pushSupported, setPushSupported] = useState(false);
  const [pushEnabledOnServer, setPushEnabledOnServer] = useState(false);
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushNotice, setPushNotice] = useState<string | null>(null);

  const initialSeqRef = useRef<number>(match?.lastSeq ?? 0);

  const hydrate = useCallback(async () => {
    setLoadError(null);
    try {
      const [matchesRes, lbRes, chatRes] = await Promise.all([
        api.getMatches(),
        api.getLeaderboard(MATCH_ID),
        api.getChat(MATCH_ID),
      ]);
      const demo = matchesRes.matches.find((m) => m.id === MATCH_ID) ?? matchesRes.matches[0] ?? null;
      if (demo) {
        setMatch(demo);
        initialSeqRef.current = Math.max(initialSeqRef.current, demo.lastSeq);
        try {
          localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(demo));
        } catch {
          // ignore storage quota errors
        }
        setBallsMap((prev) => {
          const next = new Map(prev);
          for (const b of demo.recentBalls) next.set(b.seq, b);
          return next;
        });
      }
      setLeaderboard(lbRes.leaderboard);
      setChatMessages(chatRes.messages);
    } catch {
      setLoadError('Unable to reach the live match server.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  useEffect(() => {
    if (!auth?.token) {
      setMyPredictions([]);
      return;
    }
    void api
      .getMyPredictions(MATCH_ID, auth.token)
      .then((res) => setMyPredictions(res.predictions))
      .catch(() => {});
  }, [auth?.token]);

  useEffect(() => {
    setPushSupported('serviceWorker' in navigator && 'PushManager' in window);
    void api
      .getPushPublicKey()
      .then((res) => setPushEnabledOnServer(res.enabled && Boolean(res.publicKey)))
      .catch(() => {});
  }, []);

  const refreshPredictions = useCallback(() => {
    if (auth?.token) {
      void api
        .getMyPredictions(MATCH_ID, auth.token)
        .then((res) => setMyPredictions(res.predictions))
        .catch(() => {});
    }
  }, [auth?.token]);

  const { connectionState, highestSeq } = useMatchSocket(MATCH_ID, initialSeqRef.current, {
    onBall: (ball) => {
      // Idempotent Map<number, BallEvent> deduplication keyed by seq
      setBallsMap((prev) => {
        const next = new Map(prev);
        const existing = next.get(ball.seq);
        if (existing) {
          next.set(ball.seq, { ...existing, ...ball, commentary: ball.commentary ?? existing.commentary });
        } else {
          next.set(ball.seq, ball);
        }
        return next;
      });

      if (ball.isWicket) {
        setWicketAlertText(
          `WICKET! ${ball.bowler} removes ${ball.batter}. Score ${ball.runs}/${ball.wickets} in ${ball.overs} overs.`,
        );
      }

      setMatch((prev) => {
        if (!prev) return prev;
        // Ignore older replayed balls when updating live header snapshot
        if (ball.seq < prev.lastSeq) return prev;
        const updated: MatchSnapshot = {
          ...prev,
          status: ball.seq > prev.lastSeq ? 'live' : prev.status,
          lastSeq: ball.seq,
          loopCount: ball.loopCount,
          currentInnings: ball.innings,
          currentOver: ball.isLegal && ball.legalBalls % 6 === 0 ? ball.over + 1 : ball.over,
          runs: ball.runs,
          wickets: ball.wickets,
          legalBalls: ball.legalBalls,
          overs: ball.overs,
          runRate: ball.runRate,
          target: ball.target ?? prev.target,
          requiredRunRate: ball.requiredRunRate,
          currentStriker: ball.batter,
          currentBowler: ball.bowler,
        };
        try {
          localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({ ...updated, recentBalls: [] }));
        } catch {
          // ignore
        }
        return updated;
      });
    },
    onCommentary: (seq, commentary) => {
      setBallsMap((prev) => {
        const existing = prev.get(seq);
        if (!existing) return prev;
        const next = new Map(prev);
        next.set(seq, { ...existing, commentary });
        return next;
      });
    },
    onChat: (msg) => {
      setChatMessages((prev) => {
        if (prev.some((m) => m.id === msg.id)) return prev;
        return [...prev.slice(-99), msg];
      });
    },
    onLeaderboard: (lb) => {
      setLeaderboard(lb);
    },
    onPredictionScored: (evt) => {
      setLastScoredToast(
        `Innings ${evt.innings}, Over ${evt.over + 1} finished: ${evt.actualRuns} runs (${evt.actualBucket}) — ${evt.scoredCount} vote(s) scored!`,
      );
      refreshPredictions();
      window.setTimeout(() => setLastScoredToast(null), 6000);
    },
    onInningsSummary: (innings, summary: InningsSummary) => {
      setMatch((prev) => {
        if (!prev) return prev;
        return innings === 1
          ? { ...prev, inningsSummary1: summary }
          : { ...prev, inningsSummary2: summary };
      });
    },
    onMatchStatus: (evt) => {
      if (evt.resultText) setResultText(evt.resultText);
      else if (evt.status === 'live' && evt.currentInnings === 2) setResultText(null);
      setMatch((prev) => {
        if (!prev) return prev;
        const resetInnings = evt.status === 'live' && evt.currentInnings !== prev.currentInnings;
        return {
          ...prev,
          status: evt.status,
          currentInnings: evt.currentInnings,
          currentOver: evt.currentOver,
          battingTeam: evt.battingTeam,
          bowlingTeam: evt.bowlingTeam,
          target: evt.target,
          ...(resetInnings ? { runs: 0, wickets: 0, legalBalls: 0, overs: '0.0', runRate: 0, requiredRunRate: null } : {}),
        };
      });
    },
    onMatchReset: (evt) => {
      setResultText(null);
      setMyPredictions([]);
      setLeaderboard([]);
      setBallsMap(new Map());
      setMatch((prev) =>
        prev
          ? {
              ...prev,
              loopCount: evt.loopCount,
              lastSeq: evt.lastSeq,
              status: 'live',
              currentInnings: 1,
              currentOver: 0,
              battingTeam: evt.teamA,
              bowlingTeam: evt.teamB,
              target: null,
              runs: 0,
              wickets: 0,
              legalBalls: 0,
              overs: '0.0',
              runRate: 0,
              requiredRunRate: null,
              inningsSummary1: null,
              inningsSummary2: null,
              recentBalls: [],
              currentStriker: null,
              currentBowler: null,
            }
          : prev,
      );
    },
  });

  const sortedBalls = Array.from(ballsMap.values()).sort((a, b) => a.seq - b.seq);
  const currentInningsBalls = match
    ? sortedBalls.filter((b) => b.loopCount === match.loopCount && b.innings === match.currentInnings)
    : sortedBalls;

  const handleAuthenticated = (token: string, user: AuthUser) => {
    const next = { token, user };
    setAuth(next);
    try {
      localStorage.setItem(AUTH_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const handleLogout = () => {
    setAuth(null);
    setAdminOpen(false);
    try {
      localStorage.removeItem(AUTH_KEY);
    } catch {
      // ignore
    }
  };

  const handleTogglePush = async () => {
    if (!pushSupported) {
      setPushNotice('Push notifications are not supported in this browser.');
      window.setTimeout(() => setPushNotice(null), 4000);
      return;
    }
    if (!pushEnabledOnServer) {
      setPushNotice('Configure VAPID keys on the server to enable live wicket push alerts.');
      window.setTimeout(() => setPushNotice(null), 4000);
      return;
    }
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setPushNotice('Notification permission was denied.');
        window.setTimeout(() => setPushNotice(null), 4000);
        return;
      }
      const { publicKey } = await api.getPushPublicKey();
      if (!publicKey) return;
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource,
      });
      await api.subscribePush(MATCH_ID, sub.toJSON(), auth?.token);
      setPushSubscribed(true);
      setPushNotice('Wicket push alerts enabled!');
      window.setTimeout(() => setPushNotice(null), 3500);
    } catch {
      setPushNotice('Could not subscribe to wicket alerts.');
      window.setTimeout(() => setPushNotice(null), 4000);
    }
  };

  const navItems: Array<{ key: TabKey; label: string; icon: typeof Radio }> = [
    { key: 'feed', label: 'Live Feed', icon: Radio },
    { key: 'predict', label: 'Predict', icon: Target },
    { key: 'chat', label: 'Fan Chat', icon: MessageSquare },
    { key: 'ask', label: 'Ask Match', icon: Sparkles },
  ];

  return (
    <div className="min-h-screen bg-stadium-950 pb-20 text-slate-100 lg:pb-8">
      {/* Assertive live region for wicket alerts */}
      <div className="sr-only" aria-live="assertive" role="alert">
        {wicketAlertText}
      </div>

      <ScoreboardHeader
        match={match}
        connectionState={connectionState}
        highestSeq={highestSeq}
        user={auth?.user ?? null}
        pushEnabled={pushEnabledOnServer}
        pushSubscribed={pushSubscribed}
        onTogglePush={() => void handleTogglePush()}
        onOpenAuth={() => setAuthOpen(true)}
        onLogout={handleLogout}
        onOpenAdmin={() => setAdminOpen(true)}
        resultText={resultText}
      />

      {pushNotice && (
        <div className="mx-auto mt-2 max-w-7xl px-3 sm:px-6">
          <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200" role="status">
            {pushNotice}
          </div>
        </div>
      )}

      {loadError && (
        <div className="mx-auto mt-3 max-w-7xl px-3 sm:px-6">
          <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200" role="alert">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-rose-400" />
              <span>{loadError}</span>
            </div>
            <button
              type="button"
              onClick={() => void hydrate()}
              className="inline-flex items-center gap-1 rounded-lg bg-rose-500/20 px-2.5 py-1 font-semibold hover:bg-rose-500/30"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Retry
            </button>
          </div>
        </div>
      )}

      <main className="mx-auto max-w-7xl px-3 pt-4 sm:px-6">
        {/* Desktop 3-Column Dashboard */}
        <div className="hidden lg:grid lg:grid-cols-12 lg:gap-5">
          <div className="lg:col-span-5">
            <LiveFeedTab
              balls={currentInningsBalls.length > 0 ? currentInningsBalls : sortedBalls}
              inningsSummary1={match?.inningsSummary1 ?? null}
              inningsSummary2={match?.inningsSummary2 ?? null}
              loading={loading}
            />
          </div>
          <div className="lg:col-span-3">
            <PredictBoardTab
              match={match}
              user={auth?.user ?? null}
              token={auth?.token ?? null}
              leaderboard={leaderboard}
              myPredictions={myPredictions}
              lastScoredToast={lastScoredToast}
              onPredictionSaved={(p) => setMyPredictions((prev) => [p, ...prev])}
              onRequireAuth={() => setAuthOpen(true)}
            />
          </div>
          <div className="space-y-4 lg:col-span-4">
            <FanChatTab
              matchId={MATCH_ID}
              messages={chatMessages}
              user={auth?.user ?? null}
              token={auth?.token ?? null}
              onRequireAuth={() => setAuthOpen(true)}
              onMessageSent={(m) =>
                setChatMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]))
              }
            />
            <AskMatchTab matchId={MATCH_ID} token={auth?.token ?? null} />
          </div>
        </div>

        {/* Mobile Tab Content */}
        <div className="lg:hidden">
          {activeTab === 'feed' && (
            <LiveFeedTab
              balls={currentInningsBalls.length > 0 ? currentInningsBalls : sortedBalls}
              inningsSummary1={match?.inningsSummary1 ?? null}
              inningsSummary2={match?.inningsSummary2 ?? null}
              loading={loading}
            />
          )}
          {activeTab === 'predict' && (
            <PredictBoardTab
              match={match}
              user={auth?.user ?? null}
              token={auth?.token ?? null}
              leaderboard={leaderboard}
              myPredictions={myPredictions}
              lastScoredToast={lastScoredToast}
              onPredictionSaved={(p) => setMyPredictions((prev) => [p, ...prev])}
              onRequireAuth={() => setAuthOpen(true)}
            />
          )}
          {activeTab === 'chat' && (
            <FanChatTab
              matchId={MATCH_ID}
              messages={chatMessages}
              user={auth?.user ?? null}
              token={auth?.token ?? null}
              onRequireAuth={() => setAuthOpen(true)}
              onMessageSent={(m) =>
                setChatMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]))
              }
            />
          )}
          {activeTab === 'ask' && (
            <AskMatchTab matchId={MATCH_ID} token={auth?.token ?? null} />
          )}
        </div>
      </main>

      {/* Mobile Bottom Tab Bar */}
      <nav
        aria-label="Match centre navigation"
        className="pb-safe fixed inset-x-0 bottom-0 z-30 border-t border-stadium-800 bg-stadium-950/95 backdrop-blur-md lg:hidden"
      >
        <div className="mx-auto grid max-w-lg grid-cols-4">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setActiveTab(item.key)}
                aria-current={active ? 'page' : undefined}
                className={`flex flex-col items-center gap-0.5 py-2.5 text-[10px] font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-400 ${
                  active ? 'text-emerald-400' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      <AuthModal
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        onAuthenticated={handleAuthenticated}
      />

      {auth?.user.role === 'admin' && (
        <AdminDrawer
          open={adminOpen}
          onClose={() => setAdminOpen(false)}
          matchId={MATCH_ID}
          token={auth.token}
        />
      )}
    </div>
  );
}
