// Decision engines: each suggests a tier and effort with a confidence. Advice only; policy.ts decides for both.
export type Tier = 1 | 2 | 3;
export type Effort = "low" | "medium" | "high";

export interface Signals {
  turn: number;
  taskText: string;
  failedCommandsInRow: number; // failed non-test commands
  failingTestRunsAfterEdit: number; // test runs that failed after the model changed code; a failing run before any edit is a reproduction, not a failure
  editsToOneFile: number; // most edits to one file since the last passing test run
  turnsWithoutProgress: number; // turns with no edit and no passing test run
  cleanTurnsInRow: number;
  prefixTokens: number;
}

export interface Advice {
  engine: string;
  tier: Tier;
  effort: Effort;
  confidence: number;
  reason: string;
  usage?: { model: string; costUsd: number; latencyMs: number }; // the llm engine's own call
}

const HARD = /\b(race|deadlock|concurren\w*|thread\w*|migrat\w*|refactor\w*|architect\w*|flaky|security|performance|memory leak|cryptograph\w*)\b/i;
const EASY = /\b(typos?|spelling|misspel\w*|wording|rename|docs?|readme|changelog|comments?|bump|format(ting)?|lint|trivial|one-line)\b/i;

// Keywords in the task text on the first call, run signals after that.
export function rules(s: Signals): Advice {
  const a = (tier: Tier, effort: Effort, confidence: number, reason: string): Advice => ({ engine: "rules", tier, effort, confidence, reason });
  if (s.failedCommandsInRow >= 2 || s.failingTestRunsAfterEdit >= 2) return a(3, "high", 0.8, "the run keeps failing");
  if (s.editsToOneFile >= 4) return a(3, "medium", 0.7, "the same file keeps being edited without passing tests");
  if (s.turn === 0 && HARD.test(s.taskText)) return a(3, "medium", 0.6, "task text reads as hard");
  if (s.turn === 0 && EASY.test(s.taskText)) return a(1, "low", 0.7, "task text reads as small");
  if (s.cleanTurnsInRow >= 3) return a(1, "low", 0.65, "several clean turns");
  return a(2, "medium", 0.5, "no strong signal");
}

export const LLM_PROMPT = `You advise a router that picks the model tier for a coding agent's next call.
Tier 3 is the strongest and most expensive model, tier 1 the cheapest. Pick the cheapest tier that can do the next step well.
Answer with one JSON object and nothing else: {"tier":1|2|3,"effort":"low"|"medium"|"high","confidence":0..1,"reason":"<12 words"}`;

// A cheap model reads the task and the run signals and gives the same advice shape.
// `ask` sends one prompt to the advisor model. Any failure falls back to the rules engine, and the reason says so.
export async function llm(s: Signals, ask: (prompt: string) => Promise<{ text: string; costUsd: number; model: string }>): Promise<Advice> {
  const started = Date.now();
  const facts = { ...s, taskText: s.taskText.slice(0, 1500) };
  try {
    const r = await ask(`Task and run signals:\n${JSON.stringify(facts)}`);
    const j = JSON.parse(r.text.slice(r.text.indexOf("{"), r.text.lastIndexOf("}") + 1));
    if (![1, 2, 3].includes(j.tier) || !["low", "medium", "high"].includes(j.effort) || !(j.confidence >= 0 && j.confidence <= 1))
      throw new Error(`invalid advice ${JSON.stringify(j).slice(0, 120)}`);
    return { engine: "llm", tier: j.tier, effort: j.effort, confidence: j.confidence, reason: String(j.reason ?? "").slice(0, 120),
      usage: { model: r.model, costUsd: r.costUsd, latencyMs: Date.now() - started } };
  } catch (e: any) {
    const fallback = rules(s);
    return { ...fallback, engine: "llm>rules", reason: `llm failed (${String(e?.message ?? e).slice(0, 80)}); ${fallback.reason}` };
  }
}
