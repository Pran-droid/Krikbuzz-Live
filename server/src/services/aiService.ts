import { GoogleGenAI } from '@google/genai';
import { config } from '../config';
import { BallRecord, MatchFacts } from '../domain/cricket';

let geminiClient: GoogleGenAI | null = null;
const modelCooldownUntil = new Map<string, number>();

// Keep interactive features (Ask, Chat Moderation, Innings Summary) isolated from
// high-volume demo ball commentary so 3s loop traffic cannot starve user actions.
const INTERACTIVE_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-flash-lite-latest',
  'gemini-3.1-flash-lite',
];
const COMMENTARY_MODELS = [
  'gemini-flash-lite-latest',
  'gemini-3.1-flash-lite',
];

let lastViewerActivityMs = 0;

export function markViewerActive(): void {
  lastViewerActivityMs = Date.now();
}

export function hasRecentViewerActivity(windowMs = 90_000): boolean {
  return Date.now() - lastViewerActivityMs <= windowMs;
}

function getGeminiClient(): GoogleGenAI | null {
  if (!config.geminiApiKey) return null;
  if (!geminiClient) {
    geminiClient = new GoogleGenAI({ apiKey: config.geminiApiKey });
  }
  return geminiClient;
}

function getCandidateModels(lane: 'interactive' | 'commentary'): string[] {
  const now = Date.now();
  const base = lane === 'interactive' ? INTERACTIVE_MODELS : COMMENTARY_MODELS;
  const preferred =
    lane === 'interactive' && config.geminiModel && !base.includes(config.geminiModel)
      ? [config.geminiModel, ...base]
      : base;

  return preferred.filter((m) => (modelCooldownUntil.get(m) ?? 0) <= now);
}

