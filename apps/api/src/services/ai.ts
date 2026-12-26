import { config } from '../config.js';
import type { BallEvent, GroundedFacts, InningsSummary } from '../types.js';

let warnedMissingKey = false;

export function isRealLlmConfigured(): boolean {
  if (config.llmProvider === 'mock') return false;
  if (!config.llmApiKey) {
    if (!warnedMissingKey) {
      warnedMissingKey = true;
      console.warn(
        `[ai] LLM_PROVIDER=${config.llmProvider} but LLM_API_KEY is missing — using deterministic non-crashing fallbacks`,
      );
    }
    return false;
  }
  return true;
}

function defaultModel(): string {
  if (config.llmModel) return config.llmModel;
  switch (config.llmProvider) {
    case 'gemini':
      return 'gemini-3.5-flash-lite';
    case 'groq':
      return 'openai/gpt-oss-20b';
    case 'openrouter':
      return 'google/gemini-2.5-flash';
    default:
      return 'mock-deterministic';
  }
}

async function callLlm(systemPrompt: string, userPrompt: string, temperature = 0.2): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.llmTimeoutMs);
  const model = defaultModel();

  try {
    if (config.llmProvider === 'gemini') {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(config.llmApiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: { temperature, maxOutputTokens: 320 },
        }),
      });
      if (!res.ok) {
        const body = await res.text();
        throw new Error(`Gemini API ${res.status}: ${body.slice(0, 200)}`);
      }
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
      if (!text) throw new Error('Gemini returned empty text');
      return text;
    }

    // OpenAI-compatible (Groq / OpenRouter, or optional LLM_BASE_URL override for local testing)
    const endpoint =
      config.llmBaseUrl ||
      (config.llmProvider === 'groq'
        ? 'https://api.groq.com/openai/v1/chat/completions'
        : 'https://openrouter.ai/api/v1/chat/completions');

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.llmApiKey}`,
      },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        temperature,
        max_tokens: 320,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`${config.llmProvider} API ${res.status}: ${body.slice(0, 200)}`);
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error(`${config.llmProvider} returned empty text`);
    return text;
  } finally {
    clearTimeout(timeout);
  }
}

/* -------------------------------------------------------------------------- */
/*  1. Non-blocking Ball-by-Ball Commentary                                    */
/* -------------------------------------------------------------------------- */

function templateCommentary(ball: BallEvent): string {
  const scoreTag = `${ball.runs}/${ball.wickets} (${ball.overs})`;
  if (ball.isWicket) {
    const how = ball.dismissalType ? `${ball.dismissalType}!` : 'OUT!';
    return `BIG WICKET! ${ball.bowler} strikes — ${ball.batter} is ${how} Crowd erupts as the score moves to ${scoreTag}.`;
  }
  if (ball.extraType === 'wide') {
    return `${ball.bowler} drifts down leg — wide called, ${ball.extras} extra added. Score ${scoreTag}.`;
  }
  if (ball.extraType === 'noball') {
    return `Overstepped! No-ball from ${ball.bowler}${ball.runsOffBat > 0 ? `, and ${ball.batter} takes ${ball.runsOffBat} off it` : ''}. Score ${scoreTag}.`;
  }
  if (ball.runsOffBat === 6) {
    return `HUGE SIX! ${ball.batter} launches ${ball.bowler} high over the ropes! Clean strike — ${scoreTag}.`;
  }
  if (ball.runsOffBat === 4) {
    return `CRACKING FOUR! ${ball.batter} pierces the gap off ${ball.bowler} for a boundary. ${scoreTag}.`;
  }
  if (ball.runsOffBat === 0) {
    return `Dot ball. Tight line from ${ball.bowler}, ${ball.batter} defends solidly. ${scoreTag}.`;
  }
  if (ball.runsOffBat === 3) {
    return `Great running! ${ball.batter} works ${ball.bowler} into the deep and sprints back for three. ${scoreTag}.`;
  }
  if (ball.runsOffBat === 2) {
    return `Good placement into the gap by ${ball.batter} off ${ball.bowler} for a quick couple. ${scoreTag}.`;
  }
  return `Calmly nudged off ${ball.bowler} by ${ball.batter} for a single to rotate the strike. ${scoreTag}.`;
}

export async function generateBallCommentary(ball: BallEvent): Promise<{ commentary: string; provider: string }> {
  if (!isRealLlmConfigured()) {
    return { commentary: templateCommentary(ball), provider: 'deterministic' };
  }

  const systemPrompt =
    'You are an energetic live T20 cricket commentator. Write ONE crisp sentence (max 24 words) describing ONLY the ball facts given. Do NOT invent extra numbers or events.';
  const userPrompt = JSON.stringify({
    overBall: `${ball.over}.${ball.ballInOver}`,
    batter: ball.batter,
    bowler: ball.bowler,
    outcome: ball.outcome,
    runsOffBat: ball.runsOffBat,
    extras: ball.extras,
    extraType: ball.extraType,
    isWicket: ball.isWicket,
    dismissalType: ball.dismissalType,
    score: `${ball.runs}/${ball.wickets}`,
    overs: ball.overs,
    runRate: ball.runRate,
  });

  try {
    const commentary = await callLlm(systemPrompt, userPrompt, 0.5);
    return { commentary, provider: config.llmProvider };
  } catch (err) {
    console.error('[ai] Commentary generation failed:', (err as Error).message);
    return { commentary: templateCommentary(ball), provider: 'fallback' };
  }
}

/* -------------------------------------------------------------------------- */
/*  2. Pre-Persist Chat Moderation                                             */
/* -------------------------------------------------------------------------- */

const LOCAL_BLOCKLIST_PATTERNS: Array<{ regex: RegExp; reason: string }> = [
  { regex: /\b(kill\s+(yourself|you|him|her|them)|die\s+you|murder\s+you|i\s+will\s+kill)\b/i, reason: 'Violent threat detected' },
  { regex: /\b(fuck|fucking|fucker|shit|asshole|bitch|bastard|cunt|dickhead|motherfucker|slut|whore|idiot|moron|retard|dumbass|scumbag|loser)\b/i, reason: 'Abusive language or profanity' },
  { regex: /\b(nigger|nigga|faggot|kike|chink|paki|spic|tranny)\b/i, reason: 'Hate speech or slur detected' },
  { regex: /\b(kys|stfu|gtfo|rape)\b/i, reason: 'Harassment or abusive content' },
  { regex: /\b(go\s+die|you\s+suck|trash\s+human|hang\s+yourself)\b/i, reason: 'Harassment detected' },
];

function normalizeForModeration(input: string): string {
  return input
    .toLowerCase()
    .replace(/[@4]/g, 'a')
    .replace(/[1!|]/g, 'i')
    .replace(/0/g, 'o')
    .replace(/[3]/g, 'e')
    .replace(/[\$5]/g, 's')
    .replace(/(.)\1{2,}/g, '$1$1');
}

function localModerate(text: string): { allowed: boolean; reason?: string } {
  const normalized = normalizeForModeration(text);
  for (const rule of LOCAL_BLOCKLIST_PATTERNS) {
    if (rule.regex.test(text) || rule.regex.test(normalized)) {
      return { allowed: false, reason: rule.reason };
    }
  }
  return { allowed: true };
}

export async function moderateChatMessage(text: string): Promise<{ allowed: boolean; reason?: string }> {
  // Always apply fast local check first to catch obvious slurs/threats immediately
  const local = localModerate(text);
  if (!local.allowed) {
    return local;
  }

  if (!isRealLlmConfigured()) {
    return { allowed: true };
  }

  const systemPrompt =
    'You are a strict live sports chat moderator. Respond ONLY with valid JSON: {"allowed":true} or {"allowed":false,"reason":"short reason"}. Block abusive language, hate speech, slurs, harassment, threats, spam, or self-harm encouragement. Friendly cricket banter and cheering are allowed.';
  const userPrompt = `Moderate this message:\n${JSON.stringify(text)}`;

  try {
    const raw = await callLlm(systemPrompt, userPrompt, 0);
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error('Moderation response was not JSON');
    const parsed = JSON.parse(jsonMatch[0]) as { allowed?: boolean; reason?: string };
    if (parsed.allowed === false) {
      return { allowed: false, reason: parsed.reason || 'Content violates community guidelines' };
    }
    return { allowed: true };
  } catch (err) {
    console.error('[ai] Moderation LLM call failed, relying on local filter:', (err as Error).message);
    return local;
  }
}

/* -------------------------------------------------------------------------- */
/*  3. Grounded Zero-Hallucination Match Q&A (/ask)                            */
/* -------------------------------------------------------------------------- */

const UNANSWERABLE_PATTERNS = [
  /\b(weather|rain|humidity|temperature|wind|forecast|sunny|cloud|dew|storm)\b/i,
  /\b(pitch\s+report|stadium\s+capacity|crowd|attendance|umpire|referee|tv\s+channel|broadcast|commentator)\b/i,
  /\b(age|height|wife|salary|net\s+worth|born|birthday|jersey|contract|ipl\s+auction|career\s+runs)\b/i,
  /\b(who\s+will\s+win|next\s+match|match\s+winner|predict|prediction|future|odds|bet|betting|guarantee)\b/i,
  /\b(president|capital|recipe|movie|stock|bitcoin|crypto|coding|python|javascript|news|politics)\b/i,
];

function deterministicAskResponder(question: string, facts: GroundedFacts): { answer: string; refused: boolean } {
  const q = question.trim().toLowerCase();

  for (const pat of UNANSWERABLE_PATTERNS) {
    if (pat.test(q)) {
      return {
        refused: true,
        answer:
          "I can't answer that because it isn't in the live match data. Ask me about the current score, top scorer, best bowler, batting/bowling stats, run rate, partnerships, fall of wickets, or the last over.",
      };
    }
  }

  if (facts.totalLegalBalls === 0 && facts.score === 0 && facts.last6Balls.length === 0) {
    return {
      refused: false,
      answer: `${facts.battingTeam} are ${facts.score}/${facts.wickets} (${facts.overs} overs) against ${facts.bowlingTeam}. No balls have been bowled in this innings yet.`,
    };
  }

  if (/\b(top\s*scorer|highest\s*scorer|most\s*runs|leading\s*scorer|best\s*bat(?:ter|sman|ting)?|who\s*scored\s*most|batting\s*leader)\b/i.test(q)) {
    const top = facts.topScorer;
    if (!top) {
      return { refused: false, answer: 'No batter statistics are available yet.' };
    }
    return {
      refused: false,
      answer: `The top scorer for ${facts.battingTeam} in innings ${facts.currentInnings} is ${top.name} with ${top.runs} ${top.runs === 1 ? 'run' : 'runs'} off ${top.balls} ${top.balls === 1 ? 'ball' : 'balls'} (${top.fours} ${top.fours === 1 ? 'four' : 'fours'}, ${top.sixes} ${top.sixes === 1 ? 'six' : 'sixes'}, strike rate ${top.strikeRate}).`,
    };
  }

  if (/\b(best\s*bowl(?:er|ing)?|most\s*wickets?|top\s*bowl(?:er|ing)?|leading\s*wicket(?:[\s-]*taker)?|wicket[\s-]*takers?)\b/i.test(q)) {
    const best = facts.bestBowler;
    if (!best) {
      return { refused: false, answer: 'No bowling statistics are available yet.' };
    }
    return {
      refused: false,
      answer: `The best bowler for ${facts.bowlingTeam} in innings ${facts.currentInnings} is ${best.name} with ${best.wickets} wicket${best.wickets === 1 ? '' : 's'} for ${best.runs} runs in ${best.overs} overs (economy ${best.economy}).`,
    };
  }

  if (/\b(last\s*over|last\s*6|recent\s*balls|what\s*happened\s*last|last\s*six)\b/i.test(q)) {
    const summary = facts.last6Balls
      .map((b) => `${b.overBall} ${b.bowler} to ${b.batter}: ${b.outcome}`)
      .join('; ');
    return {
      refused: false,
      answer: `Last ${facts.last6Balls.length} deliveries — ${summary}. Score is now ${facts.battingTeam} ${facts.score}/${facts.wickets} in ${facts.overs} overs.`,
    };
  }

  if (/\b(over\s*by\s*over|each\s*over|runs\s*per\s*over|overs\s*breakdown)\b/i.test(q)) {
    const lines = facts.overByOverRuns.map((o) => `Over ${o.overNumber}: ${o.runs} runs, ${o.wickets} wkt${o.wickets === 1 ? '' : 's'}`).join('; ');
    return {
      refused: false,
      answer: `Over-by-over breakdown for innings ${facts.currentInnings}: ${lines}.`,
    };
  }

  if (/\b(wickets?|fall\s*of\s*wickets?|fow|dismissed|who\s*got\s*out)\b/i.test(q)) {
    if (facts.fallOfWickets.length === 0) {
      return {
        refused: false,
        answer: `No wickets have fallen yet in innings ${facts.currentInnings}. ${facts.battingTeam} are ${facts.score}/${facts.wickets} (${facts.overs} overs).`,
      };
    }
    const fow = facts.fallOfWickets
      .map((w) => `${w.wicketNumber}-${w.score} (${w.batter}, ${w.over} ov, b ${w.bowler})`)
      .join(', ');
    return {
      refused: false,
      answer: `Fall of wickets (${facts.wickets} down): ${fow}.`,
    };
  }

  if (/\b(partnerships?|stands?)\b/i.test(q)) {
    const parts = facts.partnerships.map((p) => `Wicket ${p.wicketNumber}: ${p.runs} runs (${p.balls} balls)`).join('; ');
    return {
      refused: false,
      answer: `Partnerships in innings ${facts.currentInnings}: ${parts}.`,
    };
  }

  if (/\b(score|scorecard|status|summary|run\s*rate|crr|rrr|target|need|overs|how\s*many\s*runs)\b/i.test(q)) {
    const chase =
      facts.target !== null
        ? ` Target is ${facts.target} (RRR ${facts.requiredRunRate ?? 'N/A'}).`
        : '';
    return {
      refused: false,
      answer: `${facts.battingTeam} are ${facts.score}/${facts.wickets} in ${facts.overs} overs (CRR ${facts.runRate}).${chase}`,
    };
  }

  // Check if user mentioned a specific batter or bowler name present in the DB
  for (const b of facts.battingTable) {
    if (q.includes(b.name.toLowerCase()) || q.includes(b.name.toLowerCase().split(' ').pop() ?? '___')) {
      return {
        refused: false,
        answer: `${b.name} has scored ${b.runs} ${b.runs === 1 ? 'run' : 'runs'} off ${b.balls} ${b.balls === 1 ? 'ball' : 'balls'} (${b.fours} ${b.fours === 1 ? 'four' : 'fours'}, ${b.sixes} ${b.sixes === 1 ? 'six' : 'sixes'}, SR ${b.strikeRate}) — ${b.out ? `out (${b.dismissal})` : 'not out'}.`,
      };
    }
  }
  for (const bw of facts.bowlingTable) {
    if (q.includes(bw.name.toLowerCase()) || q.includes(bw.name.toLowerCase().split(' ').pop() ?? '___')) {
      return {
        refused: false,
        answer: `${bw.name} has bowled ${bw.overs} overs, conceding ${bw.runs} runs and taking ${bw.wickets} wicket${bw.wickets === 1 ? '' : 's'} (economy ${bw.economy}).`,
      };
    }
  }

  return {
    refused: true,
    answer:
      "I can only answer questions strictly supported by the live match data (score, run rate, top scorer, best bowler, batting/bowling stats, partnerships, fall of wickets, and recent deliveries).",
  };
}

export async function answerMatchQuestion(
  question: string,
  facts: GroundedFacts,
): Promise<{ answer: string; refused: boolean; provider: string }> {
  // Always guard obvious off-topic questions immediately
  for (const pat of UNANSWERABLE_PATTERNS) {
    if (pat.test(question)) {
      return {
        refused: true,
        answer:
          "I can't answer that because it isn't in the live match data. Ask me about the current score, top scorer, best bowler, batting/bowling stats, run rate, partnerships, fall of wickets, or the last over.",
        provider: 'guardrail',
      };
    }
  }

  if (!isRealLlmConfigured()) {
    const res = deterministicAskResponder(question, facts);
    return { ...res, provider: 'deterministic' };
  }

  const systemPrompt = `You are Krikbuzz Live's strictly grounded cricket analyst.
