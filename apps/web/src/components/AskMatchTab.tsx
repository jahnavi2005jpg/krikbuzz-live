import { useRef, useState, type FormEvent } from 'react';
import {
  Sparkles,
  Send,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  Database,
  ChevronDown,
  ChevronUp,
  Ban,
} from 'lucide-react';
import { api, ApiError } from '../api';
import type { GroundedFacts } from '../types';

interface QaItem {
  id: string;
  question: string;
  answer: string;
  refused: boolean;
  groundedFacts: GroundedFacts;
}

interface AskMatchTabProps {
  matchId: string;
  token: string | null;
}

const SUGGESTIONS = [
  'Who is the top scorer?',
  'What happened in the last over?',
  'Who is the best bowler?',
  'What is the weather?',
];

export function AskMatchTab({ matchId, token }: AskMatchTabProps) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<QaItem[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [readAloud, setReadAloud] = useState(false);
  const recognitionRef = useRef<any>(null);

  const ask = async (rawQ: string) => {
    const q = rawQ.trim();
    if (!q) return;
    setError(null);
    setLoading(true);
    setQuestion('');
    try {
      const res = await api.askMatch(matchId, q, token);
      const entry: QaItem = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        question: q,
        answer: res.answer,
        refused: res.refused,
        groundedFacts: res.groundedFacts,
      };
      setItems((prev) => [...prev, entry]);

      if (readAloud && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(res.answer);
        utter.rate = 1.02;
        window.speechSynthesis.speak(utter);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to ask right now. Please retry.');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void ask(question);
  };

  const toggleVoice = () => {
    const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      setError('Voice recognition is not supported in this browser. Please type your question.');
      return;
    }

    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }

    setError(null);
    const recognition = new SpeechRec();
    recognition.lang = 'en-IN';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognitionRef.current = recognition;

    recognition.onstart = () => setListening(true);
    recognition.onend = () => setListening(false);
    recognition.onerror = () => {
      setListening(false);
      setError('Microphone input failed or was denied.');
    };
    recognition.onresult = (event: any) => {
      const transcript = event.results?.[0]?.[0]?.transcript;
      if (transcript) {
        void ask(transcript);
      }
    };
    recognition.start();
  };

  return (
    <section className="flex h-[520px] flex-col rounded-2xl border border-stadium-800 bg-stadium-900">
      <div className="flex items-center justify-between border-b border-stadium-800 px-4 py-3">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-sky-400" />
          <h2 className="text-sm font-bold text-white">Ask the Match</h2>
          <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[9px] font-bold uppercase text-sky-300">
            DB Grounded
          </span>
        </div>
        <button
          type="button"
          onClick={() => setReadAloud((v) => !v)}
          aria-label={readAloud ? 'Disable read aloud' : 'Enable read aloud'}
          title={readAloud ? 'Read aloud ON' : 'Read aloud OFF'}
          className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
            readAloud
              ? 'border-sky-500/40 bg-sky-500/15 text-sky-300'
              : 'border-stadium-700 bg-stadium-950 text-slate-400 hover:text-white'
          }`}
        >
          {readAloud ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
        </button>
      </div>

      {/* Suggestion Chips */}
      <div className="flex items-center gap-1.5 overflow-x-auto border-b border-stadium-800/70 px-3 py-2">
        {SUGGESTIONS.map((s) => (
          <button
            key={s}
            type="button"
            disabled={loading}
            onClick={() => void ask(s)}
            className="shrink-0 rounded-full border border-stadium-700 bg-stadium-950 px-2.5 py-1 text-[11px] text-slate-300 transition hover:border-sky-500/50 hover:text-sky-200 disabled:opacity-50"
          >
            {s}
          </button>
        ))}
      </div>

      {/* Conversation History */}
      <div className="flex-1 space-y-3 overflow-y-auto p-3.5">
        {items.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center px-4 text-center">
            <Sparkles className="h-8 w-8 text-sky-400/50" />
            <p className="mt-2 text-xs font-semibold text-slate-200">Zero-hallucination match Q&A</p>
            <p className="mt-1 text-[11px] text-slate-500">
              Every answer copies exact numbers from PostgreSQL. Try asking about the weather to verify strict refusal!
            </p>
          </div>
        )}

        {items.map((item) => {
          const isOpen = expandedId === item.id;
          return (
            <div key={item.id} className="space-y-1.5">
              <div className="ml-10 rounded-xl border border-emerald-500/30 bg-emerald-500/15 px-3 py-2 text-xs text-emerald-50">
                {item.question}
              </div>

              <div
                className={`mr-4 rounded-xl border px-3 py-2.5 text-xs ${
                  item.refused
                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-100'
                    : 'border-stadium-700 bg-stadium-950 text-slate-200'
                }`}
              >
                {item.refused && (
                  <div className="mb-1 inline-flex items-center gap-1 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-300">
                    <Ban className="h-3 w-3" /> Out of scope — Refused
                  </div>
                )}
                <p className="leading-relaxed">{item.answer}</p>

                <button
                  type="button"
                  onClick={() => setExpandedId(isOpen ? null : item.id)}
                  className="mt-2 inline-flex items-center gap-1 rounded-md border border-stadium-700 bg-stadium-900 px-2 py-0.5 text-[10px] font-semibold text-sky-300 hover:border-sky-500/40"
                >
                  <Database className="h-3 w-3" />
                  <span>Data used ({item.groundedFacts.score}/{item.groundedFacts.wickets}, {item.groundedFacts.overs} ov)</span>
                  {isOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                </button>

                {isOpen && (
                  <div className="mt-2 space-y-2 rounded-lg border border-stadium-800 bg-stadium-900/90 p-2.5 font-mono text-[10px] text-slate-300">
                    <div>
                      <strong className="text-sky-300">Batting:</strong>{' '}
                      {item.groundedFacts.battingTable.length === 0
                        ? 'None yet'
                        : item.groundedFacts.battingTable
                            .map((b) => `${b.name} ${b.runs}(${b.balls})`)
                            .join(', ')}
                    </div>
                    <div>
                      <strong className="text-sky-300">Bowling:</strong>{' '}
                      {item.groundedFacts.bowlingTable.length === 0
                        ? 'None yet'
                        : item.groundedFacts.bowlingTable
                            .map((bw) => `${bw.name} ${bw.wickets}/${bw.runs} (${bw.overs})`)
                            .join(', ')}
                    </div>
                    <div>
                      <strong className="text-sky-300">Last 6:</strong>{' '}
                      {item.groundedFacts.last6Balls.map((b) => b.outcome).join(' ')}
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {loading && (
          <div className="mr-8 rounded-xl border border-stadium-700 bg-stadium-950 p-3">
            <div className="h-3 w-3/4 rounded shimmer" />
            <div className="mt-2 h-3 w-1/2 rounded shimmer" />
          </div>
        )}
      </div>

      {error && (
        <div className="mx-3 mb-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-[11px] text-rose-200" role="alert">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="border-t border-stadium-800 p-3">
        <div className="flex items-center gap-2">
          <label htmlFor="ask-input" className="sr-only">
            Ask a question about the match
          </label>
          <input
            id="ask-input"
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask about score, top scorer, last over..."
            className="min-w-0 flex-1 rounded-xl border border-stadium-700 bg-stadium-950 px-3 py-2.5 text-xs text-white placeholder-slate-500 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/30"
          />
          <button
            type="button"
            onClick={toggleVoice}
            aria-label={listening ? 'Stop voice input' : 'Ask using voice microphone'}
            title="Voice question (Bonus 3)"
            className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
              listening
                ? 'animate-pulse border-rose-400 bg-rose-500/25 text-rose-300'
                : 'border-stadium-700 bg-stadium-950 text-slate-300 hover:border-sky-500/50 hover:text-sky-300'
            }`}
          >
            {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
          </button>
          <button
            type="submit"
            disabled={loading || question.trim().length === 0}
            aria-label="Submit match question"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-500 text-stadium-950 transition hover:bg-sky-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-300 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Send className="h-4 w-4" />
          </button>
        </div>
      </form>
    </section>
  );
}