async function generateWithGemini(params: {
  lane: 'interactive' | 'commentary';
  contents: string;
  systemInstruction: string;
  temperature: number;
  maxOutputTokens: number;
  timeoutMs: number;
  responseMimeType?: string;
}): Promise<string> {
  const ai = getGeminiClient();
  if (!ai) {
    throw new Error('GEMINI_API_KEY not configured');
  }

  const candidates = getCandidateModels(params.lane);
  if (candidates.length === 0) {
    throw new Error(`All ${params.lane} models are in cooldown`);
  }

  let lastErr: unknown;
  for (const model of candidates) {
    const supportsThinkingBudget = model.includes('3.1') || model.includes('2.5');
    try {
      const resp = await withTimeout(
        ai.models.generateContent({
          model,
          contents: params.contents,
          config: {
            temperature: params.temperature,
            maxOutputTokens: params.maxOutputTokens,
            systemInstruction: params.systemInstruction,
            ...(params.responseMimeType
              ? { responseMimeType: params.responseMimeType }
              : {}),
            ...(supportsThinkingBudget
              ? { thinkingConfig: { thinkingBudget: 0 } }
              : {}),
          },
        }),
        params.timeoutMs,
      );
      return (resp.text ?? '').trim();
    } catch (err: unknown) {
      lastErr = err;
      const status = (err as { status?: number }).status;
      if (status === 429) {
        // Put exhausted model on a 15-minute cooldown and log once concisely
        modelCooldownUntil.set(model, Date.now() + 15 * 60_000);
        console.warn(`[ai] Model ${model} hit 429 quota; cooling down 15m`);
        continue;
      }
      if (status === 404 || status === 400) {
        modelCooldownUntil.set(model, Date.now() + 60 * 60_000);
        console.warn(`[ai] Model ${model} unavailable (${status}); skipping`);
        continue;
      }
      if (status === 503) {
        modelCooldownUntil.set(model, Date.now() + 60_000);
        continue;
      }
      throw err;
    }
  }

  throw lastErr ?? new Error('Gemini request failed');
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('AI request timed out')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ============================================================================
// M6(a): Single-line ball commentary strictly from the ball payload
// ============================================================================

export function buildFallbackBallCommentary(ball: BallRecord): string {
  const overLabel = `${ball.overNum - 1}.${ball.ballInOver}`;
  if (ball.isWicket) {
    return `${overLabel}: WICKET! ${ball.bowler} removes ${ball.dismissedBatter || ball.batter} (${ball.wicketType || 'out'}); score moves to ${ball.teamRuns}/${ball.teamWickets}.`;
  }
  if (ball.extraType === 'wide') {
    return `${overLabel}: Wide bowled by ${ball.bowler} to ${ball.batter}, ${ball.totalRuns} run${ball.totalRuns === 1 ? '' : 's'} added (${ball.teamRuns}/${ball.teamWickets}).`;
  }
  if (ball.extraType === 'noball') {
    return `${overLabel}: No-ball from ${ball.bowler} to ${ball.batter} costing ${ball.totalRuns} run${ball.totalRuns === 1 ? '' : 's'} (${ball.teamRuns}/${ball.teamWickets}).`;
  }
  if (ball.extraType === 'bye' || ball.extraType === 'legbye') {
    return `${overLabel}: ${ball.runsExtras} ${ball.extraType} taken off ${ball.bowler} by ${ball.batter} (${ball.teamRuns}/${ball.teamWickets}).`;
  }
  if (ball.runsBatter === 6) {
    return `${overLabel}: SIX! ${ball.batter} launches ${ball.bowler} for 6 runs — ${ball.teamRuns}/${ball.teamWickets}.`;
  }
  if (ball.runsBatter === 4) {
    return `${overLabel}: FOUR! ${ball.batter} puts ${ball.bowler} away for 4 runs — ${ball.teamRuns}/${ball.teamWickets}.`;
  }
  if (ball.runsBatter === 0) {
    return `${overLabel}: Dot ball from ${ball.bowler} to ${ball.batter}; score holds at ${ball.teamRuns}/${ball.teamWickets}.`;
  }
  return `${overLabel}: ${ball.batter} picks up ${ball.runsBatter} run${ball.runsBatter === 1 ? '' : 's'} off ${ball.bowler} (${ball.teamRuns}/${ball.teamWickets}).`;
}

export async function generateBallCommentary(
  ball: BallRecord,
  options?: { allowLlm?: boolean },
): Promise<string> {
  const ai = getGeminiClient();
  if (!ai || options?.allowLlm === false) {
    return buildFallbackBallCommentary(ball);
  }

  const ballPayload = {
    overBall: `${ball.overNum - 1}.${ball.ballInOver}`,
    innings: ball.innings,
    batter: ball.batter,
    bowler: ball.bowler,
    runsBatter: ball.runsBatter,
    runsExtras: ball.runsExtras,
    extraType: ball.extraType,
    totalRuns: ball.totalRuns,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType,
    teamScore: `${ball.teamRuns}/${ball.teamWickets}`,
    overs: ball.overs,
  };

  try {
    const raw = await generateWithGemini({
      lane: 'commentary',
      contents: `Generate exactly ONE line of cricket commentary (max 22 words) from ONLY this ball data JSON:\n${JSON.stringify(ballPayload)}`,
      systemInstruction:
        'You are a concise live cricket commentator. Describe ONLY the exact delivery facts in the provided JSON (names, runs, extras, wicket, overs, score). Do NOT invent shot types, pitch length, fielding positions, crowd reactions, or career stats.',
      temperature: 0.25,
      maxOutputTokens: 100,
      timeoutMs: 4500,
    });
    const text = raw.replace(/\s+/g, ' ').trim();
    if (!text) return buildFallbackBallCommentary(ball);
    return text.slice(0, 220);
  } catch {
    return buildFallbackBallCommentary(ball);
  }
}

// ============================================================================
// M5: AI Chat Moderation (cricket-banter aware, HTTP 422 on abuse)
// ============================================================================

const SEVERE_ABUSE_PATTERNS: RegExp[] = [
  /\b(fuck\s*(you|off|this|u)?|motherfucker|bitch|cunt|whore|slut|dickhead|asshole|bastard)\b/i,
  /\b(nigger|nigga|faggot|retard|chink|paki|kike|spic)\b/i,
  /\b(kill\s+yourself|kys|go\s+die|hope\s+you\s+die|i\s+will\s+kill\s+you|rape)\b/i,
  /(https?:\/\/\S+|bit\.ly\/\S+|t\.me\/\S+)/i,
];

export function checkDeterministicAbuse(text: string): { allowed: boolean; reason?: string } {
  for (const pattern of SEVERE_ABUSE_PATTERNS) {
    if (pattern.test(text)) {
      return {
        allowed: false,
        reason: 'Message blocked due to abusive language, harassment, or spam links.',
      };
    }
  }
  return { allowed: true };
}

export async function moderateChatMessage(
  text: string,
): Promise<{ allowed: boolean; reason: string }> {
  const preCheck = checkDeterministicAbuse(text);
  if (!preCheck.allowed) {
    return { allowed: false, reason: preCheck.reason! };
  }

  const ai = getGeminiClient();
  if (!ai) {
    return { allowed: true, reason: 'Allowed' };
  }

  try {
    const raw = await generateWithGemini({
      lane: 'interactive',
      contents: `Evaluate this live cricket fan chat message for moderation:\n${JSON.stringify({ text })}`,
      systemInstruction:
        'You moderate live cricket fan chat. Return JSON strictly as {"allowed": boolean, "reason": string}. Block hate speech, slurs, personal insults, profanity directed at people, threats, sexual harassment, doxxing, or spam/scams. DO allow harmless cricket excitement and sports metaphors like "destroy the bowler", "killer yorker", "smash him for six", "umpire is blind".',
      temperature: 0,
      maxOutputTokens: 120,
      timeoutMs: 3500,
      responseMimeType: 'application/json',
    });

    const parsed = JSON.parse(raw || '{}') as {
      allowed?: boolean;
      reason?: string;
    };
    if (typeof parsed.allowed === 'boolean') {
      return {
        allowed: parsed.allowed,
        reason: parsed.reason || (parsed.allowed ? 'Allowed' : 'Blocked by AI moderation.'),
      };
    }
    return { allowed: true, reason: 'Allowed' };
  } catch (err) {
    console.warn('[ai] Moderation fallback:', (err as Error).message);
    return { allowed: true, reason: 'Allowed' };
  }
}

// ============================================================================
// M6(b): Grounded "Ask the match" with strict anti-hallucination guardrails
// ============================================================================

const OUT_OF_SCOPE_PATTERNS: RegExp[] = [
  /\b(career|odi|test|ipl|world\s*cup|all[\s-]*time|ranking|history|previous\s+match|last\s+year)\b/i,
  /\b(weather|temperature|rain|humidity|forecast|pitch\s+report|stadium|venue|ground|crowd\s+size)\b/i,
  /\b(age|born|birthday|height|wife|salary|net\s+worth|captain\s+for\s+next|coach|umpire|toss)\b/i,
  /\b(who\s+will\s+win|predict\s+winner|odds|betting|guarantee\s+win)\b/i,
];

export function buildCompactMatchData(facts: MatchFacts) {
  const totalBallsInInnings = facts.maxOvers * 6;
  return {
    matchId: facts.matchId,
    title: facts.title,
    status: facts.status,
    maxOvers: facts.maxOvers,
    totalBallsInInnings,
    currentInnings: facts.currentInnings,
    currentOver: facts.currentOver,
    target: facts.target,
    requiredRuns: facts.requiredRuns,
    requiredRunRate: facts.requiredRunRate,
    resultText: facts.resultText,
    topScorers: facts.topScorers,
    topWicketTakers: facts.topWicketTakers,
    innings1: {
      team: facts.innings1.battingTeam,
      bowlingTeam: facts.innings1.bowlingTeam,
      runs: facts.innings1.runs,
      wickets: facts.innings1.wickets,
      overs: facts.innings1.overs,
      legalBalls: facts.innings1.legalBalls,
      ballsRemaining: Math.max(0, totalBallsInInnings - facts.innings1.legalBalls),
      runRate: facts.innings1.runRate,
      extras: facts.innings1.extras,
      striker: facts.innings1.striker,
      nonStriker: facts.innings1.nonStriker,
      currentBowler: facts.innings1.currentBowler,
      overTotals: facts.innings1.overTotals,
      batters: facts.innings1.batters,
      bowlers: facts.innings1.bowlers,
      fallOfWickets: facts.innings1.fallOfWickets,
    },
    innings2: facts.innings2
      ? {
          team: facts.innings2.battingTeam,
          bowlingTeam: facts.innings2.bowlingTeam,
          runs: facts.innings2.runs,
          wickets: facts.innings2.wickets,
          overs: facts.innings2.overs,
          legalBalls: facts.innings2.legalBalls,
          ballsRemaining: Math.max(0, totalBallsInInnings - facts.innings2.legalBalls),
          runRate: facts.innings2.runRate,
          extras: facts.innings2.extras,
          striker: facts.innings2.striker,
          nonStriker: facts.innings2.nonStriker,
          currentBowler: facts.innings2.currentBowler,
          overTotals: facts.innings2.overTotals,
          batters: facts.innings2.batters,
          bowlers: facts.innings2.bowlers,
          fallOfWickets: facts.innings2.fallOfWickets,
        }
      : null,
    recentBalls: facts.recentBalls,
  };
}

function collectAllowedNumbers(value: unknown, out: Set<number>): void {
  if (typeof value === 'number' && Number.isFinite(value)) {
    out.add(value);
    out.add(Math.trunc(value));
    return;
  }
  if (typeof value === 'string') {
    const matches = value.match(/\b\d+(?:\.\d+)?\b/g);
    if (matches) {
      for (const m of matches) {
        out.add(Number(m));
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectAllowedNumbers(item, out);
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      const keyNum = Number(k);
      if (Number.isFinite(keyNum)) out.add(keyNum);
      collectAllowedNumbers(v, out);
    }
  }
}

export function verifyGroundedNumbers(
  answer: string,
  matchData: unknown,
  question: string,
): boolean {
  const allowed = new Set<number>([0, 1, 2]); // harmless structural ordinals like Innings 1/2
  collectAllowedNumbers(matchData, allowed);
  collectAllowedNumbers(question, allowed);

  const tokens = answer.match(/\b\d+(?:\.\d+)?\b/g) ?? [];
  for (const raw of tokens) {
    const num = Number(raw);
    if (!allowed.has(num)) {
      return false;
    }
  }
  return true;
}

export function answerQuestionDeterministically(
  facts: MatchFacts,
  question: string,
): string {
  const q = question.toLowerCase();

  for (const pattern of OUT_OF_SCOPE_PATTERNS) {
    if (pattern.test(q)) {
      return "I can't answer that because the stored match data only contains live deliveries and current match statistics, not external or future information.";
    }
  }

  const totalBalls =
    facts.innings1.legalBalls +
    facts.innings1.extras.total +
    (facts.innings2 ? facts.innings2.legalBalls + facts.innings2.extras.total : 0);

  if (totalBalls === 0) {
    return 'No deliveries have been bowled yet in the current match cycle, so no match statistics are available yet.';
  }

  if (/\b(top\s*scorer|most\s*runs|highest\s*score|leading\s*run)/i.test(q)) {
    const top = facts.topScorers[0];
    if (!top) return 'No batters have scored runs yet in the current match data.';
    return `The current top scorer is ${top.name} (${top.team}) with ${top.runs} runs off ${top.balls} balls (SR ${top.strikeRate}).`;
  }

  if (/\b(most\s*wickets|top\s*wicket|leading\s*wicket|best\s*bowler)/i.test(q)) {
    const top = facts.topWicketTakers[0];
    if (!top) return 'No bowling figures are recorded yet in the current match data.';
    return `The leading wicket-taker is ${top.name} (${top.team}) with ${top.wickets} wicket${top.wickets === 1 ? '' : 's'} for ${top.runs} runs in ${top.overs} overs (Econ ${top.economy}).`;
  }

  if (/\b(target|need|required)\b/i.test(q)) {
    if (facts.target === null) {
      return `${facts.innings1.battingTeam} is still batting in Innings 1 (${facts.innings1.runs}/${facts.innings1.wickets} in ${facts.innings1.overs} overs), so no target has been set yet.`;
    }
    return `The target is ${facts.target}. ${facts.innings2?.battingTeam ?? ''} needs ${facts.requiredRuns ?? 0} runs (RRR ${facts.requiredRunRate ?? 0}).`;
  }

  if (/\b(extra|extras|wide|wides|no[\s-]*ball|noball|bye|byes|leg[\s-]*bye)\b/i.test(q)) {
    const inn = facts.currentInnings === 2 && facts.innings2 ? facts.innings2 : facts.innings1;
    return `${inn.battingTeam} has received ${inn.extras.total} extras in Innings ${inn.innings} (wides ${inn.extras.wide}, no-balls ${inn.extras.noball}, byes ${inn.extras.bye}, leg-byes ${inn.extras.legbye}).`;
  }

  const overMatch = q.match(/\bover\s*(\d+)\b/i);
  if (overMatch) {
    const overNum = Number(overMatch[1]);
    const inn = facts.currentInnings === 2 && facts.innings2 ? facts.innings2 : facts.innings1;
    const total = inn.overTotals[overNum];
    if (total === undefined) {
      return `No deliveries have been recorded yet for Innings ${inn.innings} Over ${overNum}.`;
    }
    return `Innings ${inn.innings} Over ${overNum} produced ${total} run${total === 1 ? '' : 's'}.`;
  }

  if (/\b(who\s+is\s+batting|at\s+the\s+crease|on\s+strike|striker|non[\s-]*striker)\b/i.test(q)) {
    const inn = facts.currentInnings === 2 && facts.innings2 ? facts.innings2 : facts.innings1;
    return `Currently batting for ${inn.battingTeam}: ${inn.striker} (on strike) and ${inn.nonStriker} (non-striker).`;
  }

  if (/\b(who\s+is\s+bowling|current\s+bowler)\b/i.test(q)) {
    const inn = facts.currentInnings === 2 && facts.innings2 ? facts.innings2 : facts.innings1;
    return `Current bowler for ${inn.bowlingTeam}: ${inn.currentBowler}.`;
  }

  if (/\b(score|scorecard|status|run\s*rate|overs)\b/i.test(q)) {
    const inn2Summary = facts.innings2
      ? ` ${facts.innings2.battingTeam}: ${facts.innings2.runs}/${facts.innings2.wickets} (${facts.innings2.overs} ov, CRR ${facts.innings2.runRate}).`
      : '';
    return `${facts.innings1.battingTeam}: ${facts.innings1.runs}/${facts.innings1.wickets} (${facts.innings1.overs} ov, CRR ${facts.innings1.runRate}).${inn2Summary}`.trim();
  }

  // Check if question mentions a known player in batters/bowlers
  const allBatters = [
    ...facts.innings1.batters,
    ...(facts.innings2?.batters ?? []),
  ];
  const matchedBatter = allBatters.find((b) =>
    q.includes(b.name.toLowerCase()) ||
    b.name
      .toLowerCase()
      .split(' ')
      .some((part) => part.length > 3 && q.includes(part)),
  );
  if (matchedBatter) {
    return `${matchedBatter.name} has scored ${matchedBatter.runs} runs off ${matchedBatter.balls} balls (${matchedBatter.fours} fours, ${matchedBatter.sixes} sixes, SR ${matchedBatter.strikeRate})${matchedBatter.out ? `, dismissed (${matchedBatter.dismissal})` : ', not out'}.`;
  }

  return "I can't verify a complete answer to that question from the stored match data. You can ask about the current score, run rate, target, top scorer, leading wicket-taker, or any batter/bowler in this match.";
}

export async function answerMatchQuestion(
  facts: MatchFacts,
  question: string,
): Promise<string> {
  const cleanQ = question.trim();
  for (const pattern of OUT_OF_SCOPE_PATTERNS) {
    if (pattern.test(cleanQ)) {
      return "I can't answer that because it isn't in the stored match data. Ask me about live scores, batters, bowlers, overs, extras, or targets in this match.";
    }
  }

  const totalBalls =
    facts.innings1.legalBalls +
    facts.innings1.extras.total +
    (facts.innings2 ? facts.innings2.legalBalls + facts.innings2.extras.total : 0);

  if (totalBalls === 0) {
    return 'No deliveries have been bowled yet in the current match cycle, so there are no recorded match stats yet.';
  }

  const ai = getGeminiClient();
  if (!ai) {
    return answerQuestionDeterministically(facts, cleanQ);
  }

  const matchData = buildCompactMatchData(facts);

  try {
    const text = await generateWithGemini({
      lane: 'interactive',
      contents: `MATCH_DATA:\n${JSON.stringify(matchData)}\n\nQUESTION: ${cleanQ}`,
      systemInstruction:
        'You are Krikbuzz Match Analyst. Answer the question using ONLY facts and numbers explicitly present in MATCH_DATA. Never calculate unprovided aggregates, guess, or use external cricket knowledge. If the stored MATCH_DATA cannot answer the question (for example: career stats, weather, pitch, toss, umpires, venue, future winners, or players not listed in MATCH_DATA), clearly refuse in 1-2 sentences stating the stored match data does not contain that information.',
      temperature: 0,
      maxOutputTokens: 220,
      timeoutMs: 6000,
    });

    if (!text) {
      return answerQuestionDeterministically(facts, cleanQ);
    }

    // Post-generation verification: reject any answer containing numbers absent from MATCH_DATA
    if (!verifyGroundedNumbers(text, matchData, cleanQ)) {
      console.warn('[ai] Ask response failed numeric grounding check:', text);
      return answerQuestionDeterministically(facts, cleanQ);
    }

    return text;
  } catch (err) {
    console.warn('[ai] Ask fallback:', (err as Error).message);
    return answerQuestionDeterministically(facts, cleanQ);
  }
}

// ============================================================================
// G2: Innings summary with 3 grounded highlights at innings end
// ============================================================================

export async function generateInningsSummary(
  facts: MatchFacts,
  inningsNum: 1 | 2,
): Promise<{ summaryText: string; highlights: string[] }> {
  const inn = inningsNum === 2 && facts.innings2 ? facts.innings2 : facts.innings1;
  const topBat = [...inn.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
  const topBowl = [...inn.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];

  const fallbackHighlights = [
    `${inn.battingTeam} finished on ${inn.runs}/${inn.wickets} in ${inn.overs} overs (RR ${inn.runRate}).`,
    topBat
      ? `${topBat.name} led the batting with ${topBat.runs} runs off ${topBat.balls} balls (SR ${topBat.strikeRate}).`
      : `Extras contributed ${inn.extras.total} runs to the innings total.`,
    topBowl
      ? `${topBowl.name} returned ${topBowl.wickets}/${topBowl.runs} in ${topBowl.overs} overs (Econ ${topBowl.economy}).`
      : `Innings extras totaled ${inn.extras.total} runs.`,
  ];

  const fallbackSummary =
    inningsNum === 1
      ? `${inn.battingTeam} posted ${inn.runs}/${inn.wickets} in ${inn.overs} overs, setting a target of ${inn.runs + 1}.`
      : `${inn.battingTeam} closed on ${inn.runs}/${inn.wickets} in ${inn.overs} overs. ${facts.resultText ?? ''}`.trim();

  const ai = getGeminiClient();
  if (!ai) {
    return { summaryText: fallbackSummary, highlights: fallbackHighlights };
  }

  const inningsData = {
    innings: inningsNum,
    battingTeam: inn.battingTeam,
    bowlingTeam: inn.bowlingTeam,
    runs: inn.runs,
    wickets: inn.wickets,
    overs: inn.overs,
    runRate: inn.runRate,
    extras: inn.extras,
    targetSet: inningsNum === 1 ? inn.runs + 1 : facts.target,
    resultText: facts.resultText,
    topBatters: [...inn.batters].sort((a, b) => b.runs - a.runs).slice(0, 3),
    topBowlers: [...inn.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs).slice(0, 3),
  };

  try {
    const raw = await generateWithGemini({
      lane: 'interactive',
      contents: `Summarize this completed cricket innings strictly from this JSON:\n${JSON.stringify(inningsData)}`,
      systemInstruction:
        'Return strictly JSON {"summaryText": string, "highlights": [string, string, string]} with exactly 3 highlights grounded strictly in the numbers and player names provided in the JSON.',
      temperature: 0.2,
      maxOutputTokens: 280,
      timeoutMs: 6000,
      responseMimeType: 'application/json',
    });

    const parsed = JSON.parse(raw || '{}') as {
      summaryText?: string;
      highlights?: string[];
    };
    if (
      typeof parsed.summaryText === 'string' &&
      Array.isArray(parsed.highlights) &&
      parsed.highlights.length === 3 &&
      verifyGroundedNumbers(
        `${parsed.summaryText} ${parsed.highlights.join(' ')}`,
        inningsData,
        '',
      )
    ) {
      return {
        summaryText: parsed.summaryText.trim(),
        highlights: parsed.highlights.map((h) => String(h).trim()),
      };
    }
  } catch (err) {
    console.warn('[ai] Innings summary fallback:', (err as Error).message);
  }

  return { summaryText: fallbackSummary, highlights: fallbackHighlights };
}