Rules (NEVER break these):
1. Answer ONLY using the exact JSON fact sheet provided by the user.
2. Copy every number, player name, overs value, and score VERBATIM from the JSON.
3. NEVER extrapolate, predict, estimate, or invent anything not present in the JSON.
4. If the question cannot be answered strictly from the JSON (weather, pitch, age, future winner, off-topic trivia), respond with JSON {"refused":true,"answer":"I can't answer that because it isn't in the live match data."}
5. Respond ONLY in JSON: {"refused":boolean,"answer":"concise factual answer"}`;

  const userPrompt = `FACT SHEET:\n${JSON.stringify(facts)}\n\nQUESTION: ${question}`;

  try {
    const raw = await callLlm(systemPrompt, userPrompt, 0);
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error('Ask response was not JSON');
    const parsed = JSON.parse(jsonMatch[0]) as { refused?: boolean; answer?: string };
    return {
      refused: Boolean(parsed.refused),
      answer: parsed.answer?.trim() || "I can't answer that from the live match data.",
      provider: config.llmProvider,
    };
  } catch (err) {
    console.error('[ai] Grounded Q&A LLM call failed:', (err as Error).message);
    const fallback = deterministicAskResponder(question, facts);
    return { ...fallback, provider: 'fallback' };
  }
}

/* -------------------------------------------------------------------------- */
/*  4. G2 — AI Innings Summary (Exactly 3 Highlights)                          */
/* -------------------------------------------------------------------------- */

function deterministicInningsHighlights(facts: GroundedFacts, endReason: string): string[] {
  const h1 = `${facts.battingTeam} posted ${facts.score}/${facts.wickets} in ${facts.overs} overs (CRR ${facts.runRate})${endReason === 'all_out' ? ' before being bowled out' : endReason === 'target_chased' ? ' to seal the chase' : ''}.`;
  const h2 = facts.topScorer
    ? `${facts.topScorer.name} led the charge with ${facts.topScorer.runs} off ${facts.topScorer.balls} balls (${facts.topScorer.fours}×4, ${facts.topScorer.sixes}×6, SR ${facts.topScorer.strikeRate}).`
    : `No batter reached double figures in a tight innings.`;
  const peakOver = [...facts.overByOverRuns].sort((a, b) => b.runs - a.runs)[0];
  const h3 = facts.bestBowler
    ? `${facts.bestBowler.name} topped the bowling with ${facts.bestBowler.wickets}/${facts.bestBowler.runs} in ${facts.bestBowler.overs} overs${peakOver ? `; biggest over yielded ${peakOver.runs} runs (Over ${peakOver.overNumber}).` : '.'}`
    : peakOver
      ? `Momentum swung in Over ${peakOver.overNumber}, which produced ${peakOver.runs} runs.`
      : `A disciplined innings came to a close after ${facts.overs} overs.`;
  return [h1, h2, h3];
}

export async function generateInningsSummary(
  facts: GroundedFacts,
  endReason: string,
): Promise<InningsSummary> {
  let highlights = deterministicInningsHighlights(facts, endReason);
  let generatedBy = 'deterministic';

  if (isRealLlmConfigured()) {
    const systemPrompt =
      'You are a cricket analyst. Given ONLY the JSON innings facts, return strictly a JSON array of EXACTLY 3 crisp bullet highlight strings (max 22 words each). Copy all numbers verbatim.';
    try {
      const raw = await callLlm(systemPrompt, JSON.stringify({ ...facts, endReason }), 0.2);
      const arrMatch = raw.match(/\[[\s\S]*\]/);
      if (arrMatch) {
        const parsed = JSON.parse(arrMatch[0]) as unknown[];
        const clean = parsed.map((x) => String(x).trim()).filter(Boolean).slice(0, 3);
        if (clean.length === 3) {
          highlights = clean;
          generatedBy = config.llmProvider;
        }
      }
    } catch (err) {
      console.error('[ai] Innings summary LLM call failed:', (err as Error).message);
    }
  }

  return {
    innings: facts.currentInnings,
    battingTeam: facts.battingTeam,
    bowlingTeam: facts.bowlingTeam,
    runs: facts.score,
    wickets: facts.wickets,
    overs: facts.overs,
    runRate: facts.runRate,
    highlights,
    topBatter: facts.topScorer
      ? { name: facts.topScorer.name, runs: facts.topScorer.runs, balls: facts.topScorer.balls }
      : null,
    bestBowler: facts.bestBowler
      ? {
          name: facts.bestBowler.name,
          wickets: facts.bestBowler.wickets,
          runs: facts.bestBowler.runs,
          overs: facts.bestBowler.overs,
        }
      : null,
    endReason,
    generatedBy,
    createdAt: new Date().toISOString(),
  };
}
